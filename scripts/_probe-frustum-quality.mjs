// 视锥质量审计：当前 4M 驻留里，屏幕可视节点贡献多少 / 背后与边缘占多少 + 可见区清晰度
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import fs from 'node:fs';

const SCENE = process.env.SCENE || '深圳北站';
const TAG = process.env.TAG || 'frustum';
const W = 420;
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(5000);
let card = null;
for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText()).includes(SCENE)) { card = c; break; }
if (!card) { console.log('NO_CARD'); await b.close(); process.exit(2); }
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
let f = null;
for (let i = 0; i < 200 && !f; i++) { await p.waitForTimeout(200); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('NO_VIEWER_FRAME'); await b.close(); process.exit(2); }
await p.waitForTimeout(20000);

const info = await f.evaluate(() => {
  try {
    const app = getApplication();
    const inst = window.__wbOctreeInst;
    if (!inst || !inst.octree) return { err: 'no-inst' };
    const occ = inst.octree;
    const cam = app.root.findComponents('camera')[0];
    const wt = cam.entity.getWorldTransform();
    const inv = wt.clone().invert();
    const occW = (inst.placement && inst.placement.node) ? inst.placement.node.getWorldTransform() : null;
    const base = new Mat4();
    base.mul2(cam.camera.projectionMatrix, inv);
    const vp = new Mat4();
    if (occW) vp.mul2(base, occW);   // 节点包围盒是 octree 局部空间 ⇒ 投影矩阵带上世界变换
    else vp.copy(base);
    const nb = occ.nodeBoundsMinMax;
    const mm = vp.data;
    // Gribb-Hartmann 6 平面（列主序）；盒子 vs 平面：取正顶点，仍在平面外 ⇒ 完全不可见
    const planes = (() => {
      const r0 = [mm[0], mm[4], mm[8], mm[12]];
      const r1 = [mm[1], mm[5], mm[9], mm[13]];
      const r2 = [mm[2], mm[6], mm[10], mm[14]];
      const r3 = [mm[3], mm[7], mm[11], mm[15]];
      const add = (a, b, s) => [a[0] + s * b[0], a[1] + s * b[1], a[2] + s * b[2], a[3] + s * b[3]];
      return [add(r3, r0, 1), add(r3, r0, -1), add(r3, r1, 1), add(r3, r1, -1), add(r3, r2, 1), add(r3, r2, -1)];
    })();
    function boxVisible(min, max) {
      for (let k = 0; k < 6; k++) {
        const pl = planes[k];
        const x = pl[0] >= 0 ? max[0] : min[0];
        const y = pl[1] >= 0 ? max[1] : min[1];
        const z = pl[2] >= 0 ? max[2] : min[2];
        if (pl[0] * x + pl[1] * y + pl[2] * z + pl[3] < 0) return false;
      }
      return true;
    }
    let inN = 0, outN = 0, inS = 0, outS = 0, lvHist = {};
    for (let i = 0; i < occ.nodes.length; i++) {
      const ni = inst.nodeInfos[i];
      const lv = ni ? ni.optimalLod : 0;
      const lod = occ.nodes[i].lods[lv];
      const cnt = (lod && lod.count) || 0;
      lvHist[lv] = (lvHist[lv] || 0) + 1;
      const bx = i * 6;
      const vis = boxVisible(
        [nb[bx + 0], nb[bx + 1], nb[bx + 2]],
        [nb[bx + 3], nb[bx + 4], nb[bx + 5]]
      );
      if (vis) { inN++; inS += cnt; } else { outN++; outS += cnt; }
    }
    return {
      nodes: occ.nodes.length, inN, outN, inS, outS,
      inShare: +(inS / Math.max(1, inS + outS)).toFixed(3),
      drawn: app.renderer && app.renderer._gsplatCount,
      live: window.__wbOctreeFx.state().liveSplats,
      budget: (app.scene.gsplat || {}).splatBudget,
      lvHist,
      fq: window.__wbFq || null
    };
  } catch (e) { return { err: String(e) }; }
}).catch((e) => ({ err: 'ev:' + String(e).slice(0, 120) }));
console.log('FRUSTUM', JSON.stringify(info));

const cap = await f.evaluate(async (w) => {
  const c = await window.captureFrame({ width: w, height: w, supersample: 1 });
  return c && c.data ? { w: c.width, h: c.height, data: c.data } : null;
}, W);
if (cap) {
  const buf = Buffer.from(cap.data, 'base64');
  const png = new PNG({ width: cap.w, height: cap.h });
  for (let y = 0; y < cap.h; y++) for (let x = 0; x < cap.w; x++) {
    const i = (cap.w * y + x) << 2;
    png.data[i] = buf[i]; png.data[i + 1] = buf[i + 1]; png.data[i + 2] = buf[i + 2]; png.data[i + 3] = 255;
  }
  fs.writeFileSync(`scripts/_frustum-${TAG}.png`, PNG.sync.write(png));
  const g = new Float32Array(cap.w * cap.h);
  for (let i = 0, k = 0; i < cap.w * cap.h; i++, k += 4) g[i] = 0.2126 * buf[k] + 0.7152 * buf[k + 1] + 0.0722 * buf[k + 2];
  let ls = 0, ls2 = 0, n = 0;
  for (let y = 1; y < cap.h - 1; y++) for (let x = 1; x < cap.w - 1; x++) { const i = y * cap.w + x; const v = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - cap.w] - g[i + cap.w]; ls += v; ls2 += v * v; n++; }
  const mu = ls / n; console.log('SHARPNESS lapVar', (ls2 / n - mu * mu).toFixed(1));
}
await b.close();
