import { chromium } from 'playwright';
const SRC='8e41e270-9552-4304-899f-11aeb2f752ec';
const API='http://127.0.0.1:8000/api/v1';
let token='', tmpId=null;
const api=async(path,opts={})=>(await (await fetch(`${API}${path}`,{...opts,headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,...(opts.headers||{})}})).json());
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
const errs=[]; p.on('pageerror',e=>errs.push(e.message));
try{
  await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'}); await p.waitForTimeout(1100);
  const q=p.locator('text=快速登录').first(); if(await q.count()){await q.click(); await p.waitForTimeout(1800);}
  token=await p.evaluate(()=>localStorage.getItem('access_token')||'');
  const src=(await api(`/scenes/${SRC}`)).data;
  const created=await api('/scenes',{method:'POST',body:JSON.stringify({name:'探针-卡片样式2'})}); tmpId=(created.data||created).id;
  const cardId='crd-probe-style-1';
  await api(`/scenes/${tmpId}`,{method:'PUT',body:JSON.stringify({name:'探针-卡片样式2',status:'draft',room:src.room,instances:src.instances,cruise:{mode:'path',speed:1.5,loop:true,intervalMs:4000,waypoints:[]},panels:[],coverUrl:null,panelCullM:null,data:{cards:[{id:cardId,kind:'text',title:'9-2 号场',text:'8v8 / 9v9',instanceId:null,anchor:[13,3.2,-6],sizePx:{w:260,h:118},priority:50,placement:'billboard',occlusion:'dim',binding:{datasourceId:'',fields:[],refreshMs:5000}}]}})});
  const back=(await api(`/scenes/${tmpId}`)).data;
  console.log('cards persisted', (back.data?.cards||[]).length, JSON.stringify((back.data?.cards||[])[0]||{}).slice(0,120));
  await p.goto(`http://localhost:5173/spatial-editor?scene=${tmpId}`,{waitUntil:'domcontentloaded'});
  await p.waitForTimeout(9000);
  console.log('dbg', await p.evaluate(()=>window.__spDebug));
  const names=await p.evaluate(()=>{const s=window.__spViewer?.current?.getScene?.(); const out=[]; s?.traverse?.(o=>{if(/note-sign/.test(o.name||'')) out.push(o.name);}); return out;});
  console.log('note-sign groups', names);
  console.log('errs', errs.slice(0,3));
} finally { if(tmpId) await api(`/scenes/${tmpId}`,{method:'DELETE'}).catch(()=>{}); await b.close(); }
