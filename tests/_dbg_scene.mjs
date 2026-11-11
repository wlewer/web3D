import { chromium } from 'playwright';
const b=await chromium.launch({headless:true,channel:'chrome'});
const p=await (await b.newContext()).newPage();
await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'}); await p.waitForTimeout(1200);
const q=p.locator('text=快速登录').first(); if(await q.count()){await q.click(); await p.waitForTimeout(2000);}
const out=await p.evaluate(async ()=>{const t=localStorage.getItem('access_token')||'';const r=await fetch('/api/v1/scenes/8e41e270-9552-4304-899f-11aeb2f752ec',{headers:{Authorization:`Bearer ${t}`}});const j=await r.json();const d=j.data||j;return {status:r.status, keys:Object.keys(d).slice(0,20), instN:(d.instances||[]).length, roomBool:!!d.room};});
console.log(out);
await b.close();
