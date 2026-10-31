/**
 * 精确分段：viewer 加载链路的真实耗时构成
 * ★ 修正上一轮的测量错误：用 `viewer:progress` 到 100%（= 网络字节全部进内存，
 *   vendor-engine.js:68402 progressFunc 在 reader.read() 里累加）作为"下载完成"真口径，
 *   而**不是**响应头的 content-length（那是响应头返回时刻，偏早很多）。
 *
 * 同时测「主线程活性」：每 100ms 采样一次 rAF 计数。若CPU 死循环占死主线程，
 *   rAF 会长时间不动 ⇒ 直接判定「任何依赖主线程的方案（前置演出/进度动画）都不可行」。
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://localhost:5173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  headless: true,
  args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox']
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

await page.goto(`${BASE}/showcase`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.showcase-card', { timeout: 60000 });
await sleep(1200);

// ★ 必须锁定模型身份：同一份代码两次点不同卡片，模型体积差一个数量级，
//   测出来的分段耗时完全不可比（曾把 1.39s 的小模型和 9.5s 的 80MB PLY 对比）。
const NAME = process.env.NAME || '';
const cardInfo = await page.evaluate((nm) => {
  const cards = Array.from(document.querySelectorAll('.showcase-card'));
  const pick = nm ? cards.find((c) => (c.innerText || '').includes(nm)) : cards[0];
  return {
    total: cards.length,
    picked: pick ? (pick.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 60) : '(未找到)',
    list: cards.slice(0, 6).map((c) => (c.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 40))
  };
}, NAME);
console.log(`\n【卡片】共 ${cardInfo.total} 张，本次点：${cardInfo.picked}`);
console.log(`  前几张：${JSON.stringify(cardInfo.list, null, 0)}`);

// ── 父页装探针：抓 iframe 真实进度序列 + rAF 活性
await page.evaluate(() => {
  window.__T = { marks: [], progress: [], raf: [] };
  const T0 = performance.now();
  const mark = (n, extra) => window.__T.marks.push({ n, t: +(performance.now() - T0).toFixed(1), ...(extra || {}) });
  mark('T0_点卡片前');

  window.addEventListener('message', (e) => {
    const d = e.data;
    if (d === 'viewer:first-frame') { mark('T5_viewer:first-frame'); return; }
    if (d === 'viewer:ready') { mark('T_early_viewer:ready'); return; }
    if (typeof d === 'string' && d.startsWith('viewer:')) { mark('M_' + d); return; }
    if (d && d.type === 'viewer:progress') {
      const p = Number(d.progress) || 0;
      const last = window.__T.progress[window.__T.progress.length - 1];
      if (!last || p > last.p) window.__T.progress.push({ p, t: +(performance.now() - T0).toFixed(1) });
    }
  });

  // rAF 活性采样：100ms 一跳，记录帧数增量
  let rafN = 0;
  const tick = () => { rafN++; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  window.__T.rafStart = performance.now();
  setInterval(() => {
    window.__T.raf.push({ t: +(performance.now() - T0).toFixed(0), n: rafN });
    rafN = 0;
  }, 200);

  // ★ 记录真实的模型身份与体积（content-length 是响应头，不是 body 实收，但足够辨身份）
  window.__T.net = [];
});

page.on('response', async (r) => {
  const u = r.url();
  if (!/\.(ply|splat|sog|spz|ksplat|rad|glb)(\?|$)|lod-meta\.json/i.test(u)) return;
  const len = Number(r.headers()['content-length'] || 0);
  await page.evaluate(([url, len]) => {
    window.__T.net.push({ url: url.split('/').pop().slice(0, 50), mb: +(len / 1048576).toFixed(2), t: +(performance.now()).toFixed(0) });
  }, [u, len]).catch(() => {});
});

// ★ 用 DOM 直取 + scrollIntoView 后真实 mouse click：getByText 会卡在可见性判定上
// ★ innerText 可能含换行/多空格（显示时被我replace(/\s+/g,' ') 归一过，原始没有）⇒ 匹配时同样归一化
const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
let clickedName = null;
if (NAME || process.env.INDEX) {
  const target = process.env.INDEX || NAME;
  const idx = await page.evaluate(([nm, byIdx]) => {
    const cards = Array.from(document.querySelectorAll('.showcase-card'));
    const n = (s) => (s || '').replace(/\s+/g, ' ').trim();
    const i = byIdx ? parseInt(byIdx, 10)
      : cards.findIndex((c) => n(c.innerText).includes(nm));
    if (i < 0) return -1;
    cards[i].scrollIntoView({ block: 'center' });
    cards[i].setAttribute('data-wb-probe', '1');
    return i;
  }, [target, process.env.INDEX || '']);
  if (idx < 0) { console.log(`⚠ 没找到「${target}」的卡片`); await browser.close(); process.exit(1); }
  const loc = page.locator('.showcase-card[data-wb-probe="1"]');
  await loc.waitFor({ state: 'visible', timeout: 20000 });
  await loc.click({ timeout: 20000, force: true });
  clickedName = `index=${idx}`;
  console.log(`【已点击】${clickedName} → ${cardInfo.picked}`);
} else {
  await page.locator('.showcase-card').first().click({ force: true });
}

// ── 轮询等待 first-frame
const t0 = Date.now();
let done = false;
while (Date.now() - t0 < 120000) {
  const has = await page.evaluate(() =>
    window.__T.marks.some((m) => m.n === 'T5_viewer:first-frame'));
  if (has) { done = true; break; }
  await sleep(250);
}

const T = await page.evaluate(() => window.__T);
await sleep(500);
const T2 = await page.evaluate(() => window.__T);
T2.raf = T.raf.concat(T2.raf.slice(T.raf.length));   // 合并（同一对象，幂等）

console.log('\n══════════════════════════ 分段耗时（相对点卡片，ms）══════════════════════════');
if (!done) console.log('⚠ 120s 内未等到 first-frame');
console.log(`\n【模型】${JSON.stringify(T2.net)}`);

const P = T2.progress;
console.log(`\n【网络下载】viewer:progress 采样 ${P.length} 个点`);
[0, 10, 25, 50, 75, 90, 99, 100].forEach((want) => {
  const hit = P.find((x) => x.p >= want);
  console.log(`  ${String(want).padStart(3)}%${hit ?`→${String(hit.t).padStart(9)}ms` : '→ (未达到)'}`);
});
const p100 = P.find((x) => x.p >= 99.99) || P[P.length - 1];
console.log(`  ▸下载完成（p≥99.99，字节已全部进内存）= ${p100 ? p100.t : '?'}ms`);

const ff = T2.marks.find((m) => m.n === 'T5_viewer:first-frame');
console.log(`\n【首帧】viewer:first-frame = ${ff ? ff.t : '?'}ms`);

//★ 关键分段：下载完成 → 首帧 = 纯 CPU（解码 + Morton + 62 遍重排 + 3 遍上传）
if (p100 && ff) {
  const cpu = ff.t - p100.t;
  console.log(`\n【★ 纯 CPU 段】下载完成 → 首帧 = ${cpu.toFixed(0)}ms`);
  console.log(`   其中：PLY 逐点解码(62 属性/点) → Morton 排序 → 62 遍随机重排 → getCenters/calcAabb → 3 遍GPU 上传`);
  const ratio = cpu / ff.t;
  console.log(`   占端到端${(ratio * 100).toFixed(1)}%（${p100.t.toFixed(0)}ms 网络 + ${cpu.toFixed(0)}ms CPU）`);
}

// ── rAF 活性：死循环检测
console.log(`\n【主线程活性】每 200ms 窗口内的 rAF 帧数`);
const raf = T2.raf;
const win = raf.filter((x, i) => i > 0).map((x, i) => x.n - raf[i].n);
const zero = win.filter((n) => n === 0);
console.log(`  窗口数=${win.length}  零帧窗口=${zero.length} (${(zero.length / win.length * 100).toFixed(0)}%)  最大帧数=${Math.max(...win, 0)}`);
const longStall = win.map((n, i) => ({ i, n })).filter((x) => x.n === 0);
if (longStall.length) {
  // 找最长连续零帧
  let best = 0, cur = 0, start = -1, bestStart = -1;
  longStall.forEach((x, k) => {
    if (k === 0 || x.i !== longStall[k - 1].i + 1) { cur = 1; start = x.i; } else cur++;
    if (cur > best) { best = cur; bestStart = start; }
  });
  console.log(`  ▸ 最长连续零帧≈ ${(best * 200)}ms（自${longStall[0].t}ms起）`);
  console.log(`    ⇒ 主线程被同步 CPU 死循环占死${best >= 3 ? '★ 任何依赖主线程的方案（前置演出/动画）在此段完全不可行' : ''}`);
}

console.log('\n【其它 mark】');
T2.marks.filter((m) => !m.n.startsWith('M_') && m.n !== 'T5_viewer:first-frame')
  .forEach((m) => console.log(`  ${m.n.padEnd(28)} ${m.t}ms`));
const msgs = [...new Set(T2.marks.filter((m) => m.n.startsWith('M_')).map((m) => m.n))];
console.log(`  消息序列: ${msgs.join(' → ') || '(无)'}`);

console.log('\n══════════════════════════════════════════════════════════════════════');
await browser.close();