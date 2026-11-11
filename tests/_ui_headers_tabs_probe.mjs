/**
 * 2026-11-10 编辑器壳层：去重复标题 / 右栏页签规范 / 透明统一
 * 真实页面 + 临时场景（含 1 个展签面板），结束删除。
 */
import { chromium } from 'playwright';
const API='http://127.0.0.1:8000/api/v1'; const WEB='http://localhost:5173'; const MODEL='fc70d0a8';
let token=''; let pass=0,fail=0;
const A=(n,v,d)=>{v?pass++:fail++;console.log(`${v?'PASS':'FAIL'}  ${n}${d?'  — '+d:''}`);};
const api=async(p,o={})=>{const r=await fetch(`${API}${p}`,{...o,headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,...(o.headers||{})}});const t=await r.text();try{return t?JSON.parse(t):null;}catch{return t;}};
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
const errs=[];p.on('pageerror',e=>errs.push(String(e)));
let scene=null;
try{
  await p.goto(`${WEB}/admin/login`,{waitUntil:'domcontentloaded'}); await p.waitForTimeout(1000);
  const q=p.locator('text=快速登录').first(); if(await q.count()){await q.click(); await p.waitForTimeout(1600);}
  token=await p.evaluate(()=>localStorage.getItem('access_token')||'');
  const ml=await api('/models?page=1&page_size=500'); const list=ml?.data?.items||ml?.data||ml?.items||[];
  const m=list.find(x=>String(x.id).startsWith(MODEL)); if(!m) throw new Error('model not found'); const detailRaw=await api(`/models/${m.id}`); const d=detailRaw?.data??detailRaw;
  const abs=u=>String(u||'').startsWith('http')?String(u):`http://localhost:8000${u}`;
  const created=await api('/scenes',{method:'POST',body:JSON.stringify({name:'探针-壳层页签'})}); scene=(created.data||created).id;
  await api(`/scenes/${scene}`,{method:'PUT',body:JSON.stringify({
    name:'探针-壳层页签',status:'draft',cruise:null,coverUrl:null,panelCullM:null,data:{cards:[]},
    instances:[],
    panels:[{id:'pnl-probe-1',title:'探针展签',component:'kpi',instanceId:null,anchor:[0,1.4,0],size:{w:0.6,h:0.36},rotationY:0,text:'壳层页签测试正文',binding:{datasourceId:'',fields:[],refreshMs:0}}],
    room:{model:{modelId:d.id,name:d.name,url:abs(d.stream_url||d.model_url),format:String(d.format||'ply'),streaming:true,thumbnail:d.thumbnail_url?abs(d.thumbnail_url):undefined,category:d.category,fileSize:d.file_size,modelTransform:d.metadata_json?.renderConfig?.modelTransform,cameraParams:d.camera_params},transform:{position:[0,0,0],rotation:[0,0,0],scale:1},description:''},
  })});
  await p.evaluate(()=>localStorage.setItem('sp-theme','dark'));
  await p.goto(`${WEB}/spatial-editor?scene=${scene}`,{waitUntil:'domcontentloaded'});
  for(let i=0;i<40;i++){const ok=await p.evaluate(()=>{const v=window.__spViewer?.current;const s=v?.getStats?.();return !!(v&&s?.loaded&&s?.progress>=100);}); if(ok)break; await p.waitForTimeout(1200);}
  await p.waitForTimeout(1800);

  // A 去重复标题
  const hd=await p.evaluate(()=>{
    const f=document.querySelector('.sp-flyout__hd'); const r=document.querySelector('.sp-panel__hd');
    const sec=document.querySelector('.sp-flyout .sp-sec__hd');
    return {flyHd:!!f, rightHd:!!r, firstSecTop:sec?sec.getBoundingClientRect().top:null, panelTop:document.querySelector('.sp-panel--r')?.getBoundingClientRect().top??null};
  });
  A('A1 左弹框重复标题行已移除',hd.flyHd===false,JSON.stringify(hd));
  A('A2 右栏重复标题行已移除',hd.rightHd===false,JSON.stringify(hd));
  A('A3 弹框内容从顶部开始（首段标题贴顶）',hd.firstSecTop!=null&&hd.firstSecTop<160,`top=${hd.firstSecTop}`);
  const glass=await p.evaluate(()=>{const el=document.querySelector('.sp-panel--r');const c=getComputedStyle(el);return {bg:c.backgroundColor,filter:c.backdropFilter};});
  A('A4 面板玻璃统一（非纯黑，alpha<1）',/rgba\(30, 41, 59/.test(glass.bg)&&/blur/.test(glass.filter),JSON.stringify(glass));
  // 透明画布：默认「透明」档 → THREE 背景为 null、clearAlpha=0，宿主渐变承接
  const tr=await p.evaluate(()=>{
    const dbg=window.__editorDbg?.();
    return {bg:window.__editorScene?.background??null, alpha:dbg?.renderer?.getClearAlpha?.()??null,
      grad:getComputedStyle(document.querySelector('.sp-viewport')).backgroundImage.includes('radial-gradient'),
      theme:document.querySelector('.sp-root')?.dataset.bg};
  });
  A('A5 默认透明画布生效（无纯黑底）',tr.bg===null&&tr.alpha===0&&tr.grad&&tr.theme==='transparent',JSON.stringify(tr));
  await p.screenshot({path:'tests/out/spatial/U3-headers-dark.png'});

  // B 浅色主题页签选中态（此前白底白字=空白块）
  await p.evaluate(()=>localStorage.setItem('sp-theme','light'));
  await p.reload({waitUntil:'domcontentloaded'});
  for(let i=0;i<40;i++){const ok=await p.evaluate(()=>{const v=window.__spViewer?.current;const s=v?.getStats?.();return !!(v&&s?.loaded&&s?.progress>=100);}); if(ok)break; await p.waitForTimeout(1200);}
  await p.waitForTimeout(1500);
  await p.locator('.sp-rail__btn',{hasText:'组件'}).click(); await p.waitForTimeout(500);
  const tabs=await p.evaluate(()=>[...document.querySelectorAll('.sp-flyout .sp-tab')].map(el=>{const c=getComputedStyle(el);return {t:el.innerText.replace(/\n/g,''),pressed:el.getAttribute('aria-pressed'),bg:c.backgroundColor,color:c.color};}));
  const sel=tabs.find(t=>t.pressed==='true');
  A('B1 浅色主题选中页签有强调色底+白字（不再空白）',!!sel&&/59, 130, 246|rgb\(59, 130, 246\)/.test(sel.bg)&&sel.color==='rgb(255, 255, 255)',JSON.stringify(sel));
  A('B2 五个页签都有文字（含标签卡）',tabs.length===5&&tabs.every(t=>t.t.length>1),JSON.stringify(tabs.map(t=>t.t)));
  await p.screenshot({path:'tests/out/spatial/U4-light-tabs.png'});

  // C 模板引用右栏页签（选中展签面板）
  await p.locator('.sp-rail__btn',{hasText:'标注'}).click(); await p.waitForTimeout(500);
  await p.locator('.sp-flyout .sp-row',{hasText:'探针展签'}).first().click(); await p.waitForTimeout(800);
  const tinfo=await p.evaluate(()=>{
    const row=document.querySelector('.sp-rpane-tabs--panel');
    return {has:!!row, labels:row?[...row.querySelectorAll('[role=tab]')].map(x=>x.textContent.trim()):[],
      visible:[...document.querySelectorAll('.sp-panel--r .sp-prop')].filter(el=>getComputedStyle(el).display!=='none').map(el=>el.querySelector('.sp-prop__t')?.textContent?.trim()).filter(Boolean)};
  });
  A('C1 模板引用右栏出现页签（看板=内容/交互/呈现；展签只有内容/呈现，见 _editor_fixes_probe T1）',tinfo.has&&tinfo.labels.join(',')==='内容,交互,呈现',JSON.stringify(tinfo.labels));
  A('C2 默认「内容」只显示内容分区',tinfo.visible.includes('对象')&&!tinfo.visible.includes('交互（点它会怎样）'),JSON.stringify(tinfo.visible));
  await p.locator('.sp-rpane-tabs--panel [role=tab]',{hasText:'交互'}).click(); await p.waitForTimeout(300);
  const v2=await p.evaluate(()=>[...document.querySelectorAll('.sp-panel--r .sp-prop')].filter(el=>getComputedStyle(el).display!=='none').map(el=>el.querySelector('.sp-prop__t')?.textContent?.trim()).filter(Boolean));
  A('C3 切「交互」只显示交互分区',v2.length===1&&v2[0]==='交互（点它会怎样）',JSON.stringify(v2));
  await p.locator('.sp-rpane-tabs--panel [role=tab]',{hasText:'呈现'}).click(); await p.waitForTimeout(300);
  const v3=await p.evaluate(()=>[...document.querySelectorAll('.sp-panel--r .sp-prop')].filter(el=>getComputedStyle(el).display!=='none').map(el=>el.querySelector('.sp-prop__t')?.textContent?.trim()).filter(Boolean));
  A('C4 切「呈现」只显示尺寸/数据分区',v3.includes('尺寸与呈现')&&!v3.includes('对象'),JSON.stringify(v3));
  await p.screenshot({path:'tests/out/spatial/U5-panel-tabs.png'});

  // D 顶栏项目名只出现一次（此前 input + select 同名重复）
  const top=await p.evaluate(()=>{
    const proj=document.querySelector('.sp-proj');
    return {hasSel:!!proj?.querySelector('select'), switchBtn:!!proj?.querySelector('.sp-proj__switch'), nameVal:proj?.querySelector('.sp-proj__name')?.value||''};
  });
  A('D1 顶栏项目名不再重复（去原生 select）',top.hasSel===false&&top.switchBtn===true&&top.nameVal==='探针-壳层页签',JSON.stringify(top));
  await p.screenshot({path:'tests/out/spatial/U6-topbar.png'});

  A('Z1 无 JS 异常',errs.length===0,errs.slice(0,2).join(' | '));
}catch(e){fail++;console.log('EXCEPTION',e?.message||e);}finally{
  console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
  if(scene){try{await api(`/scenes/${scene}`,{method:'DELETE'});}catch{}}
  await b.close(); process.exit(fail?1:0);
}
