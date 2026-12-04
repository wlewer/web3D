import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(5000);
let card=null; for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText().catch(()=>'')) .includes('江山如此多娇')) { card=c; break; }
for (let i=0;i<40&&!card;i++){ await p.mouse.wheel(0,3000); await p.waitForTimeout(700); for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText().catch(()=>'')) .includes('江山如此多娇')) { card=c; break; } }
await card.click();
let f=null; for (let i=0;i<300&&!f;i++){ await p.waitForTimeout(250); f=p.frames().find(fr=>/supersplat-viewer26/.test(fr.url()))||null; }
await p.waitForTimeout(15000);
const out = await f.evaluate(() => {
  const app = (typeof getApplication === 'function' ? getApplication : window.getApplication)();
  const gs = app.root.findComponents('gsplat') || [];
  const mats = window.__wbOctreeFxMaterials ? window.__wbOctreeFxMaterials() : [];
  const info = gs.map((c, i) => {
    const r = c._renderer || c.renderer || null;
    let name = null, matName = null, sameMat = null, vs = null, usesChunks = null;
    try { name = r ? (r.constructor && r.constructor.name) : null; } catch (e) {}
    try { if (r && r._material) { matName = r._material.name; sameMat = mats.indexOf(r._material); const d = r._material.shader && r._material.shader.definition; vs = d ? String(d.vshader || d.vs || '').slice(0, 40) : null; usesChunks = !!(r._material.shader && r._material.shader.chunks); } } catch (e) {}
    return { i, compKeys: Object.keys(c).filter(k => /render|_renderer|gsplat/i.test(k)).slice(0, 8), renderer: name, matName, matInFxMats: sameMat, vsHead: vs, usesChunks };
  });
  let dev = null; try { dev = app.graphicsDevice.isWebGPU ? 'WebGPU' : 'WebGL2'; } catch (e) {}
  return { device: dev, mats: mats.length, gsplats: gs.length, info };
});
console.log(JSON.stringify(out, null, 1));
await b.close();
