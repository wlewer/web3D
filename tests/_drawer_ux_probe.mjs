/** 抽屉 UX：输入不失焦 / 类型一栏 / 类型切换案例联动 / 列表标题标签同一行 */
import { chromium } from 'playwright';
const WEB='http://localhost:5173';
let pass=0,fail=0; const A=(n,v,d)=>{v?pass++:fail++;console.log(`${v?'PASS':'FAIL'}  ${n}${d?'  — '+d:''}`);};
const b=await chromium.launch({headless:false,channel:'chrome',args:['--window-size=1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
const errs=[];p.on('pageerror',e=>errs.push(String(e)));
const openKind=async(kind)=>{ await p.getByRole('tab',{name:new RegExp(kind)}).click(); await p.waitForTimeout(700); await p.locator(`.tpl-packs[data-kind="${({海报:'poster',视频:'video',展签:'sign',标签卡:'card'})[kind]}"] .tpl-card`).first().locator('.tpl-card__acts button').first().click(); await p.waitForTimeout(700); };
const closeDrawer=async()=>{ await p.locator('.ant-drawer-footer button').filter({hasText:'取'}).first().click(); await p.waitForTimeout(400); };
try{
 await p.goto(`${WEB}/admin/login`,{waitUntil:'domcontentloaded'}); await p.waitForTimeout(900);
 const q=p.locator('text=快速登录').first(); if(await q.count()){await q.click(); await p.waitForTimeout(1500);}
 await p.goto(`${WEB}/admin/dashboard-templates`,{waitUntil:'domcontentloaded'}); await p.waitForTimeout(1800);
 await p.getByRole('tab',{name:/标签卡/}).click(); await p.waitForTimeout(800);

 // 列表：标题与标签同一行（不跨行）
 const meta=await p.evaluate(()=>{
   const card=document.querySelector('.tpl-packs[data-kind="card"] .tpl-card');
   const n=card?.querySelector('.tpl-card__name')?.getBoundingClientRect();
   const t=card?.querySelector('.tpl-card__tags')?.getBoundingClientRect();
   return n&&t?{nb:Math.round(n.bottom),tt:Math.round(t.top)}:null;
 });
 A('L1 列表卡标题与标签不重叠（上下两行）',!!meta&&meta.nb<=meta.tt+2,JSON.stringify(meta));

 await openKind('标签卡');
 // 类型选项一栏、不省略
 const opts=await p.evaluate(()=>{
   const seg=document.querySelector('.ant-drawer-content .tpl-form .ant-segmented');
   return [...(seg?.querySelectorAll('.ant-segmented-item-label')||[])].map(el=>({t:el.textContent.trim(),top:Math.round(el.getBoundingClientRect().top),trunc:el.scrollWidth>el.clientWidth+1}));
 });
 A('V1 卡类型五种一栏、不省略',opts.length===5&&new Set(opts.map(o=>o.top)).size===1&&opts.every(o=>!o.trunc),JSON.stringify(opts));

 // 切换类型 → 预览案例跟着变（警示卡 = 红色）
 await p.locator('.tpl-form .ant-segmented-item-label',{hasText:'警示卡'}).click(); await p.waitForTimeout(500);
 const alertStyle=await p.evaluate(()=>{const el=document.querySelector('.ant-drawer-content .tpl-mini-card');const cs=el?getComputedStyle(el):null;return cs?{accent:cs.getPropertyValue('--ov-accent').trim(),text:el.textContent}:null;});
 A('V2 切换卡类型后预览立即换成对应案例',!!alertStyle&&alertStyle.accent==='#ef4444',JSON.stringify(alertStyle));

 // 正文输入：连续打字不失焦
 await p.locator('.tpl-drawer__tab',{hasText:'卡片内容'}).click(); await p.waitForTimeout(300);
 const ta=p.locator('.tpl-form textarea').first();
 await ta.click();
 await p.keyboard.type('测试正文内容',{delay:40});
 await p.waitForTimeout(200);
 const focus=await p.evaluate(()=>({tag:document.activeElement?.tagName,val:document.querySelector('.tpl-form textarea')?.value||''}));
 A('T1 正文连续输入 6 字不失焦',focus.tag==='TEXTAREA'&&focus.val==='测试正文内容',JSON.stringify(focus));

 // 名称输入连续打字
 await p.locator('.tpl-drawer__tab',{hasText:'基本'}).click(); await p.waitForTimeout(200);
 const nameInput=p.locator('.tpl-field',{hasText:'模板名称'}).locator('input').first();
 await nameInput.click(); await p.keyboard.type('ABC',{delay:40});
 const nfocus=await p.evaluate(()=>({tag:document.activeElement?.tagName,val:document.activeElement?.value}));
 A('T2 名称连续输入不失焦',nfocus.tag==='INPUT'&&/ABC$/.test(nfocus.val||''),JSON.stringify(nfocus));
 await closeDrawer();

 // 视频：切直播 → 占位案例变（无需下拉）
 await openKind('视频');
 const vtabs=await p.evaluate(()=>[...document.querySelectorAll('.ant-drawer-content .tpl-drawer__tab')].map(x=>x.textContent.trim()));
 A('D1 视频抽屉有页签',vtabs.length>=2&&vtabs.includes('视频与声音'),JSON.stringify(vtabs));
 await p.locator('.tpl-form .ant-segmented-item-label',{hasText:'直播 / HLS'}).click(); await p.waitForTimeout(500);
 const vph=await p.evaluate(()=>document.querySelector('.ant-drawer-content .tpl-cover__ph')?.textContent||'');
 A('V3 视频类型切换后占位案例跟着变',/直播源待填写/.test(vph),vph);
 await closeDrawer();

 // 海报：切横版 → 空态骨架比例跟着变
 await openKind('海报');
 await p.locator('.tpl-form .ant-segmented-item-label',{hasText:'横版 16:9'}).click(); await p.waitForTimeout(500);
 const sk=await p.evaluate(()=>{const el=document.querySelector('.ant-drawer-content .tpl-poster-sk');return el?{variant:el.getAttribute('data-variant'),ar:getComputedStyle(el.querySelector('.tpl-poster-sk__frame')).aspectRatio}:null;});
 A('V4 海报版式切换后案例骨架跟着变',!!sk&&sk.variant==='landscape',JSON.stringify(sk));
 await closeDrawer();

 // 展签：类型切换案例（安全告知牌 → 红色牌）
 await openKind('展签');
 const stabs=await p.evaluate(()=>[...document.querySelectorAll('.ant-drawer-content .tpl-drawer__tab')].map(x=>x.textContent.trim()));
 A('D2 展签抽屉有页签',stabs.includes('牌面内容')&&stabs.includes('版式'),JSON.stringify(stabs));
 await p.locator('.tpl-form .ant-segmented-item-label',{hasText:'安全告知牌'}).click(); await p.waitForTimeout(900);
 const spx=await p.evaluate(()=>{
   const cv=document.querySelector('.ant-drawer-content .tpl-drawer__side-box canvas');
   if(!cv||!cv.getContext) return null;
   const d=cv.getContext('2d').getImageData(53,62,1,1).data; return [d[0],d[1],d[2]];
 });
 A('V5 展签类型切换后牌面配色跟着变（安全=红）',!!spx&&spx[0]>120&&spx[0]>spx[1]+20,JSON.stringify(spx));
 await p.screenshot({path:'tests/out/spatial/X1-sign-safety-variant.png'});
 await closeDrawer();
 await p.screenshot({path:'tests/out/spatial/X0-list-cards.png'});
 A('Z1 无 JS 异常',errs.length===0,errs.slice(0,2).join(' | '));
}catch(e){fail++;console.log('EXCEPTION',e?.message||e);}finally{console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);await b.close();process.exit(fail?1:0);}
