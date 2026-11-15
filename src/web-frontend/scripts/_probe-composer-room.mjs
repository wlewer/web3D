// 诊断：scene-composer 底模（空间底模）在场景图中的变换状态 + 运行时报错 + 加载耗时。
// 目的：定位「倒立纠正无效 / 旋转无效 / 底模没法操作 / 卡」的运行时证据。
import { chromium } from 'playwright';
import fs from 'node:fs';

const SCENE_ID = process.env.SCENE_ID || '7d043381-c890-443f-90a2-9f5d83b8f4de';
const PAGE_URL = `http://localhost:5173/admin/scene-composer?scene=${SCENE_ID}`;

// 用后端登录拿 token
const login = await fetch('http://localhost:8000/api/v1/auth/login', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'Admin123456' }),
}).then((r) => r.json());
const TOKEN = login?.data?.access_token;
if (!TOKEN) throw new Error('登录失败');

const browser = await chromium.launch({
  args: ['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'],
});
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
await ctx.addInitScript((tk) => {
  localStorage.setItem('access_token', tk);
  // three.js 在 Scene/WebGLRenderer 构造时向 __THREE_DEVTOOLS__ 派发 observe
  window.__cap = [];
  const ed = new EventTarget();
  ed.addEventListener('observe', (e) => {
    try { window.__cap.push(e.detail); } catch { /* ignore */ }
  });
  window.__THREE_DEVTOOLS__ = ed;
}, TOKEN);

const page = await ctx.newPage();
const errors = [];
const logs = [];
page.on('console', (m) => {
  const t = m.text();
  if (m.type() === 'error') errors.push(t);
  if (/TC|TransformControls|SceneCanvas|Base3DViewer|加载|骨架|接管/.test(t)) logs.push(`[${m.type()}] ${t.slice(0, 200)}`);
});
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));

console.log('[probe] goto', PAGE_URL);
await page.goto(PAGE_URL, { waitUntil: 'domcontentloaded', timeout: 120000 });

const dump = () => page.evaluate(() => {
  const scene = (window.__cap || []).find((o) => o && o.isScene);
  if (!scene) return { ok: false, reason: 'no scene captured' };
  const out = [];
  scene.traverse((o) => {
    const ty = o.type + (o.isSplatMesh ? '(SplatMesh)' : '');
    if (o === scene) return;
    const p = o.position, r = o.rotation, s = o.scale;
    const fm = (v) => `${v.x.toFixed(3)},${v.y.toFixed(3)},${v.z.toFixed(3)}`;
    out.push({
      depth: (() => { let d = 0, c = o; while (c.parent) { d += 1; c = c.parent; } return d; })(),
      type: ty, name: o.name || '',
      pos: fm(p), rot: fm(r), scl: fm(s),
      visible: o.visible,
      parent: o.parent?.type ?? '',
    });
  });
  return { ok: true, top: scene.children.map((c) => c.type + (c.name ? `:${c.name}` : '')), objs: out.slice(0, 60) };
});

const t0 = Date.now();
let snap = null;
for (let i = 0; i < 90; i += 1) {
  await new Promise((r) => setTimeout(r, 5000));
  try {
    const d = await dump();
    // 等到真正的 SplatMesh 上屏（骨架 Points 不算），才能判断最终姿态
    const hasSplat = d.ok && d.objs.some((o) => o.type.includes('SplatMesh'));
    if (hasSplat) { snap = d; break; }
    if (d.ok && d.objs.length > 0) snap = d;   // 兜底：至少留下骨架快照
  } catch (e) { /* ignore */ }
  console.log(`[probe] ...等待真高斯接管 (${Math.round((Date.now() - t0) / 1000)}s)`);
}
console.log(`[probe] 加载耗时 ≈ ${Math.round((Date.now() - t0) / 1000)}s`);

console.log('=== 场景图 ===');
if (snap) {
  console.log('顶层:', JSON.stringify(snap.top));
  snap.objs.filter((o) => o.depth <= 3).forEach((o) => {
    console.log(`  d${o.depth} ${o.type}${o.name ? ` "${o.name}"` : ''} parent=${o.parent} pos=[${o.pos}] rot=[${o.rot}] scale=[${o.scl}]`);
  });
} else {
  console.log('未捕获到场景（可能 WebGL 未初始化）');
}

// FPS 粗测（rAF 计数）
const fps = await page.evaluate(() => new Promise((res) => {
  let n = 0; const t = performance.now();
  const tick = () => { n += 1; if (performance.now() - t < 3000) requestAnimationFrame(tick); else res(n / 3); };
  requestAnimationFrame(tick);
}));
console.log('=== rAF fps ≈', fps.toFixed(1), '===');

console.log('=== console.error 数量:', errors.length, '===');
errors.slice(0, 20).forEach((e, i) => console.log(`  [E${i}] ${e.slice(0, 220)}`));
console.log('=== 关键日志（节选 25）===');
logs.slice(-25).forEach((l) => console.log('  ' + l));

fs.mkdirSync('D:/HBuilderProjects/web3D/src/web-frontend/scripts/_quality-shots', { recursive: true });
await page.screenshot({ path: 'D:/HBuilderProjects/web3D/src/web-frontend/scripts/_quality-shots/composer-room.png' });
fs.writeFileSync(
  'D:/HBuilderProjects/web3D/src/web-frontend/scripts/_quality-shots/composer-room.json',
  JSON.stringify({ snap, errors: errors.slice(0, 40), logs: logs.slice(-80), fps }, null, 2),
);
await browser.close();
console.log('[probe] done');
