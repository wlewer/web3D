/**
 * _probe_lod_tiles_unit.mjs — 绕开编辑器/底模，直接单测 ModelLoader 的 LOD 逐瓦片加载
 * 判定「老虎切一半」：4 瓦片点数合计应 === counts[0]=2454915
 */
import { chromium } from 'playwright';

const TIGER = 'http://localhost:8000/static-models/supersplat/38aaca57/lod-meta.json';
const LION = 'http://localhost:8000/static-models/supersplat/c31f2335/lod-meta.json';

const browser = await chromium.launch();
const LOGS = [];
const page = await (await browser.newContext()).newPage();
page.on('console', (m) => {
  const t = m.text();
  LOGS.push(t);
  if (/🧩|LOD|瓦片|SogsSplat|渐进解码|构建泼溅|失败|Error|warn/.test(t)) console.log('[c]', m.type(), t.slice(0, 150));
});

await page.goto('http://localhost:5173/', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(3000);

async function testOne(name, url, expectTiles) {
  // load 返回时各瓦片「渐现动画」仍在进行（getNumSplats 是实时显示数，非最终值）
  const ok = await page.evaluate(async (u) => {
    const { ModelLoader } = await import('/src/components/3d/engines/ModelLoader.ts');
    const res = await ModelLoader.load(u, undefined, undefined, { isStreaming: true });
    window.__lodModel = res.model;
    return { type: res.model?.type, children: res.model?.children?.length };
  }, url).catch((e) => ({ error: String(e).slice(0, 300) }));
  // 等 expectTiles 条「真高斯渐现完成…100%」（每瓦片一条）
  const t0 = Date.now();
  while (Date.now() - t0 < 60000) {
    await page.waitForTimeout(1000);
    const done = LOGS.filter((l) => /真高斯渐现完成.*100%/.test(l)).length;
    if (done >= expectTiles) break;
  }
  const stats = await page.evaluate(() => {
    const m = window.__lodModel;
    return {
      children: m?.children?.length,
      counts: (m?.children || []).map((c) => {
        try { return c.getNumSplats ? c.getNumSplats() : (c.packedSplats ? c.packedSplats.getNumSplats?.() ?? -1 : -1); }
        catch { return -1; }
      }),
      visible: (m?.children || []).map((c) => c.visible),
    };
  }).catch((e) => ({ error: String(e).slice(0, 200) }));
  console.log(`==== ${name}:`, JSON.stringify({ ...ok, ...stats }));
}

await testOne('TIGER(4 tiles, expect 2454915)', TIGER, 4);
await testOne('LION(4 tiles, expect 2124963)', LION, 4);
await browser.close();
