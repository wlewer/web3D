/**
 * _diag_gate.mjs —— 可见渲染路径行为学决定性取证（曾侯乙编钟）
 *
 * 三个问题一次回答：
 *   Q1 闸门（uRevealP）对可见画面是否有效？ —— setProgress(0) 必黑 / setProgress(1) 必满
 *   Q2 可见 splat 绘制用的是哪个 program？有没有 wb uniforms（尘埃/闸门）？
 *      —— 钩 drawElements/drawArrays，按 drawCount 记录最大绘制的 program
 *   Q3 全部近期 program 的 wb uniform 存在性清单（不过滤）
 *
 * 用法：node tests/_diag_gate.mjs "模型名"
 */
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { readFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';

const NAME = process.argv[2] || '曾侯乙编钟';
const TAG = NAME.slice(0, 8).replace(/\s+/g, '');
const DIR = 'D:/HBuilderProjects/web3D/tests/out/dust';
mkdirSync(DIR, { recursive: true });

const b = await chromium.launch({
  headless: true,
  args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs',
    '--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu-rasterization']
});
const page = await b.newPage({ viewport: { width: 1280, height: 860 } });
await page.addInitScript(() => {
  try {
    const orig = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, attrs) {
      if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') {
        attrs = (attrs && typeof attrs === 'object') ? attrs : {};
        attrs.preserveDrawingBuffer = true;
      }
      return orig.call(this, type, attrs);
    };
  } catch (e) { }
  // ★ 钩 useProgram + draw*：按「program → 最大 drawCount」建索引（splat 绘制 = 巨量顶点）
  try {
    for (const C of [window.WebGL2RenderingContext, window.WebGLRenderingContext]) {
      if (!C) continue;
      const proto = C.prototype;
      if (proto.__wbGateHooked) continue;
      proto.__wbGateHooked = true;
      const w = window;
      if (w.__wbDrawStats) continue;
      w.__wbDrawStats = { byProg: new WeakMap(), current: null };
      const origUse = proto.useProgram;
      proto.useProgram = function (p) { w.__wbDrawStats.current = p; return origUse.call(this, p); };
      const rec = function (count) {
        try {
          const st = w.__wbDrawStats; if (!st.current || !count) return;
          let rec = st.byProg.get(st.current);
          if (!rec) { rec = { maxCount: 0, draws: 0 }; st.byProg.set(st.current, rec); }
          rec.draws++; if (count > rec.maxCount) rec.maxCount = count;
        } catch (e) { }
      };
      const oe = proto.drawElements;
      proto.drawElements = function (mode, count, type, offset) { rec(count); return oe.call(this, mode, count, type, offset); };
      const oa = proto.drawArrays;
      proto.drawArrays = function (mode, first, count) { rec(count); return oa.call(this, mode, first, count); };
    }
  } catch (e) { }
});

await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForTimeout(3500);

let clicked = false;
for (let i = 0; i < 25 && !clicked; i++) {
  const loc = page.getByText(NAME, { exact: false }).first();
  if (await loc.count() > 0) {
    await loc.scrollIntoViewIfNeeded().catch(() => { });
    await page.waitForTimeout(500);
    await loc.click({ force: true }).catch(() => { });
    clicked = true; break;
  }
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)).catch(() => { });
  await page.waitForTimeout(700);
}
if (!clicked) { console.log('❌ 没找到卡片：' + NAME); await b.close(); process.exit(2); }

async function killPoster() {
  for (let i = 0; i < 40; i++) {
    const ok = await page.evaluate(() => {
      const el = document.querySelector('.sg-modal-poster');
      if (el) { el.style.transition = 'none'; el.style.opacity = '0'; el.style.pointerEvents = 'none'; return true; }
      return false;
    }).catch(() => false);
    if (ok) return true;
    await page.waitForTimeout(150);
  }
  return false;
}
await killPoster();

// 等 L2 后段（接近满显形、画面稳定）
console.log('  等到 L2 后段 …');
for (let s = 0; s < 70 * 5; s++) {
  const ok = await page.evaluate(() => {
    const cands = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='));
    let fr = null, area = -1;
    for (const f of cands) { const rc = f.getBoundingClientRect(); const a = rc.width * rc.height; if (a > area) { area = a; fr = f; } }
    const w = fr && fr.contentWindow;
    try {
      const skel = w && w.__wbSkeleton && w.__wbSkeleton.state ? w.__wbSkeleton.state() : null;
      return !!(skel && skel.phase === 'L2' && skel.count > 0 && w.__wbPhase && w.__wbPhase.revealK > 0.9);
    } catch (e) { return false; }
  }).catch(() => false);
  if (ok) break;
  await page.waitForTimeout(200);
}

const measure = async (label) => {
  await page.waitForTimeout(600);   // 等两帧渲染 + 相机稳定
  const f = `${DIR}/${TAG}-gate-${label}.png`;
  await page.screenshot({ path: f });
  const png = PNG.sync.read(await readFile(f));
  const rect = await page.evaluate(() => {
    const cands = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='));
    let fr = null, area = -1;
    for (const f of cands) { const rc = f.getBoundingClientRect(); const a = rc.width * rc.height; if (a > area) { area = a; fr = f; } }
    if (!fr) return null;
    const rc = fr.getBoundingClientRect();
    let canvasRect = null;
    try {
      const cs = fr.contentDocument.querySelectorAll('canvas');
      let big = null, ba = -1;
      for (const c of cs) { const r = c.getBoundingClientRect(); const a = r.width * r.height; if (a > ba) { ba = a; big = c; } }
      if (big) { const r = big.getBoundingClientRect(); canvasRect = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; }
    } catch { }
    return (rc && canvasRect) ? { x: Math.round(rc.x + canvasRect.x), y: Math.round(rc.y + canvasRect.y), w: canvasRect.w, h: canvasRect.h } : null;
  });
  let lit = 0, sum = 0, n = 0;
  if (rect) {
    const x0 = Math.max(0, rect.x), y0 = Math.max(0, rect.y), x1 = Math.min(png.width, rect.x + rect.w), y1 = Math.min(png.height, rect.y + rect.h);
    for (let yy = y0; yy < y1; yy += 2) for (let xx = x0; xx < x1; xx += 2) {
      const i = (png.width * yy + xx) << 2;
      const l = 0.299 * png.data[i] + 0.587 * png.data[i + 1] + 0.114 * png.data[i + 2];
      n++; sum += l; if (l > 12) lit++;
    }
  }
  return { label, litRatio: n ? +(lit / n).toFixed(4) : null, meanLuma: n ? +(sum / n).toFixed(1) : null, file: f };
};

// ── 行为学对照：setProgress(0) vs setProgress(1) ──
const setP = (v) => page.evaluate((v) => {
  const cands = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='));
  let fr = null, area = -1;
  for (const f of cands) { const rc = f.getBoundingClientRect(); const a = rc.width * rc.height; if (a > area) { area = a; fr = f; } }
  const w = fr && fr.contentWindow;
  try { return !!(w && w.__wbReveal && w.__wbReveal.setProgress && w.__wbReveal.setProgress(v)); } catch (e) { return false; }
}, v);

await setP(1.0);
const mHigh = await measure('p100');
await setP(0.0);
const mLow = await measure('p0');
await setP(1.0);
const mBack = await measure('p100b');

console.log('\n==== Q1 闸门行为学对照 ====');
console.log('  setProgress(1):', JSON.stringify(mHigh));
console.log('  setProgress(0):', JSON.stringify(mLow));
console.log('  setProgress(1)复测:', JSON.stringify(mBack));
const ratio = (mHigh.litRatio && mLow.litRatio) ? (mLow.litRatio / Math.max(mHigh.litRatio, 1e-6)) : null;
console.log(`  低/高 lit 比 = ${ratio}  ⇒  ${ratio !== null && ratio < 0.15 ? '✅ 闸门控制可见像素（可见路径已接管）' : '❌ 闸门对可见画面无效果（可见路径未接管——unpatched program 在渲染）'}`);

// ── Q2/Q3：program 清单 ──
const progs = await page.evaluate(() => {
  const cands = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='));
  let fr = null, area = -1;
  for (const f of cands) { const rc = f.getBoundingClientRect(); const a = rc.width * rc.height; if (a > area) { area = a; fr = f; } }
  const w = fr && fr.contentWindow; if (!w) return { err: 'no win' };
  let gl = null;
  try {
    const cs = fr.contentDocument.querySelectorAll('canvas');
    for (const c of cs) { try { const g = c.getContext('webgl2'); if (g) { gl = g; break; } } catch (e) { } }
  } catch (e) { }
  if (!gl) return { err: 'no gl' };
  const st = w.__wbDrawStats; if (!st) return { err: 'no stats' };
  const WANT = ['uWbDust', 'uWbSkelScale', 'uRevealP', 'uWbTone', 'uWbSkelK', 'uWbColorMix'];
  const list = [];
  const seen = [];
  // WeakMap 不可枚举 ⇒ 用 __wbProgs（_diag_uni 里建的 Set）兜底；没有则只有 recent
  const all = w.__wbProgs ? Array.from(w.__wbProgs) : [];
  for (const p of all) {
    const rec = st.byProg.get(p);
    let names = [];
    try {
      const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(p, i); if (info) names.push(info.name.replace('[0]', '')); }
    } catch (e) { continue; }
    const wb = WANT.filter(x => names.indexOf(x) >= 0);
    list.push({ wbCount: wb.length, wb: wb.join(','), maxDraw: rec ? rec.maxCount : 0, draws: rec ? rec.draws : 0, activeUniforms: names.length });
    seen.push(p);
  }
  list.sort((a, b2) => b2.maxDraw - a.maxDraw);
  return { total: list.length, top: list.slice(0, 12) };
});

console.log('\n==== Q2/Q3 program 清单（按最大 drawCount 降序）====');
if (progs.err) console.log('  ' + JSON.stringify(progs));
else {
  console.log('  共 ' + progs.total + ' 个 program；TOP12：');
  for (const p of progs.top) console.log(`   maxDraw=${String(p.maxDraw).padStart(9)} draws=${String(p.draws).padStart(4)} active=${p.activeUniforms}  wb:[${p.wb}]`);
  const top = progs.top[0];
  if (top) console.log(`\n  ⇒ 最大绘制的 program ${top.wbCount > 0 ? '含 wb uniforms（已接管）' : '❌ 不含任何 wb uniform（未接管——尘埃/闸门/色调对它全部无效）'}`);
}
await b.close();
