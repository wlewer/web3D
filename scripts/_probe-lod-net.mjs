import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport:{width:1440,height:860} })).newPage();
const bad=[], chunks=[];
p.on('response', r => { const u=r.url(); if (r.status()>=400) bad.push(r.status()+' '+decodeURIComponent(u).slice(-120)); if (/lod|chunk|\/0\/|\.bin|\.sog/i.test(u)) chunks.push(r.status()+' '+decodeURIComponent(u).slice(-100)); });
await p.goto('http://localhost:5173/showcase', { waitUntil:'domcontentloaded' });
await p.waitForTimeout(4500);
let card = p.locator('.showcase-card').filter({ hasText: '车八岭吊桥清涧' }).first();
for (let i=0;i<20 && !(await card.count());i++){ await p.mouse.wheel(0,2500); await p.waitForTimeout(600); }
await card.click();
let f=null;
for (let i=0;i<150 && !f;i++){ await p.waitForTimeout(200); f=p.frames().find(fr=>/supersplat-viewer26/.test(fr.url()))||null; }
await p.waitForTimeout(35000);
const st = f ? await f.evaluate(() => { const oc=window.__wbOctreeFx.state(); return { live:oc.liveSplats, done:oc._doneN, expect:oc._coarseExpect, busy:oc.streamBusy, budget:oc.revealBudget, err:oc.error }; }).catch(()=>null) : null;
console.log('STATE', JSON.stringify(st));
console.log('BAD', JSON.stringify(bad.slice(0,20), null, 1));
console.log('CHUNKS_TAIL', JSON.stringify(chunks.slice(-15), null, 1));
await b.close();
