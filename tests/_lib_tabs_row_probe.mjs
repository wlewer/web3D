/** 组件库五页签：一栏图标 + 展签/标签卡图标区分 + 与后台模板库页签一一对应 */
import { chromium } from 'playwright';
const WEB='http://localhost:5173', SCENE='ad221af8-2f36-4106-a33a-bc299ed518c1';
let pass=0,fail=0; const A=(n,v,d)=>{v?pass++:fail++;console.log(`${v?'PASS':'FAIL'}  ${n}${d?'  — '+d:''}`);};
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
const errs=[];p.on('pageerror',e=>errs.push(String(e)));
try{
 await p.goto(`${WEB}/admin/login`,{waitUntil:'domcontentloaded'}); await p.waitForTimeout(900);
 const q=p.locator('text=快速登录').first(); if(await q.count()){await q.click(); await p.waitForTimeout(1500);}
 await p.evaluate(()=>localStorage.setItem('sp-theme','dark'));
 await p.goto(`${WEB}/spatial-editor?scene=${SCENE}`,{waitUntil:'domcontentloaded'});
 for(let i=0;i<45;i++){const ok=await p.evaluate(()=>{const v=window.__spViewer?.current;const s=v?.getStats?.();return !!(v&&s?.loaded&&s?.progress>=100);}); if(ok)break; await p.waitForTimeout(1200);}
 await p.waitForTimeout(1500);
 await p.locator('.sp-rail__btn',{hasText:'组件'}).click(); await p.waitForTimeout(500);
 const info=await p.evaluate(()=>{
   const tabs=[...document.querySelectorAll('.sp-flyout .sp-tabs--icons .sp-tab')];
   return tabs.map(el=>{
     const r=el.getBoundingClientRect();
     return {label:el.getAttribute('aria-label'),title:el.getAttribute('title'),top:+r.top.toFixed(1),left:+r.left.toFixed(1),w:+r.width.toFixed(1),
       icon:el.querySelector('svg path')?.getAttribute('d')||'',badge:el.querySelector('.sp-tab__n')?.textContent||'',pressed:el.getAttribute('aria-pressed')};
   });
 });
 A('A1 五个页签一栏展示（同一 top、5 个）',info.length===5&&new Set(info.map(t=>t.top)).size===1,JSON.stringify(info.map(t=>t.top)));
 A('A2 图标按钮等宽紧凑（每个 ≤ 64px）',info.every(t=>t.w>30&&t.w<=64),JSON.stringify(info.map(t=>t.w)));
 const sign=info.find(t=>/^展签/.test(t.label||'')), card=info.find(t=>/^标签卡/.test(t.label||''));
 A('A3 展签与标签卡图标不同',!!sign&&!!card&&sign.icon!==card.icon&&sign.icon.length>5&&card.icon.length>5,JSON.stringify({sign:sign?.icon,card:card?.icon}));
 A('A4 展签/标签卡 tooltip 说清区别',/实体标牌/.test(sign?.title||'')&&/屏幕浮层卡/.test(card?.title||''),JSON.stringify({sign:sign?.title,card:card?.title}));
 A('A5 每个按钮都有数量徽标',info.every(t=>/\d+/.test(t.badge)),JSON.stringify(info.map(t=>t.badge)));
 await p.screenshot({path:'tests/out/spatial/V1-lib-tabs-row.png'});

 // 后台模板库页签与五个分类一一对应
 await p.goto(`${WEB}/admin/dashboard-templates`,{waitUntil:'domcontentloaded'}); await p.waitForTimeout(2000);
 const admin=await p.evaluate(()=>[...document.querySelectorAll('.tpl-lib-page .ant-tabs-tab')].map(el=>el.innerText.replace(/\s+/g,' ').trim()));
 A('B1 后台模板库页签=大屏/海报/视频/展签/标签卡',admin.length===5&&/展签/.test(admin[3])&&/标签卡/.test(admin[4]),JSON.stringify(admin));
 await p.screenshot({path:'tests/out/spatial/V2-admin-tabs.png'});
 A('Z1 无 JS 异常',errs.length===0,errs.slice(0,2).join(' | '));
}catch(e){fail++;console.log('EXCEPTION',e?.message||e);}finally{console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);await b.close();process.exit(fail?1:0);}
