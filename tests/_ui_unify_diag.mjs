import { chromium } from 'playwright';
const WEB='http://localhost:5173';
const SCENE='583d145a-e61b-4f02-84ef-09a9bdcc2e49';
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
try{
  await p.goto(`${WEB}/admin/login`,{waitUntil:'domcontentloaded'}); await p.waitForTimeout(1000);
  const q=p.locator('text=快速登录').first(); if(await q.count()){await q.click(); await p.waitForTimeout(1600);}
  await p.evaluate(()=>localStorage.setItem('sp-theme','dark'));
  await p.goto(`${WEB}/spatial-editor?scene=${SCENE}`,{waitUntil:'domcontentloaded'});
  for(let i=0;i<40;i++){const ok=await p.evaluate(()=>{const v=window.__spViewer?.current;const s=v?.getStats?.();return !!(v&&s?.loaded&&s?.progress>=100);}); if(ok)break; await p.waitForTimeout(1200);}
  await p.waitForTimeout(2500);
  const info=await p.evaluate(()=>{
    const qs=(s)=>document.querySelector(s);
    const bg=(el)=>{if(!el)return null;const c=getComputedStyle(el);return {bg:c.backgroundColor,filter:c.backdropFilter,pos:c.position,z:c.zIndex};};
    return {
      panel:bg(qs('.sp-panel--r')),
      body:bg(qs('.sp-panel--r .sp-panel__body')),
      rpane:bg(qs('.sp-rpane')),
      rpaneBody:bg(qs('.sp-rpane-body')),
      tabs:bg(qs('.sp-rpane-tabs')),
      flyout:bg(qs('.sp-flyout')),
      flyoutBd:bg(qs('.sp-flyout__bd')),
      lib:bg(qs('.sp-lib')),
      tabsLib:bg(qs('.sp-tabs')),
      card:bg(qs('.sp-card')),
      theme:document.querySelector('.sp-root')?.dataset.theme,
    };
  });
  console.log('DARK',JSON.stringify(info,null,1));
  await p.screenshot({path:'tests/out/spatial/U1-dark-panels.png'});
  // light theme
  await p.evaluate(()=>localStorage.setItem('sp-theme','light'));
  await p.reload({waitUntil:'domcontentloaded'});
  for(let i=0;i<40;i++){const ok=await p.evaluate(()=>{const v=window.__spViewer?.current;const s=v?.getStats?.();return !!(v&&s?.loaded&&s?.progress>=100);}); if(ok)break; await p.waitForTimeout(1200);}
  await p.waitForTimeout(2000);
  await p.locator('.sp-rail__btn',{hasText:'组件'}).click(); await p.waitForTimeout(600);
  const tabInfo=await p.evaluate(()=>{
    const tabs=[...document.querySelectorAll('.sp-flyout .sp-tab')].map(el=>({txt:el.innerText.trim(),w:el.getBoundingClientRect().width,h:el.getBoundingClientRect().height,bg:getComputedStyle(el).backgroundColor,color:getComputedStyle(el).color}));
    const root=document.querySelector('.sp-root');
    const fly=document.querySelector('.sp-flyout');
    return {tabs, theme:root?.dataset.theme, flyBg:fly?getComputedStyle(fly).backgroundColor:null, flyHd:!!document.querySelector('.sp-flyout__hd')};
  });
  console.log('LIGHT',JSON.stringify(tabInfo,null,1));
  await p.screenshot({path:'tests/out/spatial/U2-light-library.png'});
}finally{await b.close();}
