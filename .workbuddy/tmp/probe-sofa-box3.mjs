// 其域-沙发（meta.json SOG）：第一次 vs 第二次加载 —— 逐轮导出帧 + cap 探针
// ★ 每轮加载后**立即**导出该轮帧（reload 会清空页面状态，否则第一轮帧全丢 —— 上一版就踩了）
// ★ 抓帧走「页面加载后注册的 rAF + drawImage → toDataURL」
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const BASE = process.env.BASE_URL ?? 'http://localhost:5192';
const MODEL = process.env.MODEL ?? '其域-沙发';
const OUT = resolve('../../.workbuddy/tmp/abframes');   // 沙箱对 test-artifacts 的批量写入有拦截，改到 tmp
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
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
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

const probe = () =>
  page.evaluate(() => ({
    sil: window.__silDebug ?? null,
    silMs: window.__silMs != null ? Math.round(window.__silMs) : null,
    cap: window.__wbCap ?? null,
    slots: window.__wbFillSlots ?? null,
    fill: window.__wbFill ? { n: window.__wbFill.n, count: window.__wbFill.count, sk: window.__wbFill.sk } : null,
    ramp: window.__wbRamp ? { k: +(window.__wbRamp.k ?? 0).toFixed(3), n: window.__wbRamp.n, done: !!window.__wbRamp.done } : null,
  }));

const runLoad = async (tag) => {
  const t0 = Date.now();
  // ★ 模型列表是异步渲染的：先等卡片出现再滚入视口点击（此前直接 click 会 30s 超时）
  const item = page.getByText(MODEL).first();
  await item.waitFor({ state: 'attached', timeout: 60_000 });
  await item.scrollIntoViewIfNeeded().catch(() => {});
  await item.click({ timeout: 30_000 });
  const seq = [];
  let shot = 0;
  while (Date.now() - t0 < 45_000) {
    const s = await probe();
    const t = Date.now() - t0;
    seq.push({ t, ...s });
    if (shot < 10 && t >= Math.round(shot * 1500 + 500)) {
      await page.evaluate((tv) => { window.__wbShotReq = tv; }, `t${String(Math.round(t / 1000)).padStart(2, '0')}s`);
      await page.waitForTimeout(120);
      shot += 1;
    }
    if (s.ramp?.done || t > 40_000) break;
    await page.waitForTimeout(220);
  }
  await dumpShots(tag);
  return seq;
};

// 页面 + 抓帧器
const load = async () => {
  await page.goto(`${BASE}/test/spark-lod-demo`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);
  await page.evaluate(GRABBER);
};
await load();

console.log(`① 第一次加载（缓存 miss）: ${MODEL}`);
const first = await runLoad('s1');
console.log('② 重新进入页面 → 第二次加载（缓存 hit）');
await load();
const second = await runLoad('s2');

writeFileSync(resolve(OUT, 'sofa-box3.json'), JSON.stringify({ first, second, errs }));

const line = (x) =>
  `  ${String((x.t / 1000).toFixed(2)).padStart(6)}  silN=${String(x.sil?.n ?? '-').padStart(7)} hit=${String(x.sil?.hit ?? '-').padStart(5)}  cell=${String(x.cap?.cellCap ?? '-').padStart(7)}(raw ${String(x.cap?.cellCapRaw ?? '-').padStart(7)}) eff=${String(x.cap?.effective ?? '-').padStart(7)}  fill=${String(x.fill?.n ?? '-').padStart(7)}  ramp=${String(x.ramp?.k ?? '-').padStart(5)}`;
console.log('\n════ 第一次 ════');
first.filter((x) => x.t % 1000 < 300).forEach((x) => console.log(line(x)));
console.log('\n════ 第二次 ════');
second.filter((x) => x.t % 1000 < 300).forEach((x) => console.log(line(x)));

const effOf = (seq) => seq.map((x) => x.cap?.effective).filter((v) => v != null && v > 0);
const f1 = effOf(first);
const f2 = effOf(second);
console.log(`\n  effective 序列（首次）: ${f1.join(' → ')}`);
console.log(`  effective 序列（二次）: ${f2.join(' → ')}`);
const dip = (arr) => arr.reduce((m, v, i) => (i > 0 && v < arr[i - 1] * 0.7 ? Math.max(m, arr[i - 1] / v) : m), 0);
console.log(`  最大瞬时落差倍数：首次 ${dip(f1).toFixed(2)}×  二次 ${dip(f2).toFixed(2)}×（应接近 1.00 = 无掉档）`);
console.log('\nconsole errors:', errs.length ? errs.slice(0, 3) : '无');
await browser.close();
