import { chromium } from 'playwright';
const API='http://127.0.0.1:8000/api/v1';
let token='';
const api=async(path,opts={})=>{const r=await fetch(`${API}${path}`,{...opts,headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,...(opts.headers||{})}});const t=await r.text();try{return {status:r.status,body:t?JSON.parse(t):null};}catch{return {status:r.status,body:t};}};
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size:1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
const logs=[];p.on('console',(m)=>{if(/Splat|splat|point|元素|count|加载|LOD|error|Error/i.test(m.text()))logs.push(m.text().slice(0,180));});
let tempScene=null;
try{
  await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'});await p.waitForTimeout(1100);
  const q=p.locator('text=快速登录').first();if(await q.count()){await q.click();await p.waitForTimeout(1800);}
  token=await p.evaluate(()=>localStorage.getItem('access_token')||'');
  const ml=(await api('/models?page=1&page_size=200')).body;const list=ml?.data?.items||ml?.data||ml?.items||[];
  const m=list.find((x)=>String(x.id).startsWith('c1d94f15'));
  const detail=(await api(`/models/${m.id}`)).body?.data??(await api(`/models/${m.id}`)).body;
  const created=(await api('/scenes',{method:'POST',body:JSON.stringify({name:'诊断-缩放'})})).body;tempScene=(created.data||created).id;
  const url=String(detail.stream_url||detail.model_url||'');
  await api(`/scenes/${tempScene}`,{method:'PUT',body:JSON.stringify({name:'诊断-缩放',status:'draft',panels:[],instances:[],cruise:null,coverUrl:null,panelCullM:null,data:{},room:{model:{modelId:detail.id,name:detail.display_name||detail.name,url:url.startsWith('http')?url:`http://localhost:8000${url}`,format:String(detail.format||'ply'),streaming:!!detail.stream_url,category:detail.category,fileSize:detail.file_size},transform:{position:[0,0,0],rotation:[0,0,0],scale:1},description:''}})});
  await p.goto(`http://localhost:5173/spatial-editor?scene=${tempScene}`,{waitUntil:'domcontentloaded'});
  for(let i=0;i<40;i++){await p.waitForTimeout(2000);const st=await p.evaluate(()=>{const v=window.__spViewer?.current;const s=v?.getStats?.();return {loaded:!!s?.loaded,progress:s?.progress??0};}).catch(()=>null);if(st?.loaded&&st.progress>=100)break;}
  await p.waitForTimeout(3000);
  const info=await p.evaluate(()=>{const v=window.__spViewer?.current;const sc=v?.getScene?.();let meshes=[];sc?.traverse?.((o)=>{if(o.isObject3D && (o.type||'').toLowerCase().includes('splat')) meshes.push({type:o.type,name:o.name,visible:o.visible,count:o.count??null});});return {stats:v?.getStats?.(), splatObjects:meshes.slice(0,6), children: sc?.children?.length};}).catch((e)=>({err:String(e)}));
  console.log('before zoom:',JSON.stringify(info).slice(0,700));
  await p.evaluate(()=>{window.__spViewer?.current?.loadCameraConfig?.({position:[0,8,45],target:[0,0,0],zoom:1});});
  await p.waitForTimeout(3000);
  await p.screenshot({path:'tests/out/spatial/W6-zoomout.png'});
  const info2=await p.evaluate(()=>{const v=window.__spViewer?.current;return {stats:v?.getStats?.()};}).catch(()=>null);
  console.log('after zoom:',JSON.stringify(info2));
  console.log('logs:');logs.slice(-12).forEach(l=>console.log(' ',l));
}finally{try{if(tempScene)await api(`/scenes/${tempScene}`,{method:'DELETE'});}catch{}await b.close();}
