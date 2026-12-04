// 冷启动里程碑取证：点击 → firstCount → firstFrame → L1/L4 → 海报撤下 + 主线程最长停顿
// 用法：SCENE=雅鹿展台 node scripts/_probe-coldstart.mjs
import { chromium } from 'playwright';

const SCENE = process.env.SCENE || '雅鹿展台';
const MAX_S = Number(process.env.MAX_S || 45);
const EXTRA = process.env.EXTRA || '';   // 追加到 viewer URL 的对照参数（如 wfbo=0）
const WAIT_ORDER = process.env.WAIT_ORDER === '1';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
// 引擎/四层的关键日志全部打时间戳（iframe 内 console 会冒泡到 page）
const tLog0 = Date.now();
p.on('console', (m) => {
  const t = m.text();
  if (/sog-centers|sog-timing|wb:order|wb:cold|wb-order|wb:core|wbdur|sog-domain|WB_TINT|四层未安装|ordertex|Showcase|海报|uWbOrder/.test(t)) {
    console.log('LOG+' + ((Date.now() - tLog0) / 1000).toFixed(2) + 's', t.slice(0, 150));
  }
});
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(5000);
await p.mouse.move(700, 500);
let card = null;
for (let i = 0; i < 18 && !card; i++) {
  for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText()).includes(SCENE)) { card = c; break; }
  if (!card) { await p.mouse.wheel(0, 3000); await p.waitForTimeout(700); }
}
if (!card) { console.log('FAIL NO_CARD'); await b.close(); process.exit(2); }
let tClick = Date.now();
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
let f = null;
for (let i = 0; i < 300 && !f; i++) { await p.waitForTimeout(200); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('FAIL NO_FRAME'); await b.close(); process.exit(2); }
if (EXTRA) {
  const base = await f.evaluate(() => location.href);
  await f.goto(base + (base.includes('?') ? '&' : '?') + EXTRA).catch(() => { });
  await p.waitForTimeout(800);
  f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || f;
  tClick = Date.now();
  console.log('VIEWER_EXTRA', EXTRA);
}

const read = () => f.evaluate(() => {
  try { return (window.__wbColdStart && window.__wbColdStart.state) ? window.__wbColdStart.state() : null; } catch (e) { return null; }
}).catch(() => null);
const poster = () => p.evaluate(() => {
  const el = document.querySelector('.sg-modal-poster');
  if (!el) return { present: false };
  const cs = getComputedStyle(el);
  return { present: true, op: +Number(cs.opacity).toFixed(3), disp: cs.display };
}).catch(() => ({ present: true, op: 1 }));

let last = null, posterGone = null;
const t0 = Date.now();
while ((Date.now() - t0) / 1000 < MAX_S) {
  await p.waitForTimeout(1000);
  const s = await read();
  const ps = await poster();
  if (!posterGone && (!ps.present || ps.op <= 0.02 || ps.disp === 'none')) posterGone = +((Date.now() - tClick) / 1000).toFixed(1);
  if (s && JSON.stringify(s) !== JSON.stringify(last)) { last = s; console.log('T+' + ((Date.now() - tClick) / 1000).toFixed(1) + 's', JSON.stringify(s)); }
  if (s && s.firstL4Ms != null && posterGone) {
    if (!WAIT_ORDER) break;
    const ot = await f.evaluate(() => { try { return window.__wbOrderTex ? window.__wbOrderTex.state() : null; } catch (e) { return null; } }).catch(() => null);
    if (ot && ot.ready) { console.log('ORDER_READY', JSON.stringify(ot)); break; }
  }
}
// 直方图分位精度对照（含 0.1% 极端离群点）：相对中央跨度误差
const qtest = await f.evaluate(() => {
  try {
    if (typeof window.__wbStrategiesQuantile !== 'function') return null;
    const n = 200000, src = new Float32Array(n * 3);
    let seed = 12345;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    for (let i = 0; i < n; i++) {
      src[3 * i] = (rnd() < 0.001 ? 1e6 * rnd() : rnd() * 800 - 400);
      src[3 * i + 1] = rnd() * 100;
      src[3 * i + 2] = (i % 97 === 0 ? -5000 : rnd() * 200 - 100);
    }
    const out = [];
    for (let k = 0; k < 3; k++) {
      const arr = new Float32Array(n);
      for (let i = 0; i < n; i++) arr[i] = src[3 * i + k];
      arr.sort();
      const q = (t) => { const p = t * (n - 1), lo = Math.floor(p), hi = Math.min(n - 1, lo + 1); return arr[lo] + (arr[hi] - arr[lo]) * (p - lo); };
      const eLo = q(0.02), eHi = q(0.98), span = (eHi - eLo) || 1;
      const h = window.__wbStrategiesQuantile(src, n, k);
      out.push({ k, relLo: +((Math.abs(h.lo - eLo)) / span).toExponential(2), relHi: +((Math.abs(h.hi - eHi)) / span).toExponential(2) });
    }
    return out;
  } catch (e) { return 'ERR ' + (e && e.message); }
});
console.log('QUANTILE_ERR', JSON.stringify(qtest));
const final = await read();
console.log('CLICK_TO_IFRAME', ((Date.now() - tClick) / 1000).toFixed(1) + 's(末次)');
console.log('CLICK_TO_POSTER_GONE', posterGone != null ? posterGone + 's' : 'not-gone');
console.log('FINAL', JSON.stringify(final));
const okOrder = !!final && [final.firstCountMs, final.firstFrameMs, final.firstL4Ms].every((v) => v == null)
  ? false
  : !!final && (final.firstCountMs == null || final.firstL4Ms == null || final.firstCountMs <= final.firstL4Ms);
console.log(okOrder ? 'PASS 里程碑时序' : 'FAIL 里程碑时序');
await b.close();
process.exit(okOrder ? 0 : 1);
