import { chromium } from 'playwright';
const SRC='8e41e270-9552-4304-899f-11aeb2f752ec';
const API='http://127.0.0.1:8000/api/v1';
let token='', tmpId=null;
const api=async(path,opts={})=>(await (await fetch(`${API}${path}`,{...opts,headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,...(opts.headers||{})}})).json());
const ok=(n,v,d)=>console.log(`${v?'PASS':'FAIL'}  ${n}${d?'  — '+d:''}`);
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
try{
  await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'}); await p.waitForTimeout(1100);
  const q=p.locator('text=快速登录').first(); if(await q.count()){await q.click(); await p.waitForTimeout(1800);}
  token=await p.evaluate(()=>localStorage.getItem('access_token')||'');
  const src=(await api(`/scenes/${SRC}`)).data;
  const created=await api('/scenes',{method:'POST',body:JSON.stringify({name:'探针-卡片样式'})});
  tmpId=(created.data||created).id;
  const cardId='crd-probe-style-1';
  const body={name:'探针-卡片样式',status:'draft',room:src.room,instances:src.instances,cruise:src.cruise,panels:[],
    coverUrl:null,panelCullM:null,data:{cards:[{id:cardId,kind:'text',title:'9-2 号场',text:'8v8 / 9v9',instanceId:null,
      anchor:[9.67,6.39,-0.1],sizePx:{w:260,h:118},priority:50,placement:'billboard',occlusion:'dim',offsetPx:[120,-90],
      binding:{datasourceId:'',fields:[],refreshMs:5000}}]}};
  await api(`/scenes/${tmpId}`,{method:'PUT',body:JSON.stringify(body)});
  await p.goto(`http://localhost:5173/spatial-editor?scene=${tmpId}`,{waitUntil:'domcontentloaded'});
  for(let i=0;i<40;i++){await p.waitForTimeout(1500);const s=await p.evaluate(()=>window.__spViewer?.current?.getStats?.());if(s?.loaded&&s?.progress>=100)break;}
  await p.waitForTimeout(2500);
  const grp=await p.evaluate((id)=>{
    const scene=window.__spViewer?.current?.getScene?.(); if(!scene) return null;
    const g=scene.getObjectByName(`note-sign:${id}`); if(!g) return null;
    const cam=window.__spViewer.current.getCamera(); const r=document.querySelector('.sp-viewport canvas').getBoundingClientRect();
    const v=g.position.clone().project(cam);
    return {x:r.left+(v.x*0.5+0.5)*r.width, y:r.top+(-v.y*0.5+0.5)*r.height, z:v.z};
  }, cardId);
  ok('卡片已渲染（note-sign 组存在）', !!grp, grp?`screen=${grp.x?.toFixed(0)},${grp.y?.toFixed(0)}`:'不存在');
  if(grp){ await p.mouse.click(grp.x, grp.y); await p.waitForTimeout(1200); }
  await p.screenshot({path:'tests/out/spatial/V3-sign-card.png'});
  const shot=await p.locator('.sp-viewport').boundingBox();
  if(shot) await p.screenshot({path:'tests/out/spatial/V4-sign-card-crop.png', clip:shot});
} finally {
  if(tmpId) await api(`/scenes/${tmpId}`,{method:'DELETE'}).catch(()=>{});
  console.log('temp scene deleted');
  await b.close();
}
