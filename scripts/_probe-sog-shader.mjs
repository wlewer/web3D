// 复现 SOG 路线着色器编译错误 + 检查 chunk 声明顺序（uWbColorMix 是否在 corner 之前声明）
import { chromium } from 'playwright';
const SCENE = process.env.SCENE || '雅居展台';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
const logs = [];
p.on('console', m => { const t = m.text(); if (/shader|uWb|ERROR|wb:reveal|wb:octree/i.test(t)) logs.push('[' + m.type() + '] ' + t.slice(0, 400)); });
p.on('pageerror', e => logs.push('[pageerror] ' + String(e).slice(0, 300)));
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3500);
await p.mouse.move(650, 450);
let card = null;
for (let i = 0; i < 20 && !card; i++) {
  for (const c of await p.locator('.showcase-card').all()) {
    if ((await c.innerText()).includes(SCENE)) { card = c; break; }
  }
  if (!card) { await p.mouse.wheel(0, 4000); await p.waitForTimeout(1200); }
}
if (!card) { console.log('NO_CARD'); await b.close(); process.exit(1); }
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
let f = null;
for (let i = 0; i < 160 && !f; i++) { await p.waitForTimeout(250); f = p.frames().find(fr => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('NO_VIEWER_FRAME'); await b.close(); process.exit(1); }
await p.waitForTimeout(12000);
const inspect = await f.evaluate(() => {
  const out = { device: null, order: null, err: null, mats: [] };
  try {
    const app = getApplication();
    const dev = app.graphicsDevice;
    out.device = dev.deviceType + ' / ' + (dev.isWebGPU ? 'webgpu' : 'webgl');
    const sc = (typeof ShaderChunks !== 'undefined') ? ShaderChunks.get(dev) : null;
    const chunk = sc && sc.get ? sc.get('gsplatVS') : null;
    const corner = sc && sc.get ? sc.get('gsplatCornerVS') : null;
    if (typeof chunk === 'string') {
      out.order = {
        mainDecl: chunk.indexOf('uniform float uWbColorMix'),
        commonInclude: chunk.indexOf('#include "gsplatCommonVS"'),
        discardVec: chunk.indexOf('mediump vec4 discardVec')
      };
    }
    out.cornerHasUniform = (typeof corner === 'string') ? corner.indexOf('uniform float uWbColorMix') : 'no-chunk';
    const mats = app.root.findComponents('render');
    for (const rc of mats) for (const m of (rc.meshInstances || [])) {
      const mat = m.material; if (!mat) continue;
      const glsl = mat.shaderChunks && mat.shaderChunks.glsl;
      const hasVS = glsl && typeof glsl.get === 'function' ? (glsl.get('gsplatVS') || '').indexOf('uWbColorMix') : -1;
      out.mats.push({ name: mat.name, chroma: mat.chunks || null, vsHasMix: hasVS });
      if (out.mats.length > 6) break;
    }
  } catch (e) { out.err = String(e); }
  return out;
});
const box = await p.locator('iframe').last().boundingBox();
await p.screenshot({ path: 'scripts/_sog-shader.png', clip: { x: box.x + 2, y: box.y + 2, width: box.width - 4, height: box.height - 4 } });
console.log('INSPECT', JSON.stringify(inspect, null, 1));
console.log('LOGS(' + logs.length + ')');
for (const l of logs.slice(0, 40)) console.log(l);
await b.close();
