// 真·模型 30 秒+ 观察：直开引擎页（无海报/无父页遮挡），m25 密集盒自动取景，
// 用 window.captureFrame 直接取画布像素，保存 5/10/15/20/25/30/35s 真帧。
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import fs from 'node:fs';

const CONTENT = process.env.CONTENT;   // 必填：/static-models/.../lod-meta.json 或 .sog
const TAG = process.env.TAG || 'model';
const SECS = Number(process.env.SECS || 35);
const W = 420;
if (!CONTENT) { console.log('NEED CONTENT'); process.exit(2); }

const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1200, height: 800 } })).newPage();
const errs = [];
p.on('console', (m) => { if (/Failed to compile|ERROR: 0:|undeclared identifier/i.test(m.text())) errs.push(m.text().slice(0, 200)); });
p.on('pageerror', (e) => { const s = String(e); if (!/renderNextFrame/.test(s)) errs.push('[pageerror] ' + s.slice(0, 200)); });

const url = 'http://localhost:5173/app/supersplat-viewer26/index.html?wb=1&content=' + encodeURIComponent(CONTENT);
await p.goto(url, { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(1500);

const vstate = () => p.evaluate(() => {
  const out = {};
  try {
    const app = getApplication();
    const cam = app.root.findComponents('camera')[0];
    const pos = cam && cam.entity ? cam.entity.getPosition() : null;
    if (pos) out.pos = [pos.x, pos.y, pos.z].map((v) => +v.toFixed(1));
    out.fov = cam && cam.camera ? +cam.camera.fov.toFixed(1) : null;
    const oc = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
    const sk = window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null;
    const s = oc || sk;
    out.ph = s ? s.phase : null;
    out.p = s && typeof s.progress === 'number' ? +s.progress.toFixed(2) : null;
    out.sk = s && typeof s.skelScale === 'number' ? +s.skelScale.toFixed(2) : null;
    out.cnt = s ? s.count : null;
    out.cls = document.body.className;
    const sb = window.__wbSceneBound;
    if (sb && typeof sb.center === 'object' && sb.center) {
      out.sb = { c: [sb.center.x, sb.center.y, sb.center.z].map((v) => +v.toFixed(1)), r: +Number(sb.halfExtents ? Math.hypot(sb.halfExtents.x, sb.halfExtents.y, sb.halfExtents.z) : 0).toFixed(1) };
    }
  } catch (e) { out.err = String(e).slice(0, 80); }
  return out;
}).catch((e) => ({ err: String(e).slice(0, 80) }));

const capture = async () => {
  try {
    const r = await p.evaluate(async (w) => {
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
  if (!cap || !cap.buf) return { luma: -1, lit: -1 };
  const { w, h, buf } = cap; let s = 0, n = 0, hit = 0;
  for (let y = 0; y < h; y += 3) for (let x = 0; x < w; x += 3) {
    const i = (w * y + x) << 2;
    const l = 0.2126 * buf[i] + 0.7152 * buf[i + 1] + 0.0722 * buf[i + 2];
    s += l; n++; if (l > 12) hit++;
  }
  return { luma: +(s / n).toFixed(1), lit: +(hit / n).toFixed(3) };
};
const save = (cap, file) => {
  if (!cap || !cap.buf) return;
  const png = new PNG({ width: cap.w, height: cap.h });
  for (let y = 0; y < cap.h; y++) for (let x = 0; x < cap.w; x++) {
    const si = (cap.w * y + x) << 2, di = si;
    png.data[di] = cap.buf[si]; png.data[di + 1] = cap.buf[si + 1]; png.data[di + 2] = cap.buf[si + 2]; png.data[di + 3] = 255;
  }
  fs.writeFileSync(file, PNG.sync.write(png));
};

const t0 = Date.now();
const rows = [];
for (let t = 1; t <= SECS; t++) {
  const wait = t * 1000 - (Date.now() - t0);
  if (wait > 0) await p.waitForTimeout(wait);
  const [vs, cap] = await Promise.all([vstate(), capture()]);
  const m = stat(cap);
  rows.push({ t, ...vs, luma: m.luma, lit: m.lit });
  console.log(`t=${t}s ph=${vs.ph} p=${vs.p} sk=${vs.sk} cnt=${vs.cnt} fov=${vs.fov} pos=${vs.pos ? vs.pos.join(',') : '-'} sb=${vs.sb ? JSON.stringify(vs.sb) : '-'} luma=${m.luma} lit=${m.lit}`);
  if ([5, 10, 15, 20, 25, 30, 35].includes(t)) save(cap, `scripts/_model-${TAG}-${t}s.png`);
}
const late = rows.filter((r) => r.t >= Math.max(10, SECS - 10));
const ok = late.every((r) => r.lit >= 0.2) && errs.length === 0;
console.log('SUMMARY', JSON.stringify({ tag: TAG, lateOk: late.every((r) => r.lit >= 0.2), finalLuma: rows[rows.length - 1].luma, finalLit: rows[rows.length - 1].lit, errs: errs.slice(0, 3) }));
console.log(ok ? 'RESULT PASS' : 'RESULT FAIL');
fs.writeFileSync(`scripts/_model-${TAG}-rows.json`, JSON.stringify(rows, null, 1));
await b.close();
process.exit(ok ? 0 : 1);
