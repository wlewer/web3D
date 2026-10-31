/**
 * probe-renderer-anatomy.mjs — 找到「真正渲染的材质」（2026-10-15）
 * 已证：m27 推 uniform 的材质是僵尸（k=0 画面照常）。本探针解剖 renderer：
 *   列出 renderer 上所有材质类字段 + meshInstance 的实际 material + 管线 shader 名，
 *   对比我们注册的 _material —— 找到真正的渲染材质。
 */
import { chromium } from 'playwright';
const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs'] });
const page = await b.newPage({ viewport: { width: 900, height: 560 } });
await page.goto('http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=%2Fstatic-models%2Fsupersplat%2F8c77631c%2Flod-meta.json&webgl&noui=1', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 60; i++) {
  const s = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: f.progress, playing: f.playing } : null; });
  if (s && s.p >= 0.99 && !s.playing) break;
  await page.waitForTimeout(1000);
}
const r = await page.evaluate(() => {
  const rn = window.__wbOctreeFxLastRenderer && window.__wbOctreeFxLastRenderer();
  if (!rn) return { err: 'no renderer' };
  const out = { rendererKeys: Object.keys(rn).slice(0, 60) };
  const grab = (m) => {
    if (!m) return null;
    try {
      return {
        name: m.name, guid: (m.guid && m.guid.id || '').slice(0, 8),
        hasWbFxOn: !!m.getParameter('wbFxOn'),
        wbFxOn: (m.getParameter('wbFxOn') || {}).data,
        chunks: typeof m.getShaderChunks === 'function' ? 'fn' : 'prop'
      };
    } catch (e) { return { err: e.message }; }
  };
  out.registered = grab(rn._material);
  for (const k of ['material', 'gsplatMaterial', 'meshMaterial', 'opaqueMaterial', 'depthMaterial']) {
    try { if (rn[k]) out[k] = grab(rn[k]); } catch (e) {}
  }
  // meshInstances（真正提交 draw 的）
  try {
    const mi = rn.meshInstances || (rn.node && rn.node.meshInstances) || [];
    out.meshInstances = mi.length;
    out.meshMats = mi.slice(0, 4).map((x) => grab(x.material));
  } catch (e) { out.meshErr = e.message; }
  // gsplat 专用：director/world 上的材质
  try {
    const w = rn.__wbWorldRef;
    if (w) {
      out.worldKeys = Object.keys(w).slice(0, 40);
      const insts = w.octreeInstances || w._octreeInstances;
      if (insts && insts.size !== undefined) {
        const arr = Array.from(insts.values ? insts.values() : insts);
        out.octreeInst0 = arr[0] ? Object.keys(arr[0]).slice(0, 40) : null;
        if (arr[0] && arr[0].renderer) out.octreeInstRendererMat = grab(arr[0].renderer._material);
      }
    }
  } catch (e) { out.worldErr = e.message; }
  return out;
});
console.log(JSON.stringify(r, null, 1));
await b.close();
