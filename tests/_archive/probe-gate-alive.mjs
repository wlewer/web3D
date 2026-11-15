/**
 * probe-gate-alive.mjs — 闸门死活二分实验（2026-10-15）
 * revealK=0 ⇒ 闸门若活：全隐（纯背景）；若死：画面照常 → 证明推送的材质是僵尸材质。
 * revealK=1 ⇒ 全显对照。
 */
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OUT = join(process.cwd(), 'tests', 'out', 'gate-alive');
mkdirSync(OUT, { recursive: true });
// ★ 关键：LOD 内容必须走 WebGPU（GSplatHybridRenderer + WGSL 注入）。URL 带 &webgl 会强制
//   WebGL2 ⇒ LOD 渲染残缺且 WGSL 补丁完全无用（此前所有探针都踩了这个坑）。
const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs,Vulkan', '--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await b.newPage({ viewport: { width: 900, height: 560 } });
await page.goto('http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=%2Fstatic-models%2Fsupersplat%2F8c77631c%2Flod-meta.json&noui=1', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 60; i++) {
  const s = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: f.progress, playing: f.playing } : null; });
  if (s && s.p >= 0.99 && !s.playing) break;
  await page.waitForTimeout(1000);
}
const shot = async (n) => { writeFileSync(join(OUT, n), await page.screenshot({ type: 'png' })); };
await shot('k1-full.png');

await page.evaluate(() => window.__wbOctreeFx.setProgress(0));
await page.waitForTimeout(1200);
await shot('k0-empty.png');
const push0 = await page.evaluate(() => window.__wbOctreeFxLastPush());
console.log('k=0 push=', JSON.stringify(push0));

// mode=1（按 splat.index，不依赖世界坐标）k=0 应全隐——对照验证 WBPOS 是否 NaN 元凶
await page.evaluate(() => { if (window.__wbOctreeFx.setMode) window.__wbOctreeFx.setMode(1); window.__wbOctreeFx.setProgress(0); });
await page.waitForTimeout(1200);
await shot('k0-mode1-empty.png');
const push1 = await page.evaluate(() => window.__wbOctreeFxLastPush());
console.log('k=0 mode1 push=', JSON.stringify(push1));

await page.evaluate(() => window.__wbOctreeFx.setProgress(1));
await page.waitForTimeout(1200);
await shot('k1-again.png');
console.log('已存 k0-empty.png / k0-mode1-empty.png / k1-full.png / k1-again.png');
await b.close();
