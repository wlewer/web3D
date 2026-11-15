/** 2026-11-10：一键 2D 浏览器模式（网页面板放大可操作）+ 无面板回退 + 退出回 3D */
import { chromium } from 'playwright';
const API='http://127.0.0.1:8000/api/v1'; const WEB='http://localhost:5173'; const MODEL='fc70d0a8';
let token=''; let pass=0,fail=0; const A=(n,v,d)=>{v?pass++:fail++;console.log(`${v?'PASS':'FAIL'}  ${n}${d?'  — '+d:''}`);};
const api=async(p,o={})=>{const r=await fetch(`${API}${p}`,{...o,headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,...(o.headers||{})}});const t=await r.text();try{return t?JSON.parse(t):null;}catch{return t;}};
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
const errs=[];p.on('pageerror',e=>errs.push(String(e)));
let s1=null,s2=null;
const mkScene=async(name,panels)=>{const c=await api('/scenes',{method:'POST',body:JSON.stringify({name})});const id=(c.data||c).id;await api(`/scenes/${id}`,{method:'PUT',body:JSON.stringify({name,status:'draft',cruise:null,coverUrl:null,panelCullM:null,data:{cards:[]},instances:[],panels,room:{model:{modelId:MODEL_FULL.id,name:MODEL_FULL.name,url:MODEL_FULL.url,format:MODEL_FULL.format,streaming:true,thumbnail:MODEL_FULL.thumbnail,category:MODEL_FULL.category,fileSize:MODEL_FULL.file_size,modelTransform:MODEL_FULL.modelTransform,cameraParams:MODEL_FULL.cameraParams},transform:{position:[0,0,0],rotation:[0,0,0],scale:1},description:''}})});return id;};
let MODEL_FULL=null;
try{
 await p.goto(`${WEB}/admin/login`,{waitUntil:'domcontentloaded'}); await p.waitForTimeout(900);
 const q=p.locator('text=快速登录').first(); if(await q.count()){await q.click(); await p.waitForTimeout(1500);}
 token=await p.evaluate(()=>localStorage.getItem('access_token')||'');
 const ml=await api('/models?page=1&page_size=500'); const list=ml?.data?.items||ml?.data||ml?.items||[];
 const m=list.find(x=>String(x.id).startsWith(MODEL)); const dr=await api(`/models/${m.id}`); const d=dr?.data??dr;
 const abs=u=>String(u||'').startsWith('http')?String(u):`http://localhost:8000${u}`;
 MODEL_FULL={id:d.id,name:d.name,url:abs(d.stream_url||d.model_url),format:String(d.format||'ply'),thumbnail:d.thumbnail_url?abs(d.thumbnail_url):undefined,category:d.category,file_size:d.file_size,modelTransform:d.metadata_json?.renderConfig?.modelTransform,cameraParams:d.camera_params};
 const webUrl='/app/dashboard-templates/'+encodeURIComponent('001 服务大数据可视化监管平台')+'/index.html';
 s1=await mkScene('探针-2D浏览',[ {id:'pnl-web',title:'大屏-2D浏览',component:'web',instanceId:null,anchor:[0,1.8,0],size:{w:4,h:2.6},rotationY:0,renderMode:'overlay',binding:{datasourceId:'',fields:[],refreshMs:0,resource:webUrl}} ]);
 const waitReady=async()=>{for(let i=0;i<45;i++){const ok=await p.evaluate(()=>{const v=window.__spViewer?.current;const s=v?.getStats?.();return !!(v&&s?.loaded&&s?.progress>=100);});if(ok)break;await p.waitForTimeout(1200);}await p.waitForTimeout(1200);};
 await p.goto(`${WEB}/spatial-editor?scene=${s1}`,{waitUntil:'domcontentloaded'}); await waitReady();

 // 一键 2D
 await p.locator('.sp-switch button',{hasText:'2D'}).click(); await p.waitForTimeout(1500);
 const browse=await p.evaluate(()=>{const el=document.querySelector('.sp-browse');const f=el?.querySelector('iframe');return el?{has:true,src:f?.getAttribute('src')||'',title:el.querySelector('.sp-browse__t')?.textContent||'',btns:[...el.querySelectorAll('.sp-chipbtn')].map(x=>x.textContent.trim())}:null;});
 A('D1 切 2D 自动打开面板浏览器',!!browse&&/001/.test(browse.src)&&/大屏-2D浏览/.test(browse.title),JSON.stringify(browse));
 A('D2 浏览器头有刷新/新窗口/退出 2D',!!browse&&browse.btns.includes('刷新')&&browse.btns.includes('新窗口')&&browse.btns.includes('退出 2D'),JSON.stringify(browse?.btns));
 const chrome=await p.evaluate(()=>{
   const root=document.querySelector('.sp-root');
   const rail=document.querySelector('.sp-rail'); const tl=document.querySelector('.sp-tl');
   const bd=document.querySelector('.sp-browse__bd'); const fr=document.querySelector('.sp-browse__frame');
   return {rail:rail?getComputedStyle(rail).display:null, tl:tl?getComputedStyle(tl).display:null,
     tlVar:getComputedStyle(root).getPropertyValue('--sp-timeline').trim(),
     bdOverflow:bd?getComputedStyle(bd).overflowY:null, dock:(()=>{const d=document.querySelector('.sp-dock');return d?getComputedStyle(d).display:null;})(), minW:fr?getComputedStyle(fr).minWidth:null, minH:fr?getComputedStyle(fr).minHeight:null};
 });
 A('D7 2D 自动收起左栏/右栏/时间轴，内容区可滚动',(chrome.rail==='none'||chrome.rail===null)&&chrome.tl==='none'&&chrome.tlVar==='0px'&&chrome.bdOverflow==='auto'&&chrome.minW==='1280px'&&chrome.minH==='720px'&&(chrome.dock==='none'||chrome.dock===null),JSON.stringify(chrome));
 await p.screenshot({path:'tests/out/spatial/Z1-2d-browse.png'});

 // 在 2D 浏览器里真实点击按钮
 const iframe=p.locator('.sp-browse__frame');
 const frame=p.frameLocator('.sp-browse__frame');
 await p.waitForTimeout(600);
 const btn=await frame.locator('#x-demo-submit').evaluate(el=>{const r=el.getBoundingClientRect();return [r.left,r.top,r.width,r.height];});
 const ib=await iframe.evaluate(el=>{const r=el.getBoundingClientRect();return {x:r.left,y:r.top,w:r.width,h:r.height,cw:el.clientWidth,ch:el.clientHeight};});
 let via='';
 try { await frame.locator('#x-demo-submit').click({timeout:4000}); } catch { /* ignore */ }
 await p.waitForTimeout(300);
 if (await frame.locator('#x-demo-mask').evaluate(el=>el.classList.contains('on'))) via='frameLocator';
 if (!via) {
   await p.mouse.click(ib.x+(btn[0]+btn[2]/2)/ib.cw*ib.w, ib.y+(btn[1]+btn[3]/2)/ib.ch*ib.h);
   await p.waitForTimeout(300);
   if (await frame.locator('#x-demo-mask').evaluate(el=>el.classList.contains('on'))) via='viewport';
 }
 const mask=!!via;
 A('D3 2D 浏览器内可真实点击并触发面板弹框',mask,`via=${via||'none'}`);
 await frame.locator('#x-demo-ok').evaluate(el=>el.click());
 await p.waitForTimeout(200);
 const sub=await frame.locator('body').evaluate(()=>window.__xDemoSubmitted||null);
 A('D4 面板交互回写后台标识（演示）',!!sub,JSON.stringify(sub));
 await p.screenshot({path:'tests/out/spatial/Z2-2d-browse-click.png'});

 // 退出 2D -> 回 3D
 await p.locator('.sp-browse .sp-chipbtn',{hasText:'退出 2D'}).click(); await p.waitForTimeout(900);
 const back=await p.evaluate(()=>({browse:!!document.querySelector('.sp-browse'),proj:window.__spViewer?.current?.getProjection?.()||null,pressed:document.querySelector('.sp-switch button[aria-pressed="true"]')?.textContent||''}));
 A('D5 退出 2D 回到 3D 透视视图',back.browse===false&&back.proj==='persp'&&back.pressed==='3D',JSON.stringify(back));

 // 无网页面板场景：2D 给真实原因，不装空白
 s2=await mkScene('探针-2D无网页',[ {id:'pnl-sign',title:'展签',component:'sign',instanceId:null,anchor:[0,1.4,0],size:{w:0.6,h:0.36},rotationY:0,text:'普通展签',binding:{datasourceId:'',fields:[],refreshMs:0}} ]);
 await p.goto(`${WEB}/spatial-editor?scene=${s2}`,{waitUntil:'domcontentloaded'}); await waitReady();
 await p.locator('.sp-switch button',{hasText:'2D'}).click(); await p.waitForTimeout(900);
 const fallback=await p.evaluate(()=>({browse:!!document.querySelector('.sp-browse'),tip:document.querySelector('.sp-2d-tip')?.textContent||''}));
 A('D6 无网页面板时给原因提示（不空白）',fallback.browse===false&&/没有可浏览/.test(fallback.tip),JSON.stringify(fallback));

 const realErrs=errs.filter(e=>!/\$ is not defined|jQuery is not defined/.test(e));
 A('Z1 无 JS 异常',realErrs.length===0,realErrs.slice(0,2).join(' | '));
}catch(e){fail++;console.log('EXCEPTION',e?.message||e);}finally{console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);for(const id of [s1,s2]){if(id){try{await api(`/scenes/${id}`,{method:'DELETE'});}catch{}}}await b.close();process.exit(fail?1:0);}
