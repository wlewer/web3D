import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
const logs=[]; p.on('console',(m)=>{const t=m.text(); if(/Threepipe|threepipe/i.test(t)) logs.push(t.slice(0,160));});
await p.goto('http://localhost:5173/showcase?tpdebug=1', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4000);
let cnt=0;
for (let k=0;k<80;k++){ cnt=await p.locator('.showcase-card').count(); if (cnt>334) break; await p.evaluate(()=>{const el=document.querySelector('.app-main')||document.querySelector('main'); if(el){el.scrollTop=el.scrollHeight; el.dispatchEvent(new Event('scroll'));}}); await p.waitForTimeout(600); }
const card=p.locator('.showcase-card').nth(333);
await card.scrollIntoViewIfNeeded().catch(()=>{}); await p.waitForTimeout(300);
await card.dispatchEvent('click');
await p.waitForTimeout(12000);
const st = await p.evaluate(() => {
  const v = window.__tpViewer;
  if (!v) return { err: 'no __tpViewer' };
  const scene = v.scene;
  const box = new (window.THREE ? window.THREE.Box3 : Object)();
  let names = [];
  try { scene.traverse((o)=>{ if (o.isMesh) names.push(o.name || o.type); }); } catch(e){}
  return {
    rendererType: v.renderer && v.renderer.constructor && v.renderer.constructor.name,
    hasRendererRenderer: !!(v.renderer && v.renderer.renderer),
    env: !!scene.environment,
    modelRootChildren: scene.modelRoot ? scene.modelRoot.children.length : -1,
    meshes: names.slice(0,5),
    camPos: v.scene.mainCamera && v.scene.mainCamera.position ? v.scene.mainCamera.position.toArray() : null,
    camTarget: v.scene.mainCamera && v.scene.mainCamera.getTarget ? v.scene.mainCamera.getTarget().toArray() : null,
    canvas: v.canvas ? { w: v.canvas.width, h: v.canvas.height } : null,
  };
});
console.log(JSON.stringify(st));
console.log('LOGS', JSON.stringify(logs.slice(-5)));
await b.close();
