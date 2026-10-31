/**
 * probe-shader-source-dump.mjs — 一锤定音：补丁丢在「源串组装」还是「uniform 打包」(2026-10-15)
 * 遍历所有可能的 chunk 副本（材质私有 / 全局 / pc 全局 / device）+ 已编译变体，
 * 各自检查 gsplatHybridVS 是否含 wbFxOn；并 dump 已编译变体的最终源串片段。
 */
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const OUT = join(process.cwd(), 'tests', 'out', 'shader-dump');
mkdirSync(OUT, { recursive: true });
const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs,Vulkan', '--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await b.newPage({ viewport: { width: 600, height: 360 } });
await page.goto('http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=%2Fstatic-models%2Fsupersplat%2F8c77631c%2Flod-meta.json&noui=1', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 60; i++) {
  const s = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: f.progress, pl: f.playing } : null; });
  if (s && s.p >= 0.99 && !s.pl) break;
  await page.waitForTimeout(1000);
}

const out = await page.evaluate(() => {
  const res = { regs: [], variants: [], globals: {} };
  const mats = (window.__wbOctreeFxMaterials && window.__wbOctreeFxMaterials()) || [];
  const mat = mats[0];
  res.matCount = mats.length;
  if (!mat) return res;
  res.matKeys = Object.keys(mat).slice(0, 60);
  const describe = (label, reg) => {
    if (!reg) { res.regs.push({ label, err: 'null' }); return; }
    try {
      const get = (k) => (typeof reg.get === 'function') ? reg.get(k) : reg[k];
      const src = get('gsplatHybridVS');
      res.regs.push({
        label,
        isFn: typeof reg.get === 'function',
        keys: (typeof reg.keys === 'function') ? Object.keys(reg.keys ? reg.keys : {}).length : null,
        hasChunk: typeof src === 'string',
        len: typeof src === 'string' ? src.length : 0,
        hasWbFxOn: typeof src === 'string' ? src.indexOf('wbFxOn') !== -1 : null,
        hasGate: typeof src === 'string' ? src.indexOf('if (uniform.wbFxOn > 0.5)') !== -1 : null
      });
    } catch (e) { res.regs.push({ label, err: e.message }); }
  };
  // 1) 材质私有 chunks（多种访问方式）
  try { describe('mat.getShaderChunks(wgsl)', mat.getShaderChunks && mat.getShaderChunks('wgsl')); } catch (e) { res.regs.push({ label: 'mat.getShaderChunks(wgsl)', err: e.message }); }
  try { describe('mat.shaderChunks', mat.shaderChunks); } catch (e) { res.regs.push({ label: 'mat.shaderChunks', err: e.message }); }
  try { describe('mat._shaderChunks', mat._shaderChunks); } catch (e) { res.regs.push({ label: 'mat._shaderChunks', err: e.message }); }
  // 2) 全局
  try { describe('ShaderChunks.get(device,wgsl)', (typeof ShaderChunks !== 'undefined' && mat.device) ? ShaderChunks.get(mat.device, 'wgsl') : null); } catch (e) { res.regs.push({ label: 'ShaderChunks.get(device,wgsl)', err: e.message }); }
  try { describe('pc.shaderChunks.wgsl', (typeof pc !== 'undefined' && pc.shaderChunks) ? pc.shaderChunks.wgsl : null); } catch (e) { res.regs.push({ label: 'pc.shaderChunks.wgsl', err: e.message }); }
  try { describe('window.pc.shaderChunks.wgsl', (window.pc && window.pc.shaderChunks) ? window.pc.shaderChunks.wgsl : null); } catch (e) { res.regs.push({ label: 'window.pc.shaderChunks.wgsl', err: e.message }); }
  res.globals = { hasShaderChunksCtor: typeof ShaderChunks !== 'undefined', hasPc: typeof pc !== 'undefined' };
  // 3) 已编译变体（最终上 GPU 的那份）
  try {
    const v = mat.variants || mat._variants || null;
    if (v) {
      const arr = (typeof v.forEach === 'function') ? (() => { const a = []; v.forEach((val, key) => a.push([key, val])); return a; })() : Object.entries(v);
      res.variantCount = arr.length;
      for (const [k, sh] of arr.slice(0, 6)) {
        try {
          const def = sh && sh.definition;
          const vs = def ? (def.vsCode || def.vertexCode || def.vshader || def.vSource || null) : null;
          res.variants.push({
            key: String(k).slice(0, 40),
            shaderKeys: sh ? Object.keys(sh).slice(0, 20) : null,
            defKeys: def ? Object.keys(def).slice(0, 24) : null,
            hasWbFxOn: typeof vs === 'string' ? vs.indexOf('wbFxOn') !== -1 : null,
            vsLen: typeof vs === 'string' ? vs.length : 0,
            vsHead: typeof vs === 'string' ? vs.slice(0, 160) : null
          });
        } catch (e) { res.variants.push({ key: String(k), err: e.message }); }
      }
    } else {
      res.variantErr = 'no variants field';
      res.variantFields = Object.keys(mat).filter((k) => /varian|shader|program/i.test(k));
    }
  } catch (e) { res.variantErr = e.message; }
  return res;
});
console.log(JSON.stringify(out, null, 1));
writeFileSync(join(OUT, 'dump.json'), JSON.stringify(out, null, 2));
await b.close();
