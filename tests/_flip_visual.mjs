import { chromium } from 'playwright';
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
try{
  await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'}); await p.waitForTimeout(1000);
  const q=p.locator('text=快速登录').first(); if(await q.count()){await q.click(); await p.waitForTimeout(1800);}
  await p.goto('http://localhost:5173/spatial-editor?scene=8e41e270-9552-4304-899f-11aeb2f752ec',{waitUntil:'domcontentloaded'});
  await p.waitForTimeout(12000);
  await p.locator('.sp-row--base').click(); await p.waitForTimeout(500);
  await p.screenshot({path:'tests/out/spatial/U7a-normal.png'});
  await p.getByRole('button',{name:'倒立校正'}).click(); await p.waitForTimeout(6000);
  await p.screenshot({path:'tests/out/spatial/U7b-flipped.png'});
  await p.getByRole('button',{name:'恢复朝向'}).click(); await p.waitForTimeout(6000);
  await p.screenshot({path:'tests/out/spatial/U7c-restored.png'});
} finally { await b.close(); }
