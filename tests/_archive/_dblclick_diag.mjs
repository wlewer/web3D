import { chromium } from 'playwright';
const BASE = 'http://127.0.0.1:5173/app/supersplat-viewer26/index.html';
const LOD = '/static-models/supersplat/70d702d0/lod-meta.json';
const RAW = '/static-models/supersplat/70d702d0/output.ply';
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] });
const page = await b.newPage({ viewport: { width: 1200, height: 720 } });

let tileReqs = 0;
page.on('request', (r) => { const u = r.url(); if (u.includes('/70d702d0/') && (/[0-3]_\d+\//.test(u))) tileReqs++; });

async function loadLod() {
  await page.goto(`${BASE}?content=${encodeURIComponent(LOD)}&noui=1&debug=1`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 40; i++) {
    const ok = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return !!(f && f.progress >= 1 && (f.pendingNow||0) === 0); });
    if (ok) return; await page.waitForTimeout(1000);
  }
}
async function dblclickTest(label) {
  tileReqs = 0;
  const t0 = Date.now();
  await page.mouse.dblclick(600, 360);
  let settled = -1;
  for (let i = 0; i < 60; i++) {
    await page.waitForTimeout(250);
    const st = await page.evaluate(() => {
      const f = window.__wbOctreeFx?.state?.();
      return { pend: f ? f.pendingNow : -1, p: f ? +f.progress.toFixed(2) : -1 };
    });
    if (st.pend === 0 && settled < 0) { settled = Date.now() - t0; break; }
  }
  console.log(`[${label}] 双击后瓦片恢复 pend=0 耗时: ${settled}ms, 期间新瓦片请求: ${tileReqs}`);
}
async function dblclickRaw(label) {
  const t0 = Date.now();
  await page.mouse.dblclick(600, 360);
  await page.waitForTimeout(3000);
  console.log(`[${label}] RAW(单级无瓦片) 双击后固定等 3s（对照动画时长）`);
}
await loadLod();
await dblclickTest('LOD 双击#1');
await page.waitForTimeout(3000);
await dblclickTest('LOD 双击#2');
await page.goto(`${BASE}?content=${encodeURIComponent(RAW)}&noui=1&debug=1`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(8000);
await dblclickRaw('RAW 对照');
await b.close();
