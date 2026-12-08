import { chromium } from 'playwright';
const b = await chromium.launch({ headless:false, args:['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport:{width:1500,height:900} })).newPage();
const errs=[]; p.on('pageerror',e=>errs.push(String(e).slice(0,120)));
await p.goto('http://localhost:5173/admin/login',{waitUntil:'domcontentloaded'});
await p.waitForTimeout(2500);
const ins=p.locator('input:not([type=hidden])');
if(await ins.count()>=2){ await ins.nth(0).fill('admin'); await ins.nth(1).fill('Admin123456'); await p.keyboard.press('Enter'); await p.waitForTimeout(3500); }
await p.goto('http://localhost:5173/admin/settings/model-convert',{waitUntil:'domcontentloaded'});
await p.waitForTimeout(3500);
const body=await p.locator('body').innerText();
console.log('has徽标内存=', /内存\s*\d/.test(body), '| has长句=', body.includes('LOD 需 ≥5GB'));
await p.screenshot({path:'scripts/_convert-ui.png'});
console.log('pageerrors=',errs.slice(0,3));
await b.close();
