import { chromium } from 'playwright';
const SCENE='8e41e270-9552-4304-899f-11aeb2f752ec';
const ok=(n,v,d)=>console.log(`${v?'PASS':'FAIL'}  ${n}${d?'  — '+d:''}`);
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
try{
  await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'}); await p.waitForTimeout(1100);
  const q=p.locator('text=快速登录').first(); if(await q.count()){await q.click(); await p.waitForTimeout(1800);}
  await p.goto(`http://localhost:5173/spatial-editor?scene=${SCENE}`,{waitUntil:'domcontentloaded'});
  // 二次进入：加载期海报
  await p.waitForTimeout(900);
  ok('二次进入加载期有垫底海报', (await p.locator('img[src^="data:image/jpeg"]').count())>0);
  for(let i=0;i<40;i++){await p.waitForTimeout(1500);const r=await p.evaluate(()=>{const v=window.__spViewer?.current;const s=v?.getStats?.();return !!(v&&v.getCamera&&s?.loaded&&s?.progress>=100);});if(r)break;}
  await p.waitForTimeout(2500);
  for(let i=0;i<20;i++){await p.waitForTimeout(800);const has=await p.evaluate(()=>!!window.__spViewer?.current?.getModel?.());if(has)break;}
  const fov=await p.evaluate(()=>window.__spViewer.current.getCamera().fov);
  ok('fov 自愈为 75', Math.abs(fov-75)<0.5, `fov=${fov}`);
  // 选底模 → 倒立校正
  await p.locator('.sp-row--base').click(); await p.waitForTimeout(400);
  const before=await p.evaluate(()=>window.__spViewer.current.getModel()?.rotation?.toArray?.().map(n=>+n.toFixed(2)) ?? null);
  await p.getByRole('button',{name:'倒立校正'}).click(); await p.waitForTimeout(900);
  const after=await p.evaluate(()=>window.__spViewer.current.getModel()?.rotation?.toArray?.().map(n=>+n.toFixed(2)) ?? null);
  ok('倒立校正改变模型朝向', JSON.stringify(before)!==JSON.stringify(after), `${JSON.stringify(before)} → ${JSON.stringify(after)}`);
  await p.screenshot({path:'tests/out/spatial/U4-flipped.png'});
  // 恢复朝向（自还原）
  await p.getByRole('button',{name:'恢复朝向'}).click(); await p.waitForTimeout(800);
  const back=await p.evaluate(()=>window.__spViewer.current.getModel()?.rotation?.toArray?.().map(n=>+n.toFixed(2)) ?? null);
  ok('恢复朝向自还原', JSON.stringify(back)===JSON.stringify(before), JSON.stringify(back));
} finally { await b.close(); }
