import { chromium } from 'playwright';
const b=await chromium.launch({headless:false,channel:'chrome'});
const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'}); await p.waitForTimeout(900);
const q=p.locator('text=快速登录').first(); if(await q.count()){await q.click(); await p.waitForTimeout(1500);}
await p.goto('http://localhost:5173/admin/dashboard-templates',{waitUntil:'domcontentloaded'}); await p.waitForTimeout(1800);
await p.getByRole('tab',{name:/标签卡/}).click(); await p.waitForTimeout(700);
await p.locator('.tpl-packs[data-kind="card"] .tpl-card').first().locator('.tpl-card__acts button').first().click(); await p.waitForTimeout(700);
const d=await p.evaluate(()=>{
 const box=document.querySelector('.tpl-drawer__side-box').getBoundingClientRect();
 const card=document.querySelector('.tpl-drawer__side .tpl-mini-card');
 const c=card.getBoundingClientRect(); const cs=getComputedStyle(card);
 return {box:{w:box.width,h:box.height}, card:{w:c.width,h:c.height}, ar:cs.aspectRatio, styleAr:card.style.aspectRatio, width:cs.width,height:cs.height,maxH:cs.maxHeight, pad:cs.padding, rows:card.querySelectorAll('.tpl-mini-card__row').length, scrollH:card.scrollHeight, clientH:card.clientHeight};
});
console.log(JSON.stringify(d,null,1));
await b.close();
