// 定位 LOD hybrid 真正被编译的 VS chunk：dump 全局/私有 ShaderChunks 注册表里 gsplatVS 与 gsplatHybridVS
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';

const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs,Vulkan', '--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await b.newPage({ viewport: { width: 600, height: 360 } });
await page.goto('http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=%2Fstatic-models%2Fsupersplat%2F8c77631c%2Flod-meta.json&noui=1', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 50; i++) { const s = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: f.progress, pl: f.playing } : null; }); if (s && s.p >= 0.99 && !s.pl) break; await page.waitForTimeout(1000); }

const out = await page.evaluate(() => {
  const res = { mats: [] };
  const mats = (window.__wbOctreeFxMaterials && window.__wbOctreeFxMaterials()) || [];
  const mat = mats[0];
  if (!mat) return { err: 'no mat' };
  res.matDesc = { vertexWGSL: mat._shaderDesc && mat._shaderDesc.vertexWGSL, uniqueName: mat._shaderDesc && mat._shaderDesc.uniqueName };

  // 收集所有能拿到的 registry
  const regs = [];
  try { regs.push(['mat.getShaderChunks(wgsl)', mat.getShaderChunks('wgsl')]); } catch (e) {}
  try { regs.push(['mat._shaderChunks', mat._shaderChunks]); } catch (e) {}
  try { if (typeof ShaderChunks !== 'undefined') { for (const l of ['wgsl','glsl']) regs.push(['ShaderChunks.get(d,'+l+')', ShaderChunks.get(mat.device || window.pc?.app?.graphicsDevice, l)]); } } catch (e) {}
  try { if (typeof pc !== 'undefined' && pc.shaderChunks) for (const l of ['wgsl','glsl']) regs.push(['pc.shaderChunks.'+l, pc.shaderChunks[l]]); } catch (e) {}
  try { if (window.pc && window.pc.shaderChunks) for (const l of ['wgsl','glsl']) regs.push(['window.pc.shaderChunks.'+l, window.pc.shaderChunks[l]]); } catch (e) {}

  const names = ['gsplatVS', 'gsplatHybridVS', 'gsplatQuadVS'];
  res.chunks = [];
  for (const [label, reg] of regs) {
    if (!reg) continue;
    for (const n of names) {
      let src = null;
      try { src = (typeof reg.get === 'function') ? reg.get(n) : reg[n]; } catch (e) {}
      if (typeof src !== 'string') continue;
      res.chunks.push({
        label, name: n, len: src.length,
        hasVertexMain: src.indexOf('vertexMain') !== -1,
        hasClipToViewZ: src.indexOf('clipToViewZ') !== -1,
        hasCornerUV: src.indexOf('cornerUV') !== -1,
        hasDiscardVec: src.indexOf('discardVec') !== -1,
        hasWbFxOn: src.indexOf('wbFxOn') !== -1,
        includes: (src.match(/#include\s+"[^"]+"/g) || []).slice(0, 8),
        head: src.slice(0, 220).replace(/\n/g, '⏎')
      });
    }
  }
  return res;
});
console.log(JSON.stringify(out, null, 1));
writeFileSync('tests/out/shader-dump/chunks.json', JSON.stringify(out, null, 2));
await b.close();
