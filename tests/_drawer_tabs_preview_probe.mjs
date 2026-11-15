/** 模板抽屉：页签化（基本/内容/版式）+ 预览收成悬停图标 */
import { chromium } from 'playwright';
const WEB='http://localhost:5173';
let pass=0,fail=0; const A=(n,v,d)=>{v?pass++:fail++;console.log(`${v?'PASS':'FAIL'}  ${n}${d?'  — '+d:''}`);};
const b=await chromium.launch({headless:false,channel:'chrome',args:['--window-size=1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
const errs=[];p.on('pageerror',e=>errs.push(String(e)));
try{
 await p.goto(`${WEB}/admin/login`,{waitUntil:'domcontentloaded'}); await p.waitForTimeout(900);
 const q=p.locator('text=快速登录').first(); if(await q.count()){await q.click(); await p.waitForTimeout(1500);}
 await p.goto(`${WEB}/admin/dashboard-templates`,{waitUntil:'domcontentloaded'}); await p.waitForTimeout(2000);
 await p.getByRole('tab',{name:/标签卡/}).click(); await p.waitForTimeout(900);
 await p.locator('.tpl-packs[data-kind="card"] .tpl-card').first().locator('.tpl-card__acts button').first().click();
 await p.waitForTimeout(800);
 const base=await p.evaluate(()=>{
   const d=document.querySelector('.ant-drawer-content'); if(!d) return null;
   const tabs=[...d.querySelectorAll('.tpl-drawer__tab')].map(x=>({t:x.textContent.trim(),sel:x.getAttribute('aria-selected')}));
   const hd=d.querySelector('.tpl-drawer__hd');
   const vis=[...d.querySelectorAll('.tpl-form [data-form-tab]')].filter(el=>getComputedStyle(el).display!=='none').map(el=>el.querySelector('.tpl-field__label')?.textContent?.trim()).filter(Boolean);
   const side=d.querySelector('.tpl-drawer__hd .tpl-drawer__side-box');
   const sideCard=d.querySelector('.tpl-drawer__hd .tpl-mini-card');
   const facts=d.querySelector('.tpl-drawer__hd .tpl-drawer__facts');
   const sr=side?.getBoundingClientRect(), fr=facts?.getBoundingClientRect();
   const scs=sideCard?getComputedStyle(sideCard):null;
   return {tabs, hdH:hd?Math.round(hd.getBoundingClientRect().height):null, vis,
     hasOldPreview:!!d.querySelector('.tpl-drawer__preview'),
     hasPreviewBtn:!!d.querySelector('.tpl-preview-btn'),
     sideVis:scs?.visibility, sideOpacity:scs?.opacity, sideHas:!!sideCard,
     sideW:sr?Math.round(sr.width):null, twoCol:!!sr&&!!fr&&sr.right<=fr.left+1};
 });
 A('A1 抽屉出现 基本/卡片内容/版式 页签',base&&base.tabs.map(t=>t.t).join(',')==='基本,卡片内容,版式',JSON.stringify(base?.tabs));
 A('A2 默认只显示「基本」字段',base&&base.vis.includes('卡类型')&&base.vis.includes('模板名称')&&!base.vis.some(x=>/参数行/.test(x)),JSON.stringify(base?.vis));
 A('A3 大预览块已移除、头部压缩',base&&base.hasOldPreview===false&&base.hdH!=null&&base.hdH<240,`hdH=${base?.hdH} old=${base?.hasOldPreview}`);
 A('A4 左栏预览常显（无需悬停/触发）',base&&base.sideHas===true&&base.sideVis==='visible'&&parseFloat(base.sideOpacity||'0')>0.9&&base.hasPreviewBtn===false,JSON.stringify({v:base?.sideVis,o:base?.sideOpacity,has:base?.sideHas,btn:base?.hasPreviewBtn}));

 await p.locator('.tpl-drawer__tab',{hasText:'卡片内容'}).click(); await p.waitForTimeout(300);
 const c=await p.evaluate(()=>[...document.querySelectorAll('.tpl-form [data-form-tab]')].filter(el=>getComputedStyle(el).display!=='none').map(el=>el.querySelector('.tpl-field__label')?.textContent?.trim()).filter(Boolean));
 A('A5 切「卡片内容」只显示内容字段',c.some(x=>/参数行/.test(x))&&!c.includes('模板名称'),JSON.stringify(c));

 await p.locator('.tpl-drawer__tab',{hasText:'版式'}).click(); await p.waitForTimeout(300);
 const l=await p.evaluate(()=>[...document.querySelectorAll('.tpl-form [data-form-tab]')].filter(el=>getComputedStyle(el).display!=='none').map(el=>el.querySelector('.tpl-field__label')?.textContent?.trim()).filter(Boolean));
 A('A6 切「版式」只显示版式设计',l.length===1&&/版式设计/.test(l[0]||''),JSON.stringify(l));
 // 扩展令牌：参数行上下排 + 分隔线 -> 预览立刻变
 await p.locator('.tpl-layout .ant-segmented-item-label',{hasText:'上下'}).first().click(); await p.waitForTimeout(400);
 const rowsExt=await p.evaluate(()=>{
   const card=document.querySelector('.ant-drawer-content .tpl-mini-card');
   const row=card?.querySelector('.tpl-mini-card__row');
   return card&&row?{dr:card.getAttribute('data-rows'),dir:getComputedStyle(row).flexDirection}:null;
 });
 A('A6b 扩展令牌：参数行可切上下（预览即时变）',!!rowsExt&&rowsExt.dr==='stack'&&rowsExt.dir==='column',JSON.stringify(rowsExt));

 // 两栏：左预览 + 右表单（有空间就把效果摆出来）
 A('A7 头部左右布局：预览在左、文案在右',!!base?.twoCol&&base.sideW>=240,JSON.stringify({twoCol:base?.twoCol,sideW:base?.sideW}));
 await p.screenshot({path:'tests/out/spatial/W1-drawer-tabs-hover.png'});

 A('Z1 无 JS 异常',errs.length===0,errs.slice(0,2).join(' | '));
}catch(e){fail++;console.log('EXCEPTION',e?.message||e);}finally{console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);await b.close();process.exit(fail?1:0);}
