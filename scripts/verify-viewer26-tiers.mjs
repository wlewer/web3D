// viewer26 四层观感验收（闭环）：进入无缝 + L1~L4 逐层存在且视觉签名不同 + 相位类/调色档一致
// 用法：SCENE=雅鹿展台 MODE=sog|auto node scripts/verify-viewer26-tiers.mjs
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import fs from 'node:fs';

const SCENE = process.env.SCENE || '雅鹿展台';
const MODE = process.env.MODE || 'auto';
const TAG = process.env.TAG || 'verify';
// WBDUR=8 ⇒ 额外验收「8s 档 L1→L4 实际演出时长」；不设则只验四层存在/观感
const WBDUR = process.env.WBDUR || '';
// SMALL=1 ⇒ 细长/小物件口径：lit 是「亮像素占全帧」的覆盖率，对细长器物天然偏低
// （实测鎏金如意封面与入场机位一致、器物只占 ~15% 宽），不适用大场景的绝对阈值。
const SMALL = process.env.SMALL === '1';
const W = 320;
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const ctx = await b.newContext({ viewport: { width: 1300, height: 850 } });
if (WBDUR) await ctx.addInitScript((d) => { try { localStorage.setItem('wb:fxdur', d); } catch (e) { } }, WBDUR);
const p = await ctx.newPage();
const errs = [];
p.on('console', (m) => { if (/Failed to compile|ERROR: 0:|undeclared identifier/i.test(m.text())) errs.push(m.text().slice(0, 160)); });
p.on('pageerror', (e) => { const s = String(e); if (!/renderNextFrame/.test(s)) errs.push(s.slice(0, 160)); });

await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);
await p.mouse.move(700, 500);
let card = null;
for (let i = 0; i < 12 && !card; i++) {
  for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText()).includes(SCENE)) { card = c; break; }
  if (!card) { await p.mouse.wheel(0, 3000); await p.waitForTimeout(800); }
}
if (!card) { console.log('FAIL NO_CARD'); await b.close(); process.exit(2); }
const tOpen = Date.now();
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
let f = null;
for (let i = 0; i < 200 && !f; i++) { await p.waitForTimeout(250); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('FAIL NO_VIEWER_FRAME'); await b.close(); process.exit(2); }

const poster = () => p.evaluate(() => {
  const el = document.querySelector('.sg-modal-poster');
  if (!el) return { present: false };
  const cs = getComputedStyle(el);
  return { present: true, op: +Number(cs.opacity).toFixed(3), disp: cs.display };
}).catch(() => ({ present: true, op: 1 }));

const vstate = () => f.evaluate(() => {
  const oc = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
  const sk = window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null;
  const s = (oc && oc.phase) ? oc : (sk || oc);
  return s ? { ph: s.phase, cls: document.body.className, grade: (window.__wbStageLook && window.__wbStageLook.state) ? window.__wbStageLook.state().grade : null, playing: !!s.playing, count: s.count } : null;
}).catch(() => null);

const capture = async () => {
  try {
    const r = await f.evaluate(async (w) => {
      if (typeof window.captureFrame !== 'function') return null;
      const c = await window.captureFrame({ width: w, height: w, supersample: 1 });
      return c && c.data ? { w: c.width, h: c.height, data: c.data } : null;
    }, W);
    if (!r) return null;
    const buf = Buffer.from(r.data, 'base64');
    return buf.length >= r.w * r.h * 4 ? { w: r.w, h: r.h, buf } : null;
  } catch (e) { return null; }
};
const stat = (cap) => {
  if (!cap) return { luma: -1, lit: -1, sat: -1, litLuma: -1 };
  const { w, h, buf } = cap; let s = 0, n = 0, hit = 0, sat = 0, sl = 0;
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) {
    const i = (w * y + x) << 2;
    const r = buf[i], g = buf[i + 1], b2 = buf[i + 2];
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b2;
    s += l; n++; if (l > 12) { hit++; sl += l; }
    sat += Math.max(r, g, b2) - Math.min(r, g, b2);
  }
  // litLuma = 只统计亮像素的均亮（对小物件比全帧均亮更稳：黑背景不再稀释信号）
  return { luma: +(s / n).toFixed(1), lit: +(hit / n).toFixed(3), sat: +(sat / n).toFixed(1), litLuma: hit ? +(sl / hit).toFixed(1) : 0 };
};
const save = (cap, file) => {
  if (!cap) return;
  const png = new PNG({ width: cap.w, height: cap.h });
  for (let y = 0; y < cap.h; y++) for (let x = 0; x < cap.w; x++) {
    const i = (cap.w * y + x) << 2;
    png.data[i] = cap.buf[i]; png.data[i + 1] = cap.buf[i + 1]; png.data[i + 2] = cap.buf[i + 2]; png.data[i + 3] = 255;
  }
  fs.writeFileSync(file, PNG.sync.write(png));
};

// 1) 进入：海报必须在 20s 内撤下，且画布看得见
let posterGone = null, entry = null;
for (let i = 0; i < 60; i++) {
  await p.waitForTimeout(500);
  const ps = await poster();
  const vs = await vstate();
  if (!ps.present || ps.op <= 0.02 || ps.disp === 'none') {
    posterGone = +((Date.now() - tOpen) / 1000).toFixed(1);
    entry = vs;
    break;
  }
}
const entryCap = await capture();
const entryM = stat(entryCap);

// 2) 手动演四层
// 时长真源直查（同一 iframe 内）：8s 档必须解析成 8
const durResolved = WBDUR ? await f.evaluate(() => {
  try { return (window.__wbCore && window.__wbCore.wbResolveDurSec) ? window.__wbCore.wbResolveDurSec() : -1; } catch (e) { return -2; }
}).catch(() => -2) : null;

const fired = await f.evaluate((m) => {
  try {
    const oc = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
    const useLod = oc && oc.count > 0;
    if (m === 'lod' || (m === 'auto' && useLod)) { window.__wbOctreeFx.auto(); return 'lod-auto'; }
    return window.__wbSkeleton.replay() ? 'quad-replay' : 'none';
  } catch (e) { return 'err:' + String(e).slice(0, 80); }
}, MODE).catch((e) => 'err:' + String(e).slice(0, 80));

const tFired = Date.now();
const tPhase = {};   // 相位首次出现时刻（相对触发）= 8s 档演出时长取证
const phases = {};
for (let i = 0; i < (WBDUR ? 480 : 240); i++) {
  await p.waitForTimeout(WBDUR ? 150 : 300);
  const vs = await vstate();
  if (!vs || !vs.ph || !['L1', 'L2', 'L3', 'L4'].includes(vs.ph)) continue;
  if (!tPhase[vs.ph]) tPhase[vs.ph] = +((Date.now() - tFired) / 1000).toFixed(2);
  const cap = await capture();
  const m = stat(cap);
  const rec = phases[vs.ph] || (phases[vs.ph] = { n: 0, luma: 0, lit: 0, sat: 0, litLuma: 0, cls: vs.cls, grade: vs.grade });
  rec.n++; rec.luma = Math.max(rec.luma, m.luma); rec.lit = Math.max(rec.lit, m.lit); rec.sat = Math.max(rec.sat, m.sat);
  rec.litLuma = Math.max(rec.litLuma, m.litLuma);
  rec.cls = vs.cls; rec.grade = vs.grade;
  if (rec.n === 1) save(cap, `scripts/_verify-${TAG}-${vs.ph}.png`);
  if (phases.L4 && phases.L4.n > 3) break;
}

const showSec = (tPhase.L1 != null && tPhase.L4 != null) ? +(tPhase.L4 - tPhase.L1).toFixed(2) : null;
const out = {
  scene: SCENE, entry, posterGone, entryLuma: entryM.luma, entryLit: entryM.lit,
  fired, tPhase, showSec, durResolved,
  phases: Object.fromEntries(Object.entries(phases).map(([k, v]) => [k, { luma: v.luma, lit: v.lit, sat: v.sat, litLuma: v.litLuma, cls: v.cls, grade: v.grade }])),
  errs: errs.slice(0, 3)
};
console.log('RESULT', JSON.stringify(out, null, 1));

const checks = [];
const has = (k) => !!phases[k];
const ENTRY_LIT = SMALL ? 0.02 : 0.3;
const L1_LIT = SMALL ? 0.02 : 0.15;
const L4_LIT = SMALL ? 0.02 : 0.5;
checks.push(['海报 20s 内撤下', posterGone !== null]);
checks.push([`进入画布可见(lit≥${ENTRY_LIT})`, entryM.lit >= ENTRY_LIT]);
checks.push([`L1 存在且可见(lit≥${L1_LIT})`, has('L1') && phases.L1.lit >= L1_LIT]);
checks.push(['L2 存在', has('L2')]);
checks.push(['L3 存在', has('L3')]);
checks.push([`L4 存在且写实(lit≥${L4_LIT}/亮像素均亮≥60)`, has('L4') && phases.L4.lit >= L4_LIT && phases.L4.litLuma >= 60]);
if (has('L1') && has('L3')) checks.push(['L3 比 L1 更彩(sat)', phases.L3.sat > phases.L1.sat + 1]);
// ★ 模型无关判据：L4 的覆盖不得少于 L1（细长/小物件也成立；防「越演越少点」）
if (has('L1') && has('L4')) checks.push(['L4 覆盖不少于 L1', phases.L4.lit >= phases.L1.lit * 0.9]);
if (has('L1')) checks.push(['L1 相位类=wb-l1', phases.L1.cls.includes('wb-l1')]);
if (has('L4')) checks.push(['L4 相位类=wb-l4', phases.L4.cls.includes('wb-l4')]);
checks.push(['无着色器编译错误', errs.length === 0]);
// 8s 档门禁（WBDUR=8）：真源贯通 + 四层齐全 + 墙钟演出时长 + 每层可辨停留
if (WBDUR) {
  const t = tPhase;
  checks.push([`时长真源贯通（wbResolveDurSec=${WBDUR}）`, durResolved === Number(WBDUR)]);
  checks.push(['四层齐全（L1~L4 时间线）', ['L1', 'L2', 'L3', 'L4'].every((k) => t[k] != null)]);
  checks.push([`${WBDUR}s 档 L1→L4 ≤ 9.5s（实测 ${showSec ?? 'n/a'}s）`, showSec !== null && showSec <= 9.5]);
  checks.push([`L1 可辨停留 ≥1.2s（实测 ${t.L1 != null && t.L2 != null ? (t.L2 - t.L1).toFixed(2) : 'n/a'}s）`, t.L1 != null && t.L2 != null && (t.L2 - t.L1) >= 1.2]);
  checks.push([`L3 可辨停留 ≥1.0s（实测 ${t.L2 != null && t.L3 != null ? (t.L3 - t.L2).toFixed(2) : 'n/a'}s）`, t.L2 != null && t.L3 != null && (t.L3 - t.L2) >= 1.0]);
}

let fail = 0;
for (const [name, ok] of checks) { console.log((ok ? '  ✅ ' : '  ❌ ') + name); if (!ok) fail++; }
console.log(fail === 0 ? 'PASS' : `FAIL(${fail})`);
await b.close();
process.exit(fail === 0 ? 0 : 1);
