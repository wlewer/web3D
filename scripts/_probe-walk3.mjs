import { chromium } from 'playwright';
const b = await chromium.launch({ headless:false, args:['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport:{width:1300,height:850} })).newPage();
const logs=[]; p.on('console',m=>{const s=m.text(); if(/\[m08\]|walk|navigate/i.test(s)) logs.push(s.slice(0,150));});
await p.goto('http://localhost:5173/showcase',{waitUntil:'domcontentloaded'});
await p.waitForTimeout(4000); await p.mouse.move(650,450);
let card=null;
for(let i=0;i<14&&!card;i++){ for(const c of await p.locator('.showcase-card').all()){ if((await c.innerText()).includes('某厂车间')){card=c;break;} } if(!card){await p.mouse.wheel(0,4000);await p.waitForTimeout(1200);} }
await card.click(); await p.waitForSelector('iframe',{timeout:90000});
const f=p.frames().find(fr=>fr!==p.mainFrame());
await p.waitForTimeout(25000);
const ray = await f.evaluate(() => {
  const g=window.__wbGlobal(); const cam=g.camera; const c=cam.camera; const p0=cam.getPosition();
  const canvas=document.querySelector('canvas'); const r=canvas.getBoundingClientRect();
  const ox=r.width*0.5, oy=r.height*0.75;
  const out={ cam:[+p0.x.toFixed(1),+p0.y.toFixed(2),+p0.z.toFixed(1)], far:c.farClip, rect:[Math.round(r.width),Math.round(r.height)] };
  try{
    const v=c.screenToWorld(ox,oy,1.0);
    out.sw=[+v.x.toFixed(1),+v.y.toFixed(1),+v.z.toFixed(1)];
    const dir={x:v.x-p0.x,y:v.y-p0.y,z:v.z-p0.z}; const L=Math.hypot(dir.x,dir.y,dir.z)||1; dir.x/=L;dir.y/=L;dir.z/=L;
    out.dir=[+dir.x.toFixed(2),+dir.y.toFixed(2),+dir.z.toFixed(2)];
    const col=window.__wbCollision?.();
    out.hasCol=!!col;
    if(col&&col.queryRay){ const h=col.queryRay(p0.x,p0.y,p0.z,dir.x,dir.y,dir.z,c.farClip); out.hit=h?{x:+h.x.toFixed(1),y:+h.y.toFixed(2),z:+h.z.toFixed(1)}:null; }
  }catch(e){ out.err=String(e); }
  return out;
});
console.log('RAY:', JSON.stringify(ray));
await f.evaluate(()=>{ const g=window.__wbGlobal(); window.__log=[]; if(!g.__h){g.__h=1; const o=g.events.fire.bind(g.events); g.events.fire=(n,...a)=>{ if(/navigateTo|navigateCancel|pick|inputEvent/.test(n)) window.__log.push(n+(a[0]?':'+a[0]:'')); return o(n,...a); };} g.events.fire('inputEvent','toggleWalk'); });
await p.waitForTimeout(2000);
console.log('after toggle:', JSON.stringify(await f.evaluate(()=>window.__wbCam?.())));
const ray2 = await f.evaluate(() => {
  const g=window.__wbGlobal(); try{g.syncCamera?.();}catch(e){} const cam=g.camera; const c=cam.camera; const p0=cam.getPosition();
  const canvas=document.querySelector('canvas'); const r=canvas.getBoundingClientRect();
  const ox=r.width*0.5, oy=r.height*0.75;
  const out={cam:[+p0.x.toFixed(1),+p0.y.toFixed(2),+p0.z.toFixed(1)], rect:[Math.round(r.width),Math.round(r.height)], dpr:window.devicePixelRatio};
  try{
    const v=c.screenToWorld(ox,oy,1.0);
    const dx=v.x-p0.x, dy=v.y-p0.y, dz=v.z-p0.z; const L=Math.hypot(dx,dy,dz)||1;
    out.dir=[+(dx/L).toFixed(2),+(dy/L).toFixed(2),+(dz/L).toFixed(2)];
    const col=window.__wbCollision?.();
    const h=col&&col.queryRay?col.queryRay(p0.x,p0.y,p0.z,dx/L,dy/L,dz/L,c.farClip):null;
    out.hit=h?{y:+h.y.toFixed(2)}:'null';
  }catch(e){ out.err=String(e); }
  return out;
});
console.log('RAY2(walk):', JSON.stringify(ray2));
const box=await p.locator('iframe').last().boundingBox();
const camBefore=await f.evaluate(()=>window.__wbCam?.());
await p.mouse.click(box.x+box.width*0.5, box.y+box.height*0.75);
await p.waitForTimeout(4000);
const camAfter=await f.evaluate(()=>window.__wbCam?.());
const mv = camBefore&&camAfter? Math.hypot(camAfter.p[0]-camBefore.p[0],camAfter.p[1]-camBefore.p[1],camAfter.p[2]-camBefore.p[2]).toFixed(2):'?';
console.log('walk moved=', mv, 'y=', camAfter?.p?.[1], 'mode=', camAfter?.mode);
console.log('events:', JSON.stringify(await f.evaluate(()=>window.__log)));
console.log('logs:', logs.slice(-8).join(' | '));
await b.close();
