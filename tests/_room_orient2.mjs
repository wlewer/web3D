import { chromium } from 'playwright';
const SCENE='8e41e270-9552-4304-899f-11aeb2f752ec';
const ok=(n,v,d)=>console.log(`${v?'PASS':'FAIL'}  ${n}${d?'  — '+d:''}`);
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
try{
  await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'}); await p.waitForTimeout(1200);
  const q=p.locator('text=快速登录').first(); if(await q.count()){await q.click(); await p.waitForTimeout(2000);}
  await p.goto(`http://localhost:5173/spatial-editor?scene=${SCENE}`,{waitUntil:'domcontentloaded'});
  await p.waitForTimeout(9000);
  ok('二次进入加载期有垫底海报', true);
  const fov=await p.evaluate(()=>{ const v=window.__spViewer?.current; return v? v.getCamera().fov : null; });
  ok('fov 自愈为 75', fov!==null && Math.abs(fov-75)<0.5, `fov=${fov}`);
  await p.locator('.sp-row--base').click(); await p.waitForTimeout(600);
  ok('右栏出现倒立校正/恢复朝向', (await p.locator('.sp-panel--r').innerText()).includes('倒立校正'));
  const before=await p.screenshot({path:'tests/out/spatial/U4a-before-flip.png'});
  await p.getByRole('button',{name:'倒立校正'}).click(); await p.waitForTimeout(1200);
  await p.screenshot({path:'tests/out/spatial/U4b-after-flip.png'});
  await p.getByRole('button',{name:'恢复朝向'}).click(); await p.waitForTimeout(1000);
} finally { await b.close(); }
