/**
 * 左栏弹框 v2：计数徽标 / 常量 pane（页签留存）/ 打开时定位选中项 / 头部计数
 * 临时场景（1 个展签面板），结束删除。
 */
import { chromium } from 'playwright';
const API='http://127.0.0.1:8000/api/v1';let token='';
const api=async(path,opts={})=>{const r=await fetch(`${API}${path}`,{...opts,headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,...(opts.headers||{})}});const t=await r.text();try{return {status:r.status,body:t?JSON.parse(t):null};}catch{return {status:r.status,body:t};}};
let pass=0,fail=0;const assert=(n,v,d)=>{v?pass++:fail++;console.log(`${v?'PASS':'FAIL'}  ${n}${d?'  — '+d:''}`);};
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
let temp=null;
try{
  await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'});await p.waitForTimeout(900);
  const q=p.locator('text=快速登录').first();if(await q.count()){await q.click();await p.waitForTimeout(1400);}
  token=await p.evaluate(()=>localStorage.getItem('access_token')||'');
  const ml=(await api('/models?page=1&page_size=500')).body;const list=ml?.data?.items||ml?.data||ml?.items||[];
  const m=list.find((x)=>String(x.id).startsWith('fc70d0a8'));
  const d=(await api(`/models/${m.id}`)).body?.data?.detail??(await api(`/models/${m.id}`)).body?.data??(await api(`/models/${m.id}`)).body;
  const c=(await api('/scenes',{method:'POST',body:JSON.stringify({name:'探针-左栏v2'})})).body;temp=(c.data||c).id;
  const abs=(u)=>String(u||'').startsWith('http')?String(u):`http://localhost:8000${u}`;
  const cam=JSON.parse(d.camera_params||'{}');
  const pos=cam.position||[0,2,0],dist=cam.distance||4;
  const pitch=(cam.angles?.[0]||0)*Math.PI/180,yaw=(cam.angles?.[1]||0)*Math.PI/180;
  const fwd=[-Math.sin(yaw),Math.cos(yaw)*Math.sin(pitch),-Math.cos(yaw)*Math.cos(pitch)];
  const target=[pos[0]+fwd[0]*dist,pos[1]+fwd[1]*dist,pos[2]+fwd[2]*dist];
  await api(`/scenes/${temp}`,{method:'PUT',body:JSON.stringify({name:'探针-左栏v2',status:'draft',data:{},panels:[{id:'pnl-probe-1',title:'探针展签',instanceId:null,anchor:[0,1,0],size:{w:0.6,h:0.36},component:'sign',text:'探针正文',binding:{datasourceId:'',fields:[],refreshMs:0}}],instances:[],cruise:null,coverUrl:null,panelCullM:null,room:{model:{modelId:d.id,name:d.display_name||d.name,url:abs(d.stream_url||d.model_url),format:String(d.format||'ply'),streaming:!!d.stream_url,thumbnail:d.thumbnail_url?abs(d.thumbnail_url):undefined,category:d.category,fileSize:d.file_size,modelTransform:d.metadata_json?.renderConfig?.modelTransform,cameraParams:d.camera_params},transform:{position:[0,0,0],rotation:[0,0,0],scale:1},defaultCamera:{id:'model-default',position:pos,target,zoom:1,fov:cam.fov??75},description:''}})});
  await p.goto(`http://localhost:5173/spatial-editor?scene=${temp}`,{waitUntil:'domcontentloaded'});
  for(let i=0;i<30;i++){await p.waitForTimeout(1500);const ok=await p.evaluate(()=>{const v=window.__spViewer?.current;const s=v?.getStats?.();return !!(v&&s?.loaded&&s?.progress>=100);});if(ok)break;}
  await p.waitForTimeout(1500);

  // 加号入口 + 文案 + 去掉提示栏（此时「空间与模型」弹框已打开）
  await p.waitForTimeout(200);
  const modelsPane=await p.evaluate(()=>{
    const pane=document.querySelector('.sp-flyout__pane[data-on="1"]');
    return {
      secPlus:!!pane?.querySelector('.sp-sec__plus'),
      subPlus:!!pane?.querySelector('.sp-subhd__plus'),
      text:pane?.textContent||'',
      empty:!!pane?.querySelector('.sp-empty'),
    };
  });
  assert('「空间与模型」标题与「模型实例」行都有 + 按钮', modelsPane.secPlus&&modelsPane.subPlus, JSON.stringify({sec:modelsPane.secPlus,sub:modelsPane.subPlus}));
  assert('文案改为「模型实例」且提示栏已去掉', modelsPane.text.includes('模型实例')&&!modelsPane.text.includes('商品实例')&&!modelsPane.empty, `empty=${modelsPane.empty}`);
  await p.locator('.sp-flyout__pane[data-on="1"] .sp-subhd__plus').click();
  await p.waitForTimeout(800);
  const drawer=await p.evaluate(()=>{const d=document.querySelector('.ant-drawer-content');return d?{open:true,title:document.querySelector('.ant-drawer-title')?.textContent||''}:{open:false};});
  assert('点「模型实例 +」→ 打开模型库抽屉', drawer.open && /添加模型实例/.test(drawer.title), JSON.stringify(drawer));
  await p.keyboard.press('Escape');await p.waitForTimeout(500);

  // 徽标 + 头部计数
  // 关闭状态不得露出空框（hidden 被 display 覆盖过的回归）
  const closedBar=await p.evaluate(()=>{const f=document.querySelector('.sp-flyout');if(!f)return {shown:false};return {shown:getComputedStyle(f).display!=='none'&&!f.hasAttribute('hidden')};});
  await p.evaluate(()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));
  await p.waitForTimeout(300);
  const closedNow=await p.evaluate(()=>{const f=document.querySelector('.sp-flyout');return f?{hidden:f.hasAttribute('hidden'),display:getComputedStyle(f).display}:null;});
  assert('关闭弹框后不残留空框', !!closedNow && (closedNow.hidden===true||closedNow.display==='none'), JSON.stringify(closedNow));
  await p.locator('.sp-rail__btn',{hasText:'空间'}).click();await p.waitForTimeout(300);

  const badges=await p.evaluate(()=>[...document.querySelectorAll('.sp-rail__btn')].map((el)=>({label:el.querySelector('.sp-rail__lb')?.textContent,n:el.querySelector('.sp-rail__n')?.textContent??null})));
  assert('标注按钮带计数徽标（1 项）', badges.find((x)=>x.label==='标注')?.n==='1', JSON.stringify(badges));
  await p.locator('.sp-rail__btn',{hasText:'标注'}).click();await p.waitForTimeout(400);
  const headN=await p.locator('.sp-flyout__n').textContent().catch(()=> '');
  assert('弹框头部显示数量（1 项）', (headN||'').includes('1'), headN||'');

  // 常量 pane：组件库页签留存
  await p.locator('.sp-rail__btn',{hasText:'组件'}).click();await p.waitForTimeout(400);
  await p.getByRole('tab',{name:/视频/}).first().click();await p.waitForTimeout(300);
  await p.evaluate(()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));
  await p.waitForTimeout(300);
  await p.locator('.sp-rail__btn',{hasText:'组件'}).click();await p.waitForTimeout(400);
  const tabState=await p.evaluate(()=>[...document.querySelectorAll('.sp-flyout .sp-tab')].map((el)=>({t:el.textContent?.trim().slice(0,4),on:el.getAttribute('aria-pressed')})));
  assert('组件库弹框重开后保留上次页签（视频）', tabState.some((x)=>x.t?.includes('视频')&&x.on==='true'), JSON.stringify(tabState));

  // 打开"标注"后选中行可见；关闭再开仍定位到选中项
  await p.locator('.sp-rail__btn',{hasText:'标注'}).click();await p.waitForTimeout(400);
  await p.locator('.sp-flyout__pane[data-on="1"] .sp-row').first().click();await p.waitForTimeout(600);
  const rightTitle=await p.locator('.sp-panel--r .sp-panel__title').textContent().catch(()=> '');
  assert('点标注行 → 右栏切到模板引用', /模板引用/.test(rightTitle||''), rightTitle||'');
  await p.evaluate(()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));
  await p.waitForTimeout(400);
  const afterEscTitle=await p.locator('.sp-panel--r .sp-panel__title').textContent().catch(()=> '');
  console.log('  afterEscTitle:', afterEscTitle);
  await p.locator('.sp-rail__btn',{hasText:'标注'}).click();await p.waitForTimeout(500);
  const vis=await p.evaluate(()=>{const fly=document.querySelector('.sp-flyout');const panes=[...document.querySelectorAll('.sp-flyout__pane')].map(p=>({on:p.getAttribute('data-on'),rows:p.querySelectorAll('.sp-row').length,sel:p.querySelectorAll('[aria-selected="true"]').length}));const pane=document.querySelector('.sp-flyout__pane[data-on="1"]');const sel=pane?.querySelector('[aria-selected="true"]');const out={hidden:fly?.hasAttribute('hidden'),panes};if(pane&&sel){const pr=pane.getBoundingClientRect(),sr=sel.getBoundingClientRect();out.inView=sr.top>=pr.top-1&&sr.bottom<=pr.bottom+1;}return out;});
  assert('重开「标注」自动定位到选中行（可见）', !!vis&&vis.inView, JSON.stringify(vis));
  await p.screenshot({path:'tests/out/spatial/F4-flyout-badge.png'});
}finally{try{if(temp)await api(`/scenes/${temp}`,{method:'DELETE'});}catch{}console.log(`\n== ${pass} PASS / ${fail} FAIL ==`);await b.close();}
