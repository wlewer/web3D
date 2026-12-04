// 复现/验证：切换动作后骨骼是否残留（对比"切换后"与"直接播放"的骨骼世界位置）
import { chromium } from 'playwright';

const URL = 'http://localhost:5173/admin/media/skeleton-motion';
const login = await fetch('http://localhost:8000/api/v1/auth/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'Admin123456' }),
}).then(r => r.json());

const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--use-angle=d3d11'] });

async function session(steps) {
  const c = await b.newContext({ viewport: { width: 1280, height: 800 } });
  await c.addInitScript(t => localStorage.setItem('access_token', t), login.data.access_token);
  const p = await c.newPage();
  await p.goto(URL, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await p.waitForFunction(() => window.__skeletonMotion && window.__skeletonMotion.animations.length >= 30, null, { timeout: 180000 });
  await p.waitForTimeout(2500);
  for (const [id, wait] of steps) {
    await p.evaluate((n) => window.__skeletonMotion.play(n), id);
    await p.waitForTimeout(wait);
  }
  const out = await p.evaluate(() => {
    const g = (n) => window.__skeletonMotion.getBoneWorld(n);
    return { head: g('mixamorig:Head'), lh: g('mixamorig:LeftHand'), rh: g('mixamorig:RightHand'), hips: g('mixamorig:Hips') };
  });
  await c.close();
  return out;
}

// A：先踢腿再切太极；B：直接播太极（同一时间点）
const A = await session([['kungfu.leg_roundhouse', 1500], ['taichi.form_set', 1500]]);
const B = await session([['taichi.form_set', 1500]]);
await b.close();

const dist = (u, v) => (u && v ? Math.hypot(...u.map((x, i) => x - v[i])) : null);
const deltas = { head: dist(A.head, B.head), leftHand: dist(A.lh, B.lh), rightHand: dist(A.rh, B.rh), hips: dist(A.hips, B.hips) };
const worst = Math.max(...Object.values(deltas).filter(v => v !== null));
console.log(JSON.stringify({ deltas: Object.fromEntries(Object.entries(deltas).map(([k, v]) => [k, v && Math.round(v * 1000) / 1000])), worst_m: Math.round(worst * 1000) / 1000 }, null, 1));
const pass = worst < 0.05;
console.log(pass ? 'SWITCH PASS' : 'SWITCH FAIL');
process.exit(pass ? 0 : 1);
