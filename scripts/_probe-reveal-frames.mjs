// 判定演出期是否“冻结”：逐相位记录 m15 frames（渲染帧计数）与 m27 liveSplats
// 用法：SCENE=雅鹿展台 DUR=8 node scripts/_probe-reveal-frames.mjs
import { chromium } from 'playwright';

const SCENE = process.env.SCENE || '雅鹿展台';
const DUR = process.env.DUR || '8';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const ctx = await b.newContext({ viewport: { width: 1300, height: 850 } });
await ctx.addInitScript((d) => { try { localStorage.setItem('wb:fxdur', d); } catch (e) { } }, DUR);
const p = await ctx.newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);
await p.mouse.move(700, 500);
let card = null;
for (let i = 0; i < 16 && !card; i++) {
  for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText()).includes(SCENE)) { card = c; break; }
  if (!card) { await p.mouse.wheel(0, 3000); await p.waitForTimeout(700); }
}
if (!card) { console.log('FAIL NO_CARD'); await b.close(); process.exit(2); }
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
let f = null;
for (let i = 0; i < 300 && !f; i++) { await p.waitForTimeout(150); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('FAIL NO_FRAME'); await b.close(); process.exit(2); }
const posterGone = () => p.evaluate(() => {
  const el = document.querySelector('.sg-modal-poster');
  if (!el) return true;
  const cs = getComputedStyle(el);
  return cs.display === 'none' || cs.visibility === 'hidden' || +Number(cs.opacity) <= 0.02;
}).catch(() => false);
for (let i = 0; i < 160 && !(await posterGone()); i++) await p.waitForTimeout(250);
await p.locator('[aria-label="Replay L1 to L4 reveal"]').waitFor({ state: 'visible', timeout: 20000 }).catch(() => { });
await p.locator('[aria-label="Replay L1 to L4 reveal"]').click();
const read = () => f.evaluate(() => {
  try {
    const oc = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
    const sk = window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null;
    const st = (oc && oc.count > 0 && oc.phase) ? oc : sk;
    var info = { ph: st && st.phase, frames: sk ? sk.frames : null, live: oc ? oc.liveSplats : null };
    try {
      var g = (typeof getApplication === 'function') ? getApplication() : null;
      var comps = g && g.root ? g.root.findComponents('gsplat') : [];
      info.n = comps.length;
      var allCams = [];
      try { allCams = g.root.findComponents('camera') || []; } catch (e3) { }
      info.nCam = allCams.length;
      info.cams = allCams.map(function (cc) {
        try {
          var p3 = cc.entity.getPosition();
          return [cc.entity.name, +p3.x.toFixed(1), +p3.y.toFixed(1), +p3.z.toFixed(1), cc.camera ? +Number(cc.camera.fov).toFixed(1) : null];
        } catch (e4) { return [cc.entity ? cc.entity.name : '?']; }
      });
      var camC = allCams[0] || null;
      if (camC && camC.camera) {
        info.hf = camC.camera.horizontalFov;
        info.fov = +Number(camC.camera.fov).toFixed(2);
        info.ar = +Number(camC.camera.aspectRatio).toFixed(3);
        info.arMode = camC.camera.aspectRatioMode;
        info.vflag = (window.__wbVerticalFov ? window.__wbVerticalFov() : null);
      }
      var ent = comps[0] && comps[0].entity;
      if (ent) {
        var r = ent.getLocalEulerAngles();
        var s = ent.getLocalScale();
        var p2 = ent.getLocalPosition();
        info.rot = [+r.x.toFixed(1), +r.y.toFixed(1), +r.z.toFixed(1)];
        try {
          var wt = ent.getWorldTransform();
          var wq = wt.getRotation();
          var we = wq.getEulerAngles();
          info.wrot = [+we.x.toFixed(1), +we.y.toFixed(1), +we.z.toFixed(1)];
        } catch (e5) { info.wrot = null; }
        info.scale = [+s.x.toFixed(2), +s.y.toFixed(2), +s.z.toFixed(2)];
        info.lpos = [+p2.x.toFixed(2), +p2.y.toFixed(2), +p2.z.toFixed(2)];
      }
    } catch (e) { info.err = String(e).slice(0, 60); }
    return info;
  } catch (e) { return null; }
}).catch(() => null);
let prev = '', lastF = null, sample = [];
for (let i = 0; i < 100; i++) {
  await p.waitForTimeout(120);
  const s = await read();
  if (!s) continue;
  const dF = (s.frames != null && lastF != null) ? (s.frames - lastF) : null;
  if (s.frames != null) lastF = s.frames;
  if (s.ph !== prev) { console.log('T', (i * 0.12).toFixed(2), '→', s.ph, 'frames=', s.frames, 'dF=', dF, 'ent=', s.n, 'rot=', JSON.stringify(s.rot), 'scale=', JSON.stringify(s.scale), 'lpos=', JSON.stringify(s.lpos), 'hf=', s.hf, 'fov=', s.fov, 'ar=', s.ar, 'arMode=', s.arMode, 'vflag=', s.vflag, 'nCam=', s.nCam, 'cams=', JSON.stringify(s.cams), 'wrot=', JSON.stringify(s.wrot)); prev = s.ph; }
  if (['L1', 'L2', 'L3', 'L4'].includes(s.ph)) sample.push({ ph: s.ph, frames: s.frames });
  if (s.ph === 'L4' && sample.filter((x) => x.ph === 'L4').length > 10) break;
}
const agg = {};
for (const x of sample) { const a = agg[x.ph] || (agg[x.ph] = { min: x.frames, max: x.frames, n: 0 }); a.min = Math.min(a.min, x.frames); a.max = Math.max(a.max, x.frames); a.n++; }
console.log('FRAMES_PER_PHASE', JSON.stringify(agg));
await b.close();
