import { chromium } from 'playwright';
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
try{
  await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'}); await p.waitForTimeout(1200);
  const q=p.locator('text=快速登录').first(); if(await q.count()){await q.click(); await p.waitForTimeout(2000);}
  await p.goto('http://localhost:5173/spatial-editor?scene=8e41e270-9552-4304-899f-11aeb2f752ec',{waitUntil:'domcontentloaded'});
  for(let i=0;i<60;i++){await p.waitForTimeout(2000);const ok=await p.evaluate(()=>{const v=window.__spViewer?.current;const s=v?.getStats?.();return !!(v&&s?.loaded&&s?.progress>=100)&&!document.body.innerText.includes('加载模型数据');});if(ok)break;}
  await p.waitForTimeout(4000);
  await p.locator('.sp-row--base').click(); await p.waitForTimeout(600);
  await p.screenshot({path:'tests/out/spatial/X1-before-flip.png'});
  await p.getByRole('button',{name:'倒立校正'}).click(); await p.waitForTimeout(7000);
  await p.screenshot({path:'tests/out/spatial/X2-after-flip.png'});
  await p.getByRole('button',{name:'恢复朝向'}).click(); await p.waitForTimeout(4000);
  await p.screenshot({path:'tests/out/spatial/X3-restored.png'});
} finally { await b.close(); }
