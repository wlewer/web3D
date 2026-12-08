import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3500); await p.mouse.move(650,450);
let card=null;
for(let i=0;i<14&&!card;i++){for(const c of await p.locator('.showcase-card').all()){if((await c.innerText()).includes('某厂车间')){card=c;break;}} if(!card){await p.mouse.wheel(0,4000);await p.waitForTimeout(1200);}}
await card.click(); await p.waitForSelector('iframe',{timeout:90000});
const f=p.frames().find(fr=>fr!==p.mainFrame()); await p.waitForTimeout(20000);
const out = await f.evaluate(() => {
  const g = window.__wbGlobal ? window.__wbGlobal() : null;
  const cm = window.__wbCamMgr ? window.__wbCamMgr() : null;
  const keys = (o) => o ? Object.keys(o).slice(0,40) : null;
  const cam = g && g.camera;
  const ctrl = cm && cm.controllers && cm.controllers.walk;
  return {
    gKeys: keys(g), camKeys: keys(cam), camProto: cam && Object.getOwnPropertyNames(Object.getPrototypeOf(cam)).slice(0,30),
    cmKeys: keys(cm), wsKeys: cm && cm.walkSource ? keys(cm.walkSource) : null,
    ctrlKeys: keys(ctrl), ctrlCamKeys: ctrl && ctrl.camera ? keys(ctrl.camera) : null,
    angles: ctrl && ctrl.camera && ctrl.camera.angles,
    pos: ctrl && ctrl.camera && ctrl.camera.position,
  };
});
console.log(JSON.stringify(out).slice(0, 2500));
await b.close();
