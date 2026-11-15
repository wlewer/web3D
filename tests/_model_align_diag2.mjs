import { chromium } from 'playwright';
const API='http://127.0.0.1:8000/api/v1';
const MODEL=process.env.MODEL||'c1d94f15';
let token='';
const api=async(path,opts={})=>{const r=await fetch(`${API}${path}`,{...opts,headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,...(opts.headers||{})}});const t=await r.text();try{return {status:r.status,body:t?JSON.parse(t):null};}catch{return {status:r.status,body:t};}};
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
const logs=[];
p.on('console',(m)=>{const t=m.text();if(/相机|机位|居中|取景|fit|Camera|camera/.test(t))logs.push(t.slice(0,160));});
let tempScene=null;
try{
  await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'});await p.waitForTimeout(1100);
  const q=p.locator('text=快速登录').first();if(await q.count()){await q.click();await p.waitForTimeout(1800);}
  token=await p.evaluate(()=>localStorage.getItem('access_token')||'');
  const ml=(await api('/models?page=1&page_size=200')).body;const list=ml?.data?.items||ml?.data||ml?.items||[];
  const m=list.find((x)=>String(x.id).startsWith(MODEL));
  const detail=(await api(`/models/${m.id}`)).body?.data??(await api(`/models/${m.id}`)).body;
  const created=(await api('/scenes',{method:'POST',body:JSON.stringify({name:'诊断2-模型对齐'})})).body;tempScene=(created.data||created).id;
  const url=String(detail.stream_url||detail.model_url||'');
  await api(`/scenes/${tempScene}`,{method:'PUT',body:JSON.stringify({name:'诊断2-模型对齐',status:'draft',panels:[],instances:[],cruise:null,coverUrl:null,panelCullM:null,data:{},room:{model:{modelId:detail.id,name:detail.display_name||detail.name,url:url.startsWith('http')?url:`http://localhost:8000${url}`,format:String(detail.format||'ply'),streaming:!!detail.stream_url,thumbnail:detail.thumbnail_url?(String(detail.thumbnail_url).startsWith('http')?detail.thumbnail_url:`http://localhost:8000${detail.thumbnail_url}`):undefined,category:detail.category,fileSize:detail.file_size},transform:{position:[0,0,0],rotation:[0,0,0],scale:1},description:''}})});
  await p.goto(`http://localhost:5173/spatial-editor?scene=${tempScene}`,{waitUntil:'domcontentloaded'});
  for(let i=0;i<60;i++){await p.waitForTimeout(2000);const st=await p.evaluate(()=>{const v=window.__spViewer?.current;const s=v?.getStats?.();return {loaded:!!s?.loaded,progress:s?.progress??0};}).catch(()=>null);if(st?.loaded&&st.progress>=100)break;}
  await p.waitForTimeout(5000); // 等自定义机位平滑过渡（2500ms）走完
  const info=await p.evaluate(()=>{const v=window.__spViewer?.current;const cam=v?.saveCameraConfig?.();const dbg=window.__spDebug||{};return {live:cam,docCam:dbg.camPose};});
  console.log('live:',JSON.stringify(info.live));console.log('doc :',JSON.stringify(info.docCam));
  await p.waitForTimeout(25000);
  const st2=await p.evaluate(()=>{const v=window.__spViewer?.current;const s=v?.getStats?.();return s;}).catch(()=>null);
  console.log('stats after 25s:',JSON.stringify(st2));
  await p.screenshot({path:'tests/out/spatial/W4-after25s.png'});
  console.log('--- logs ---'); logs.slice(-25).forEach((l)=>console.log(l));
}finally{try{if(tempScene)await api(`/scenes/${tempScene}`,{method:'DELETE'});}catch{}await b.close();}
