import { createRequire } from 'node:module';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require('C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SPZ = process.env.SPZ || '/vrlab-assets/euro-living/euro-d25-sh3.spz';
const W = 800, H = 500;

const b = await pw.chromium.launch({ channel: 'chrome', headless: false, args: ['--enable-unsafe-webgpu'] });

async function probe(label, cameraParam) {
  const url = `http://localhost:5173/app/supersplat-viewer26/index.html?content=${encodeURIComponent(SPZ)}&noui=1&webgl=1${cameraParam ? `&camera=${encodeURIComponent(cameraParam)}` : ''}`;
  const p = await b.newPage({ viewport: { width: W, height: H } });
  await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 240_000 });
  // 等画面
  const dl = Date.now() + 45_000;
  while (Date.now() < dl) {
    await sleep(700);
    const t = await p.screenshot({ type: 'png' }).catch(() => null);
    if (t && imageStats(decodePng(t)).coverage > 0.05) break;
  }
  await sleep(3500);
  const info = await p.evaluate(() => {
    const out = {};
    try { out.cam = window.__wbCam ? window.__wbCam() : null; } catch (e) { out.camErr = String(e).slice(0, 80); }
    try { out.bound = window.__wbSceneBoundLocal ? window.__wbSceneBoundLocal() : null; } catch (e) { out.boundErr = String(e).slice(0, 80); }
    out.route = window.__wbLodRoute ?? null;
    out.keys = ['__wbCam', '__wbFlyTo', '__wbSceneBoundLocal', '__wbGlobal', '__wbCollision'].filter((k) => typeof window[k] === 'function');
    return out;
  });
  const st = imageStats(decodePng(await p.screenshot({ type: 'png' })));
  await p.close();
  console.log(`--- ${label} ---`);
  console.log('  可用句柄:', info.keys.join(', '));
  console.log('  __wbCam:', JSON.stringify(info.cam));
  console.log('  __wbSceneBoundLocal:', JSON.stringify(info.bound));
  console.log(`  画面: 覆盖 ${(st.coverage * 100).toFixed(1)}% · 亮度 ${st.luma} · 梯度 ${st.grad}`);
  return { info, st };
}

await probe('无 camera 参数（引擎自动取景）', null);
await probe('带 camera 参数（position=[2.94,1.42,15.1], angles=0,0）', JSON.stringify({ position: [2.94, 1.42, 15.1], angles: [0, 0, 0], fov: 60 }));
await b.close();
