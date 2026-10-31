/**
 * _diag_webgpu.mjs —— 本地 WebGPU 复现 8522 崩溃并抓「坏 uniform」真凶（只读取证）
 *
 * ★ 背景：真机(WebGPU) 连刷 `uniformTypeToNameWGSL[uniform.type][0]` 读 undefined
 *   （vendor-engine.js:8522，getUniformShaderDeclaration ← processUniforms:8443 mesh 格式）。
 *   无头探针/probe.mjs 全部 --disable-webgpu 走 GLSL ⇒ 永远验不到。
 *   _diag_dust.mjs 注释证实：无头带 --enable-unsafe-webgpu 时确实会落进 WGSL 路径。
 *
 * ★ 手段：page.route 拦截 vendor-engine.js **响应**（内存内、不动磁盘源码），
 *   在 8522 行包守卫：typeString 查不到时把 uniform 名/type 及整张 mesh 格式表
 *   暴露到 self.__WB_BAD，并临时以 'f32' 兜底让流程继续 ⇒ 一次运行捕获全部坏 uniform。
 *
 * 用法：node tests/_diag_webgpu.mjs ["模型名"] [等待秒数]
 */
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

const NAME = process.argv[2] || '叁月陶艺工作室';
const WAIT = Number(process.argv[3] || 14) * 1000;
const DIR = 'D:/HBuilderProjects/web3D/tests/out/webgpu';
mkdirSync(DIR, { recursive: true });

// ★ 必须用系统 Chrome/Edge（新无头才有真 GPU/WebGPU）；playwright 自带 headless-shell 无 WebGPU
let b;
for (const ch of ['chrome', 'msedge']) {
  try { b = await chromium.launch({ channel: ch, headless: true, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] }); break; }
  catch (e) { console.log('[diag] channel', ch, '不可用:', String(e).split('\n')[0]); }
}
if (!b) b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu'] });
const page = await b.newPage({ viewport: { width: 1280, height: 860 } });

// ── 0) 记录 canvas 实际请求的后端（webgpu vs webgl2）──────────
await page.addInitScript(() => {
  try {
    self.__WB_CTX = [];
    const orig = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type) {
      if (type === 'webgpu' || type === 'webgl2' || type === 'webgl') {
        if (!self.__WB_CTX.includes(type)) self.__WB_CTX.push(type);
      }
      return orig.apply(this, arguments);
    };
  } catch (e) {}
});

// ── 1) 内存内守卫补丁（不改磁盘）──────────────────────────────
await page.route('**/vendor-engine.js*', async (route) => {
  const resp = await route.fetch();
  let body = await resp.text();
  const NEEDLE = 'let typeString = uniformTypeToNameWGSL[uniform.type][0];';
  const GUARD = [
    'let typeString = uniformTypeToNameWGSL[uniform.type] && uniformTypeToNameWGSL[uniform.type][0];',
    'if (typeString === undefined) {',
    '  try { (self.__WB_BAD = self.__WB_BAD || []).push({',
    '    name: uniform.shortName || uniform.name, type: uniform.type,',
    '    all: ubFormat.uniforms.map(function (u) { return (u.shortName || u.name) + \':\' + u.type; })',
    '  }); } catch (e) {}',
    "  typeString = 'f32';",
    '}'
  ].join('\n');
  if (body.includes(NEEDLE)) {
    body = body.replace(NEEDLE, GUARD);
    console.log('[route] 8522 守卫补丁已注入（内存）');
  } else {
    console.log('[route] ⚠️ 未找到目标行——引擎源可能已变，诊断失效');
  }
  await route.fulfill({ response: resp, body, contentType: 'application/javascript; charset=utf-8' });
});

// ── 2) 错误收集 ──────────────────────────────────────────────
const errs = [];
page.on('pageerror', (e) => errs.push('[pageerror] ' + String(e).split('\n')[0]));
page.on('console', (m) => {
  const t = m.text();
  if (m.type() === 'error') errs.push('[console] ' + t.split('\n')[0]);
  else if (/\[wb:|webgpu|WebGPU|WGSL|shader/i.test(t)) errs.push('[log] ' + t.split('\n')[0]);
});

// ── 3) 直开 viewer（LOD 被强制 webgpu；再显式 ?webgpu=1 双保险）──
//   注：showcase 点卡片时 LOD iframe 会自动切 webgpu，但无头环境引擎可能静默回退
//   WebGL2（canvas=webgl2），故这里直开 viewer URL 并显式带 webgpu=1。
const viewerUrl = 'http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=' +
  encodeURIComponent('/static-models/converted/' + NAME + '/lod-meta.json') + '&webgpu=1';
console.log('[diag] viewer:', viewerUrl.slice(0, 110));
await page.goto(viewerUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForTimeout(WAIT);

// ── 4) 取证 ──────────────────────────────────────────────────
const gpu = await page.evaluate(async () => {
  try {
    if (!navigator.gpu) return 'no-navigator-gpu';
    const a = await navigator.gpu.requestAdapter();
    return a ? 'adapter-ok' : 'no-adapter';
  } catch (e) { return 'err:' + e; }
}).catch(() => 'evaluate-failed');

const bad = await page.evaluate(() => self.__WB_BAD || null).catch(() => null);

// ── 枚举 frame + 读引擎 deviceType（确认真跑的是哪个后端）────
const frames = [];
for (const f of page.frames()) {
  const info = { url: f.url().slice(0, 120) };
  try {
    info.dev = await f.evaluate(() => {
      try {
        const pc = window.pc;
        const dev = pc && pc.app && pc.app.graphicsDevice;
        return dev ? (dev.deviceType || dev.type || String(dev.constructor && dev.constructor.name)) : (pc ? 'pc-no-dev' : 'no-pc');
      } catch (e) { return 'eval-err:' + e; }
    });
  } catch (e) { info.dev = 'frame-err:' + String(e).split('\n')[0]; }
  frames.push(info);
}
console.log('=== frames ===');
console.log(frames.map(f => `  [${f.dev}] ${f.url}`).join('\n'));

console.log('=== navigator.gpu:', gpu);
const ctxs = await page.evaluate(() => self.__WB_CTX || []).catch(() => []);
console.log('=== canvas 请求的后端:', JSON.stringify(ctxs));
console.log('=== __WB_BAD（守卫捕获的坏 uniform）===');
console.log(bad ? JSON.stringify(bad.slice(0, 6), null, 2) : '（无）');
if (bad && bad.length) console.log('坏 uniform 总数:', bad.length);
console.log('=== 错误（去重前 14 条）===');
console.log([...new Set(errs)].slice(0, 14).join('\n') || '（无）');

writeFileSync(DIR + '/errors.txt', errs.join('\n---\n'));
if (bad) writeFileSync(DIR + '/bad_uniform.json', JSON.stringify(bad, null, 2));
console.log('[diag] 证据已存', DIR);
await b.close();
