// 钉在 L2：列出 iframe 内所有 canvas 与中心点顶层元素，并同时拍整页/画布
// 用法：SCENE=雅鹿展台 node scripts/_probe-layer.mjs
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import fs from 'node:fs';

const SCENE = process.env.SCENE || '雅鹿展台';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const ctx = await b.newContext({ viewport: { width: 1300, height: 850 } });
await ctx.addInitScript(() => { try { localStorage.setItem('wb:fxdur', '8'); } catch (e) { } });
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
  return cs.display === 'none' || +Number(cs.opacity) <= 0.02;
}).catch(() => false);
for (let i = 0; i < 160 && !(await posterGone()); i++) await p.waitForTimeout(250);
await p.locator('[aria-label="Replay L1 to L4 reveal"]').waitFor({ state: 'visible', timeout: 20000 }).catch(() => { });
await p.locator('[aria-label="Replay L1 to L4 reveal"]').click();
const phase = () => f.evaluate(() => {
  try {
    const oc = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
    const sk = window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null;
    const st = (oc && oc.count > 0 && oc.phase) ? oc : sk;
    return st ? st.phase : '';
  } catch (e) { return ''; }
}).catch(() => '');
for (let i = 0; i < 100; i++) { await p.waitForTimeout(100); if ((await phase()) === 'L2') break; }
const hold = await f.evaluate(() => { try { return window.__wbSkeleton && window.__wbSkeleton.holdAt ? window.__wbSkeleton.holdAt(0.2) : false; } catch (e) { return String(e); } });
console.log('HOLD_L2', hold);
await p.waitForTimeout(1200);
const bg = await f.evaluate(() => {
  const out = [];
  let el = document.getElementById('application-canvas');
  for (let i = 0; i < 6 && el; i++) {
    const s = getComputedStyle(el);
    out.push({ tag: el.tagName, id: el.id || '', cls: (el.className || '').toString().slice(0, 40), bgImg: (s.backgroundImage || '').slice(0, 120), bgCol: s.backgroundColor, op: s.opacity });
    el = el.parentElement;
  }
  const imgs = Array.from(document.querySelectorAll('img')).slice(0, 5).map((im) => ({ src: (im.currentSrc || im.src || '').slice(-60), w: im.naturalWidth, h: im.naturalHeight, disp: getComputedStyle(im).display, op: getComputedStyle(im).opacity }));
  return { chain: out, imgs };
});
console.log('BG', JSON.stringify(bg));
const layers = await f.evaluate(() => {
  const cs = Array.from(document.querySelectorAll('canvas')).map((c) => {
    const r = c.getBoundingClientRect();
    const s = getComputedStyle(c);
    return { id: c.id, cls: c.className, w: Math.round(r.width), h: Math.round(r.height), z: s.zIndex, filter: s.filter.slice(0, 40), display: s.display, op: s.opacity };
  });
  const cx = Math.floor(innerWidth / 2), cy = Math.floor(innerHeight / 2);
  const top = document.elementFromPoint(cx, cy);
  return { canvases: cs, top: top ? { tag: top.tagName, id: top.id, cls: (top.className || '').toString().slice(0, 60) } : null, phase: (window.__wbPhase || {}).phase };
});
console.log('LAYERS', JSON.stringify(layers));
const box = await p.locator('iframe').last().boundingBox();
const clip = box ? { x: box.x + 2, y: box.y + 2, width: box.width - 4, height: box.height - 4 } : undefined;
if (clip) fs.writeFileSync('scripts/_layer-page-L2.png', await p.screenshot({ clip }));
const cap = await f.evaluate(async () => { try { const c = await window.captureFrame({ width: 320, height: 320, supersample: 1 }); return c && c.data ? { w: c.width, h: c.height, data: c.data } : null; } catch (e) { return null; } });
if (cap) { const png = new PNG({ width: cap.w, height: cap.h }); png.data = Buffer.from(cap.data, 'base64'); fs.writeFileSync('scripts/_layer-canvas-L2.png', PNG.sync.write(png)); }
console.log('CAPS', !!clip, !!cap);
await b.close();
