#!/usr/bin/env node
/**
 * 诊断：LOD 海报揭幕黑屏 + 无碰撞体拾取落点
 * 用法：node scripts/probe-lod-poster-pick.mjs [--match=文莱] [--url=http://localhost:5173]
 */
import { chromium } from 'playwright';
import sharp from 'sharp';

const arg = (n, d) => {
  const a = process.argv.find((x) => x.startsWith(`--${n}=`));
  return a ? a.slice(n.length + 3) : d;
};
const BASE = arg('url', 'http://localhost:5173');
const MATCH = arg('match', '文莱');

const b = await chromium.launch({
  headless: false,
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});
const ctx = await b.newContext({ viewport: { width: 1500, height: 950 } });
const p = await ctx.newPage();
const t0 = Date.now();
p.on('console', (m) => {
  const s = m.text();
  if (/\[wb:poster\]|海报交接|coarseReady|粗层|liveSplats|fail|error|画布采样|画布读回|揭幕暂缓/i.test(s)) {
    console.log(`[+${((Date.now() - t0) / 1000).toFixed(1)}s] ${s.slice(0, 220)}`);
  }
});
p.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 200)));

await p.goto(`${BASE}/showcase?_wbv=20261119e`, { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3500);

const cards = await p.locator('.showcase-card').all();
const titles = [];
for (const c of cards) titles.push((await c.innerText()).replace(/\s+/g, ' ').slice(0, 90));
console.log('== 卡片 ==');
titles.forEach((t, i) => console.log(i, t));

let idx = titles.findIndex((t) => t.includes(MATCH));
if (idx < 0) { console.log('❌ 未找到匹配卡片', MATCH); await b.close(); process.exit(1); }
console.log('选择卡片', idx, titles[idx]);
await cards[idx].click();

// 等 iframe
await p.waitForTimeout(2500);
const iframeEl = p.locator('iframe').last();
const box = await iframeEl.boundingBox();
console.log('iframe box', box && { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.width), h: Math.round(box.height) });

// 采样：亮度 + 引擎状态
const samples = [];
for (let i = 0; i < 90; i++) {
  await p.waitForTimeout(500);
  let st = null;
  try {
    const f = p.frames().find((fr) => fr !== p.mainFrame());
    if (f) {
      st = await f.evaluate(() => ({
        ox: window.__wbOctreeFx?.state?.() ?? null,
        oxv: window.__wbOctreeFx?.verify?.() ?? null,
        gpu: (() => { try { const gd = window.__wbGlobal?.()?.app?.graphicsDevice; return gd ? (gd.gl ? 'webgl' : (gd.wgpu ? 'webgpu' : String(gd.constructor?.name))) : null; } catch (e) { return 'err'; } })(),
        sk: window.__wbSkeleton?.state?.() ?? null,
        ph: window.__wbPhase ? { revealK: window.__wbPhase.revealK, phase: window.__wbPhase.phase } : null,
        hasPoster: !!window.parent.document.querySelector('.sg-modal-poster'),
        posterOp: window.parent.document.querySelector('.sg-modal-poster')?.style.opacity ?? null,
      }));
    }
  } catch (_e) { /* iframe 未就绪 */ }
  let luma = null;
  try {
    const shot = await p.screenshot({ clip: { x: box.x + 40, y: box.y + 40, width: box.width - 80, height: box.height - 80 } });
    const st2 = await sharp(shot).greyscale().stats();
    luma = +st2.channels[0].mean.toFixed(1);
  } catch (_e) { /* 截图失败 */ }
  const row = {
    t: +((Date.now() - t0) / 1000).toFixed(1),
    luma,
    count: st?.ox?.count ?? st?.sk?.count ?? null,
    ready: st?.ox?.coarseReady ?? null,
    phase: st?.ph?.phase ?? st?.sk?.phase ?? null,
    rk: st?.ph?.revealK ?? null,
    live: st?.oxv?.liveSplats ?? null,
    lit: st?.oxv?.canvasLit ?? null,
    bud: st?.oxv?.revealBudget ?? null,
    gpu: st?.gpu ?? null,
    poster: st?.hasPoster ? (st.posterOp === null ? 'y' : `y(op=${st.posterOp})`) : 'n',
  };
  samples.push(row);
  console.log(JSON.stringify(row));
  if (i > 20 && row.poster === 'n' && luma !== null && luma > 25) break;
  if (row.poster === 'n' && i > 60) break;
}

console.log('== 汇总（海报撤除后 8 拍亮度）==');
const offIdx = samples.findIndex((s) => s.poster === 'n');
console.log('海报撤除拍=', offIdx, '时刻=', samples[offIdx]?.t);
if (offIdx >= 0) console.log(samples.slice(offIdx, offIdx + 8).map((s) => `t=${s.t} luma=${s.luma}`).join('\n'));

// —— 点击拾取测试 ——
console.log('== 点击拾取测试 ==');
const f = p.frames().find((fr) => fr !== p.mainFrame());
if (f && box) {
  const r = await f.evaluate(async () => {
    const cw = window.innerWidth, ch = window.innerHeight;
    const out = [];
    const cx = Math.round(cw * 0.5), cy = Math.round(ch * 0.55);
    // 直接调 pickSurface（真实表面）
    let ps = null;
    let keys = [];
    try {
      const g = window.__wbGlobal?.() || {};
      keys = Object.keys(g).slice(0, 40);
      const picker = g.picker || g.viewer?.picker;
      if (picker?.pickSurface) ps = await picker.pickSurface(cx / cw, cy / ch);
    } catch (e) { ps = { err: String(e) }; }
    // 统一拾取链
    let dp = null;
    try { dp = await window.__wbPickAt(cx, cy, true); } catch (e) { dp = { err: String(e) }; }
    // 碰撞体射线（量「碰撞优先」会不会把落点拉到地板/内部）
    let coll = null;
    try {
      const col = window.__wbCollision?.();
      const cam = window.__wbGlobal?.()?.camera;
      if (col && col.queryRay && cam) {
        const a = cam.camera.screenToWorld(cx, cy, 0.1);
        const b2 = cam.camera.screenToWorld(cx, cy, 2000);
        if (a && b2) {
          const dx = b2.x - a.x, dy = b2.y - a.y, dz = b2.z - a.z;
          const L = Math.hypot(dx, dy, dz) || 1;
          const h = col.queryRay(a.x, a.y, a.z, dx / L, dy / L, dz / L, 5000);
          coll = h ? [h.x, h.y, h.z].map((n) => +n.toFixed(2)) : 'miss';
        }
      } else coll = 'no-collision';
    } catch (e) { coll = 'err:' + String(e).slice(0, 60); }
    const toArr = (v) => (v && v.position ? [v.position.x, v.position.y, v.position.z].map((n) => +n.toFixed(2)) : null);
    out.push({ surface: toArr(ps), doPick: toArr(dp), collision: coll, slow: !!window.__wbPickSlow, keys });
    return out;
  });
  console.log('中心点击:', JSON.stringify(r));
}

await p.screenshot({ path: 'scripts/_lod-probe-last.png' });
await b.close();
