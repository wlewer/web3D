#!/usr/bin/env node
/**
 * 拾取真值探针：对无碰撞体/LOD 模型，量化「splat 表面点」与「doPick 最终落点」的偏差。
 * 用法：node scripts/probe-pick-truth.mjs [--match=文莱]
 */
import { chromium } from 'playwright';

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
  if (/拾取|pick|slow|AABB|降级/i.test(s)) console.log(`[+${((Date.now() - t0) / 1000).toFixed(1)}s] ${s.slice(0, 200)}`);
});
await p.goto(`${BASE}/showcase?_wbv=20261119f`, { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3500);
const cards = await p.locator('.showcase-card').all();
const titles = [];
for (const c of cards) titles.push((await c.innerText()).replace(/\s+/g, ' '));
const idx = titles.findIndex((t) => t.includes(MATCH));
if (idx < 0) { console.log('❌ 未找到', MATCH); await b.close(); process.exit(1); }
console.log('打开', titles[idx]);
await cards[idx].click();
await p.waitForTimeout(30000);   // 让 LOD 真出画面

const f = p.frames().find((fr) => fr !== p.mainFrame());
const res = await f.evaluate(async () => {
  const out = {};
  const v = { picker: window.__wbPicker?.(), collision: window.__wbCollision?.(), sb: window.__wbSceneBoundLocal?.() || window.__wbSceneBound };
  out.collisionType = v.collision ? (v.collision.constructor && v.collision.constructor.name) : null;
  out.hasQueryRay = !!(v.collision && typeof v.collision.queryRay === 'function');
  try {
    const lo = v.sb?.getMin?.(), hi = v.sb?.getMax?.();
    out.bound = lo && hi ? { lo: [lo.x, lo.y, lo.z].map((n) => +n.toFixed(2)), hi: [hi.x, hi.y, hi.z].map((n) => +n.toFixed(2)) } : null;
  } catch (e) { out.bound = String(e); }
  out.cam = window.__wbCam?.();
  out.slow = !!window.__wbPickSlow;
  const cw = window.innerWidth, ch = window.innerHeight;
  const pts = [
    ['center', 0.5, 0.55],
    ['lower', 0.5, 0.72],
    ['upper', 0.5, 0.4],
    ['left', 0.32, 0.55],
    ['right', 0.7, 0.55],
  ];
  const t = (v2) => performance.now();
  out.picks = [];
  for (const [name, nx, ny] of pts) {
    const px = Math.round(cw * nx), py = Math.round(ch * ny);
    const s0 = t();
    let surf = null, err = null;
    try { surf = await v.picker.pickSurface(px / cw, py / ch); } catch (e) { err = String(e); }
    const sMs = t() - s0;
    const d0 = t();
    let dp = null;
    try { dp = await window.__wbPickAt(px, py, true); } catch (e) { err = (err || '') + ' doPick:' + String(e); }
    const dMs = t() - d0;
    const off = (a, c) => (a && c ? Math.hypot(a.x - c.x, a.y - c.y, a.z - c.z).toFixed(3) : null);
    out.picks.push({
      name, surf: surf ? [surf.position.x, surf.position.y, surf.position.z].map((n) => +n.toFixed(2)) : null,
      surfN: surf?.normal ? [surf.normal.x, surf.normal.y, surf.normal.z].map((n) => +n.toFixed(2)) : null,
      surfMs: Math.round(sMs),
      dp: dp?.position ? [dp.position.x, dp.position.y, dp.position.z].map((n) => +n.toFixed(2)) : null,
      dpMs: Math.round(dMs),
      delta: surf && dp?.position ? off(surf.position, dp.position) : null,
      err,
    });
  }
  return out;
});
console.log(JSON.stringify(res, null, 2));
await p.screenshot({ path: 'scripts/_pick-truth-last.png' });
await b.close();
