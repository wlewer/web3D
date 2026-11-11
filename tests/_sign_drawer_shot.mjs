import { chromium } from 'playwright';
const b=await chromium.launch({headless:false,channel:'chrome'}); const p=await (await b.newContext({viewport:{width:1500,height:880}})).newPage();
await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'}); await p.waitForTimeout(900);
const q=p.locator('text=快速登录').first(); if(await q.count()){await q.click(); await p.waitForTimeout(1500);}
await p.goto('http://localhost:5173/admin/dashboard-templates',{waitUntil:'domcontentloaded'}); await p.waitForTimeout(1800);
await p.getByRole('tab',{name:/展签/}).click(); await p.waitForTimeout(700);
await p.locator('.tpl-packs[data-kind="sign"] .tpl-card').first().locator('.tpl-card__acts button').first().click(); await p.waitForTimeout(700);
await p.screenshot({path:'tests/out/spatial/W2-sign-drawer.png'});
await b.close();
