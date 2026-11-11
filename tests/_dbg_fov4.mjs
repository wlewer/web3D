import { chromium } from 'playwright';
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
const logs=[]; p.on('console',m=>{const t=m.text(); if(t.includes('[applyCam]')||t.includes('[fovHeal]')) logs.push(t);});
try{
  await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'}); await p.waitForTimeout(1000);
  const q=p.locator('text=快速登录').first(); if(await q.count()){await q.click(); await p.waitForTimeout(1800);}
  await p.goto('http://localhost:5173/spatial-editor?scene=8e41e270-9552-4304-899f-11aeb2f752ec',{waitUntil:'domcontentloaded'});
  await p.waitForTimeout(10000);
  console.log('logs', logs.slice(0,6));
  console.log('fov', await p.evaluate(()=>window.__spViewer?.current?.getCamera?.()?.fov));
  console.log('manual', await p.evaluate(()=>{ const c=window.__spViewer.current.getCamera(); c.fov=75; c.updateProjectionMatrix(); window.__spViewer.current.requestRender(); return c.fov; }));
  await p.waitForTimeout(800);
  console.log('after manual', await p.evaluate(()=>window.__spViewer.current.getCamera().fov));
} finally { await b.close(); }
