// LOD 细节调参 A/B：改 placement 的 lodBaseDistance / lodMultiplier，比较清晰度(Laplacian)与点数
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import fs from 'node:fs';

const SCENE = process.env.SCENE || '园博园拉丁美洲花园';
const TAG = process.env.TAG || 'lodtune';
const W = 420;

const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);
let card = null;
for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText()).includes(SCENE)) { card = c; break; }
if (!card) { console.log('NO_CARD'); await b.close(); process.exit(2); }
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
let f = null;
for (let i = 0; i < 200 && !f; i++) { await p.waitForTimeout(250); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('NO_VIEWER_FRAME'); await b.close(); process.exit(2); }
await p.waitForTimeout(18000);

const capture = async (name) => {
  const r = await f.evaluate(async (w) => {
    const c = await window.captureFrame({ width: w, height: w, supersample: 1 });
    return c && c.data ? { w: c.width, h: c.height, data: c.data } : null;
  }, W);
  if (!r) return null;
  const buf = Buffer.from(r.data, 'base64');
  const png = new PNG({ width: r.w, height: r.h });
  for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
    const i = (r.w * y + x) << 2;
    png.data[i] = buf[i]; png.data[i + 1] = buf[i + 1]; png.data[i + 2] = buf[i + 2]; png.data[i + 3] = 255;
  }
  fs.writeFileSync(`scripts/_lodtune-${TAG}-${name}.png`, PNG.sync.write(png));
  // Laplacian variance + luma + lit
  const gray = new Float32Array(r.w * r.h);
  let sum = 0, hit = 0;
  for (let i = 0, k = 0; i < r.w * r.h; i++, k += 4) {
    const l = 0.2126 * buf[k] + 0.7152 * buf[k + 1] + 0.0722 * buf[k + 2];
    gray[i] = l; sum += l; if (l > 12) hit++;
  }
  let lapSum = 0, lapSum2 = 0, n = 0;
  for (let y = 1; y < r.h - 1; y++) for (let x = 1; x < r.w - 1; x++) {
    const i = y * r.w + x;
    const v = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - r.w] - gray[i + r.w];
    lapSum += v; lapSum2 += v * v; n++;
  }
  const mean = lapSum / n;
  const lapVar = lapSum2 / n - mean * mean;
  return { luma: +(sum / (r.w * r.h)).toFixed(1), lit: +(hit / (r.w * r.h)).toFixed(3), lapVar: +lapVar.toFixed(1) };
};

const info = () => f.evaluate(() => {
  const app = getApplication();
  const comp = (app.root.findComponents('gsplat') || [])[0] || {};
  let inst = comp._instance || null;
  let placement = inst && inst.placement || null;
  let nodeLods = null;
  try {
    const d = app.renderer && app.renderer.gsplatDirector;
    nodeLods = { gsplatCount: app.renderer && app.renderer._gsplatCount, live: window.__wbOctreeFx.state().liveSplats };
  } catch (e) { }
  return {
    compLod: { base: comp._lodBaseDistance, mult: comp._lodMultiplier, min: comp._lodRangeMin, max: comp._lodRangeMax },
    placement: placement ? { base: placement.lodBaseDistance, mult: placement.lodMultiplier, min: placement.lodRangeMin, max: placement.lodRangeMax, maxLod: inst.octree && inst.octree.lodLevels - 1 } : null,
    instKeys: inst ? Object.keys(inst).slice(0, 20) : null,
    budget: (app.scene && app.scene.gsplat && app.scene.gsplat.splatBudget),
    nodeLods: nodeLods
  };
}).catch((e) => ({ err: String(e) }));

console.log('INFO0', JSON.stringify(await info()));
console.log('A', JSON.stringify(await capture('A')));
const set = await f.evaluate(() => {
  const app = getApplication();
  const comp = (app.root.findComponents('gsplat') || [])[0] || {};
  const inst = comp._instance;
  if (!inst || !inst.placement) return 'no-placement';
  inst.placement.lodBaseDistance = 3;
  inst.placement.lodMultiplier = 2.2;
  inst.needsLodUpdate = true;
  return 'ok';
}).catch((e) => String(e));
console.log('SET', set);
await p.waitForTimeout(6000);
console.log('INFO1', JSON.stringify(await info()));
console.log('B', JSON.stringify(await capture('B')));
await b.close();
