/** 读当前渲染参数（只读）：DPR、Spark 关键参数、模型规模、静止后帧统计 */
import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940'] });
const ctx = await b.newContext({ viewport: { width: 1500, height: 880 }, deviceScaleFactor: 2 });
const p = await ctx.newPage();
await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(1000);
const q = p.locator('text=快速登录').first(); if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
await p.goto('http://localhost:5173/spatial-editor', { waitUntil: 'domcontentloaded' });
for (let i=0;i<15;i++){ await p.waitForTimeout(2000); const s=await p.evaluate(()=>window.__spViewer?.current?.getStats?.()); if (s?.loaded) break; }
await p.waitForTimeout(3000);
const info = await p.evaluate(() => {
  const v = window.__spViewer?.current; const scene = v?.getScene?.(); const model = v?.getModel?.();
  let spark = null; let splat = null;
  scene?.traverse?.((o) => {
    if (o.constructor?.name === 'SparkRenderer') spark = o;
    if (!splat && typeof o.isSplatMesh !== 'undefined' && o.isSplatMesh) splat = o;
  });
  const pick = (o, keys) => { const out = {}; for (const k of keys) if (o && o[k] !== undefined) out[k] = o[k]; return out; };
  return {
    dpr: window.devicePixelRatio,
    modelName: model?.constructor?.name,
    spark: pick(spark, ['maxStdDev','minAlpha','blurAmount','maxPixelRadius','minSortIntervalMs','depthWrite','depthTest','premultipliedAlpha','encodeLinear','sortDistance','focalAdjustment']),
    splat: pick(splat, ['maxSh','splatScale','raycastable','lodSplats','numSplats','count']),
    stats: v?.getStats?.(),
  };
});
console.log(JSON.stringify(info, null, 2));
await p.screenshot({ path: 'tests/out/spatial/Q1-current-render.png' });
await b.close();
