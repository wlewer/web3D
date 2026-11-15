import { chromium } from 'playwright';
const SCENE='8e41e270-9552-4304-899f-11aeb2f752ec';
const ok=(n,v,d)=>console.log(`${v?'PASS':'FAIL'}  ${n}${d?'  — '+d:''}`);
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940'] });
const ctx = await b.newContext({ viewport:{width:1500,height:880} });
const p = await ctx.newPage();
try{
  await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'}); await p.waitForTimeout(1100);
  const q=p.locator('text=快速登录').first(); if(await q.count()){await q.click(); await p.waitForTimeout(1800);}
  await p.goto(`http://localhost:5173/spatial-editor?scene=${SCENE}`,{waitUntil:'domcontentloaded'});
  for(let i=0;i<40;i++){await p.waitForTimeout(1500);const s=await p.evaluate(()=>window.__spViewer?.current?.getStats?.());if(s?.loaded&&s?.progress>=100)break;}
  await p.waitForTimeout(3000);
  const fov=await p.evaluate(()=>window.__spViewer.current.getCamera().fov);
  ok('默认机位 fov 还原（75）', Math.abs(fov-75)<0.5, `fov=${fov}`);
  await p.screenshot({ path:'tests/out/spatial/U2-room-fov.png' });
  const hasPoster=await p.evaluate(()=>Object.keys(localStorage).some(k=>k.startsWith('web3d:sp-poster:')));
  ok('首帧后已缓存海报', hasPoster);
  // 二次进入：加载期应有垫底海报（data:image/jpeg）
  await p.reload({ waitUntil:'domcontentloaded' });
  await p.waitForTimeout(1200);
  const posterImgs=await p.locator('img[src^="data:image/jpeg"]').count();
  ok('二次进入加载期显示垫底海报', posterImgs>0, `imgs=${posterImgs}`);
  await p.screenshot({ path:'tests/out/spatial/U3-second-enter.png' });
  for(let i=0;i<40;i++){await p.waitForTimeout(1500);const s=await p.evaluate(()=>window.__spViewer?.current?.getStats?.());if(s?.loaded&&s?.progress>=100)break;}
  await p.waitForTimeout(1500);
} finally { await b.close(); }
