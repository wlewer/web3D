import { chromium } from 'playwright';
const TAG = process.env.TAG || 'before';
const SCENE = process.env.SCENE || '某厂车间';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
p.on('console', (m) => { const t = m.text(); if (/m27|wbFx|compil|revert|注入|着色/i.test(t)) console.log('CONSOLE', t.slice(0, 220)); });
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3500); await p.mouse.move(650,450);
let card=null;
for(let i=0;i<20&&!card;i++){for(const c of await p.locator('.showcase-card').all()){if((await c.innerText()).includes(SCENE)){card=c;break;}} if(!card){await p.mouse.wheel(0,4000);await p.waitForTimeout(1200);}}
if(!card){ console.log('NO_CARD'); process.exit(1); }
await card.click(); await p.waitForSelector('iframe',{timeout:90000});
const f=p.frames().find(fr=>/supersplat-viewer26/.test(fr.url()));
console.log('FRAME_URL', f.url().slice(0, 180));
console.log('FXSTATE', JSON.stringify(await f.evaluate(() => { try { const st = window.__wbOctreeFx.state(); return { compiledWithFx: st.compiledWithFx, compiledWithoutFx: st.compiledWithoutFx, compileErrors: st.compileErrors, reverted: st.reverted, patched: st.patched, mats: st.mats }; } catch (e) { return { err: String(e) }; } })));
console.log('MOD27', await f.evaluate(() => fetch('./mods/m27-wb-octree-fx.js').then(r => r.text()).then(t => ({ hasDepth: t.includes('wbDepthTone'), len: t.length })).catch(e => ({ err: String(e) }))));
if(!f){console.log('NO_VIEWER_FRAME');process.exit(1);}
const box=await p.locator('iframe').last().boundingBox();
const clip={x:box.x+2,y:box.y+2,width:box.width-4,height:box.height-4};
let l3=false,l4=false;
for(let i=0;i<400;i++){
  await p.waitForTimeout(150);
  let st=null;
  try{ st=await f.evaluate(()=>{const s=(window.__wbOctreeFx&&window.__wbOctreeFx.state&&window.__wbOctreeFx.state())||(window.__wbSkeleton&&window.__wbSkeleton.state&&window.__wbSkeleton.state());return s?{phase:s.phase,cm:+Number(s.colorMix||0).toFixed(2),sk:+Number(s.skelScale||0).toFixed(2)}:null;}); }catch{}
  if(!st){ if(i%20===0) console.log('wait', i, await f.evaluate(()=>({hasFx:!!window.__wbOctreeFx,hasSk:!!window.__wbSkeleton}))); continue; }
  if(st.phase==='L3' && !l3 && st.cm >= 0.78){ l3=true; await p.screenshot({path:`scripts/_l3l4-${TAG}-L3.png`,clip}); console.log('L3', JSON.stringify(st)); }
  if(st.phase==='L4' && !l4){ l4=true; await p.waitForTimeout(1200); await p.screenshot({path:`scripts/_l3l4-${TAG}-L4.png`,clip}); console.log('L4', JSON.stringify(st)); break; }
}
console.log('done', l3, l4);
await b.close();
