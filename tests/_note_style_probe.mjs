import { chromium } from 'playwright';
const SRC='6c8868de-5796-4286-83a9-d6a9dec70c1e';
const API='http://127.0.0.1:8000/api/v1';
let token='', tmpId=null;
const api=async(path,opts={})=>(await (await fetch(`${API}${path}`,{...opts,headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,...(opts.headers||{})}})).json());
const ok=(n,v,d)=>console.log(`${v?'PASS':'FAIL'}  ${n}${d?'  — '+d:''}`);
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
const NOTE='note-probe-1';
try{
  await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'}); await p.waitForTimeout(1100);
  const q=p.locator('text=快速登录').first(); if(await q.count()){await q.click(); await p.waitForTimeout(1800);}
  token=await p.evaluate(()=>localStorage.getItem('access_token')||'');
  const src=(await api(`/scenes/${SRC}`)).data;
  const inst=JSON.parse(JSON.stringify(src.instances[0]));
  inst.notes=[{id:NOTE,title:'9-2 号场',anchor:[0,1.2,0],description:'8v8 / 9v9',imageUrl:null,style:'leader',badgeSize:0.12}];
  const created=await api('/scenes',{method:'POST',body:JSON.stringify({name:'探针-展签样式'})}); tmpId=(created.data||created).id;
  await api(`/scenes/${tmpId}`,{method:'PUT',body:JSON.stringify({name:'探针-展签样式',status:'draft',room:src.room,instances:[inst],cruise:{mode:'path',speed:1.5,loop:true,intervalMs:4000,waypoints:[]},panels:[],coverUrl:null,panelCullM:null,data:{cards:[]}})});
  await p.goto(`http://localhost:5173/spatial-editor?scene=${tmpId}`,{waitUntil:'domcontentloaded'});
  for(let i=0;i<40;i++){await p.waitForTimeout(1500);const s=await p.evaluate(()=>window.__spViewer?.current?.getStats?.());if(s?.loaded&&s?.progress>=100)break;}
  await p.waitForTimeout(2500);
  const g=await p.evaluate((id)=>{
    const s=window.__spViewer?.current?.getScene?.(); if(!s) return null;
    const o=s.getObjectByName(`note-sign:${id}`); if(!o) return null;
    const cam=window.__spViewer.current.getCamera(); const r=document.querySelector('.sp-viewport canvas').getBoundingClientRect();
    const v=o.position.clone().project(cam);
    return {x:r.left+(v.x*0.5+0.5)*r.width,y:r.top+(-v.y*0.5+0.5)*r.height,z:v.z};
  }, NOTE);
  ok('展签徽章已渲染', !!g, g?`${g.x.toFixed(0)},${g.y.toFixed(0)}`:'无');
  if(g){ await p.mouse.click(g.x,g.y); await p.waitForTimeout(1400); }
  await p.screenshot({path:'tests/out/spatial/W1-note-style.png'});
  const vp=await p.locator('.sp-viewport').boundingBox(); if(vp) await p.screenshot({path:'tests/out/spatial/W2-note-style-crop.png', clip:vp});
} finally { if(tmpId) await api(`/scenes/${tmpId}`,{method:'DELETE'}).catch(()=>{}); console.log('temp deleted'); await b.close(); }
