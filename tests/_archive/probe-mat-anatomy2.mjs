/**
 * probe-mat-anatomy2.mjs — 材质深解剖（2026-10-15）
 * 疑点：mats[0].variants 计数 0 但渲染发生 ⇒ 要么枚举方式错，要么有 clone（forceCopyMaterial）。
 * 输出：_shaderChunks 内容 / _shaderDesc / variants 类型与尺寸 / meshInstances[0].material 身份。
 */
import { chromium } from 'playwright';

const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs,Vulkan', '--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await b.newPage({ viewport: { width: 600, height: 360 } });
await page.goto('http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=%2Fstatic-models%2Fsupersplat%2F8c77631c%2Flod-meta.json&noui=1', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 60; i++) {
  const s = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: f.progress, pl: f.playing } : null; });
  if (s && s.p >= 0.99 && !s.pl) break;
  await page.waitForTimeout(1000);
}
const out = await page.evaluate(() => {
  const mats = (window.__wbOctreeFxMaterials && window.__wbOctreeFxMaterials()) || [];
  const mat = mats[0];
  if (!mat) return { err: 'no mat' };
  const res = { matId: mat.id, matName: mat.name };
  // _shaderChunks：内容与 gsplatHybridVS 状态
  try {
    const sc = mat._shaderChunks;
    if (sc) {
      const keysOf = (o) => { try { return Object.keys(o).slice(0, 30); } catch (e) { return ['err:' + e.message]; } };
      res.shaderChunksType = sc.constructor && sc.constructor.name;
      res.shaderChunksKeys = keysOf(sc);
      for (const k of ['wgsl', 'glsl', '_chunks', 'chunks', '_map']) {
        try { if (sc[k]) res['sc.' + k] = { type: typeof sc[k], keys: keysOf(sc[k]).slice(0, 12) }; } catch (e) { /* ignore */ }
      }
      const get2 = (lang) => { try { return mat.getShaderChunks(lang); } catch (e) { return null; } };
      for (const lang of ['wgsl', 'glsl']) {
        const r = get2(lang);
        if (r) {
          const g = (typeof r.get === 'function') ? r.get('gsplatHybridVS') : r['gsplatHybridVS'];
          res['hybridVS.' + lang] = { type: typeof g, len: typeof g === 'string' ? g.length : 0, hasWbFxOn: typeof g === 'string' ? g.indexOf('wbFxOn') !== -1 : null, head: typeof g === 'string' ? g.slice(0, 80) : null };
        } else res['hybridVS.' + lang] = null;
      }
    }
  } catch (e) { res.scErr = e.message; }
  // _shaderDesc
  try {
    const d = mat._shaderDesc;
    if (d) res.shaderDesc = { keys: Object.keys(d).slice(0, 20), vsLen: typeof d.vshader === 'string' ? d.vshader.length : null, hasWbFxOn: typeof d.vshader === 'string' ? d.vshader.indexOf('wbFxOn') !== -1 : null, lang: d.shaderLanguage };
  } catch (e) { res.descErr = e.message; }
  // variants 真实类型
  try {
    const v = mat.variants;
    res.variantsType = v ? (v.constructor && v.constructor.name) : null;
    if (v && typeof v.size === 'number') res.variantsSize = v.size;
    if (v && typeof v.forEach === 'function') {
      const a = []; v.forEach((val, key) => a.push(String(key).slice(0, 30)));
      res.variantKeys = a.slice(0, 8);
    }
  } catch (e) { res.varErr = e.message; }
  // meshInstances 的材质身份
  try {
    const mi = mat.meshInstances || [];
    res.meshCount = mi.length;
    res.meshMatIds = mi.slice(0, 4).map((x) => x.material ? x.material.id : null);
  } catch (e) { res.miErr = e.message; }
  return res;
});
console.log(JSON.stringify(out, null, 1));
await b.close();
