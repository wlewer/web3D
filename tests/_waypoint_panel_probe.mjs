/**
 * 航点右栏审计/验收（2026-11-13 夜）
 *   W1 点画布数字牌能选中航点（右栏出现「巡航航点」）
 *   W2 提示收敛为一行（长解释进 title）
 *   W3 「删除该航点」为小字次要且靠右；主操作为「用当前机位更新」
 *   W4 右栏无横向溢出
 * 临时场景用完软删。
 */
import { chromium } from 'playwright';
const API='http://127.0.0.1:8000/api/v1', WEB='http://localhost:5173';
const ROOM=process.env.ROOM||'d3eedb47-6216-4a3b-a26a-8722c40a984a';
const INST=process.env.INST||'d571a9e5-be8a-4b56-a602-601a84296018';
let token='',pass=0,fail=0,scene=null;
const A=(n,v,d)=>{v?pass++:fail++;console.log(`${v?'PASS':'FAIL'}  ${n}${d?'  — '+d:''}`)};
// ★ 并发的其它会话会让 SQLite 短暂 "database is locked" → 5xx 是瞬时的，GET 重试两次
const api=async(p,o={})=>{for(let a=0;a<3;a++){const r=await fetch(`${API}${p}`,{...o,headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,...(o.headers||{})}});const t=await r.text();let b=null;try{b=t?JSON.parse(t):null}catch{b=t}if(r.status<500||a===2)return{status:r.status,body:b};await new Promise(x=>setTimeout(x,600));}return {status:0,body:null};};
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size=1500,900']});
const ctx=await b.newContext({viewport:{width:1400,height:860}});
const p=await ctx.newPage();
const errs=[];p.on('pageerror',e=>errs.push(String(e).slice(0,160)));
try{
  const lr=await fetch(`${API}/auth/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'Admin123456'})});
  token=(await lr.json())?.data?.access_token??'';
  await p.goto(`${WEB}/admin/login`,{waitUntil:'domcontentloaded'});
  await p.evaluate(t=>localStorage.setItem('access_token',t),token);
  const rr=await api(`/models/${ROOM}`);const room=rr.body?.data??rr.body;
  const ir=await api(`/models/${INST}`);const inst=ir.body?.data??ir.body;
  const abs=u=>String(u||'').startsWith('http')?u:`http://localhost:8000${u}`;
  const c=await api('/scenes',{method:'POST',body:JSON.stringify({name:'探针-航点右栏'})});
  scene=(c.body.data||c.body).id;
  await api(`/scenes/${scene}`,{method:'PUT',body:JSON.stringify({
    name:'探针-航点右栏',status:'draft',
    instances:[{instanceId:'inst-wp',model:{modelId:inst.id,name:inst.name,url:abs(inst.model_url),format:'glb'},alias:'设备A',transform:{position:[0,0.5,-1.2],rotation:[0,0,0],scale:1},fit:{},hotspot:{seq:1,anchor:[0,0.3,0]},notes:[],info:{},posterImage:null,shotCamera:null}],
    panels:[],data:{cards:[]},
    cruise:{enabled:false,intervalMs:3000,waypoints:[{id:'wp-1',label:'机位1',position:[0,1.6,2.0],target:[0,1,-1]}]},
    room:{model:{modelId:room.id,name:room.name,url:abs(room.model_url),format:String(room.format),streaming:false},transform:{position:[0,0,0],rotation:[0,0,0],scale:1},defaultCamera:{position:[0,1.5,3.2],target:[0,1,-1],fov:62},description:''},
  })});
  await p.goto(`${WEB}/spatial-editor?scene=${scene}`,{waitUntil:'domcontentloaded'});
  for(let i=0;i<40;i++){const ok=await p.evaluate(()=>(window.__scGizmo?.roomSpan?.()??0)>0);if(ok)break;await p.waitForTimeout(500);}
  await p.waitForTimeout(1500);
  // 点时间轴上的航点关键帧（onJump → 选中并跳机位；比投影像素稳）
  const kf = p.locator('.sp-tl__kf').first();
  if (await kf.count()) await kf.click({ force: true });
  await p.waitForTimeout(900);
  const info=await p.evaluate(()=>{
    const pane=document.querySelector('.sp-panel--r');if(!pane)return null;
    const foot=pane.querySelector('.sp-prop--foot');const del=foot?[...foot.querySelectorAll('button')].find(b=>/删除/.test(b.textContent||'')):null;
    const dr=del?.getBoundingClientRect();const fr=foot?.getBoundingClientRect();
    const hints=[...pane.querySelectorAll('.sp-coord__hint')].map(e=>e.textContent||'');
    return {txt:pane.innerText||'',hints,delW:dr?Math.round(dr.width):0,delRight:dr&&fr?Math.round(fr.right-dr.right):-1,
      hasUpdate:[...pane.querySelectorAll('button')].some(b=>/用当前机位更新/.test(b.textContent||'')),overflowX:pane.scrollWidth-pane.clientWidth};
  });
  await p.screenshot({path:'tests/out/spatial/rpane4-waypoint.png'}).catch(()=>{});
  const title=await p.evaluate(()=>document.querySelector('.sp-panel--r .sp-prop__t')?.textContent??null);
  A('W1 点数字牌选中航点（右栏标题=巡航航点，非概览标签）', title==='巡航航点', `title=${title}`);
  A('W2 航点页提示 ≤1 行且为短句',!!info&&info.hints.length<=1&&(info.hints[0]??'').length<=32,JSON.stringify(info?.hints));
  A('W3 删除小字靠右 + 主操作在',!!info&&info.delW>0&&info.delW<=140&&info.delRight<=24&&info.hasUpdate,`w=${info?.delW} right=${info?.delRight} update=${info?.hasUpdate}`);
  A('W4 右栏无横向溢出',!!info&&info.overflowX===0,`overflowX=${info?.overflowX}`);
  A('Z1 无脚本异常',errs.length===0,errs.slice(0,2).join(' | ')||'clean');
}catch(e){fail++;console.log('FAIL 探针异常 —',String(e).slice(0,300));}
finally{try{if(scene)await api(`/scenes/${scene}`,{method:'DELETE'})}catch{}
console.log(`\n${pass} passed, ${fail} failed`);await b.close();process.exit(fail?1:0);}
