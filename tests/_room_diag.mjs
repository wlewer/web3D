import { chromium } from 'playwright';
const SCENE='8e41e270-0000-0000-0000-000000000000';
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940'] });
const p = await (await b.newContext({ viewport:{width:1500,height:880} })).newPage();
const api = async (path) => p.evaluate(async (q) => { const t=localStorage.getItem('access_token')||''; const r=await fetch(q,{headers:{Authorization:`Bearer ${t}`}}); return r.json(); }, path);
try{
  await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'}); await p.waitForTimeout(1100);
  const q=p.locator('text=快速登录').first(); if(await q.count()){await q.click(); await p.waitForTimeout(1800);}
  const list=(await api('/api/v1/scenes?page=1&page_size=50')).data||[];
  const sc=list.find(s=>/空间demo/.test(s.name));
  console.log('scene', sc?.id);
  await p.goto(`http://localhost:5173/spatial-editor?scene=${sc.id}`,{waitUntil:'domcontentloaded'});
  for(let i=0;i<40;i++){await p.waitForTimeout(1500);const s=await p.evaluate(()=>window.__spViewer?.current?.getStats?.());if(s?.loaded&&s?.progress>=100)break;}
  await p.waitForTimeout(2500);
  const info=await p.evaluate(()=>{
    const v=window.__spViewer.current; const cam=v.getCamera(); const oc=v.getOrbitControls(); const model=v.getModel();
    const THREE=window.THREE; // may be undefined
    let box=null;
    try { const b3=new (window.__spViewer.current.getScene().constructor===Object?Object:Object)(); } catch{}
    return { cam:{p:[+cam.position.x.toFixed(2),+cam.position.y.toFixed(2),+cam.position.z.toFixed(2)], t:[+oc.target.x.toFixed(2),+oc.target.y.toFixed(2),+oc.target.z.toFixed(2)], fov:cam.fov},
      modelType: model?.constructor?.name, hasBox: !!model?.geometry?.boundingBox };
  });
  console.log('runtime', JSON.stringify(info));
  const doc=(await api(`/api/v1/scenes/${sc.id}`)).data;
  console.log('room.transform', doc.room?.transform, 'override', doc.room?.overrideTransform, 'mt', doc.room?.model?.modelTransform);
  console.log('defaultCamera', doc.room?.defaultCamera);
  await p.screenshot({ path:'tests/out/spatial/U1-room-demo.png' });
} finally { await b.close(); }
