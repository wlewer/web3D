#!/usr/bin/env node
/**
 * 档案 wipeMs 闭环：后台把擦拭时长改成 12s → 画面 2s 时只揭示一小部分；还原后恢复（2s≈95%）
 * 用法：node scripts/verify-v26-wipe-ms.mjs
 */
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';
import sharp from 'sharp';

const PY = 'D:/HBuilderProjects/web3D/.venv312/Scripts/python.exe';
const HELPER = 'scripts/_profile-admin.py';
const NAME = '大橘猫';
const admin = (...a) => JSON.parse(execFileSync(PY, [HELPER, ...a], { cwd: process.cwd(), encoding: 'utf-8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } }).trim());

let fail = 0;
const ok = (n, c, d = '') => { if (!c) fail++; console.log(`${c ? '✅' : '❌'} ${n}${d ? '  ' + d : ''}`); };
const stats = async (buf) => {
  const meta = await sharp(buf).metadata();
  const raw = await sharp(buf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let lit = 0, n = 0;
  for (let i = 0; i < raw.data.length; i += 3) { const l = 0.2126 * raw.data[i] + 0.7152 * raw.data[i + 1] + 0.0722 * raw.data[i + 2]; if (l > 24) lit++; n++; }
  return lit / Math.max(1, n);
};

const orig = admin('get');
const origPayload = orig.payload;

const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });

async function openAndSample() {
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await ctx.newPage();
  const logs = [];
  p.on('console', (m) => { const t = m.text(); if (/擦拭时长档案值/.test(t)) logs.push(t.slice(0, 120)); });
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
  let t0 = 0;
  for (let i = 0; i < 400; i++) {
    await p.waitForTimeout(80);
    const ph = await f.evaluate(() => (window.__wbPhase || {}).phase || '').catch(() => '');
    if (ph && ph !== 'off') { t0 = Date.now(); break; }
  }
  const clip = await p.locator('iframe').last().boundingBox();
  while (Date.now() - t0 < 2000) await p.waitForTimeout(40);
  const buf = await p.screenshot({ clip });
  const cover = await stats(buf);
  const wm = await f.evaluate(() => window.__wbWipeMs);
  await ctx.close();
  return { cover, wm, logs };
}

try {
  const base = await openAndSample();
  ok('默认自适应：2s 覆盖 ≥ 80%', base.cover >= 0.80, `${(base.cover * 100).toFixed(1)}%  wipeMs=${base.wm}`);

  const mod = JSON.parse(JSON.stringify(origPayload));
  mod.durations = { ...(mod.durations || {}), wipeMs: 12000 };
  admin('save', JSON.stringify(mod));
  const slow = await openAndSample();
  ok('档案 wipeMs=12000 已下发', slow.wm === 12000, String(slow.wm));
  ok('2s 时只揭开约一半（覆盖 < 60%）', slow.cover < 0.60, `${(slow.cover * 100).toFixed(1)}%`);
  ok('画面确有下降（慢档覆盖 < 默认档 −20pt）', slow.cover < base.cover - 0.20, `${(base.cover * 100).toFixed(0)}% → ${(slow.cover * 100).toFixed(0)}%`);
} finally {
  try { admin('save', JSON.stringify(origPayload)); } catch { /* ignore */ }
  await b.close();
}

console.log(fail ? `\n❌ ${fail} 项未通过（档案已还原）` : '\n✅ 擦拭时长档案闭环全过（档案已还原）');
process.exit(fail ? 1 : 0);
