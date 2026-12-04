import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
const logs=[]; p.on('console',(m)=>{const t=m.text(); if(/上报|覆盖已应用|morton|curtain/i.test(t)) logs.push(t.slice(0,140));});
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(5000);
let card=null; for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText().catch(()=>'')) .includes('大橘猫')) { card=c; break; }
for (let i=0;i<40&&!card;i++){ await p.mouse.wheel(0,3000); await p.waitForTimeout(700); for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText().catch(()=>'')) .includes('大橘猫')) { card=c; break; } }
if (!card) { console.log('NO_CARD'); await b.close(); process.exit(1); }
await card.click();
let f=null; for (let i=0;i<300&&!f;i++){ await p.waitForTimeout(250); f=p.frames().find(fr=>/supersplat-viewer26/.test(fr.url()))||null; }
for (let i=0;i<200;i++){ await p.waitForTimeout(150); const ok=await f.evaluate(()=>!!(window.__wbFxPanel&&window.__wbFxPanel.list)).catch(()=>false); if(ok) break; }
await p.waitForTimeout(3000);
const labels = await f.evaluate(() => [...document.querySelectorAll('button .wb-fx-lab')].map(e=>e.textContent.trim()));
const setM = await f.evaluate(() => (window.__wbPattern && window.__wbPattern.setStrategy) ? window.__wbPattern.setStrategy('morton', {}) : { ok:false, reason:'no-api' });
const stM = await f.evaluate(() => (window.__wbStrategiesState||(()=>({})))());
const setC = await f.evaluate(() => (window.__wbPattern && window.__wbPattern.setStrategy) ? window.__wbPattern.setStrategy('curtain', {}) : { ok:false, reason:'no-api' });
const stC = await f.evaluate(() => (window.__wbStrategiesState||(()=>({})))());
console.log(JSON.stringify({
  hasMortonLabel: labels.some(l=>/morton/i.test(l)),
  hasCurtainLabel: labels.some(l=>/curtain/i.test(l)),
  setM, strategyM: stM.strategy,
  setC, strategyC: stC.strategy,
}));
console.log('LOGS', JSON.stringify(logs.slice(-4)));
await b.close();
