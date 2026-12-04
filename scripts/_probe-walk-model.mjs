import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
const bad=[]; p.on('response', r=>{ if(r.status()>=400) bad.push(r.status()+' '+r.url().slice(-90)); });
await p.goto('http://localhost:5173/showcase', { waitUntil:'domcontentloaded' });
await p.waitForTimeout(4000); await p.mouse.move(650,450);
let card=null;
for(let i=0;i<14&&!card;i++){ for(const c of await p.locator('.showcase-card').all()){ if((await c.innerText()).includes('某厂车间')){card=c;break;} } if(!card){await p.mouse.wheel(0,4000);await p.waitForTimeout(1200);} }
if(!card){console.log('no card');await b.close();process.exit(1);}
await card.click();
try{ await p.waitForSelector('iframe',{timeout:90000}); }catch(e){ console.log('no iframe'); await b.close(); process.exit(2); }
const f=p.frames().find(fr=>fr!==p.mainFrame());
await p.waitForTimeout(30000);
const st=await f.evaluate(()=>({ g: (()=>{const g=window.__wbGlobal?.(); return g?{mode:g.state.cameraMode, walkAllowed:g.state.walkAllowed, hasCollision:g.state.hasCollision}:null;})(), col:!!(window.__wbCollision?.()), cam: window.__wbCam?.() }));
console.log('state:', JSON.stringify(st));
const box=await p.locator('iframe').last().boundingBox();
await f.evaluate(()=>{ window.__wbGlobal().state.cameraMode='walk'; });
await p.waitForTimeout(1500);
const before=await f.evaluate(()=>window.__wbCam?.());
await p.mouse.click(box.x+box.width/2, box.y+box.height*0.75);
await p.waitForTimeout(3000);
const after=await f.evaluate(()=>window.__wbCam?.());
const moved = before&&after? Math.hypot(after.p[0]-before.p[0], after.p[1]-before.p[1], after.p[2]-before.p[2]).toFixed(2):'?';
console.log('walk 单击位移=', moved, 'mode=', after?.mode);
console.log('bad:', bad.slice(0,5).join(' | ')||'(none)');
await p.screenshot({path:'scripts/_walk-model.png'});
await b.close();
