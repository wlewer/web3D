/**
 * probe-span-tune.mjs — 验证 ?wbspan=N / ?wbspeed=N 对四层填充时长的影响（2026-10-14）
 * 用法：EXTRA=wbspan=8 REALGPU=1 node tests/probe-span-tune.mjs
 * 每 2s 打印 phase/progress，10s 截图，progress>=0.99 即停。
 */
import { chromium } from 'playwright';

const CONTENT = process.env.LOD_CONTENT || '/static-models/supersplat/8c77631c/lod-meta.json';
const BASE = process.env.VIEWER_BASE || 'http://127.0.0.1:5173';
const EXTRA = process.env.EXTRA ? '&' + process.env.EXTRA : '';
const TAG = process.env.EXTRA || 'default';

const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs'] });
const page = await b.newPage({ viewport: { width: 900, height: 560 } });
await page.goto(`${BASE}/app/supersplat-viewer26/index.html?content=${encodeURIComponent(CONTENT)}&webgl&noui=1${EXTRA}`, { waitUntil: 'domcontentloaded' });
console.log(`== ${TAG} ==`);
for (let i = 0; i < 25; i++) {
  await page.waitForTimeout(2000);
  const s = await page.evaluate(() => {
    const f = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
    return f ? { ph: f.phase, p: +f.progress.toFixed(2) } : null;
  });
  console.log(`${(i * 2 + 2)}s`, JSON.stringify(s));
  if (i === 4) await page.screenshot({ path: `tests/out/lod-closure/${TAG || 'def'}-10s.png` });
  if (s && s.p >= 0.99 && i > 3) { console.log('→ 满模达成'); break; }
}
await b.close();
