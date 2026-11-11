import { chromium } from 'playwright';
const API='http://127.0.0.1:8000/api/v1';let token='';
const api=async(path,opts={})=>{const r=await fetch(`${API}${path}`,{...opts,headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,...(opts.headers||{})}});const t=await r.text();try{return {status:r.status,body:t?JSON.parse(t):null};}catch{return {status:r.status,body:t};}};
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size:1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
let temp=null;
try{
  await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'});await p.waitForTimeout(1000);
  const q=p.locator('text=快速登录').first();if(await q.count()){await q.click();await p.waitForTimeout(1500);}
  token=await p.evaluate(()=>localStorage.getItem('access_token')||'');
  const d=(await api('/models/a92e7572-c7a3-43d1-a00b-d667a25a2de5')).body?.data??(await api('/models/a92e7572-c7a3-43d1-a00b-d667a25a2de5')).body;
  const c=(await api('/scenes',{method:'POST',body:JSON.stringify({name:'诊断-好八连渲染'})})).body;temp=(c.data||c).id;
  const abs=(u)=>String(u||'').startsWith('http')?String(u):`http://localhost:8000${u}`;
  await api(`/scenes/${temp}`,{method:'PUT',body:JSON.stringify({name:'诊断-好八连渲染',status:'draft',panels:[],instances:[],cruise:null,coverUrl:null,panelCullM:null,data:{},room:{model:{modelId:d.id,name:d.name,url:abs(d.model_url),format:'sog',streaming:false,thumbnail:abs(d.thumbnail_url),category:d.category,fileSize:d.file_size,cameraParams:d.camera_params},transform:{position:[0,0,0],rotation:[0,0,0],scale:1},description:''}})});
  // 先切"画质优先"（展示档，每帧渲染），排除按需渲染停帧导致的截图假黑
  await p.evaluate(() => {
    const k = 'web3d:scene-composer:editorPrefs:v1';
    let cur = {}; try { cur = JSON.parse(localStorage.getItem(k) || '{}'); } catch {}
    localStorage.setItem(k, JSON.stringify({ ...cur, renderQuality: 'quality' }));
  });
  await p.goto(`http://localhost:5173/spatial-editor?scene=${temp}`,{waitUntil:'domcontentloaded'});
  for(let i=0;i<40;i++){await p.waitForTimeout(1500);const ok=await p.evaluate(()=>{const v=window.__spViewer?.current;const s=v?.getStats?.();return !!(v&&s?.loaded&&s?.progress>=100);});if(ok)break;}
  await p.waitForTimeout(30000);
  const st=await p.evaluate(()=>{const v=window.__spViewer?.current;const s=v?.getStats?.();const sc=v?.getScene?.();let meshes=0,pts=0;sc?.traverse?.((o)=>{if(/Splat/i.test(o.constructor?.name||'')){meshes++;try{pts+=o.numSplats||o.count||o.packedSplats?.numSplats||0;}catch{}}});return {stats:s,meshes,pts,cam:v?.saveCameraConfig?.()};});
  console.log('state:',JSON.stringify(st));
  const bb=await p.evaluate(()=>{const v=window.__spViewer.current;const m=v.getModel();if(!m?.getBoundingBox)return null;const b=m.getBoundingBox(true);m.updateWorldMatrix?.(true,false);b.applyMatrix4(m.matrixWorld);const c=b.getCenter(new (window.THREE?.Vector3?window.THREE.Vector3:Object)());return {min:[b.min.x,b.min.y,b.min.z],max:[b.max.x,b.max.y,b.max.z],center:[(b.min.x+b.max.x)/2,(b.min.y+b.max.y)/2,(b.min.z+b.max.z)/2]};}).catch(()=>null);
  console.log('bbox:',JSON.stringify(bb));
  await p.screenshot({path:'tests/out/spatial/L5-haobalian-default.png'});
  if (bb) {
    const [cx2,cy2,cz2]=bb.center; const span=Math.max(bb.max[0]-bb.min[0],bb.max[2]-bb.min[2]);
    await p.evaluate(({x,y,z})=>window.__spViewer.current.loadCameraConfig({position:[x+span*0.1,y+span*0.5,z+span*0.9],target:[x,y,z],zoom:1}),{x:cx2,y:cy2,z:cz2});
    await p.waitForTimeout(6000);
    await p.screenshot({path:'tests/out/spatial/L6-haobalian-outside.png'});
  }
  const st2=await p.evaluate(()=>window.__spViewer?.current?.getStats?.());console.log('stats2:',JSON.stringify(st2));
}finally{try{if(temp)await api(`/scenes/${temp}`,{method:'DELETE'});}catch{}await b.close();}
