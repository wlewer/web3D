// 列出所有 registry 的全部键，筛出含 gsplat 的，并直接拿 gsplatVS 的源
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';

const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs,Vulkan', '--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await b.newPage({ viewport: { width: 600, height: 360 } });
await page.goto('http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=%2Fstatic-models%2Fsupersplat%2F8c77631c%2Flod-meta.json&noui=1', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 50; i++) { const s = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: f.progress, pl: f.playing } : null; }); if (s && s.p >= 0.99 && !s.pl) break; await page.waitForTimeout(1000); }

const out = await page.evaluate(() => {
  const res = {};
  const mats = (window.__wbOctreeFxMaterials && window.__wbOctreeFxMaterials()) || [];
  const mat = mats[0];
  res.hasMat = !!mat;
  if (!mat) return res;

  const dev = mat.device || (window.pc && window.pc.app && window.pc.app.graphicsDevice);

  // 候选 registry 来源
  const regs = [];
  try { regs.push(['mat.getShaderChunks(wgsl)', mat.getShaderChunks('wgsl')]); } catch (e) { regs.push(['mat.getShaderChunks(wgsl)', 'ERR:' + e.message]); }
  try { if (mat._shaderChunks) regs.push(['mat._shaderChunks', mat._shaderChunks]); } catch (e) {}
  try { if (typeof ShaderChunks !== 'undefined') { for (const l of ['wgsl','glsl']) { try { regs.push(['ShaderChunks.get(d,'+l+')', ShaderChunks.get(dev, l)]); } catch (e) { regs.push(['ShaderChunks.get(d,'+l+')', 'ERR:' + e.message]); } } } } catch (e) {}
  try { if (typeof pc !== 'undefined' && pc.shaderChunks) for (const l of ['wgsl','glsl']) regs.push(['pc.shaderChunks.'+l, pc.shaderChunks[l]]); } catch (e) {}
  try { if (window.pc && window.pc.shaderChunks) for (const l of ['wgsl','glsl']) regs.push(['window.pc.shaderChunks.'+l, window.pc.shaderChunks[l]]); } catch (e) {}

  res.regs = [];
  for (const [label, reg] of regs) {
    if (!reg || typeof reg === 'string') { res.regs.push({ label, note: String(reg).slice(0,80) }); continue; }
    const keys = [];
    try { for (const k of (typeof reg.keys === 'function' ? reg.keys() : Object.keys(reg))) keys.push(k); } catch (e) { try { keys.push('ERR:' + e.message); } catch (e2) {} }
    const gsplatKeys = keys.filter(k => /gsplat/i.test(k));
    res.regs.push({ label, totalKeys: keys.length, gsplatKeys: gsplatKeys.slice(0, 40) });
  }

  // 直接尝试从各 registry 拿 gsplatVS / gsplatHybridVS
  res.directFetch = [];
  for (const [label, reg] of regs) {
    if (!reg || typeof reg === 'string') continue;
    for (const n of ['gsplatVS','gsplatHybridVS','gsplatQuadVS']) {
      let src = null;
      try { src = (typeof reg.get === 'function') ? reg.get(n) : reg[n]; } catch (e) {}
      if (typeof src === 'string') res.directFetch.push({ label, name: n, len: src.length, hasVertexMain: src.indexOf('vertexMain')!==-1, hasClip: src.indexOf('clipToViewZ')!==-1, hasCorner: src.indexOf('cornerUV')!==-1, head: src.slice(0,160).replace(/\n/g,'⏎') });
      else if (src !== null && src !== undefined) res.directFetch.push({ label, name: n, type: typeof src });
    }
  }
  return res;
});
console.log(JSON.stringify(out, null, 1));
writeFileSync('tests/out/shader-dump/chunk-keys.json', JSON.stringify(out, null, 2));
await b.close();
