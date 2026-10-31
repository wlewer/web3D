/**
 * probe-real-gpu-gate.mjs — 用系统 Chrome（真 GPU 适配器）在本地验证 WGSL 闸门（2026-10-15）
 * 背景：Playwright 自带 Chromium 在本机 headless 下 "No available adapters" ⇒ 引擎静默回落
 * WebGL2 ⇒ 此前所有本地实验测的都是错误路径。系统 Chrome 有真 GPU ⇒ WebGPU 可用 ⇒
 * 终于能在本地验收 m27 v3 的 WGSL 闸门/图案。
 * 判据：k=0（revealK=0）⇒ 画面应近乎全隐（只剩背景/天空）；k=1 ⇒ 全显。
 */
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OUT = join(process.cwd(), 'tests', 'out', 'real-gpu');
mkdirSync(OUT, { recursive: true });

let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] });
  console.log('launched: system chrome');
} catch (e) {
  console.log('system chrome failed: ' + e.message.slice(0, 120) + ' ⇒ fallback bundled chromium');
  browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu'] });
}
const page = await browser.newPage({ viewport: { width: 900, height: 560 } });
const logs = [];
page.on('console', (m) => { const t = m.text(); if (/octree-fx|WebGPU|adapters|Renderer/i.test(t)) logs.push('[' + m.type() + '] ' + t.slice(0, 150)); });
page.on('pageerror', (e) => logs.push('[pageerror] ' + e.message.slice(0, 150)));

await page.goto('http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=%2Fstatic-models%2Fsupersplat%2F8c77631c%2Flod-meta.json&noui=1', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 90; i++) {
  const s = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: f.progress, pl: f.playing } : null; });
  if (s && s.p >= 0.99 && !s.pl) break;
  await page.waitForTimeout(1000);
}
const dev = await page.evaluate(() => {
  const st = window.__wbOctreeFx?.state?.() || {};
  let isWebGPU = null;
  try { const m = (window.__wbOctreeFxMaterials && window.__wbOctreeFxMaterials()[0]); isWebGPU = m ? !!m.device?.isWebGPU ?? null : null; } catch (e) {}
  return { patched: st.patched, reverted: st.reverted, reason: st.reason, renderers: st.renderers, isWebGPU };
});
console.log('STATE:', JSON.stringify(dev));
console.log('LOGS:', logs.slice(0, 10).join(' | '));

const shot = async (n) => writeFileSync(join(OUT, n), await page.screenshot({ type: 'png' }));
await shot('k1-full.png');
await page.evaluate(() => window.__wbOctreeFx.setProgress(0));
await page.waitForTimeout(1200);
await shot('k0-empty.png');
const push0 = await page.evaluate(() => window.__wbOctreeFxLastPush ? window.__wbOctreeFxLastPush() : null);
console.log('k=0 push=', JSON.stringify(push0));
await page.evaluate(() => window.__wbOctreeFx.setProgress(1));
await page.waitForTimeout(1200);
await shot('k1-again.png');
console.log('saved k1-full / k0-empty / k1-again');
await browser.close();
