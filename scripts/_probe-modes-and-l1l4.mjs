#!/usr/bin/env node
/**
 * 综合验收：环绕/飞行/行走 + L1-L4 四层渲染
 * 用法：node scripts/_probe-modes-and-l1l4.mjs [--match=文莱]
 */
import { chromium } from 'playwright';

const arg = (n, d) => {
  const a = process.argv.find((x) => x.startsWith(`--${n}=`));
  return a ? a.slice(n.length + 3) : d;
};
const MATCH = arg('match', '文莱');

const b = await chromium.launch({
  headless: false,
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});
const p = await (await b.newContext({ viewport: { width: 1500, height: 950 } })).newPage();
const logs = [];
p.on('console', (m) => {
  const s = m.text();
  if (/wb:stage|四层|phase|coarseReady|海报交接/.test(s)) logs.push(s.slice(0, 160));
});
await p.goto('http://localhost:5173/showcase?_wbv=20261119h', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3500);
const cards = await p.locator('.showcase-card').all();
const titles = [];
for (const c of cards) titles.push((await c.innerText()).replace(/\s+/g, ' '));
const idx = titles.findIndex((t) => t.includes(MATCH));
if (idx < 0) { console.log('❌ 未找到', MATCH); await b.close(); process.exit(1); }
await cards[idx].click();
await p.waitForTimeout(26000);

const f = p.frames().find((fr) => fr !== p.mainFrame());
const box = await p.locator('iframe').last().boundingBox();
const cx = box.x + box.width / 2, cy = box.y + box.height * 0.55;

// ── 四层状态 ──
const layers = await f.evaluate(() => {
  const o = window.__wbOctreeFx?.state?.() ?? null;
  const s = window.__wbSkeleton?.state?.() ?? null;
  return {
    octree: o ? { active: window.__wbOctreeFx.active, progress: o.progress, phase: o.phase, coarseReady: o.coarseReady, count: o.count, live: o.liveSplats } : null,
    quad: s ? { installed: s.installed, phase: s.phase, count: s.count, contentFrame: s.contentFrame, skelScale: s.skelScale, colorMix: s.colorMix } : null,
    wbPhase: window.__wbPhase ?? null,
  };
});
console.log('L1-L4 状态:', JSON.stringify(layers));

// ── 三模式 ──
await f.evaluate(() => {
  const g = window.__wbGlobal();
  window.__probeLog = [];
  if (!g.__hooked) {
    g.__hooked = true;
    const o = g.events.fire.bind(g.events);
    g.events.fire = (n, ...a) => { if (/^(navigateTo|pick|orbitTarget:set|cameraMode:changed|navigateComplete)$/.test(n)) window.__probeLog.push(n); return o(n, ...a); };
  }
});
const snap = () => f.evaluate(() => {
  const c = window.__wbCam?.() || {};
  const st = window.__wbGlobal().state;
  return { mode: st.cameraMode, walkAllowed: st.walkAllowed, hasCollision: st.hasCollision, p: c.p?.map((n) => +n.toFixed(2)), d: c.d && +c.d.toFixed(2), cursor: document.querySelector('canvas')?.style.cursor };
});
const press = async (mode) => { await f.evaluate((m) => { window.__wbGlobal().state.cameraMode = m; }, mode); };

for (const [label, key] of [['orbit', 'orbit'], ['fly', 'fly'], ['walk', 'walk']]) {
  await press(key);
  await p.waitForTimeout(900);
  const before = await snap();
  await p.mouse.click(cx, cy);
  await p.waitForTimeout(1600);
  const after = await snap();
  const ev = await f.evaluate(() => window.__probeLog.splice(0));
  console.log(`[${label}]`, JSON.stringify({ before, after, events: ev }));
  // 滚轮：记录 distance 变化
  const d0 = after.d;
  await p.mouse.move(cx, cy);
  await p.mouse.wheel(0, -120);
  await p.waitForTimeout(700);
  const d1 = (await snap()).d;
  console.log(`  滚轮 -120: distance ${d0} -> ${d1}`);
}

// ── 图案切换（验证 replay 仍工作：progress 应从 0 起跑再回满）──
const pat = await f.evaluate(() => {
  const api = window.__wbOctreeFx;
  if (!api || !api.active) return { skipped: 'octree-not-active' };
  api.apply('radial');
  return { applied: true };
});
console.log('图案切换:', JSON.stringify(pat));
if (pat.applied) {
  for (let i = 0; i < 5; i++) {
    await p.waitForTimeout(700);
    const st = await f.evaluate(() => {
      const o = window.__wbOctreeFx?.state?.();
      return o ? { p: +Number(o.progress).toFixed(2), phase: o.phase } : null;
    });
    console.log('  演出水位:', JSON.stringify(st));
  }
}
console.log('日志尾:', logs.slice(-5));
await b.close();
