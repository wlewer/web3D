import { chromium } from 'playwright';
const API='http://127.0.0.1:8000/api/v1';let token='';
const api=async(path,opts={})=>{const r=await fetch(`${API}${path}`,{...opts,headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,...(opts.headers||{})}});const t=await r.text();try{return {status:r.status,body:t?JSON.parse(t):null};}catch{return {status:r.status,body:t};}};
const MODEL='a92e7572-c7a3-43d1-a00b-d667a25a2de5';
const variants={zpi:[0,0,Math.PI],xpi:[Math.PI,0,0],ypi:[0,Math.PI,0],identity:[0,0,0]};
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size=1400,860']});
const p=await (await b.newContext({viewport:{width:1360,height:800}})).newPage();
const ids=[];
try{
  await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'});await p.waitForTimeout(900);
  const q=p.locator('text=快速登录').first();if(await q.count()){await q.click();await p.waitForTimeout(1400);}
  token=await p.evaluate(()=>localStorage.getItem('access_token')||'');
  const d=(await api(`/models/${MODEL}`)).body?.data??(await api(`/models/${MODEL}`)).body;
  const cam=JSON.parse(d.camera_params||'{}');
  const pos=cam.position||[0,2,0];const dist=cam.distance||4;
  const pitch=(cam.angles?.[0]||0)*Math.PI/180, yaw=(cam.angles?.[1]||0)*Math.PI/180;
  const fwd=[-Math.sin(yaw),Math.cos(yaw)*Math.sin(pitch),-Math.cos(yaw)*Math.cos(pitch)];
  const target=[pos[0]+fwd[0]*dist,pos[1]+fwd[1]*dist,pos[2]+fwd[2]*dist];
  const abs=(u)=>String(u||'').startsWith('http')?String(u):`http://localhost:8000${u}`;
  await p.evaluate(()=>{const k='web3d:scene-composer:editorPrefs:v1';let c={};try{c=JSON.parse(localStorage.getItem(k)||'{}')}catch{}localStorage.setItem(k,JSON.stringify({...c,renderQuality:'quality'}));});
  for(const [name,rot] of Object.entries(variants)){
    const c=(await api('/scenes',{method:'POST',body:JSON.stringify({name:`朝向测试-${name}`})})).body;const id=(c.data||c).id;ids.push(id);
    await api(`/scenes/${id}`,{method:'PUT',body:JSON.stringify({name:`朝向测试-${name}`,status:'draft',panels:[],instances:[],cruise:null,coverUrl:null,panelCullM:null,data:{},room:{model:{modelId:d.id,name:d.name,url:abs(d.model_url),format:'sog',streaming:false,thumbnail:abs(d.thumbnail_url),category:d.category,fileSize:d.file_size,modelTransform:{rotation:rot,position:[0,0,0],scale:1},cameraParams:d.camera_params},transform:{position:[0,0,0],rotation:[0,0,0],scale:1},defaultCamera:{id:'model-default',position:pos,target,zoom:1,fov:cam.fov??75},description:''}})});
    await p.goto(`http://localhost:5173/spatial-editor?scene=${id}`,{waitUntil:'domcontentloaded'});
    for(let i=0;i<30;i++){await p.waitForTimeout(1500);const ok=await p.evaluate(()=>{const v=window.__spViewer?.current;const s=v?.getStats?.();return !!(v&&s?.loaded&&s?.progress>=100);});if(ok)break;}
    await p.waitForTimeout(8000);
    await p.screenshot({path:`tests/out/spatial/O-${name}.png`});
    console.log('shot',name,id);
  }
}finally{for(const id of ids){try{await api(`/scenes/${id}`,{method:'DELETE'});}catch{}}await b.close();}
