// 审计：保存机位是否真的透传到 viewer（?camera=）+ 海报同源 NCC + 当前相机距离
// 用法：SCENE=雅鹿展台 node scripts/_probe-camera-applied.mjs
import { chromium } from 'playwright';

const SCENE = process.env.SCENE || '雅鹿展台';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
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
const read = () => f.evaluate(() => {
  try {
    var q = new URLSearchParams(location.search);
    var cam = q.get('camera');
    var g = (typeof getApplication === 'function') ? getApplication() : null;
    var comp = g && g.root ? g.root.findComponents('camera')[0] : null;
    var pos = (comp && comp.entity) ? comp.entity.getPosition() : null;
    var hint = window.__wbViewHint ? window.__wbViewHint.state() : null;
    return {
      cameraArg: !!cam,
      camLen: cam ? cam.length : 0,
      camJson: cam ? cam.slice(0, 400) : null,
      pos: pos ? [+pos.x.toFixed(2), +pos.y.toFixed(2), +pos.z.toFixed(2)] : null,
      hint: hint ? { ncc: hint.ncc, hinted: hint.hinted, reason: hint.reason } : null
    };
  } catch (e) { return { err: String(e).slice(0, 100) }; }
}).catch(() => null);
let s = null;
for (let i = 0; i < 80; i++) {
  await p.waitForTimeout(400);
  s = await read();
  if (s && s.hint && (s.hint.ncc !== null || s.hint.reason === 'no-poster')) break;
}
console.log('AUDIT', JSON.stringify(s));
await b.close();
