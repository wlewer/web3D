/**
 * 编译产物取证探针：钩 WebGLRenderingContext.shaderSource，判定 m14 四处补丁
 * 的**新旧参数**哪个真的进了编译产物（shader-guard 铁律：只认编译产物）。
 *
 * 关键判据：
 *   TOK_NEW_ALPHA = 'gaussianColor.a *= mix(0.60, 1.0'   ← 2026-09-30 校准值（0.85→0.50→0.60）
 *   TOK_OLD_ALPHA = 'gaussianColor.a *= mix(0.50, 1.0'   ← 上一轮值（命中 = 服务的是陈旧文件）
 *   TOK_GRAY      = 'mix(vec3(0.45, 0.455, 0.46)'        ← 灰基色（对齐 demo 实测膜 115）
 *   TOK_DEPTH     = 'wbDepth * 0.0009'                    ← 角 chunk 尘埃尺寸补偿（σ0.9px 留暗隙）
 *   TOK_GETSCALE  = 'return splatScale * uWbSkelScale;'   ← containerRead chunk 收细
 *
 * 用法：node scripts/probe-shader.mjs
 */
import { chromium } from 'playwright-core';
import { SHADER_GUARD_INIT, SHADER_GUARD_READ } from './lib/shader-guard.mjs';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8000';
// ★ --model= 可换被测模型（2026-09-30）：meta.json/SOG 路径的 shader variant 与 spz 不同，
//   必须分路径取证（建造设计=meta.json → /static-models/supersplat/<hash>/meta.json）。
const MODEL = (process.argv.find((a) => a.startsWith('--model='))?.split('=').slice(1).join('='))
  || '/app/models/butterfly.spz';
const PAGE_URL = `${BASE}/app/supersplat-viewer26/index.html?content=${encodeURIComponent(MODEL)}&noui=1&aa=0&wb=1`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TOK_NEW_ALPHA = 'gaussianColor.a *= mix(0.60, 1.0';
const TOK_OLD_ALPHA = 'gaussianColor.a *= mix(0.50, 1.0';
const TOK_GRAY = 'gaussianColor.rgb = mix(vec3(0.45, 0.455, 0.46)';
const TOK_DEPTH = 'wbDepth * 0.0009';
// ★ 2026-09-30 P0：收细注入点从孤儿 chunk `gsplatContainerReadVS` 改到各格式 read chunk
//   （uncompressed / compressed / sog 的 getScale return）⇒ token 改为格式无关的 `* uWbSkelScale;`。
//   旧 token 'return splatScale * uWbSkelScale;' 打在从不被 #include 的 chunk 上，永远命中 0。
const TOK_GETSCALE = '* uWbSkelScale;';
const TOKENS = [TOK_NEW_ALPHA, TOK_OLD_ALPHA, TOK_GRAY, TOK_DEPTH, TOK_GETSCALE];

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  // 预热（首个页面全黑假象）
  {
    const pw = await browser.newPage({ viewport: { width: 640, height: 480 } });
    await pw.goto(PAGE_URL, { waitUntil: 'domcontentloaded' });
    await sleep(6000);
    await pw.close();
  }
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.addInitScript(SHADER_GUARD_INIT, TOKENS);
  await page.goto(PAGE_URL, { waitUntil: 'domcontentloaded' });
  // 等四层激活 + 编译若干 variant
  for (let i = 0; i < 40; i += 1) {
    const s = await page.evaluate(() => (window.__wbSkeleton ? window.__wbSkeleton.state() : null)).catch(() => null);
    if (s && s.ready) break;
    await sleep(500);
  }
  await sleep(8000);
  const g = await page.evaluate(SHADER_GUARD_READ);
  console.log('shaderSource 调用总数:', g.total);
  console.log('编译产物命中统计（byToken）:');
  for (const t of TOKENS) console.log(`  ${(g.byToken[t] || 0)} × ${t}`);
  console.log('\n命中产物明细:');
  for (const s of g.shaders) console.log(`  len=${s.len} vs=${s.vs} fs=${s.fs} hit=${JSON.stringify(s.hit)}`);
  // 结论
  const has = (t) => (g.byToken[t] || 0) > 0;
  console.log('\n── 结论 ──');
  console.log(`灰基色(main VS 补丁):        ${has(TOK_GRAY) ? '✅ 在编译产物' : '❌ 不在'}`);
  console.log(`alpha=0.60（新值）:          ${has(TOK_NEW_ALPHA) ? '✅ 新值已进编译产物' : '❌ 不在'}`);
  console.log(`alpha=0.85（旧值→应为 0）:   ${has(TOK_OLD_ALPHA) ? '❌❌ 旧值仍在 = 服务陈旧文件/缓存' : '✅ 无旧值'}`);
  console.log(`尘埃深度补偿(corner chunk):  ${has(TOK_DEPTH) ? '✅ 在编译产物' : '❌ 不在'}`);
  console.log(`getScale 收细(read chunk):   ${has(TOK_GETSCALE) ? '✅ 在编译产物' : '❌ 不在'}`);
  await browser.close();
} catch (e) {
  console.error('FATAL', e);
  await browser.close();
  process.exit(1);
}
