import { chromium } from 'playwright';
const API='http://127.0.0.1:8000/api/v1';
let token='';
const api=async(path,opts={})=>{const r=await fetch(`${API}${path}`,{...opts,headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,...(opts.headers||{})}});const t=await r.text();try{return {status:r.status,body:t?JSON.parse(t):null};}catch{return {status:r.status,body:t};}};
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size:1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
let tempScene=null;
try{
  await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'});await p.waitForTimeout(1100);
  const q=p.locator('text=快速登录').first();if(await q.count()){await q.click();await p.waitForTimeout(1800);}
  token=await p.evaluate(()=>localStorage.getItem('access_token')||'');
  const ml=(await api('/models?page=1&page_size=200')).body;const list=ml?.data?.items||ml?.data||ml?.items||[];
  const m=list.find((x)=>String(x.id).startsWith('c1d94f15'));
  const detail=(await api(`/models/${m.id}`)).body?.data??(await api(`/models/${m.id}`)).body;
  const created=(await api('/scenes',{method:'POST',body:JSON.stringify({name:'诊断-单级meta'})})).body;tempScene=(created.data||created).id;
  const metaUrl=String(detail.stream_url||'').replace(/lod-meta\.json/i,'meta.json');
  await api(`/scenes/${tempScene}`,{method:'PUT',body:JSON.stringify({name:'诊断-单级meta',status:'draft',panels:[],instances:[],cruise:null,coverUrl:null,panelCullM:null,data:{},room:{model:{modelId:detail.id,name:detail.display_name||detail.name,url:metaUrl.startsWith('http')?metaUrl:`http://localhost:8000${metaUrl}`,format:String(detail.format||'ply'),streaming:true,category:detail.category,fileSize:detail.file_size,modelTransform:detail.metadata_json?.renderConfig?.modelTransform,cameraParams:detail.camera_params},transform:{position:[0,0,0],rotation:[0,0,0],scale:1},description:''}})});
  await p.goto(`http://localhost:5173/spatial-editor?scene=${tempScene}`,{waitUntil:'domcontentloaded'});
  let st=null;
  for(let i=0;i<30;i++){await p.waitForTimeout(2000);st=await p.evaluate(()=>{const v=window.__spViewer?.current;const s=v?.getStats?.();return {loaded:!!s?.loaded,progress:s?.progress??0,points:s?.pointCount};}).catch(()=>null);if(st?.loaded&&st.progress>=100)break;}
  await p.waitForTimeout(6000);
  st=await p.evaluate(()=>window.__spViewer?.current?.getStats?.()).catch(()=>null);
  console.log('stats:',JSON.stringify(st));
  await p.screenshot({path:'tests/out/spatial/W7-meta-single.png'});
}finally{try{if(tempScene)await api(`/scenes/${tempScene}`,{method:'DELETE'});}catch{}await b.close();}
