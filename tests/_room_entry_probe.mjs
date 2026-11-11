import { chromium } from 'playwright';
const API='http://127.0.0.1:8000/api/v1';
const ok=(n,v,d)=>console.log(`${v?'PASS':'FAIL'}  ${n}${d?'  — '+d:''}`);
let token=''; let sceneId=null;
const api=async(path,opts={})=> (await (await fetch(`${API}${path}`,{...opts,headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,...(opts.headers||{})}})).json());
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940'] });
const p = await (await b.newContext({ viewport:{width:1500,height:880} })).newPage();
try{
  await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'}); await p.waitForTimeout(1200);
  const q=p.locator('text=快速登录').first(); if(await q.count()){await q.click(); await p.waitForTimeout(2000);}
  token=await p.evaluate(()=>localStorage.getItem('access_token')||'');
  const created=await api('/scenes',{method:'POST',body:JSON.stringify({name:'探针-空场景'})});
  sceneId=(created.data||created).id;
  console.log('scene', sceneId);
  await p.goto(`http://localhost:5173/spatial-editor?scene=${sceneId}`,{waitUntil:'domcontentloaded'});
  await p.waitForTimeout(4500);
  ok('空场景：画布中央出现「从模型库选择底模」', await p.locator('.sp-empty-room').count()===1);
  ok('左栏底模行有「选择底模」按钮', await p.locator('.sp-pickroom').count()===1);
  ok('右栏有选择入口', (await p.locator('.sp-panel--r').innerText()).includes('从模型库选择底模'));
  await p.screenshot({ path: 'tests/out/spatial/T1-empty-room.png' });
  await p.locator('.sp-empty-room .sp-btn').click();
  await p.waitForTimeout(1500);
  const cards=await p.locator('.sc-picker__card').count();
  ok('模型库抽屉打开且有候选', cards>0, `cards=${cards}`);
  if(cards>0){
    await p.locator('.sc-picker__card').first().click();
    await p.waitForTimeout(2500);
    ok('选完底模：空态消失', await p.locator('.sp-empty-room').count()===0);
    const txt=await p.locator('.sp-panel--r').innerText();
    ok('右栏进入"已选底模"状态（出现更换入口）', txt.includes('更换底模'), txt.slice(0,48).replace(/\n/g,' '));
  }
} finally {
  if(sceneId) { await api(`/scenes/${sceneId}`,{method:'DELETE'}).catch(()=>{}); console.log('temp scene deleted'); }
  await b.close();
}
