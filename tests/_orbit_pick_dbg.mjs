import { chromium } from 'playwright';
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
const logs=[];p.on('console',(m)=>{if(/orbitPick/.test(m.text()))logs.push(m.text());});
await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'});await p.waitForTimeout(900);
const q=p.locator('text=快速登录').first();if(await q.count()){await q.click();await p.waitForTimeout(1400);}
await p.goto('http://localhost:5173/spatial-editor?scene=583d145a-e61b-4f02-84ef-09a9bdcc2e49',{waitUntil:'domcontentloaded'});
for(let i=0;i<40;i++){await p.waitForTimeout(1500);const ok=await p.evaluate(()=>{const v=window.__spViewer?.current;const s=v?.getStats?.();return !!(v&&s?.loaded&&s?.progress>=100);});if(ok)break;}
await p.waitForTimeout(2000);
await p.evaluate(()=>window.__spViewer.current.loadCameraConfig({position:[0,2.5,0.01],target:[0,0,0],zoom:1}));
await p.waitForTimeout(2500);
await p.locator('.sp-panel--r').getByRole('button',{name:'多边形（划线）'}).click();
await p.waitForTimeout(400);
const vp=await p.locator('.sp-viewport').boundingBox();
console.log('vp',JSON.stringify(vp));
await p.mouse.click(vp.x+vp.width*0.5, vp.y+vp.height*0.5);
await p.waitForTimeout(800);
console.log('logs:',JSON.stringify(logs));
console.log('draftHint:', (await p.locator('.sp-prop__draw').innerText().catch(()=>'')).replace(/\s+/g,' '));
await b.close();
