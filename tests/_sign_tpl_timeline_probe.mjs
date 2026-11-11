import { chromium } from 'playwright';
const SCENE='8e41e270-9552-4304-899f-11aeb2f752ec'; // 空间demo：0 航点
const ok=(n,v,d)=>console.log(`${v?'PASS':'FAIL'}  ${n}${d?'  — '+d:''}`);
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
try{
  await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'}); await p.waitForTimeout(1100);
  const q=p.locator('text=快速登录').first(); if(await q.count()){await q.click(); await p.waitForTimeout(1800);}
  const t=await p.evaluate(async ()=>{const tk=localStorage.getItem('access_token')||'';const r=await fetch('/api/v1/template-packs?kind=sign&enabledOnly=true',{headers:{Authorization:`Bearer ${tk}`}});return r.json();});
  const names=(t.data||[]).map(x=>x.name);
  ok('后台展签模板 ≥9 且含地块标签卡', names.length>=9 && names.some(n=>n.includes('地块标签卡')), `${names.length}: ${names.slice(-4).join(' / ')}`);

  await p.goto(`http://localhost:5173/spatial-editor?scene=${SCENE}`,{waitUntil:'domcontentloaded'});
  await p.waitForTimeout(7000);
  // ① 空航点 → 时间轴收起
  ok('空航点时间轴默认收起', await p.locator('.sp-tl--collapsed').count()===1);
  const h0=await p.locator('.sp-viewport').boundingBox();
  const expandedVar=await p.evaluate(()=>getComputedStyle(document.querySelector('.sp-root')).getPropertyValue('--sp-timeline').trim());
  ok('收起时时间轴高度 46px', expandedVar==='46px', expandedVar);
  // ② 点「展开」→ 88px；再「收起」→ 46px
  await p.locator('.sp-tl__expand').first().click(); await p.waitForTimeout(400);
  const varOpen=await p.evaluate(()=>getComputedStyle(document.querySelector('.sp-root')).getPropertyValue('--sp-timeline').trim());
  ok('展开后 88px 且出现完整时间轴', varOpen==='88px' && (await p.locator('.sp-tl--collapsed').count())===0, varOpen);
  await p.locator('.sp-tl__collapse').click(); await p.waitForTimeout(400);
  const varBack=await p.evaluate(()=>getComputedStyle(document.querySelector('.sp-root')).getPropertyValue('--sp-timeline').trim());
  ok('再收起回到 46px', varBack==='46px' && (await p.locator('.sp-tl--collapsed').count())===1, varBack);

  // ③ 组件库「展签」页签出现案例模板
  await p.locator('.sp-tab', {hasText:'展签'}).click(); await p.waitForTimeout(900);
  const cards=await p.locator('.sp-card').evaluateAll(els=>els.map(e=>e.textContent||''));
  ok('组件库展签页签有案例模板', cards.some(x=>x.includes('地块标签卡')), `${cards.length} 张`);
  await p.screenshot({path:'tests/out/spatial/V1-sign-templates.png'});
  await p.locator('.sp-tl').screenshot({path:'tests/out/spatial/V2-timeline-collapsed.png'}).catch(()=>{});
} finally { await b.close(); }
