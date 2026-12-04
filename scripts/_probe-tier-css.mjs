// CSS 调色层级验收（整页截图，含合成滤镜）
// ★ captureFrame 只读画布像素，CSS filter 在合成阶段，所以必须用 p.screenshot。
// ★ 只对「保存机位已生效」的模型做观感判断（先看 _probe-camera-applied）。
// 流程：普通入口 → 等海报撤下 → 点真实 ▶ → 每层等 200ms（让 m33 应用档位）再截图。
// 用法：SCENE=雅鹿展台 DUR=8 node scripts/_probe-tier-css.mjs
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import fs from 'node:fs';

const SCENE = process.env.SCENE || '雅鹿展台';
const DUR = process.env.DUR || '8';
const TAG = process.env.TAG || 'css';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const ctx = await b.newContext({ viewport: { width: 1300, height: 850 } });
await ctx.addInitScript((d) => { try { localStorage.setItem('wb:fxdur', d); } catch (e) { } }, DUR);
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 140)));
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
const phase = () => f.evaluate(() => {
  try {
    const oc = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
    const sk = window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null;
    const st = (oc && oc.count > 0 && oc.phase) ? oc : sk;
    var g = (typeof getApplication === 'function') ? getApplication() : null;
    var comp = (g && g.root) ? g.root.findComponents('camera')[0] : null;
    var pos = (comp && comp.entity) ? comp.entity.getPosition() : null;
    var fwd = (comp && comp.entity && comp.entity.forward) ? comp.entity.forward : null;
    var poster = null;
    try {
      var el = window.parent.document.querySelector('.sg-modal-poster');
      if (el) { var cs = window.parent.getComputedStyle(el); poster = { op: +Number(cs.opacity).toFixed(2), disp: cs.display }; }
      else poster = 'none';
    } catch (e) { poster = 'err'; }
    return st ? {
      ph: st.phase,
      grade: (window.__wbStageLook && window.__wbStageLook.state) ? window.__wbStageLook.state().grade : null,
      cam: pos ? [+pos.x.toFixed(2), +pos.y.toFixed(2), +pos.z.toFixed(2)] : null,
      fwd: fwd ? [+fwd.x.toFixed(2), +fwd.y.toFixed(2), +fwd.z.toFixed(2)] : null,
      hfov: (comp && comp.camera) ? +Number(comp.camera.fov).toFixed(2) : null,
      poster: poster,
      inner: (function () {
        var out = {};
        ['poster', 'loadingWrap'].forEach(function (id) {
          var el = document.getElementById(id);
          out[id] = el ? (getComputedStyle(el).display + '/' + (+Number(getComputedStyle(el).opacity).toFixed(2))) : 'none';
        });
        return out;
      })()
    } : null;
  } catch (e) { return null; }
}).catch(() => null);
for (let i = 0; i < 160 && !(await posterGone()); i++) await p.waitForTimeout(250);
console.log('POSTER_GONE', await posterGone());
const badge = p.locator('[aria-label^="Render mode"]');
const replay = p.locator('[aria-label="Replay L1 to L4 reveal"]');
try { await replay.waitFor({ state: 'visible', timeout: 20000 }); } catch (e) { }
console.log('REPLAY_VISIBLE', await replay.isVisible().catch(() => false));
await replay.click();
const box = await p.locator('iframe').last().boundingBox();
const clip = box ? { x: box.x + 2, y: box.y + 2, width: box.width - 4, height: box.height - 4 } : undefined;
function statPng(buf) {
  const png = PNG.sync.read(buf);
  const W = png.width, H = png.height;
  const x0 = Math.floor(W * 0.2), x1 = Math.floor(W * 0.8), y0 = Math.floor(H * 0.2), y1 = Math.floor(H * 0.8);
  let n = 0, sl = 0, ss = 0, sw = 0, gray = 0;
  for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) {
    const i = (W * y + x) << 2;
    const r = png.data[i], g = png.data[i + 1], bb = png.data[i + 2];
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * bb;
    const c = Math.max(r, g, bb) - Math.min(r, g, bb);
    sl += l; ss += c; sw += (r - bb); n++;
    if (c < 6 && l > 12) gray++;
  }
  return { luma: +(sl / n).toFixed(1), sat: +(ss / n).toFixed(1), warm: +(sw / n).toFixed(1), gray: +(gray / n).toFixed(3) };
}
const metrics = {};
for (let i = 0; i < 400; i++) {
  await p.waitForTimeout(110);
  const s = await phase();
  if (!s || !['L1', 'L2', 'L3', 'L4'].includes(s.ph) || metrics[s.ph]) continue;
  await p.waitForTimeout(200);              // 让 m33 的 100ms 轮询应用本层档位
  const s2 = await phase();
  if (!s2 || s2.ph !== s.ph) continue;
  {
    // ★ 每层现算 iframe 包围盒：父页布局若在演出中变化，固定 clip 会拍成“局部放大”假象
    const bb = await p.locator('iframe').last().boundingBox().catch(() => null);
    const c = bb ? { x: bb.x + 2, y: bb.y + 2, width: bb.width - 4, height: bb.height - 4 } : clip;
    if (c) {
      const buf = await p.screenshot({ clip: c });
      fs.writeFileSync(`scripts/_css-${TAG}-${s.ph}.png`, buf);
      // ★ 同时抓画布像素：区分「渲染内容变了」vs「被某层覆盖」
      try {
        const cap = await f.evaluate(async () => {
          try { const c2 = await window.captureFrame({ width: 320, height: 320, supersample: 1 }); return c2 && c2.data ? { w: c2.width, h: c2.height, data: c2.data } : null; } catch (e) { return null; }
        });
        if (cap) {
          const png = new PNG({ width: cap.w, height: cap.h });
          png.data = Buffer.from(cap.data, 'base64');
          fs.writeFileSync(`scripts/_cap-${TAG}-${s.ph}.png`, PNG.sync.write(png));
        }
      } catch (e) { /* ignore */ }
      metrics[s.ph] = statPng(buf);
      metrics[s.ph].grade = s2.grade;
      metrics[s.ph].cam = s2.cam;
      metrics[s.ph].fwd = s2.fwd;
      metrics[s.ph].hfov = s2.hfov;
      metrics[s.ph].box = bb ? [Math.round(bb.x), Math.round(bb.y), Math.round(bb.width), Math.round(bb.height)] : null;
      metrics[s.ph].poster = s2.poster;
      metrics[s.ph].inner = s2.inner;
      console.log('SNAP', s.ph, JSON.stringify(metrics[s.ph]));
    }
  }
  if (s.ph === 'L4') break;
}
console.log('METRICS', JSON.stringify(metrics));
console.log('ERRS', JSON.stringify(errs.slice(0, 2)));
const ok4 = ['L1', 'L2', 'L3', 'L4'].every((k) => !!metrics[k]);
const okGray = ok4 && metrics.L1.gray > metrics.L2.gray && metrics.L1.gray > metrics.L3.gray;
const okColor = ok4 && metrics.L3.sat > metrics.L1.sat + 2;
const okWarm = ok4 && metrics.L2.warm > metrics.L4.warm;
console.log((ok4 && okGray && okColor && okWarm && errs.length === 0) ? 'PASS' : `FAIL(${JSON.stringify({ ok4, okGray, okColor, okWarm })})`);
await b.close();
process.exit((ok4 && okGray && okColor && okWarm && errs.length === 0) ? 0 : 1);
