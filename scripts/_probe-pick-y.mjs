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
const W=1300,H=760; // iframe inner approx
const res = await f.evaluate(async () => {
  const cw=window.innerWidth, ch=window.innerHeight;
  const out=[];
  for (const [nx,ny,label] of [[0.5,0.55,'center'],[0.5,0.75,'floor-low'],[0.5,0.9,'floor-bottom']]) {
    const px=Math.round(cw*nx), py=Math.round(ch*ny);
    let hit=null, err=null;
    try { hit=await window.__wbPickAt(px,py,true); } catch(e){ err=String(e); }
    out.push({label, y: hit?.position ? +hit.position.y.toFixed(2) : null, x: hit?.position?+hit.position.x.toFixed(1):null, z: hit?.position?+hit.position.z.toFixed(1):null, err});
  }
  const col=window.__wbCollision?.();
  const g=window.__wbGlobal(); const cp=g.camera.getPosition();
  const down=col&&col.queryRay?col.queryRay(cp.x,cp.y,cp.z,0,-1,0,10):null;
  return { picks: out, cam:[+cp.x.toFixed(1),+cp.y.toFixed(2),+cp.z.toFixed(1)], downHit: down?{y:+down.y.toFixed(2)}:null };
});
console.log(JSON.stringify(res));
await b.close();
