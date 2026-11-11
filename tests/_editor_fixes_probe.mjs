/** 2026-11-10 修复验收：大屏模板落位为 web+index.html；展签页签精简；卡片坐标不再 0 */
import { chromium } from 'playwright';
const API='http://127.0.0.1:8000/api/v1', WEB='http://localhost:5173', MODEL='fc70d0a8';
let token='',pass=0,fail=0;const A=(n,v,d)=>{v?pass++:fail++;console.log(`${v?'PASS':'FAIL'}  ${n}${d?'  — '+d:''}`)};
const api=async(p,o={})=>{const r=await fetch(`${API}${p}`,{...o,headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,...(o.headers||{})}});const t=await r.text();try{return t?JSON.parse(t):null}catch{return t}};
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940']});const p=await(await b.newContext({viewport:{width:1500,height:880}})).newPage();let scene=null;const errs=[];p.on('pageerror',e=>errs.push(String(e)));
try{
 await p.goto(`${WEB}/admin/login`,{waitUntil:'domcontentloaded'});await p.waitForTimeout(900);const q=p.locator('text=快速登录').first();if(await q.count()){await q.click();await p.waitForTimeout(1500);}token=await p.evaluate(()=>localStorage.getItem('access_token')||'');
 const ml=await api('/models?page=1&page_size=500');const list=ml?.data?.items||ml?.data||ml?.items||[];const m=list.find(x=>String(x.id).startsWith(MODEL));const dr=await api(`/models/${m.id}`);const d=dr?.data??dr;const abs=u=>String(u||'').startsWith('http')?String(u):`http://localhost:8000${u}`;
 const c=await api('/scenes',{method:'POST',body:JSON.stringify({name:'探针-编辑器修复'})});scene=(c.data||c).id;
 await api(`/scenes/${scene}`,{method:'PUT',body:JSON.stringify({name:'探针-编辑器修复',status:'draft',cruise:null,coverUrl:null,panelCullM:null,
   data:{cards:[{id:'crd-1',kind:'entity',title:'卡片坐标',instanceId:null,anchor:[1.5,1.1,-2.2],sizePx:{w:240,h:104},priority:60,placement:'world',occlusion:'dim',content:{rows:[{cells:['设备','3# 泵']}]},binding:{datasourceId:'',fields:[],refreshMs:0}}]},
   instances:[],panels:[{id:'pnl-s',title:'展签页签',component:'sign',instanceId:null,anchor:[0,1.4,-2],size:{w:0.6,h:0.36},rotationY:0,text:'展签',binding:{datasourceId:'',fields:[],refreshMs:0}}],
   room:{model:{modelId:d.id,name:d.name,url:abs(d.stream_url||d.model_url),format:String(d.format||'ply'),streaming:true,modelTransform:d.metadata_json?.renderConfig?.modelTransform,cameraParams:d.camera_params},transform:{position:[0,0,0],rotation:[0,0,0],scale:1},description:''}})});
 await p.goto(`${WEB}/spatial-editor?scene=${scene}`,{waitUntil:'domcontentloaded'});
 for(let i=0;i<45;i++){const ok=await p.evaluate(()=>{const v=window.__spViewer?.current;const s=v?.getStats?.();return !!(v&&s?.loaded&&s?.progress>=100)});if(ok)break;await p.waitForTimeout(1200)}await p.waitForTimeout(1500);
 await p.locator('.sp-rail__btn',{hasText:'标注'}).click();await p.waitForTimeout(400);
 // 展签页签：无"交互"
 await p.locator('.sp-flyout .sp-row',{hasText:'展签页签'}).first().click();await p.waitForTimeout(500);
 const tabs=await p.evaluate(()=>[...document.querySelectorAll('.sp-rpane-tabs--panel [role=tab]')].map(x=>x.textContent.trim()));
 A('T1 展签右栏只留 内容/呈现（不再有无效的"交互"）',tabs.join(',')==='内容,呈现',JSON.stringify(tabs));
 // 卡片坐标不为 0
 await p.locator('.sp-flyout .sp-row',{hasText:'卡片坐标'}).first().click();await p.waitForTimeout(500);
 const coords=await p.evaluate(()=>[...document.querySelectorAll('.sp-flyout .sp-cell input')].slice(0,3).map(i=>i.value));
 A('C1 选中卡片时空间坐标显示真实值（不再 0,0,0）',Math.abs(parseFloat(coords[0])-1.5)<0.01&&Math.abs(parseFloat(coords[2])+2.2)<0.01,JSON.stringify(coords));
 // 大屏模板落位 -> web + index.html
 await p.locator('.sp-rail__btn',{hasText:'组件'}).click();await p.waitForTimeout(400);
 await p.locator('.sp-flyout .sp-tab',{hasText:'面板'}).click();await p.waitForTimeout(700);
 const stage=await p.locator('.sc-stage__viewport').boundingBox();
 await p.locator('.sp-flyout .sp-card',{hasText:'服务大数据可视化监管平台'}).first().click();await p.waitForTimeout(300);
 await p.mouse.click(stage.x+stage.width*0.5,stage.y+stage.height*0.55);
 let hit=null;for(let i=0;i<10;i++){await p.waitForTimeout(800);const raw=await api(`/scenes/${scene}`);const row=raw?.data??raw;const ps=row?.panels||[];hit=ps.find(x=>x.component==='web');if(hit)break;}
 A('W1 大屏模板落位为 web 面板且绑定 index.html',!!hit&&/dashboard-templates\/001/.test(hit.binding?.resource||''),JSON.stringify(hit&&{comp:hit.component,res:hit.binding?.resource,mode:hit.renderMode}));
 await p.waitForTimeout(2500);
 const iframe=await p.evaluate(()=>{const f=document.querySelector('.ov-web__frame');return f?{src:f.getAttribute('src'),w:f.getBoundingClientRect().width}:null;});
 A('W2 大屏以 iframe 浮层显示真实模板内容',!!iframe&&/001/.test(iframe.src),JSON.stringify(iframe));
 A('W3 大屏面板尺寸按模板默认 4×2.25 保留',!!hit&&Math.abs((hit.size?.w||0)-4)<0.2,JSON.stringify(hit?.size));
 await p.screenshot({path:'tests/out/spatial/W3-template-web-panel.png'});
 const real=errs.filter(e=>!/\$ is not defined|jQuery is not defined/.test(e));
 A('Z1 无异常（模板自带 jQuery CDN 除外）',real.length===0,real.slice(0,2).join(' | '));
}catch(e){fail++;console.log('EXCEPTION',e?.message||e)}finally{console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);if(scene){try{await api(`/scenes/${scene}`,{method:'DELETE'})}catch{}}await b.close();process.exit(fail?1:0)}
