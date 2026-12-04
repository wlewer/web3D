import { chromium } from 'playwright';
const b=await chromium.launch({headless:true});
const p=await (await b.newContext({viewport:{width:1400,height:900}})).newPage();
await p.goto('http://localhost:5173/showcase',{waitUntil:'domcontentloaded'}); await p.waitForTimeout(4000);
for(const c of await p.locator('.showcase-card').all()) console.log((await c.innerText()).replace(/\s+/g,' ').slice(0,60));
await b.close();
