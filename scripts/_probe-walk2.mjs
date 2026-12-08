import { chromium } from 'playwright';
const b = await chromium.launch({ headless:false, args:['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport:{width:1300,height:850} })).newPage();
await p.goto('http://localhost:5173/showcase',{waitUntil:'domcontentloaded'});
await p.waitForTimeout(4000); await p.mouse.move(650,450);
let card=null;
for(let i=0;i<14&&!card;i++){ for(const c of await p.locator('.showcase-card').all()){ if((await c.innerText()).includes('某厂车间')){card=c;break;} } if(!card){await p.mouse.wheel(0,4000);await p.waitForTimeout(1200);} }
await card.click(); await p.waitForSelector('iframe',{timeout:90000});
const f=p.frames().find(fr=>fr!==p.mainFrame());
await p.waitForTimeout(25000);
await f.evaluate(()=>{ const g=window.__wbGlobal(); window.__log=[]; if(!g.__h){g.__h=1; const o=g.events.fire.bind(g.events); g.events.fire=(n,...a)=>{ if(/navigateTo|navigateCancel|navigateComplete|pick|orbitTarget:set/.test(n)) window.__log.push(n); return o(n,...a); };} g.state.cameraMode='walk'; });
await p.waitForTimeout(1200);
const box=await p.locator('iframe').last().boundingBox();
const snap=()=>f.evaluate(()=>window.__wbCam?.());
for (const [nx,ny] of [[0.5,0.62],[0.5,0.72],[0.42,0.66],[0.6,0.7]]) {
  const before=await snap();
  await p.mouse.click(box.x+box.width*nx, box.y+box.height*ny);
  await p.waitForTimeout(2500);
  const after=await snap();
  const ev=await f.evaluate(()=>window.__log.splice(0));
  const moved=before&&after?Math.hypot(after.p[0]-before.p[0],after.p[1]-before.p[1],after.p[2]-before.p[2]).toFixed(2):'?';
  console.log(`click ${nx},${ny} moved=${moved} mode=${after?.mode} ev=${JSON.stringify(ev)} y=${after?.p?.[1]}`);
}
await p.screenshot({path:'scripts/_walk2.png'});
await b.close();
