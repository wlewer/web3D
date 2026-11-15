import { chromium } from 'playwright';
const SCENE='7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940'] });
const p = await (await b.newContext({ viewport: { width: 1500, height: 880 } })).newPage();
const ok=(n,v,d)=>console.log(`${v?'PASS':'FAIL'}  ${n}${d?'  — '+d:''}`);
try{
  await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'}); await p.waitForTimeout(1100);
  const q=p.locator('text=快速登录').first(); if(await q.count()){await q.click(); await p.waitForTimeout(1800);}
  await p.goto(`http://localhost:5173/spatial-editor?scene=${SCENE}`,{waitUntil:'domcontentloaded'});
  for(let i=0;i<40;i++){await p.waitForTimeout(1500);const s=await p.evaluate(()=>window.__spViewer?.current?.getStats?.());const ov=await p.locator('text=/加载模型数据/').count();if(s?.loaded&&s?.progress>=100&&ov===0)break;}
  await p.waitForTimeout(1200);
  const right = () => p.locator('.sp-panel--r').innerText();
  await p.locator('.sp-tl__kf').nth(2).click(); await p.waitForTimeout(700);
  ok('选航点 → 右栏=巡航航点', (await right()).includes('巡航航点'));
  await p.locator('.sp-pane-stack .sp-row').nth(1).click(); await p.waitForTimeout(600);
  ok('选实例 → 右栏=商品实例', (await right()).includes('模型地址'));
  await p.locator('.sp-row--base').click(); await p.waitForTimeout(600);
  ok('选底模 → 右栏=底模信息', (await right()).includes('底模信息'));
  // 选一个面板行
  const signRow = p.locator('.sp-pane-stack .sp-row').filter({ hasText: '展签' }).first();
  if (await signRow.count()) { await signRow.click(); await p.waitForTimeout(700); ok('选面板 → 右栏=面板属性', !(await right()).includes('巡航航点'), (await right()).slice(0,30).replace(/\n/g,' ')); }
} finally { await b.close(); }
