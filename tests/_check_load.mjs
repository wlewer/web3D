import { chromium } from 'playwright';
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
const errs=[]; p.on('pageerror',e=>errs.push(e.message)); p.on('console',m=>{ if(m.type()==='error') errs.push('C:'+m.text().slice(0,160)); });
try{
  await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'}); await p.waitForTimeout(1000);
  const q=p.locator('text=快速登录').first(); if(await q.count()){await q.click(); await p.waitForTimeout(1600);}
  await p.goto('http://localhost:5173/spatial-editor?scene=8e41e270-9552-4304-899f-11aeb2f752ec',{waitUntil:'domcontentloaded'});
  await p.waitForTimeout(6000);
  console.log('url', p.url());
  console.log('spRoot', await p.locator('.sp-root').count(), 'viewer', await p.evaluate(()=>!!window.__spViewer?.current));
  console.log('errs', errs.slice(0,5));
  await p.screenshot({path:'tests/out/spatial/U5-load-error.png'});
} finally { await b.close(); }
