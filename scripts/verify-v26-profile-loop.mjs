#!/usr/bin/env node
/**
 * 特效档案闭环验收：后台改档（L2 关源画质 + 旧调色）→ 画面生效 → 还原 → 恢复源画质
 * 用法：node scripts/verify-v26-profile-loop.mjs
 */
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';

const PY = 'D:/HBuilderProjects/web3D/.venv312/Scripts/python.exe';
const HELPER = 'scripts/_profile-admin.py';
const NAME = '大橘猫';

const admin = (...args) => {
  const out = execFileSync(PY, [HELPER, ...args], {
    cwd: process.cwd(), encoding: 'utf-8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  }).trim();
  return JSON.parse(out);
};

let fail = 0;
const ok = (n, c, d = '') => { if (!c) fail++; console.log(`${c ? '✅' : '❌'} ${n}${d ? '  ' + d : ''}`); };

const orig = admin('get');
const origPayload = orig.payload;
if (!origPayload) { console.log('❌ 读不到 default 档案 payload'); process.exit(1); }

const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });

async function openAtL2() {
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await ctx.newPage();
  await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(4000);
  let card = null;
  for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText().catch(() => '')).includes(NAME)) { card = c; break; }
  for (let i = 0; i < 40 && !card; i++) {
    await p.mouse.wheel(0, 3000); await p.waitForTimeout(700);
    for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText().catch(() => '')).includes(NAME)) { card = c; break; }
  }
  await card.dispatchEvent('click');
  let f = null;
  for (let i = 0; i < 300 && !f; i++) { await p.waitForTimeout(250); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
  let phase = '';
  for (let i = 0; i < 400; i++) {
    await p.waitForTimeout(100);
    phase = await f.evaluate(() => (window.__wbPhase || {}).phase || '').catch(() => '');
    if (phase === 'L2') break;
  }
  await p.waitForTimeout(300);
  const st = await f.evaluate(() => {
    const c = document.getElementById('application-canvas');
    const eff = window.__wbEffects && window.__wbEffects.state ? window.__wbEffects.state() : null;
    return {
      phase: (window.__wbPhase || {}).phase,
      filter: c ? c.style.filter : '(no canvas)',
      srcOff: window.__wbSourceOffTiers || null,
      effApplied: !!(eff && eff.applied),
      effId: eff && eff.id,
      tiers: eff && eff.tiers,
    };
  });
  await ctx.close();
  return st;
}

try {
  // ① 默认（源画质）：L2 不应有滤镜
  const before = await openAtL2();
  ok('默认档案已应用', before.effApplied === true, String(before.effId));
  ok('默认 L2 无调色（源画质）', !before.filter, JSON.stringify(before.srcOff));

  // ② 后台改档：L2 关源画质 + 旧调色
  const mod = JSON.parse(JSON.stringify(origPayload));
  const l2 = (mod.tiers || []).find((t) => t.key === 'L2');
  if (!l2) throw new Error('档案缺 L2');
  l2.source = false;
  l2.grade = 'sepia(0.55) contrast(1.15) brightness(1.02)';
  const saved = admin('save', JSON.stringify(mod));
  ok('改档已保存（版本+1）', !!saved.version, 'v' + saved.version);

  const after = await openAtL2();
  ok('L2 源画质关闭标记送达（__wbSourceOffTiers.L2）', !!(after.srcOff && after.srcOff.L2));
  ok('L2 旧调色已上屏（canvas filter 命中 sepia）', /sepia/.test(after.filter || ''), after.filter);

  // ③ 还原
  admin('save', JSON.stringify(origPayload));
  const restored = await openAtL2();
  ok('还原后 L2 恢复源画质（无滤镜）', !restored.filter, JSON.stringify(restored.srcOff));
} finally {
  try { admin('save', JSON.stringify(origPayload)); } catch { /* ignore */ }
  await b.close();
}

console.log(fail ? `\n❌ ${fail} 项未通过（档案已还原）` : '\n✅ 特效档案闭环验收全过（档案已还原）');
process.exit(fail ? 1 : 0);
