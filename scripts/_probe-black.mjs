import { chromium } from 'playwright';
const idx = Number(process.argv[2] || 341);
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
const logs=[], fails=[];
p.on('console',(m)=>{const t=m.text(); if(/error|fail|加载|spz|解析|SceneBound|splat/i.test(t)) logs.push(t.slice(0,180));});
p.on('requestfailed',(r)=>fails.push(r.url().slice(0,120)+' :: '+(r.failure()&&r.failure().errorText)));
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4000);
let cnt=0;
for (let k=0;k<80;k++){ cnt=await p.locator('.showcase-card').count(); if (cnt>idx) break; await p.evaluate(()=>{const el=document.querySelector('.app-main')||document.querySelector('main'); if(el){el.scrollTop=el.scrollHeight; el.dispatchEvent(new Event('scroll'));}}); await p.waitForTimeout(600); }
const card=p.locator('.showcase-card').nth(idx);
await card.scrollIntoViewIfNeeded().catch(()=>{}); await p.waitForTimeout(300);
await card.dispatchEvent('click');
let f=null; for (let i=0;i<300&&!f;i++){ await p.waitForTimeout(250); f=p.frames().find(fr=>/supersplat-viewer26/.test(fr.url()))||null; }
await p.waitForTimeout(12000);
const st = await f ? await f.evaluate(() => ({
  ph: window.__wbPhase,
  bound: window.__wbSceneBound ? { c: [window.__wbSceneBound.center.x, window.__wbSceneBound.center.y, window.__wbSceneBound.center.z], h: [window.__wbSceneBound.halfExtents.x, window.__wbSceneBound.halfExtents.y, window.__wbSceneBound.halfExtents.z] } : null,
  cam: window.__wbCamMgr ? { p: window.__wbCamMgr().camera.position.toArray ? [window.__wbCamMgr().camera.position.x, window.__wbCamMgr().camera.position.y, window.__wbCamMgr().camera.position.z] : null, d: window.__wbCamMgr().camera.distance } : null,
  count: window.__wbOctreeFx ? window.__wbOctreeFx.state().count : null,
})) : null;
console.log(JSON.stringify({ st, fails: fails.slice(0,4) }));
console.log('LOGS', JSON.stringify(logs.slice(-8)));
await b.close();
