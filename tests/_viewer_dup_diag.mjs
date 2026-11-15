import { chromium } from 'playwright';
const API='http://127.0.0.1:8000/api/v1';let token='';
const api=async(path,opts={})=>{const r=await fetch(`${API}${path}`,{...opts,headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,...(opts.headers||{})}});const t=await r.text();try{return {status:r.status,body:t?JSON.parse(t):null};}catch{return {status:r.status,body:t};}};
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size:1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
let temp=null;
try{
  await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'});await p.waitForTimeout(900);
  const q=p.locator('text=快速登录').first();if(await q.count()){await q.click();await p.waitForTimeout(1400);}
  token=await p.evaluate(()=>localStorage.getItem('access_token')||'');
  const d=(await api('/models/a92e7572-c7a3-43d1-a00b-d667a25a2de5')).body?.data??(await api('/models/a92e7572-c7a3-43d1-a00b-d667a25a2de5')).body;
  const c=(await api('/scenes',{method:'POST',body:JSON.stringify({name:'诊断-重复视口'})})).body;temp=(c.data||c).id;
  const abs=(u)=>String(u||'').startsWith('http')?String(u):`http://localhost:8000${u}`;
  await api(`/scenes/${temp}`,{method:'PUT',body:JSON.stringify({name:'诊断-重复视口',status:'draft',panels:[],instances:[],cruise:null,coverUrl:null,panelCullM:null,data:{},room:{model:{modelId:d.id,name:d.name,url:abs(d.model_url),format:'sog',streaming:false,thumbnail:abs(d.thumbnail_url),category:d.category,fileSize:d.file_size,cameraParams:d.camera_params},transform:{position:[0,0,0],rotation:[0,0,0],scale:1},description:''}})});
  await p.goto(`http://localhost:5173/spatial-editor?scene=${temp}`,{waitUntil:'domcontentloaded'});
  await p.waitForTimeout(6000);
  const info=await p.evaluate(()=>{
    const canvases=[...document.querySelectorAll('.sp-viewport canvas')].map((c)=>({w:c.width,h:c.height,rect:c.getBoundingClientRect().toJSON(),display:getComputedStyle(c).display}));
    const v=window.__spViewer?.current;const sc=v?.getScene?.();
    let ring=0,children=0;sc?.traverse?.((o)=>{children++;if(o.name==='orbit-bound-ring')ring++;});
    return {canvases,ring,children};
  });
  console.log('viewers:',JSON.stringify(info));
}finally{try{if(temp)await api(`/scenes/${temp}`,{method:'DELETE'});}catch{}await b.close();}
