import { chromium } from 'playwright';
const WEB='http://localhost:5173', SCENE='ad221af8-2f36-4106-a33a-bc299ed518c1';
const b=await chromium.launch({headless:false,channel:'chrome',args:['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
try{
 await p.goto(`${WEB}/admin/login`,{waitUntil:'domcontentloaded'}); await p.waitForTimeout(900);
 const q=p.locator('text=快速登录').first(); if(await q.count()){await q.click(); await p.waitForTimeout(1500);}
 await p.evaluate(()=>localStorage.setItem('sp-theme','light'));
 await p.goto(`${WEB}/spatial-editor?scene=${SCENE}`,{waitUntil:'domcontentloaded'});
 for(let i=0;i<40;i++){const ok=await p.evaluate(()=>{const v=window.__spViewer?.current;const s=v?.getStats?.();return !!(v&&s?.loaded&&s?.progress>=100);}); if(ok)break; await p.waitForTimeout(1200);}
 await p.waitForTimeout(1500);
 await p.locator('.sp-rail__btn',{hasText:'标注'}).click(); await p.waitForTimeout(500);
 const rows=p.locator('.sp-flyout__pane[data-on="1"] .sp-row').filter({hasNot: p.locator('.sp-row--base')}); console.log('rows',await rows.count());
 if(await rows.count()){ await rows.first().click(); await p.waitForTimeout(800); }
 if(await p.locator('.sp-rpane-tab',{hasText:'呈现'}).count()){ await p.locator('.sp-rpane-tab',{hasText:'呈现'}).click(); await p.waitForTimeout(400); }
 const info=await p.evaluate(()=>{
   const tabs=[...document.querySelectorAll('.sp-rpane-tab')].map(el=>{const c=getComputedStyle(el);return {t:el.textContent.trim(),sel:el.getAttribute('aria-selected'),bg:c.backgroundColor,color:c.color,border:c.borderColor,w:el.getBoundingClientRect().width,h:el.getBoundingClientRect().height,opacity:c.opacity,vis:c.visibility};});
   const root=document.querySelector('.sp-root');
   return {tabs, accent:getComputedStyle(root).getPropertyValue('--sp-accent'), theme:root.dataset.theme};
 });
 console.log(JSON.stringify(info,null,1));
 await p.screenshot({path:'tests/out/spatial/U7-rpane-light.png'});
}finally{await b.close();}
