import { chromium } from 'playwright';
const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs,Vulkan', '--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await b.newPage({ viewport: { width: 600, height: 360 } });
await page.goto('http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=%2Fstatic-models%2Fsupersplat%2F8c77631c%2Flod-meta.json&noui=1', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 40; i++) { const s = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: f.progress, pl: f.playing } : null; }); if (s && s.p >= 0.99 && !s.pl) break; await page.waitForTimeout(1000); }
const r = await page.evaluate(() => {
  const out = {};
  const dev = window.__wbOctreeFxMaterials && window.__wbOctreeFxMaterials()[0];
  out.hasMat = !!dev;
  // 通过材质拿到 device
  let device = null;
  try { device = (window.__wbOctreeFxMaterials()[0]).device; } catch (e) {}
  out.devFromMat = !!device;
  if (!device && window.pc && window.pc.app) device = window.pc.app.graphicsDevice;
  out.devFromPc = !!device;
  out.hasShaderChunks = typeof ShaderChunks !== 'undefined';
  if (out.hasShaderChunks && device) {
    for (const lang of ['wgsl', 'glsl']) {
      try {
        const set = ShaderChunks.get(device, lang);
        if (!set) { out[lang] = 'no-set'; continue; }
        const vsrc = (typeof set.get === 'function') ? set.get('gsplatVS') : set['gsplatVS'];
        const hsrc = (typeof set.get === 'function') ? set.get('gsplatHybridVS') : set['gsplatHybridVS'];
        out[lang] = {
          vsLen: typeof vsrc === 'string' ? vsrc.length : 'n/a',
          vsHasClipCorner: typeof vsrc === 'string' ? vsrc.indexOf('clipCorner(&corner, clr.w);') !== -1 : null,
          vsHasAlphaClipFwd: typeof vsrc === 'string' ? vsrc.indexOf('uniform alphaClipForward: f32;') !== -1 : null,
          vsHasClrHalf: typeof vsrc === 'string' ? vsrc.indexOf('clr = half4(clrF32);') !== -1 : null,
          vsHasWbFxOn: typeof vsrc === 'string' ? vsrc.indexOf('wbFxOn') !== -1 : null,
          hLen: typeof hsrc === 'string' ? hsrc.length : 'n/a',
          hHasWbFxOn: typeof hsrc === 'string' ? hsrc.indexOf('wbFxOn') !== -1 : null
        };
      } catch (e) { out[lang] = 'err:' + e.message; }
    }
  }
  return out;
});
console.log(JSON.stringify(r, null, 1));
await b.close();
