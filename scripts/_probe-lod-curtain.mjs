import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
const logs=[], errs=[];
p.on('console',(m)=>{const t=m.text(); if(/漂移|curtain|WGSL|编译|error/i.test(t)) logs.push(t.slice(0,180));});
p.on('pageerror',(e)=>errs.push(String(e)));
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(5000);
let card=null; for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText().catch(()=>'')) .includes('江山如此多娇')) { card=c; break; }
for (let i=0;i<40&&!card;i++){ await p.mouse.wheel(0,3000); await p.waitForTimeout(700); for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText().catch(()=>'')) .includes('江山如此多娇')) { card=c; break; } }
if (!card) { console.log('NO_CARD'); await b.close(); process.exit(1); }
await card.click();
let f=null; for (let i=0;i<300&&!f;i++){ await p.waitForTimeout(250); f=p.frames().find(fr=>/supersplat-viewer26/.test(fr.url()))||null; }
for (let i=0;i<200;i++){ await p.waitForTimeout(150); const ok=await f.evaluate(()=>!!(window.__wbPattern&&window.__wbPattern.setStrategy)).catch(()=>false); if(ok) break; }
const res = await f.evaluate(() => (window.__wbPattern.setStrategy('curtain', {})));
await p.waitForTimeout(2500);
const st = await f.evaluate(() => { const s=(window.__wbStrategiesState||(()=>({})))(); const fx=window.__wbOctreeFx&&window.__wbOctreeFx.state?window.__wbOctreeFx.state():null; return { strategy:s.strategy, fxReady:fx&&fx.patched, err:fx&&fx.error }; });
console.log(JSON.stringify({ res, st, errs: errs.slice(0,2) }));
console.log('LOGS', JSON.stringify(logs.slice(-3)));
await b.close();
