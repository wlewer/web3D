import { chromium } from 'playwright';
const b=await chromium.launch({headless:false,channel:'chrome',args:['--window-size=1560,940']});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'});await p.waitForTimeout(1000);
const q=p.locator('text=快速登录').first();if(await q.count()){await q.click();await p.waitForTimeout(1500);}
await p.goto('http://localhost:5173/admin/dashboard-templates',{waitUntil:'domcontentloaded'});await p.waitForTimeout(2500);
await p.getByRole('tab',{name:/展签/}).first().click();await p.waitForTimeout(1500);
const info=await p.evaluate(()=>{
  const wrap=document.querySelector('.tpl-packs');
  const grid=wrap?.querySelector('.tpl-grid');
  const cards=[...(wrap?.querySelectorAll('.tpl-card')||[])];
  return {
    wrapKind: wrap?.getAttribute('data-kind'),
    gridStyle: grid?{display:getComputedStyle(grid).display,cols:getComputedStyle(grid).gridTemplateColumns,w:grid.getBoundingClientRect().width}:null,
    cards: cards.slice(0,3).map(c=>{const r=c.getBoundingClientRect();const cs=getComputedStyle(c);
      return {w:r.width,h:r.height,aspect:cs.aspectRatio,display:cs.display,vis:cs.visibility,op:cs.opacity,
        coverW:c.querySelector('.tpl-card__cover')?.getBoundingClientRect().width,
        actsW:c.querySelector('.tpl-card__acts')?.getBoundingClientRect().width};}),
    count: cards.length,
  };
});
console.log(JSON.stringify(info,null,1));
await p.screenshot({path:'tests/out/spatial/T3-dbg.png'});
await b.close();
