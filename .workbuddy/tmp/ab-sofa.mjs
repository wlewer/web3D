// 其域-沙发（SOG）：第一次(miss) vs 第二次(hit) —— 稳健版 A/B 取证
// 稳健点：① 先轮询「模型列表已含目标名」再点击（此前 60s 超时＝列表未就绪）
//        ② 点击重试 + 校验「加载已启动」（出现 __silMs 或日志推进）
//        ③ 抓帧走页面内 rAF（后注册）；每轮结束立即导出（reload 会清空）
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const BASE = process.env.BASE_URL ?? 'http://localhost:5192';
const MODEL = process.env.MODEL ?? '其域-沙发';
const OUT = resolve('../../.workbuddy/tmp/abframes');
mkdirSync(OUT, { recursive: true });

const GRABBER = () => {
  const w = window;
  if (w.__wbGrabInstalled) return;
  w.__wbGrabInstalled = true;
  w.__wbShots = {};
  w.__wbShotReq = null;
  const grab = () => {
    const src = document.querySelector('canvas');
    if (!src || !src.width) return null;
    const c = document.createElement('canvas');
    c.width = src.width; c.height = src.height;
    c.getContext('2d').drawImage(src, 0, 0);
    return c.toDataURL('image/png');
  };
  const loop = () => {
    const tag = w.__wbShotReq;
    if (tag) { w.__wbShotReq = null; try { w.__wbShots[tag] = grab(); } catch (e) { w.__wbShots[tag] = 'ERR:' + String(e); } }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
};

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1100, height: 900 }, deviceScaleFactor: 1 });
const errs = [];
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));

const dumpShots = async (prefix) => {
  const shots = await page.evaluate(() => { const o = window.__wbShots ?? {}; window.__wbShots = {}; return o; });
  let n = 0;
  for (const [tag, url] of Object.entries(shots)) {
    if (typeof url !== 'string' || !url.startsWith('data:image/png;base64,')) { console.log(`  ⚠ ${tag}: ${String(url).slice(0, 60)}`); continue; }
    writeFileSync(resolve(OUT, `${prefix}-${tag}.png`), Buffer.from(url.split(',')[1], 'base64'));
    n += 1;
  }
  console.log(`  → 导出 ${prefix} 帧 ${n} 张`);
};

const openPage = async () => {
  // ★ goto 偶发 30s 超时（上一轮加载后 GPU/服务繁忙）⇒ 放宽超时 + 重试一次
  for (let a = 0; a < 2; a += 1) {
    try { await page.goto(BASE + '/test/spark-lod-demo', { waitUntil: 'domcontentloaded', timeout: 60_000 }); break; }
    catch (e) { console.log('  ⚠ goto 失败，重试:', String(e).slice(0, 70)); await page.waitForTimeout(3000); }
  }
  await page.waitForTimeout(1000);
  await page.evaluate(GRABBER);
  // ★ 等模型列表真的含目标名（异步加载，实测最慢 ~9s）
  await page.waitForFunction((m) => document.body.innerText.includes(m), MODEL, { timeout: 60_000 });
  await page.waitForTimeout(400);
};

const probe = () => page.evaluate(() => ({
  cap: window.__wbCap ?? null,
  slots: window.__wbFillSlots ?? null,
  fill: window.__wbFill ? { n: window.__wbFill.n, count: window.__wbFill.count, sk: window.__wbFill.sk } : null,
  cov: window.__wbCov ?? null,
  sil: window.__silDebug ?? null,
  silMs: window.__silMs != null ? Math.round(window.__silMs) : null,
  ramp: window.__wbRamp ? { k: +(window.__wbRamp.k ?? 0).toFixed(3), done: !!window.__wbRamp.done } : null,
}));

const clickModel = async () => {
  for (let i = 0; i < 25; i += 1) {
    const hit = await page.evaluate((m) => {
      const els = Array.from(document.querySelectorAll('div,button,span'))
        .filter((e) => e.children.length === 0 && e.textContent.trim() === m);
      const el = els[0];
      if (!el) return false;
      el.scrollIntoView({ block: 'center' });
      el.click();
      return true;
    }, MODEL);
    if (!hit) { await page.waitForTimeout(1000); continue; }
    // 等「加载已启动」：silMs 出现 / cap 探针出现 / 6s 兜底
    const t0 = Date.now();
    while (Date.now() - t0 < 8000) {
      const s = await probe();
      if (s.silMs != null || s.cap != null || s.fill?.n) return true;
      await page.waitForTimeout(300);
    }
    return true;
  }
  return false;
};

const runLoad = async (prefix) => {
  const t0 = Date.now();
  const ok = await clickModel();
  if (!ok) throw new Error('模型卡片点击失败');
  const seq = [];
  const AT = [2000, 4000, 6000, 8000, 10000, 12000];
  let shot = 0;
  while (Date.now() - t0 < 50_000) {
    const t = Date.now() - t0;
    const s = await probe();
    seq.push({ t, ...s });
    if (shot < AT.length && t >= AT[shot]) {
      await page.evaluate((tv) => { window.__wbShotReq = tv; }, 't' + String(Math.round(AT[shot] / 1000)).padStart(2, '0') + 's');
      await page.waitForTimeout(140);
      shot += 1;
    }
    if (s.ramp?.done || t > 45_000) break;
    await page.waitForTimeout(250);
  }
  await dumpShots(prefix);
  return seq;
};

console.log(`① 第一次（缓存 miss）: ${MODEL}`);
await openPage();
const first = await runLoad('s1');
console.log('② 重开页面 → 第二次（缓存 hit）');
await openPage();
const second = await runLoad('s2');

const line = (x) =>
  `  ${String((x.t / 1000).toFixed(1)).padStart(5)}s  eff=${String(x.cap?.effective ?? '-').padStart(7)} cell=${String(x.cap?.cellCap ?? '-').padStart(6)}  dotPx=${String(x.cov?.dotPx ?? '-').padStart(5)} silPx=${String(x.cov?.silPx ?? '-').padStart(7)} drawn=${String(x.cov?.drawnPts ?? '-').padStart(7)} skelCov=${String(x.cov?.skelCov ?? '-').padStart(6)} pixCov=${String(x.cov?.pixCov ?? '-').padStart(6)}  fill=${String(x.fill?.n ?? '-').padStart(7)}`;
console.log('\n════ 第一次 ════');
first.filter((x) => x.t % 2000 < 400).forEach((x) => console.log(line(x)));
console.log('\n════ 第二次 ════');
second.filter((x) => x.t % 2000 < 400).forEach((x) => console.log(line(x)));
writeFileSync(resolve(OUT, 'ab.json'), JSON.stringify({ first, second, errs }));
const a1 = anchorOf(first); const a2 = anchorOf(second);
const e1 = effOf(first); const e2 = effOf(second);
console.log(`\n  全局锚（首次）: ${a1.join(' → ')}`);
console.log(`  全局锚（二次）: ${a2.join(' → ')}`);
console.log(`  effective 终值：首次 ${e1.at(-1)} / 二次 ${e2.at(-1)}  ⇒ 比值 ${(Math.min(e1.at(-1) ?? 0, e2.at(-1) ?? 0) / Math.max(e1.at(-1) ?? 1, e2.at(-1) ?? 1)).toFixed(2)}（应 ≈1.00 = 两轮不再不对称；修复前 0.59）`);
console.log('\nconsole errors:', errs.length ? errs.slice(0, 3) : '无');
await browser.close();
