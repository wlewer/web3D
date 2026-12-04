import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport:{width:1440,height:860} })).newPage();
await p.goto('http://localhost:5173/app/streamed-sog/', { waitUntil:'domcontentloaded' });
await p.waitForTimeout(6000);
const t = p.getByText('北京十三陵水库纪念碑', { exact:true }).first();
const box = await t.boundingBox();
await p.mouse.move(box.x + box.width/2, box.y - 130);
await p.waitForTimeout(800);
const full = p.getByText('全屏预览').first();
console.log('full btn', await full.count());
if (await full.count()) await full.click();
await p.waitForTimeout(3000);
// 若弹出的是同源 iframe，直接操作；否则等页面内 iframe 可见
let f = p.frames().find(fr => /supersplat-sog/.test(fr.url())) || null;
console.log('frame', f ? decodeURIComponent(f.url()).slice(0,120) : null);
if (f) {
  for (let i=0;i<300;i++){ await p.waitForTimeout(300); const ok=await f.evaluate(()=>{const c=document.querySelector('canvas'); return !!(c && c.width>10);}).catch(()=>false); if(ok) break; }
}
await p.waitForTimeout(12000);
const info = f ? await f.evaluate(() => {
  const c=document.querySelector('canvas');
  const cs=c?getComputedStyle(c):null;
  return { canvas: c?c.width+'x'+c.height:null, opacity: cs&&cs.opacity, filter: cs&&cs.filter, bodyAfter: getComputedStyle(document.body,'::after').height, bodyBg: getComputedStyle(document.body).backgroundColor };
}).catch(e=>({err:String(e)})) : null;
console.log('INFO', JSON.stringify(info));
await p.screenshot({ path:'scripts/_tone-soglab-full.png' });
await b.close();
