import { chromium } from 'playwright';
const RAW = '/static-models/ztx/11/19-25/22/%E5%8C%97%E4%BA%AC%E5%8D%81%E4%B8%89%E9%99%B5%E6%B0%B4%E5%BA%93%E7%BA%AA%E5%BF%B5%E7%A2%91.sog';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
await p.goto('http://localhost:5173/app/supersplat-viewer26/index.html?content=' + RAW, { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 300; i++) { await p.waitForTimeout(300); const ok = await p.evaluate(() => !!(window.__wbStageLook && window.__wbStageLook.state)).catch(() => false); if (ok) break; }
const read = () => p.evaluate(() => { const c = document.getElementById('application-canvas'); return { cls: document.body.className, phase: window.__wbStageLook.state().phase, grade: window.__wbStageLook.state().grade, inline: c.style.filter, comp: getComputedStyle(c).filter, cssL4: [...document.styleSheets].some(s => { try { return [...s.cssRules].some(r => r.selectorText && r.selectorText.includes('wb-l4')); } catch (e) { return false; } }) }; });
for (const ph of ['L3','L4']) {
  await p.evaluate((ph) => { document.body.classList.remove('wb-l1','wb-l2','wb-l3','wb-l4'); document.body.classList.add('wb-'+ph.toLowerCase()); }, ph);
  await p.waitForTimeout(1600);
  console.log(ph, JSON.stringify(await read()));
}
await b.close();
