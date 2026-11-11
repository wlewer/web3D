import { chromium } from 'playwright';
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
try{
  await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'}); await p.waitForTimeout(1000);
  const q=p.locator('text=快速登录').first(); if(await q.count()){await q.click(); await p.waitForTimeout(1800);}
  await p.goto('http://localhost:5173/spatial-editor?scene=8e41e270-9552-4304-899f-11aeb2f752ec',{waitUntil:'domcontentloaded'});
  await p.waitForTimeout(9000);
  console.log(await p.evaluate(()=>window.__spDebug));
} finally { await b.close(); }
