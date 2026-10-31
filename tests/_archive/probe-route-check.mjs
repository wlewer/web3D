/**
 * probe-route-check.mjs — 确认渲染路径（WebGPU/WGSL vs WebGL2/GLSL）+ m27 注入状态
 * 关键：LOD 内容必须走 WebGPU（GSplatHybridRenderer + gsplatHybridVS WGSL）。
 * index.html:70 逻辑——URL 带 webgl ⇒ 强制 WebGL2（LOD 会残缺且 WGSL 补丁无用）。
 */
import { chromium } from 'playwright';

const extra = process.env.EXTRA || '';   // 例：EXTRA=webgpu=1
const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs,Vulkan', '--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
const page = await b.newPage({ viewport: { width: 600, height: 360 } });
const logs = [];
page.on('console', (m) => {
  const t = m.text();
  if (/octree-fx|hybrid|WebGPU|device|注入|闸门/i.test(t)) logs.push(t.slice(0, 160));
});
const url = 'http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=%2Fstatic-models%2Fsupersplat%2F8c77631c%2Flod-meta.json&noui=1' + (extra ? '&' + extra : '');
await page.goto(url, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(20000);
const r = await page.evaluate(() => {
  let dev = null;
  try { const g = window.global || window.__global || window.pc; if (g && g.app) dev = g.app.graphicsDevice; } catch (e) { /* ignore */ }
  if (!dev) { try { const m = (window.__wbOctreeFxMaterials && window.__wbOctreeFxMaterials()[0]) || null; if (m) dev = m.device; } catch (e) { /* ignore */ } }
  const st = window.__wbOctreeFx ? window.__wbOctreeFx.state() : null;
  return {
    route: window.__wbLodRoute || null,
    gpuPresent: !!navigator.gpu,
    isWebGPU: dev ? !!dev.isWebGPU : null,
    devType: dev ? (dev.deviceType || null) : null,
    fx: st ? { patched: st.patched, renderers: st.renderers, active: st.active, count: st.count, p: +st.progress.toFixed(3), compiledWithFx: st.compiledWithFx } : null
  };
});
console.log('URL extra=', extra || '(无)');
console.log(JSON.stringify(r, null, 1));
console.log(logs.slice(0, 8).join('\n'));
await b.close();
