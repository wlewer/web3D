import { chromium } from 'playwright';
const API='http://127.0.0.1:8000/api/v1';let token='';
const api=async(path,opts={})=>{const r=await fetch(`${API}${path}`,{...opts,headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,...(opts.headers||{})}});const t=await r.text();try{return {status:r.status,body:t?JSON.parse(t):null};}catch{return {status:r.status,body:t};}};
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
let tempScene=null;
try{
  await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'});await p.waitForTimeout(1000);
  const q=p.locator('text=快速登录').first();if(await q.count()){await q.click();await p.waitForTimeout(1500);}
  token=await p.evaluate(()=>localStorage.getItem('access_token')||'');
  const ml=(await api('/models?page=1&page_size=500')).body;const list=ml?.data?.items||ml?.data||ml?.items||[];
  const m=list.find((x)=>String(x.id).startsWith('fc70d0a8'));
  const d=(await api(`/models/${m.id}`)).body?.data??(await api(`/models/${m.id}`)).body;
  const c=(await api('/scenes',{method:'POST',body:JSON.stringify({name:'调试-环绕'})})).body;tempScene=(c.data||c).id;
  const abs=(u)=>String(u||'').startsWith('http')?String(u):`http://localhost:8000${u}`;
  await api(`/scenes/${tempScene}`,{method:'PUT',body:JSON.stringify({name:'调试-环绕',status:'draft',panels:[],instances:[],cruise:null,coverUrl:null,panelCullM:null,data:{orbitBound:{center:[0,0],radius:8.06,ring:[[-8,-1],[8,-1],[8,1],[-8,1]],floorY:0,maxY:2.5}},room:{model:{modelId:d.id,name:d.display_name||d.name,url:abs(d.stream_url),format:String(d.format||'ply'),streaming:true,category:d.category,fileSize:d.file_size,modelTransform:d.metadata_json?.renderConfig?.modelTransform,cameraParams:d.camera_params},transform:{position:[0,0,0],rotation:[0,0,0],scale:1},description:''}})});
  await p.goto(`http://localhost:5173/spatial-editor?scene=${tempScene}`,{waitUntil:'domcontentloaded'});
  for(let i=0;i<30;i++){await p.waitForTimeout(1500);const ok=await p.evaluate(()=>{const v=window.__spViewer?.current;const s=v?.getStats?.();return !!(v&&s?.loaded&&s?.progress>=100);});if(ok)break;}
  await p.waitForTimeout(3000);
  const before=await p.evaluate(()=>({clamp:window.__orbitClamp,last:window.__orbitLast}));
  console.log('before:',JSON.stringify(before));
  console.log('prop/ids:', JSON.stringify(await p.evaluate(()=>({prop:window.__orbitProp, ids:window.__viewerIds, ring: !!window.__spViewer?.current?.getScene?.()?.getObjectByName?.('orbit-bound-ring')}))));
  await p.evaluate(()=>{const v=window.__spViewer.current;const cam=v.getCamera();const t=v.getOrbitControls()?.target;cam.position.set(0,6,0.5);t?.set(0,1,0);v.setContinuousRender?.('dbg',true);v.requestRender?.();});
  await p.waitForTimeout(200);
  console.log('t+200:',JSON.stringify(await p.evaluate(()=>({chg:window.__orbitChange,bound:window.__orbitChgBound,cam:(()=>{const c=window.__spViewer.current.getCamera();return [c.position.x,c.position.y,c.position.z];})()}))));
  await p.waitForTimeout(1500);
  const after=await p.evaluate(()=>({chg:window.__orbitChange,bound:window.__orbitChgBound,clamp:window.__orbitClamp,last:window.__orbitLast,cam:(()=>{const c=window.__spViewer.current.getCamera();return [c.position.x,c.position.y,c.position.z];})()}));
  console.log('after:',JSON.stringify(after));
}finally{try{if(tempScene)await api(`/scenes/${tempScene}`,{method:'DELETE'});}catch{}await b.close();}
