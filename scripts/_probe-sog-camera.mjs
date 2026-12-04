import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport:{width:1440,height:860} })).newPage();
await p.goto('http://localhost:5173/app/streamed-sog/', { waitUntil:'domcontentloaded' });
await p.waitForTimeout(6000);
const t = p.getByText('北京十三陵水库纪念碑', { exact:true }).first();
const box = await t.boundingBox();
await p.mouse.move(box.x + box.width/2, box.y - 130);
await p.waitForTimeout(700);
await p.getByText('全屏预览').first().click();
await p.waitForTimeout(7000);
const f = p.frames().find(fr => /supersplat-sog/.test(fr.url()));
console.log('frame', !!f);
const info = await f.evaluate(() => {
  const out = { keys: Object.keys(window).filter(k => /app|camera|viewer|sse/i.test(k)).slice(0,20) };
  try {
    const app = window.app || (window.getApplication && window.getApplication());
    if (app) {
      const c = app.root.findComponents('camera')[0];
      const pos = c.entity.getPosition();
      out.camera = { pos: [pos.x,pos.y,pos.z], fov: c.camera.fov, hfov: c.camera.horizontalFov, aspect: c.camera.aspectRatio };
    }
  } catch (e) { out.err = String(e); }
  try { out.state = window.getCameraState ? window.getCameraState() : null; } catch (e) { out.stateErr = String(e); }
  return out;
}).catch(e => ({ err: String(e) }));
console.log(JSON.stringify(info, null, 1));
await b.close();
