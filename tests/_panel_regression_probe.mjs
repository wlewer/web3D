import { chromium } from 'playwright';
const API='http://127.0.0.1:8000/api/v1', WEB='http://localhost:5173', MODEL='fc70d0a8';
let token='',pass=0,fail=0;const A=(n,v,d)=>{v?pass++:fail++;console.log(`${v?'PASS':'FAIL'}  ${n}${d?'  — '+d:''}`)};
const api=async(p,o={})=>{const r=await fetch(`${API}${p}`,{...o,headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,...(o.headers||{})}});const t=await r.text();try{return t?JSON.parse(t):null}catch{return t}};
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11']});const p=await(await b.newContext({viewport:{width:1500,height:880}})).newPage();let scene=null;
try{
 await p.goto(`${WEB}/admin/login`,{waitUntil:'domcontentloaded'});await p.waitForTimeout(900);const q=p.locator('text=快速登录').first();if(await q.count()){await q.click();await p.waitForTimeout(1500);}token=await p.evaluate(()=>localStorage.getItem('access_token')||'');
 const ml=await api('/models?page=1&page_size=500');const list=ml?.data?.items||ml?.data||ml?.items||[];const m=list.find(x=>String(x.id).startsWith(MODEL));const dr=await api(`/models/${m.id}`);const d=dr?.data??dr;const abs=u=>String(u||'').startsWith('http')?String(u):`http://localhost:8000${u}`;
 const c=await api('/scenes',{method:'POST',body:JSON.stringify({name:'探针-回归'})});scene=(c.data||c).id;
 await api(`/scenes/${scene}`,{method:'PUT',body:JSON.stringify({name:'探针-回归',status:'draft',cruise:null,coverUrl:null,panelCullM:null,data:{cards:[]},instances:[],panels:[
  {id:'pnl-k',title:'看板',component:'kpi',instanceId:null,anchor:[0,1.8,-3],size:{w:1.6,h:0.9},rotationY:0,binding:{datasourceId:'',fields:[],refreshMs:0}},
  {id:'pnl-s',title:'展签',component:'sign',instanceId:null,anchor:[1.2,1.4,-3],size:{w:0.9,h:0.7},rotationY:0,text:'展签正文',binding:{datasourceId:'',fields:[],refreshMs:0}}
 ],room:{model:{modelId:d.id,name:d.name,url:abs(d.stream_url||d.model_url),format:String(d.format||'ply'),streaming:true,modelTransform:d.metadata_json?.renderConfig?.modelTransform,cameraParams:d.camera_params},transform:{position:[0,0,0],rotation:[0,0,0],scale:1},description:''}})});
 await p.goto(`${WEB}/spatial-editor?scene=${scene}`,{waitUntil:'domcontentloaded'});
 for(let i=0;i<45;i++){const ok=await p.evaluate(()=>{const v=window.__spViewer?.current;const s=v?.getStats?.();return !!(v&&s?.loaded&&s?.progress>=100)});if(ok)break;await p.waitForTimeout(1200)}await p.waitForTimeout(1500);
 const paint=await p.evaluate(()=>{
  const sample=(id)=>{const o=window.__scGizmo?.getPanelObject?.(id);const cv=o?.material?.map?.image;if(!cv||!cv.getContext)return null;const ctx=cv.getContext('2d');const pts=[[0.5,0.2],[0.5,0.5],[0.2,0.8]];return pts.map(([x,y])=>{const d=ctx.getImageData(Math.round(cv.width*x),Math.round(cv.height*y),1,1).data;return [d[0],d[1],d[2],d[3]]})};
  return {kpi:sample('pnl-k'),sign:sample('pnl-s'),kpiCv:(()=>{const o=window.__scGizmo?.getPanelObject?.('pnl-k');const cv=o?.material?.map?.image;return cv?[cv.width,cv.height]:null})()};
 });
 const nonEmpty=(arr)=>Array.isArray(arr)&&arr.some(px=>px&&(px[3]>10||px[0]+px[1]+px[2]>30));
 A('R1 面板贴图有真实像素（不为空白）',nonEmpty(paint.kpi)&&nonEmpty(paint.sign),JSON.stringify(paint));
 // 模拟移动
 await p.locator('.sp-rail__btn',{hasText:'标注'}).click();await p.waitForTimeout(400);
 await p.locator('.sp-flyout .sp-row',{hasText:'展签'}).first().click();await p.waitForTimeout(400);
 await p.getByRole('button',{name:/移动/}).first().click();await p.waitForTimeout(300);
 const mv=await p.evaluate(()=>{const tc=window.__scGizmo?.panelTc;if(!tc?.object)return {err:'no'};tc.dispatchEvent({type:'mouseDown'});const o=tc.object;const before=[o.position.x,o.position.y,o.position.z];o.position.x+=1.2;tc.dispatchEvent({type:'objectChange'});window.dispatchEvent(new MouseEvent('mouseup'));return {before,after:[o.position.x,o.position.y,o.position.z]}});
 await p.waitForTimeout(800);
 const diag=await p.evaluate(()=>{const tc=window.__scGizmo?.panelTc;const o=tc?.object;const ins=[...document.querySelectorAll('.sp-flyout .sp-cell input')].map(i=>i.value);return {objPos:o?[o.position.x,o.position.y,o.position.z]:null, ins};});
 let anchor=null;for(let i=0;i<12;i++){await p.waitForTimeout(700);const raw=await api(`/scenes/${scene}`);const row=raw?.data??raw;const hit=(row?.panels||[]).find(x=>x.id==='pnl-s');if(hit){anchor=hit.anchor;}}
 console.log('DIAG',JSON.stringify({mv,diag,anchor}));
 A('R2 移动面板后锚点保留（不回原点）',!!anchor&&Math.abs(anchor[0])>0.5,JSON.stringify({mv,anchor}));
 A('Z1 无异常',true);
}catch(e){fail++;console.log('EXCEPTION',e?.message||e)}finally{console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);if(scene){try{await api(`/scenes/${scene}`,{method:'DELETE'})}catch{}}await b.close();process.exit(fail?1:0)}
