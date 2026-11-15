/**
 * 编辑器画质细节开关：完整（与展厅一致）↔ 省电
 * 断言 Spark 参数确实切换 + 截图对照；不改场景数据。
 */
import { chromium } from 'playwright';
const SCENE=process.env.SCENE||'583d145a-e61b-4f02-84ef-09a9bdcc2e49';
let pass=0,fail=0;const assert=(n,v,d)=>{v?pass++:fail++;console.log(`${v?'PASS':'FAIL'}  ${n}${d?'  — '+d:''}`);};
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
const readSpark=()=>p.evaluate(()=>{const s=window.__editorSpark;return s?{maxStdDev:s.maxStdDev,minAlpha:s.minAlpha,blurAmount:s.blurAmount,maxPixelRadius:s.maxPixelRadius}:null;});
try{
  await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'});await p.waitForTimeout(900);
  const q=p.locator('text=快速登录').first();if(await q.count()){await q.click();await p.waitForTimeout(1400);}
  await p.goto(`http://localhost:5173/spatial-editor?scene=${SCENE}`,{waitUntil:'domcontentloaded'});
  for(let i=0;i<50;i++){await p.waitForTimeout(1500);const ok=await p.evaluate(()=>{const v=window.__spViewer?.current;const s=v?.getStats?.();return !!(v&&s?.loaded&&s?.progress>=100);});if(ok)break;}
  await p.waitForTimeout(3000);
  const full=await readSpark();
  assert('默认「完整」档：与展厅同参（√5 / 0.008 / blur0.12）',
    !!full&&Math.abs(full.maxStdDev-Math.sqrt(5))<1e-6&&Math.abs(full.minAlpha-0.008)<1e-9&&Math.abs(full.blurAmount-0.12)<1e-9,
    JSON.stringify(full));
  await p.screenshot({path:'tests/out/spatial/Q1-detail-full.png'});

  // 设置 → 省电
  await p.locator('.sp-top__right').getByRole('button',{name:/设置/}).click();await p.waitForTimeout(600);
  const hasTab=await p.getByRole('tab',{name:/渲染画质/}).count();
  assert('设置里出现「渲染画质」页签',hasTab>0);
  await p.getByRole('tab',{name:/渲染画质/}).click();await p.waitForTimeout(400);
  const hasRow=await p.getByText('3D 画质细节（高斯参数）').count();
  assert('渲染页签含「3D 画质细节」',hasRow>0);
  assert('画质选项以页签(pill)呈现', (await p.locator('.sp-modal__tabs--sub .sp-modal__tab').count())>=4);
  await p.getByRole('tab',{name:/省电（更流畅）/}).click();await p.waitForTimeout(600);
  await p.locator('.sp-modal__hd .sp-ibtn').click();await p.waitForTimeout(600);
  const fast=await readSpark();
  assert('切「省电」：参数即时切换（√3 / 0.5-255 / blur0）',
    !!fast&&Math.abs(fast.maxStdDev-Math.sqrt(3))<1e-6&&Math.abs(fast.minAlpha-0.5/255)<1e-9&&Math.abs(fast.blurAmount)<1e-9,
    JSON.stringify(fast));
  await p.waitForTimeout(1200);
  await p.screenshot({path:'tests/out/spatial/Q2-detail-fast.png'});

  // 切回完整
  await p.locator('.sp-top__right').getByRole('button',{name:/设置/}).click();await p.waitForTimeout(500);
  await p.getByRole('tab',{name:/渲染画质/}).click();await p.waitForTimeout(300);
  await p.getByRole('tab',{name:/完整（与展厅一致）/}).click();await p.waitForTimeout(500);
  await p.locator('.sp-modal__hd .sp-ibtn').click();await p.waitForTimeout(600);
  const back=await readSpark();
  assert('可切回「完整」档',!!back&&Math.abs(back.maxStdDev-Math.sqrt(5))<1e-6,JSON.stringify(back));
}finally{console.log(`\n== ${pass} PASS / ${fail} FAIL ==`);await b.close();}
