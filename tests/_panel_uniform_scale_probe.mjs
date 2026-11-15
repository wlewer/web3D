/** 面板缩放工具：强制等比（模拟 Gizmo 单轴拉 1.6 → 两轴同步，落库比例不变） */
import { chromium } from 'playwright';
const API='http://127.0.0.1:8000/api/v1'; const WEB='http://localhost:5173'; const MODEL='fc70d0a8';
let token=''; let pass=0,fail=0; const A=(n,v,d)=>{v?pass++:fail++;console.log(`${v?'PASS':'FAIL'}  ${n}${d?'  — '+d:''}`);};
const api=async(p,o={})=>{const r=await fetch(`${API}${p}`,{...o,headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,...(o.headers||{})}});const t=await r.text();try{return t?JSON.parse(t):null;}catch{return t;}};
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
const errs=[];p.on('pageerror',e=>errs.push(String(e)));
let scene=null;
try{
 await p.goto(`${WEB}/admin/login`,{waitUntil:'domcontentloaded'}); await p.waitForTimeout(900);
 const q=p.locator('text=快速登录').first(); if(await q.count()){await q.click(); await p.waitForTimeout(1500);}
 token=await p.evaluate(()=>localStorage.getItem('access_token')||'');
 const ml=await api('/models?page=1&page_size=500'); const list=ml?.data?.items||ml?.data||ml?.items||[];
 const m=list.find(x=>String(x.id).startsWith(MODEL)); const dr=await api(`/models/${m.id}`); const d=dr?.data??dr;
 const abs=u=>String(u||'').startsWith('http')?String(u):`http://localhost:8000${u}`;
 const c=await api('/scenes',{method:'POST',body:JSON.stringify({name:'探针-等比缩放'})}); scene=(c.data||c).id;
 await api(`/scenes/${scene}`,{method:'PUT',body:JSON.stringify({name:'探针-等比缩放',status:'draft',cruise:null,coverUrl:null,panelCullM:null,data:{cards:[]},instances:[],panels:[{id:'pnl-s',title:'等比面板',component:'sign',instanceId:null,anchor:[0,1.4,0],size:{w:0.9,h:0.7},rotationY:0,text:'等比',binding:{datasourceId:'',fields:[],refreshMs:0}}],room:{model:{modelId:d.id,name:d.name,url:abs(d.stream_url||d.model_url),format:String(d.format||'ply'),streaming:true,thumbnail:d.thumbnail_url?abs(d.thumbnail_url):undefined,category:d.category,fileSize:d.file_size,modelTransform:d.metadata_json?.renderConfig?.modelTransform,cameraParams:d.camera_params},transform:{position:[0,0,0],rotation:[0,0,0],scale:1},description:''}})});
 await p.goto(`${WEB}/spatial-editor?scene=${scene}`,{waitUntil:'domcontentloaded'});
 for(let i=0;i<45;i++){const ok=await p.evaluate(()=>{const v=window.__spViewer?.current;const s=v?.getStats?.();return !!(v&&s?.loaded&&s?.progress>=100);});if(ok)break;await p.waitForTimeout(1200);}
 await p.waitForTimeout(1500);
 await p.locator('.sp-rail__btn',{hasText:'标注'}).click(); await p.waitForTimeout(400);
 await p.locator('.sp-flyout .sp-row',{hasText:'等比面板'}).first().click(); await p.waitForTimeout(500);
 await p.getByRole('button',{name:/缩放/}).first().click(); await p.waitForTimeout(300); // 切缩放工具

 const sim=await p.evaluate(()=>{
   const tc=window.__scGizmo?.panelTc; if(!tc?.object) return {err:'no tc'};
   tc.dispatchEvent({ type:'mouseDown' });
   tc.object.scale.set(1.2,1.6,1);           // 模拟只拉 Y 轴
   tc.dispatchEvent({ type:'objectChange' });
   const synced=[tc.object.scale.x,tc.object.scale.y];
   window.dispatchEvent(new MouseEvent('mouseup'));
   return {synced, has:true};
 });
 A('U1 单轴拉 1.6 → Gizmo 两轴立即同步等比',!!sim.has&&Math.abs(sim.synced[0]-sim.synced[1])<1e-3,JSON.stringify(sim));

 let size=null;
 for(let i=0;i<8;i++){await p.waitForTimeout(700);const raw=await api(`/scenes/${scene}`);const row=raw?.data??raw;const hit=(row?.panels||[]).find(x=>x.id==='pnl-s');if(hit){size=hit.size;if(Math.abs(size.w-1.44)<0.05)break;}}
 const ratio=size?size.w/size.h:0;
 A('U2 落库尺寸仍等比（0.9:0.7，k≈1.6）',!!size&&Math.abs(ratio-0.9/0.7)<0.01&&size.w>1.2&&size.w<1.7,JSON.stringify(size));
 const geo=await p.evaluate(()=>{const o=window.__scGizmo?.getPanelObject?.('pnl-s');const g=o?.geometry?.parameters;return g?{w:+g.width.toFixed(3),h:+g.height.toFixed(3)}:null;});
 A('U3 贴片几何等比重建',!!geo&&Math.abs(geo.w/geo.h-0.9/0.7)<0.01,JSON.stringify(geo));
 A('Z1 无 JS 异常',errs.length===0,errs.slice(0,2).join(' | '));
}catch(e){fail++;console.log('EXCEPTION',e?.message||e);}finally{console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);if(scene){try{await api(`/scenes/${scene}`,{method:'DELETE'});}catch{}}await b.close();process.exit(fail?1:0);}
