// 数据加载完成后手动重播：逐秒记录相位与真画布亮度（判断四层在“有数据”时是否成立）
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import fs from 'node:fs';

const SCENE = process.env.SCENE || '园博园拉丁美洲花园';
const MODE = process.env.MODE || 'lod';
const TAG = process.env.TAG || MODE;
const WAIT = Number(process.env.WAIT || 25);   // 进入后等待数据加载完
const SECS = Number(process.env.SECS || 45);
const W = 384;

const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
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
console.log('WAIT_LOAD', WAIT + 's');
await p.waitForTimeout(WAIT * 1000);

const vstate = () => f.evaluate((m) => {
  const oc = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
  const sk = window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null;
  const s = (oc && oc.phase) ? oc : (sk || oc);
  return s ? { ph: s.phase, p: typeof s.progress === 'number' ? +s.progress.toFixed(2) : null, sk: typeof s.skelScale === 'number' ? +s.skelScale.toFixed(2) : null, cm: typeof s.colorMix === 'number' ? +s.colorMix.toFixed(2) : null, live: s.liveSplats || s.count } : null;
}, MODE).catch(() => null);
const capture = async () => {
  try {
    const r = await f.evaluate(async (w) => {
      if (typeof window.captureFrame !== 'function') return null;
      const c = await window.captureFrame({ width: w, height: w, supersample: 1 });
      return c && c.data ? { w: c.width, h: c.height, data: c.data } : null;
    }, W);
    if (!r) return null;
    const buf = Buffer.from(r.data, 'base64');
    return buf.length >= r.w * r.h * 4 ? { w: r.w, h: r.h, buf } : null;
  } catch (e) { return null; }
};
const stat = (cap) => {
  if (!cap) return { luma: -1, lit: -1 };
  const { w, h, buf } = cap; let s = 0, n = 0, hit = 0;
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) {
    const i = (w * y + x) << 2;
    const l = 0.2126 * buf[i] + 0.7152 * buf[i + 1] + 0.0722 * buf[i + 2];
    s += l; n++; if (l > 12) hit++;
  }
  return { luma: +(s / n).toFixed(1), lit: +(hit / n).toFixed(3) };
};
const save = (cap, file) => {
  if (!cap) return;
  const png = new PNG({ width: cap.w, height: cap.h });
  for (let y = 0; y < cap.h; y++) for (let x = 0; x < cap.w; x++) {
    const i = (cap.w * y + x) << 2;
    png.data[i] = cap.buf[i]; png.data[i + 1] = cap.buf[i + 1]; png.data[i + 2] = cap.buf[i + 2]; png.data[i + 3] = 255;
  }
  fs.writeFileSync(file, PNG.sync.write(png));
};

console.log('AT_LOAD', JSON.stringify(await vstate()));
const fired = await f.evaluate((m) => {
  try { if (m === 'lod') { window.__wbOctreeFx.auto(); return 'auto'; } return window.__wbSkeleton.replay() ? 'replay' : 'false'; } catch (e) { return String(e); }
}, MODE);
console.log('REPLAY', fired);
const t0 = Date.now();
const seen = {};
for (let i = 0; i < SECS * 2; i++) {
  const wait = i * 500 - (Date.now() - t0);
  if (wait > 0) await p.waitForTimeout(wait);
  const vs = await vstate();
  if (!vs || !vs.ph) continue;
  const cap = await capture();
  const m = stat(cap);
  if (i % 2 === 0) console.log(`t=${(i * 0.5).toFixed(0)}s ph=${vs.ph} p=${vs.p} sk=${vs.sk} cm=${vs.cm} live=${vs.live} luma=${m.luma} lit=${m.lit}`);
  if (!seen[vs.ph]) { seen[vs.ph] = 1; save(cap, `scripts/_replay-${TAG}-${vs.ph}.png`); }
  if (vs.ph === 'L4' && seen.L4 && i * 0.5 > 2) { if (i > 6) break; }
}
console.log('SEEN', JSON.stringify(Object.keys(seen)), 'ERRS', JSON.stringify(errs.slice(0, 2)));
await b.close();
