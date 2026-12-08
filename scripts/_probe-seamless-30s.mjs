// 海报→模型无缝衔接：≥30 秒逐秒观察
//   · 父页海报状态（opacity/display）——证明海报何时真正撤下
//   · window.captureFrame 直接抓画布像素（不受父页海报遮挡）——真实模型亮度/覆盖率
//   · 保存 5/10/15/20/25/30/35s 的画布帧（真模型）与整窗截图（含海报状态）
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import fs from 'node:fs';

const SCENE = process.env.SCENE || '雅鹿展台';
const TAG = process.env.TAG || SCENE;
const SECS = Number(process.env.SECS || 35);
const W = 384;
// 可选：CAM="px,py,pz,tx,ty,tz" —— 在第 6 秒把机位移到指定取景（用于库机位不正的模型取真效果帧）
const CAM = (process.env.CAM || '').split(',').map(Number);

const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
const errs = [];
p.on('console', (m) => { if (/Failed to compile|ERROR: 0:|undeclared identifier/i.test(m.text())) errs.push(m.text().slice(0, 200)); });
p.on('pageerror', (e) => { const s = String(e); if (!/renderNextFrame/.test(s)) errs.push('[pageerror] ' + s.slice(0, 200)); });

await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);
let card = null;
for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText()).includes(SCENE)) { card = c; break; }
if (!card) { console.log('NO_CARD'); await b.close(); process.exit(2); }
const t0 = Date.now();
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
let f = null;
for (let i = 0; i < 200 && !f; i++) { await p.waitForTimeout(250); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('NO_VIEWER_FRAME'); await b.close(); process.exit(2); }
const box = await p.locator('iframe').last().boundingBox();
const clip = { x: box.x + 2, y: box.y + 2, width: box.width - 4, height: box.height - 4 };

const poster = () => p.evaluate(() => {
  const el = document.querySelector('.sg-modal-poster');
  if (!el) return { present: false };
  const cs = getComputedStyle(el);
  return { present: true, op: +Number(cs.opacity).toFixed(3), disp: cs.display, vis: cs.visibility, fading: /fading/.test(el.className) };
});

const vstate = () => f.evaluate(() => {
  const out = {};
  try {
    const oc = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
    const sk = window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null;
    const s = oc || sk;
    out.ph = s ? s.phase : null;
    out.p = s && typeof s.progress === 'number' ? +s.progress.toFixed(2) : null;
    out.sk = s && typeof s.skelScale === 'number' ? +s.skelScale.toFixed(2) : null;
    out.cm = s && typeof s.colorMix === 'number' ? +s.colorMix.toFixed(2) : null;
    out.cnt = s ? s.count : null;
    out.cls = document.body.className;
    const app = getApplication();
    const cam = app.root.findComponents('camera')[0];
    const pos = cam && cam.entity ? cam.entity.getPosition() : null;
    if (pos) out.pos = [pos.x, pos.y, pos.z].map((v) => +v.toFixed(1));
    out.fov = cam && cam.camera ? +cam.camera.fov.toFixed(1) : null;
  } catch (e) { out.err = String(e).slice(0, 80); }
  return out;
}).catch((e) => ({ err: String(e).slice(0, 80) }));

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
  } catch (e) { return { err: String(e).slice(0, 80) }; }
};

const stat = (cap) => {
  if (!cap || !cap.buf) return { luma: -1, lit: -1 };
  const { w, h, buf } = cap;
  let s = 0, n = 0, hit = 0;
  for (let y = 0; y < h; y += 3) for (let x = 0; x < w; x += 3) {
    const i = (w * y + x) << 2;
    const l = 0.2126 * buf[i] + 0.7152 * buf[i + 1] + 0.0722 * buf[i + 2];
    s += l; n++; if (l > 12) hit++;
  }
  return { luma: +(s / n).toFixed(1), lit: +(hit / n).toFixed(3) };
};

const saveCanvas = (cap, file) => {
  if (!cap || !cap.buf) return;
  const png = new PNG({ width: cap.w, height: cap.h });
  for (let y = 0; y < cap.h; y++) for (let x = 0; x < cap.w; x++) {
    const si = (cap.w * y + x) << 2, di = (cap.w * y + x) << 2;
    png.data[di] = cap.buf[si]; png.data[di + 1] = cap.buf[si + 1]; png.data[di + 2] = cap.buf[si + 2]; png.data[di + 3] = 255;
  }
  fs.writeFileSync(file, PNG.sync.write(png));
};

let posterGoneAt = null;
let firstLitAt = null;
const rows = [];
for (let t = 1; t <= SECS; t++) {
  const wait = t * 1000 - (Date.now() - t0);
  if (wait > 0) await p.waitForTimeout(wait);
  const [ps, vs, cap] = await Promise.all([poster(), vstate(), capture()]);
  const m = stat(cap);
  if (CAM.length === 6 && t === 6) {
    try {
      await f.evaluate((c) => {
        window.postMessage({ type: 'restore-camera', content: { position: [c[0], c[1], c[2]], target: [c[3], c[4], c[5]] } }, '*');
      }, CAM);
      console.log('CAM_APPLIED', CAM.join(','));
    } catch (e) { console.log('CAM_ERR', String(e).slice(0, 120)); }
  }
  if (!ps.present || ps.op <= 0.01 || ps.disp === 'none' || ps.vis === 'hidden') {
    if (posterGoneAt === null && t >= 2) posterGoneAt = t;
  }
  if (m.lit >= 0.2 && firstLitAt === null) firstLitAt = t;
  rows.push({ t, poster: ps.present ? ps.op : 'none', disp: ps.disp, ph: vs.ph, p: vs.p, sk: vs.sk, cm: vs.cm, fov: vs.fov, pos: vs.pos ? vs.pos.join(',') : null, luma: m.luma, lit: m.lit, cls: vs.cls });
  console.log(`t=${t}s poster=${ps.present ? ps.op : 'none'}/${ps.disp || '-'} ph=${vs.ph} p=${vs.p} sk=${vs.sk} cm=${vs.cm} fov=${vs.fov} pos=${vs.pos ? vs.pos.join(',') : '-'} luma=${m.luma} lit=${m.lit}`);
  if ([5, 10, 15, 20, 25, 30, 35].includes(t)) {
    saveCanvas(cap, `scripts/_seam-${TAG}-${t}s.png`);
    await p.screenshot({ path: `scripts/_seamwin-${TAG}-${t}s.png`, clip });
  }
}

const late = rows.filter((r) => r.t >= Math.max(10, SECS - 10));
const litOk = late.filter((r) => r.lit >= 0.2).length;
const pass = {
  posterGoneBy10s: posterGoneAt !== null && posterGoneAt <= 10,
  canvasLitLate: litOk === late.length,
  finalLuma: rows[rows.length - 1].luma,
  finalLit: rows[rows.length - 1].lit,
  compileErrors: errs.length
};
console.log('SUMMARY', JSON.stringify({ scene: SCENE, posterGoneAt, firstLitAt, pass, errs: errs.slice(0, 3) }));
const ok = pass.posterGoneBy10s && pass.canvasLitLate && pass.compileErrors === 0 && pass.finalLit >= 0.2;
console.log(ok ? 'RESULT PASS' : 'RESULT FAIL');
fs.writeFileSync(`scripts/_seam-${TAG}-rows.json`, JSON.stringify(rows, null, 1));
await b.close();
process.exit(ok ? 0 : 1);
