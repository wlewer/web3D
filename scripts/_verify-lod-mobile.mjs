/**
 * _verify-lod-mobile.mjs —— 手机端**最新 LOD（lod-meta.json · octree 流式）渲染**取证
 *
 * ══ 背景：为什么 LOD 要单独取证 ══════════════════════════════════════
 *   引擎有两条互不相通的渲染路线：
 *     ① quad 路线  WebGL2  → GSplatQuadRenderer   → GLSL  （m13~m15/m22/m23/m14 全在这里）
 *     ② hybrid 路线 WebGPU → GSplatHybridRenderer → WGSL  （LOD/octree 专用；m16 预取、m27 特效）
 *   LOD（lod-meta.json）经 GSplatHandler._getParser() 走 GSplatOctreeParser ⇒ 只能走 ②。
 *   App 壳 viewer.html 为了规避 WGSL 零接管，默认强制 WebGL2（只有显式 ?webgpu 才走 ②）——
 *   于是出现**结构性冲突**：LOD 模型被送进一条它根本渲染不出来的路径。
 *   本脚本用真实 LOD 资产在无 WebGPU 的 iPhone 环境实跑，把这个冲突的**真实后果**固定下来。
 *
 * ══ 判据纪律 ══════════════════════════════════════════════════════════
 *   · 不猜：以 console/pageerror + 运行时锚点（__wbDiag/__wbOctree/__wbOctreeFx）为准；
 *   · 只看**行为**：What does the user see（白屏/黑屏/明确错误提示），不看注释里的名词；
 *   · 每条主判据都要能在改坏源码后变红（本脚本内置阴性对照）。
 *
 * 用法：node scripts/_verify-lod-mobile.mjs
 */
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';

const PROJECT = 'D:/HBuilderProjects/web3D';
const WWW = join(PROJECT, 'mobile-apps', 'capacitor-app', 'www');
const LOD_DIR = join(PROJECT, '.workbuddy', 'tmp', 'lodtest');   // 完整的小型 LOD 资产（4739 点 / 3 层）
const PORT = 5063;
const feRequire = createRequire(join(PROJECT, 'src/web-frontend/package.json'));
const { chromium, devices } = feRequire('playwright');

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp',
  '.bin': 'application/octet-stream', '.ply': 'application/octet-stream' };

/** 路由：/lod/* → LOD 资产；/app/* → 后端静态目录（H5 链）；其余 → App 壳 www */
const server = http.createServer(async (req, res) => {
  const raw = decodeURIComponent((req.url || '/').split('?')[0]);
  const segs = raw.replace(/^\//, '').split('/');
  let file;
  if (segs[0] === 'lod') file = join(LOD_DIR, segs.slice(1).join('/'));
  else if (segs[0] === 'app') file = join(PROJECT, 'backend', 'static', segs.slice(1).join('/'));
  else file = join(WWW, raw === '/' ? 'index.html' : raw);
  try {
    const i = await stat(file);
    if (i.isDirectory()) { res.writeHead(404); res.end(); return; }
    const b = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': b.length, 'Access-Control-Allow-Origin': '*' });
    res.end(b);
  } catch { res.writeHead(404); res.end(); }
});

let pass = 0, fail = 0; const failures = [];
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; failures.push(name + (extra ? ` — ${extra}` : '')); console.log(`  ❌ ${name}${extra ? ' — ' + extra : ''}`); }
}

async function main() {
  await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
  const base = `http://127.0.0.1:${PORT}`;
  const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-angle=swiftshader'] });
  const iphone = devices['iPhone 13'] || { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };
  const ctx = await browser.newContext({ ...iphone });
  const page = await ctx.newPage();
  const logs = [], errors = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`${m.type()}: ${m.text().slice(0, 200)}`); });
  page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 200)));

  console.log('\n=== 0. 环境能力 ===');
  const gpu = await page.evaluate(() => ({ has: !!navigator.gpu }));
  console.log(`  navigator.gpu = ${gpu.has}（无 WebGPU ⇒ 这正是最坏情况，用来验证降级是否正确）`);

  // ── A：无 WebGPU 的真·旧设备：LOD 必须在页面上说清楚"为什么会残缺" ──
  console.log('\n=== A. 无 WebGPU 环境 + LOD（残缺路径必须被说出来）===');
  await page.goto(`${base}/viewer.html?content=${encodeURIComponent(`${base}/lod/lod-meta.json`)}&wb=1`,
    { waitUntil: 'load', timeout: 90000 });
  await page.waitForTimeout(7000);

  const stA = await page.evaluate(() => ({
    route: window.__wbLodRoute || null,
    diag: window.__wbDiag || null,
    phase: window.__wbPhase || null,
    octree: window.__wbOctree || null,
    octreeFx: window.__wbOctreeFx || null,
    notice: (document.getElementById('wbLodNotice') || {}).getAttribute?.('data-wb-lod-notice') || '',
    noticeText: (document.getElementById('wbLodNotice') || {}).textContent || '',
  }));
  console.log('  __wbLodRoute =', JSON.stringify(stA.route));
  console.log('  __wbOctree   =', JSON.stringify(stA.octree));
  console.log('  __wbOctreeFx =', JSON.stringify(stA.octreeFx));
  console.log('  notice       =', stA.notice, '|', stA.noticeText.slice(0, 90));

  ok('★ LOD 内容被识别出来', stA.route && stA.route.isLod === true, JSON.stringify(stA.route));
  // ★ "navigator.gpu 存在但 adapter 创建不了"是实测存在的情况（本环境即如此）：
  //   引擎会 fallback 到 WebGL2 ⇒ 两种情形都算"没跑成 WebGPU"，都必须把话说清楚。
  ok('★ 未能真正跑成 WebGPU ⇒ 弹出明确告知（不静默残缺）',
    (stA.diag && stA.diag.isWebGPU === false) && stA.notice !== '', JSON.stringify({ note: stA.notice, isWebGPU: stA.diag && stA.diag.isWebGPU }));
  ok('告知文案指向可执行的出路（换浏览器 / 换单文件格式）',
    /WebGPU/.test(stA.noticeText) && /(ply|spz|sog)/i.test(stA.noticeText), stA.noticeText.slice(0, 120));
  ok('引擎仍按 octree 解析（m16 有实例，证明走的是 LOD 路线而非被当作普通模型）',
    stA.octree && stA.octree.installed === true, JSON.stringify(stA.octree));

  const lodMsgs = logs.filter((l) => /octree|lod|webgpu|hybrid/i.test(l));
  if (lodMsgs.length) lodMsgs.slice(0, 5).forEach((l) => console.log('    ·', l));

  // ── A2：有 WebGPU 的设备（注入 navigator.gpu 桩）⇒ LOD 必须自动切到 WebGPU ──
  console.log('\n=== A2. 支持 WebGPU 的设备 + LOD（应自动切 webgpu）===');
  const page2 = await ctx.newPage();
  await page2.addInitScript(() => {
    // 只伪造"存在"这一点桩：本轮只验证 App 壳的**路由决策**，不验证真 GPU 驱动
    Object.defineProperty(navigator, 'gpu', { value: { requestAdapter: () => Promise.resolve({}) }, configurable: true });
  });
  await page2.goto(`${base}/viewer.html?content=${encodeURIComponent(`${base}/lod/lod-meta.json`)}&wb=1`,
    { waitUntil: 'load', timeout: 90000 });
  await page2.waitForTimeout(4000);
  const stA2 = await page2.evaluate(() => window.__wbLodRoute || null);
  console.log('  __wbLodRoute =', JSON.stringify(stA2));
  ok('★ 设备支持 WebGPU ⇒ LOD 自动走 webgpu 路线', stA2 && stA2.renderer === 'webgpu', JSON.stringify(stA2));

  // ── A3：回归保护（最重要）⇒ 非 LOD 模型必须维持 WebGL2，四层不受任何影响 ──
  console.log('\n=== A3. 非 LOD 模型不得受影响（回归保护）===');
  const stA3 = await page2.evaluate(async () => {
    location.search = '?content=./models/burger.ply&wb=1';   // 容器内触发同页导航不可靠，改用独立页
    return null;
  }).catch(() => null);
  const page3 = await ctx.newPage();
  await page3.addInitScript(() => {
    Object.defineProperty(navigator, 'gpu', { value: { requestAdapter: () => Promise.resolve({}) }, configurable: true });
  });
  await page3.goto(`${base}/viewer.html?content=./models/burger.ply&wb=1`, { waitUntil: 'load', timeout: 90000 });
  await page3.waitForTimeout(3500);
  const st3 = await page3.evaluate(() => ({
    route: window.__wbLodRoute || null,
    notice: !!document.getElementById('wbLodNotice'),
  }));
  console.log('  __wbLodRoute =', JSON.stringify(st3.route));
  ok('★ 即使设备支持 WebGPU，普通模型仍走 WebGL2（不被误切成 WGSL 零接管）',
    st3.route && st3.route.renderer === 'webgl' && st3.route.isLod === false, JSON.stringify(st3.route));
  ok('★ 普通模型不出现任何 LOD 提示', st3.notice === false, String(st3.notice));
  await page3.close(); await page2.close();

  // ── B：显式 WebGPU 路径（有 God price GPU 的设备的真实行为；本环境无 WebGPU ⇒ 看是否在骨架上被正确处理）──
  console.log('\n=== B. 显式 ?webgpu 路径 ===');
  errors.length = 0; logs.length = 0;
  await page.goto(`${base}/viewer.html?content=${encodeURIComponent(`${base}/lod/lod-meta.json`)}&webgpu&wb=1`,
    { waitUntil: 'load', timeout: 90000 });
  await page.waitForTimeout(6000);
  const stB = await page.evaluate(() => ({
    route: window.__wbLodRoute || null,
    octreeFx: !!window.__wbOctreeFx,
  }));
  console.log('  route =', JSON.stringify(stB.route));
  ok('★ LOD 用的 m27 octree 特效模块已随 bundle 装载（挂载即可见）', stB.octreeFx, String(stB.octreeFx));
  ok('★ 显式 ?webgpu 时路由仍为 webgpu（显式优先不被覆盖）',
    stB.route && stB.route.renderer === 'webgpu', JSON.stringify(stB.route));

  // ── C：H5 链（源端 index.html）必须与 App 壳同款决策 ──
  console.log('\n=== C. H5 链（源端 index.html）同款路由 ===');
  const page4 = await ctx.newPage();
  await page4.addInitScript(() => {
    Object.defineProperty(navigator, 'gpu', { value: { requestAdapter: () => Promise.resolve({}) }, configurable: true });
  });
  await page4.goto(`${base}/app/supersplat-viewer26/index.html?content=${encodeURIComponent(`${base}/lod/lod-meta.json`)}&wb=1`,
    { waitUntil: 'load', timeout: 90000 });
  await page4.waitForTimeout(3500);
  const st4 = await page4.evaluate(() => window.__wbLodRoute || null);
  console.log('  __wbLodRoute =', JSON.stringify(st4));
  ok('★ H5 链同样把 LOD 自动切到 webgpu（两条链一致）', st4 && st4.renderer === 'webgpu', JSON.stringify(st4));
  await page4.close();

  console.log('\n=== D. 运行时错误 ===');
  ok('无未捕获 JS 异常', errors.length === 0, errors.slice(0, 2).join(' | '));

  // ── E：阴性对照 —— 删掉 LOD 自动路由，断言必须变红（证明判据不是永远绿）──
  console.log('\n=== E. 阴性对照 ===');
  const VIEWER = join(WWW, 'viewer.html');
  const orig = readFileSync(VIEWER, 'utf-8');
  const patched = orig.replace(
    ": (IS_LOD && GPU_PRESENT && !url.searchParams.has('webgl') ? 'webgpu' : 'webgl');",
    ": (false ? 'webgpu' : 'webgl');");
  if (patched === orig) {
    ok('阴性对照补丁命中', false, '补丁字符串未命中，判据可能已失效');
  } else {
    writeFileSync(VIEWER, patched, 'utf-8');
    const p5 = await ctx.newPage();
    await p5.addInitScript(() => {
      Object.defineProperty(navigator, 'gpu', { value: { requestAdapter: () => Promise.resolve({}) }, configurable: true });
    });
    await p5.goto(`${base}/viewer.html?content=${encodeURIComponent(`${base}/lod/lod-meta.json`)}&wb=1`,
      { waitUntil: 'load', timeout: 90000 });
    await p5.waitForTimeout(3000);
    const bad = await p5.evaluate(() => window.__wbLodRoute || null);
    writeFileSync(VIEWER, orig, 'utf-8');   // 立即还原
    await p5.close();
    ok('★ 阴性对照：移除 LOD 路由后不再切 webgpu（主断言对此敏感）',
      bad && bad.renderer === 'webgl', JSON.stringify(bad));
    ok('源码已还原', readFileSync(VIEWER, 'utf-8') === orig);
  }

  await browser.close();
  server.close();
  console.log(`\n${'='.repeat(56)}\n结果：通过 ${pass} / 失败 ${fail}`);
  if (fail) { console.log('失败项：'); failures.forEach((f) => console.log('  - ' + f)); }
  console.log('（取证结束）');
}
main().catch((e) => { console.error('脚本异常:', e); server.close(); process.exit(1); });
