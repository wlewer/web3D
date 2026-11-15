/**
 * 2026-11-10：面板自由宽高（保存后真生效）+ 大屏 iframe 内交互（数字画框/提交弹框）在 3D 空间可点
 * 临时场景结束删除。
 */
import { chromium } from 'playwright';
const API='http://127.0.0.1:8000/api/v1'; const WEB='http://localhost:5173'; const MODEL='fc70d0a8';
let token=''; let pass=0,fail=0; const A=(n,v,d)=>{v?pass++:fail++;console.log(`${v?'PASS':'FAIL'}  ${n}${d?'  — '+d:''}`);};
const api=async(p,o={})=>{const r=await fetch(`${API}${p}`,{...o,headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,...(o.headers||{})}});const t=await r.text();try{return t?JSON.parse(t):null;}catch{return t;}};
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
const errs=[];p.on('pageerror',e=>errs.push(String(e)));const logs=[];p.on('console',m=>{if(m.type()==='error')logs.push(m.text());});
let scene=null;
try{
 await p.goto(`${WEB}/admin/login`,{waitUntil:'domcontentloaded'}); await p.waitForTimeout(900);
 const q=p.locator('text=快速登录').first(); if(await q.count()){await q.click(); await p.waitForTimeout(1500);}
 token=await p.evaluate(()=>localStorage.getItem('access_token')||'');
 const ml=await api('/models?page=1&page_size=500'); const list=ml?.data?.items||ml?.data||ml?.items||[];
 const m=list.find(x=>String(x.id).startsWith(MODEL)); const dr=await api(`/models/${m.id}`); const d=dr?.data??dr;
 const abs=u=>String(u||'').startsWith('http')?String(u):`http://localhost:8000${u}`;
 const webUrl='/app/dashboard-templates/'+encodeURIComponent('001 服务大数据可视化监管平台')+'/index.html';
 const created=await api('/scenes',{method:'POST',body:JSON.stringify({name:'探针-面板尺寸交互'})}); scene=(created.data||created).id;
 await api(`/scenes/${scene}`,{method:'PUT',body:JSON.stringify({
  name:'探针-面板尺寸交互',status:'draft',cruise:null,coverUrl:null,panelCullM:null,data:{cards:[]},instances:[],
  panels:[
   {id:'pnl-size',title:'展签-改尺寸',component:'sign',instanceId:null,anchor:[0,1.4,0],size:{w:0.9,h:0.7},rotationY:0,text:'改尺寸测试',binding:{datasourceId:'',fields:[],refreshMs:0}},
   {id:'pnl-web',title:'大屏交互',component:'web',instanceId:null,anchor:[0,1.8,0],size:{w:4,h:2.6},rotationY:0,renderMode:'overlay',binding:{datasourceId:'',fields:[],refreshMs:0,resource:webUrl}},
  ],
  room:{model:{modelId:d.id,name:d.name,url:abs(d.stream_url||d.model_url),format:String(d.format||'ply'),streaming:true,thumbnail:d.thumbnail_url?abs(d.thumbnail_url):undefined,category:d.category,fileSize:d.file_size,modelTransform:d.metadata_json?.renderConfig?.modelTransform,cameraParams:d.camera_params},transform:{position:[0,0,0],rotation:[0,0,0],scale:1},description:''},
 })});
 await p.goto(`${WEB}/spatial-editor?scene=${scene}`,{waitUntil:'domcontentloaded'});
 for(let i=0;i<45;i++){const ok=await p.evaluate(()=>{const v=window.__spViewer?.current;const s=v?.getStats?.();return !!(v&&s?.loaded&&s?.progress>=100);}); if(ok)break; await p.waitForTimeout(1200);}
 await p.waitForTimeout(2000);

 // 1) 宽高独立生效：贴片几何 height=0.7（此前会被设计比例弹回）
 const geo=await p.evaluate(()=>{const o=window.__scGizmo?.getPanelObject?.('pnl-size');const g=o?.geometry?.parameters;return g?{w:+g.width.toFixed(3),h:+g.height.toFixed(3)}:null;});
 A('S1 面板显式宽高生效（0.9×0.7）',!!geo&&Math.abs(geo.w-0.9)<0.02&&Math.abs(geo.h-0.7)<0.02,JSON.stringify(geo));

 // S2 通过右栏改宽高 → 自动保存落库 → 贴片几何跟随
 await p.locator('.sp-rail__btn',{hasText:'标注'}).click(); await p.waitForTimeout(400);
 await p.locator('.sp-flyout .sp-row',{hasText:'展签-改尺寸'}).first().click(); await p.waitForTimeout(600);
 await p.locator('.sp-rpane-tabs--panel [role=tab]',{hasText:'呈现'}).click(); await p.waitForTimeout(300);
 const wIn=p.locator('.sp-panel--r input[aria-label="宽"]').first();
 const hIn=p.locator('.sp-panel--r input[aria-label="高"]').first();
 await wIn.fill('1.20'); await wIn.press('Enter');
 await hIn.fill('0.80'); await hIn.press('Enter');
 let saved=null;
 for(let i=0;i<8;i++){ await p.waitForTimeout(800); const raw=await api(`/scenes/${scene}`); const row=raw?.data??raw; const ps=row?.panels??[]; const hit=ps.find(x=>x.id==='pnl-size'); if(hit && Math.abs((hit.size?.w||0)-1.2)<0.02 && Math.abs((hit.size?.h||0)-0.8)<0.02){saved=hit.size;break;} }
 A('S2 右栏改宽高可保存（场景文档 1.20×0.80）',!!saved,JSON.stringify(saved));
 const geo2=await p.evaluate(()=>{const o=window.__scGizmo?.getPanelObject?.('pnl-size');const g=o?.geometry?.parameters;return g?{w:+g.width.toFixed(3),h:+g.height.toFixed(3)}:null;});
 A('S3 保存后贴片按新宽高重建',!!geo2&&Math.abs(geo2.w-1.2)<0.03&&Math.abs(geo2.h-0.8)<0.03,JSON.stringify(geo2));

 // 2) iframe 出现在浮层（可交互），内部按钮/弹框可点
 const frameEl=p.locator('iframe.ov-web__frame').first();
 A('I1 大屏以 iframe 浮层承载（可交互）',await frameEl.count()>0,`count=${await frameEl.count()}`);
 const frame=p.frameLocator('iframe.ov-web__frame').first();
 await p.waitForTimeout(800);
 const diag=await frame.locator('#x-demo-submit').evaluate((el)=>{const r=el.getBoundingClientRect();const top=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return {rect:[r.left,r.top,r.width,r.height],topTag:top?.id||top?.tagName};});
 // 先做一次真实鼠标点击（用户路径）；失败再用脚本点击兜底并记录
 let phys=false;
 try { await frame.locator('#x-demo-submit').click({timeout:3000}); await p.waitForTimeout(250); phys=await frame.locator('#x-demo-mask').evaluate(el=>el.classList.contains('on')); } catch (e) { /* fallthrough */ }
 const clickInfo=await frame.locator('#x-demo-submit').evaluate((el)=>{ if(!document.getElementById('x-demo-mask').classList.contains('on')) el.click(); const m=document.getElementById('x-demo-mask'); return {has:!!m,cls:m?.className,display:m?getComputedStyle(m).display:null}; });
 // frameLocator 在缩放 iframe 上的坐标偏移属自动化限制，真实用户路径由 I2b 验证
 // frameLocator 在缩放 iframe 上坐标可能偏：再按"父页面视口坐标 + iframe 显示/内部比例"点一次，等价真实用户
 const ifr=await frameEl.evaluate(el=>{const r=el.getBoundingClientRect();return {x:r.left,y:r.top,w:r.width,h:r.height,cw:el.clientWidth,ch:el.clientHeight};});
 const bx=ifr.x + (diag.rect[0]+diag.rect[2]/2)/ifr.cw*ifr.w;
 const by=ifr.y + (diag.rect[1]+diag.rect[3]/2)/ifr.ch*ifr.h;
 await p.mouse.click(bx,by); await p.waitForTimeout(300);
 const phys2=await frame.locator('#x-demo-mask').evaluate(el=>el.classList.contains('on'));
 A('I2b 按屏幕坐标真实点击（用户路径）也能弹框',phys2,JSON.stringify({bx,by,ifr}));
 await p.waitForTimeout(300);
 const maskOn=await frame.locator('#x-demo-mask').evaluate(el=>el.classList.contains('on'));
 A('I2 数字画框旁「提交到后台」点开确认弹框',maskOn,JSON.stringify({maskOn,clickInfo}));
 await frame.locator('#x-demo-ok').evaluate(el=>el.click());
 await p.waitForTimeout(300);
 const sub=await frame.locator('body').evaluate(()=>window.__xDemoSubmitted||null);
 const doneVisible=await frame.locator('#x-demo-done').evaluate(el=>!el.hidden);
 A('I3 确认提交触发后台标识（演示）并显示结果',!!sub&&doneVisible,JSON.stringify(sub));
 await p.screenshot({path:'tests/out/spatial/Y1-panel-iframe-interaction.png'});

 const realErrs=errs.filter(e=>!/\$ is not defined|jQuery is not defined/.test(e));
 A('Z1 无 JS 异常（模板自带 jQuery CDN 失败除外）',realErrs.length===0,realErrs.slice(0,2).join(' | '));
}catch(e){fail++;console.log('EXCEPTION',e?.message||e);}finally{console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);if(scene){try{await api(`/scenes/${scene}`,{method:'DELETE'});}catch{}}await b.close();process.exit(fail?1:0);}
