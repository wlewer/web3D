import { chromium } from 'playwright';
const API='http://127.0.0.1:8000/api/v1';
let token='';
const api=async(path,opts={})=>{const r=await fetch(`${API}${path}`,{...opts,headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,...(opts.headers||{})}});const t=await r.text();try{return {status:r.status,body:t?JSON.parse(t):null};}catch{return {status:r.status,body:t};}};
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size:1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
const logs=[];
p.on('console',(m)=>{logs.push(`[${m.type()}] ${m.text().slice(0,220)}`);});
p.on('pageerror',(e)=>logs.push('[PAGEERROR] '+String(e).slice(0,220)));
let tempScene=null;
try{
  await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'});await p.waitForTimeout(1100);
  const q=p.locator('text=快速登录').first();if(await q.count()){await q.click();await p.waitForTimeout(1800);}
  token=await p.evaluate(()=>localStorage.getItem('access_token')||'');
  const ml=(await api('/models?page=1&page_size=200')).body;const list=ml?.data?.items||ml?.data||ml?.items||[];
  const m=list.find((x)=>String(x.id).startsWith('c1d94f15'));
  const detail=(await api(`/models/${m.id}`)).body?.data??(await api(`/models/${m.id}`)).body;
  const created=(await api('/scenes',{method:'POST',body:JSON.stringify({name:'诊断-LOD加载'})})).body;tempScene=(created.data||created).id;
  const url=String(detail.stream_url||detail.model_url||'');
  await api(`/scenes/${tempScene}`,{method:'PUT',body:JSON.stringify({name:'诊断-LOD加载',status:'draft',panels:[],instances:[],cruise:null,coverUrl:null,panelCullM:null,data:{},room:{model:{modelId:detail.id,name:detail.display_name||detail.name,url:url.startsWith('http')?url:`http://localhost:8000${url}`,format:String(detail.format||'ply'),streaming:!!detail.stream_url,category:detail.category,fileSize:detail.file_size},transform:{position:[0,0,0],rotation:[0,0,0],scale:1},description:''}})});
  await p.goto(`http://localhost:5173/spatial-editor?scene=${tempScene}`,{waitUntil:'domcontentloaded'});
  await p.waitForTimeout(20000);
  let snaps=[];
  for(let i=0;i<6;i++){await p.waitForTimeout(5000);const s2=await p.evaluate(()=>{const v=window.__spViewer?.current;return v?.getStats?.();}).catch(()=>null);snaps.push(s2);}
  await p.screenshot({path:'tests/out/spatial/W5-lod-60s.png'});
  console.log('snaps:',JSON.stringify(snaps));
  const st=await p.evaluate(()=>{const v=window.__spViewer?.current;return {stats:v?.getStats?.(),url:window.__spDebug?undefined:undefined};}).catch(()=>null);
  console.log('stats:',JSON.stringify(st?.stats));
  const roomUrl=(await api(`/scenes/${tempScene}`)).body?.data?.room?.model?.url;
  console.log('room url now:', roomUrl);
  console.log('--- error/warn logs ---');
  logs.filter(l=>/error|warn|fail|加载|Unknown|stream|meta\.json/i.test(l)).slice(-30).forEach(l=>console.log(l));
}finally{try{if(tempScene)await api(`/scenes/${tempScene}`,{method:'DELETE'});}catch{}await b.close();}
