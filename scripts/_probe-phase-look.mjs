// 四层现状取证：?wbentry=1 强制演出；逐相位取真画布帧 + 亮度/覆盖/颗粒
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import fs from 'node:fs';

const SCENE = process.env.SCENE || '园博园拉丁美洲花园';
const TAG = process.env.TAG || 'phase';
const SECS = Number(process.env.SECS || 45);
const W = 420;

const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
await p.goto('http://localhost:5173/showcase?wbentry=1', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);
let card = null;
for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText()).includes(SCENE)) { card = c; break; }
if (!card) { console.log('NO_CARD'); await b.close(); process.exit(2); }
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
let f = null;
for (let i = 0; i < 200 && !f; i++) { await p.waitForTimeout(250); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('NO_VIEWER_FRAME'); await b.close(); process.exit(2); }

const vstate = () => f.evaluate(() => {
  const oc = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
  const sk = window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null;
  const s = (oc && oc.phase) ? oc : (sk || oc);
  const app = getApplication();
  const cam = app.root.findComponents('camera')[0];
  const pos = cam && cam.entity ? cam.entity.getPosition() : null;
  return { ph: s ? s.phase : null, p: s && typeof s.progress === 'number' ? +s.progress.toFixed(2) : null, sk: s && typeof s.skelScale === 'number' ? +s.skelScale.toFixed(2) : null, cm: s && typeof s.colorMix === 'number' ? +s.colorMix.toFixed(2) : null, pos: pos ? [pos.x, pos.y, pos.z].map((v) => +v.toFixed(1)) : null };
}).catch(() => null);

const capture = async () => {
  try {
    const r = await f.evaluate(async (w) => {
      if (typeof window.captureFrame !== 'function') return null;
      const c = await window.captureFrame({ width: w, height: w, supersample: 1 });
      return c && c.data ? { w: c.width, h: c.height, data: c.data } : null;
    }, W);
    if (!r) return null;
    const buf = Buffer.from(r.data, 'base64');
    if (buf.length < r.w * r.h * 4) return null;
    return { w: r.w, h: r.h, buf };
  } catch (e) { return null; }
};
const stat = (cap) => {
  if (!cap || !cap.buf) return { luma: -1, lit: -1, grain: -1, sat: -1 };
  const { w, h, buf } = cap; let s = 0, n = 0, hit = 0, sat = 0, hs = 0;
  let sum = 0, sum2 = 0;
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) {
    const i = (w * y + x) << 2;
    const r = buf[i], g = buf[i + 1], b2 = buf[i + 2];
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b2;
    s += l; n++; if (l > 12) hit++;
    const mx = Math.max(r, g, b2), mn = Math.min(r, g, b2);
    if (mx - mn > 25) hs++;
    sat += mx - mn;
    sum += l; sum2 += l * l;
  }
  const mean = sum / n;
  const varr = Math.max(0, sum2 / n - mean * mean);
  return { luma: +mean.toFixed(1), lit: +(hit / n).toFixed(3), grain: +Math.sqrt(varr).toFixed(2), sat: +(sat / n).toFixed(1), color: +(hs / n).toFixed(3) };
};
const save = (cap, file) => {
  if (!cap || !cap.buf) return;
  const png = new PNG({ width: cap.w, height: cap.h });
  for (let y = 0; y < cap.h; y++) for (let x = 0; x < cap.w; x++) {
    const i = (cap.w * y + x) << 2;
    png.data[i] = cap.buf[i]; png.data[i + 1] = cap.buf[i + 1]; png.data[i + 2] = cap.buf[i + 2]; png.data[i + 3] = 255;
  }
  fs.writeFileSync(file, PNG.sync.write(png));
};

const t0 = Date.now();
const seen = {};
const rows = [];
for (let i = 0; i < SECS * 2; i++) {
  const wait = i * 500 - (Date.now() - t0);
  if (wait > 0) await p.waitForTimeout(wait);
  const vs = await vstate();
  if (!vs || !vs.ph) continue;
  const cap = await capture();
  const m = stat(cap);
  rows.push({ t: +(i * 0.5).toFixed(1), ...vs, ...m });
  if (!seen[vs.ph]) {
    seen[vs.ph] = 1;
    save(cap, `scripts/_phase-${TAG}-${vs.ph}.png`);
    console.log('PHASEFIRST', vs.ph, JSON.stringify({ ...vs, ...m }));
  }
  if (i % 2 === 0) console.log(`t=${(i * 0.5).toFixed(0)}s ph=${vs.ph} p=${vs.p} sk=${vs.sk} cm=${vs.cm} luma=${m.luma} lit=${m.lit} grain=${m.grain} sat=${m.sat} color=${m.color} pos=${vs.pos ? vs.pos.join(',') : '-'}`);
  if (seen.L4 && vs.ph === 'L4' && (Date.now() - t0) > 30000) break;
}
console.log('SEEN', JSON.stringify(Object.keys(seen)));
fs.writeFileSync(`scripts/_phase-${TAG}-rows.json`, JSON.stringify(rows, null, 1));
await b.close();
