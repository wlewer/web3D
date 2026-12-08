import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require('C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const TILES = process.env.TILES_URL || '/app/_vrlab-verify/euro-d50-fine/tiles-manifest.json';
const br = await pw.chromium.launch({ channel: 'chrome', headless: false, args: ['--enable-unsafe-webgpu'] });
const ctx = await br.newContext({ viewport: { width: 1440, height: 900 } });
async function run(tag, extra) {
  const p = await ctx.newPage();
  let bytes = 0, files = 0;
  p.on('response', async (r) => { if (!/\.spz(\?|$)/.test(r.url())) return; files += 1; try { bytes += (await r.body()).length; } catch (e) {} });
  const t0 = Date.now();
  await p.goto(`http://localhost:5173/vr-lab?tiles=${encodeURIComponent(TILES)}&hud=1${extra}`, { waitUntil: 'domcontentloaded', timeout: 300000 }).catch(() => {});
  let readyMs = null;
  for (let i = 0; i < 300; i++) { await sleep(600); const t = await p.evaluate(() => document.body.innerText).catch(() => ''); if (/就绪\s*·/.test(t)) { readyMs = Date.now() - t0; break; } }
  await sleep(6000);
  const fps = await p.evaluate(() => new Promise((res) => { let n = 0; const t = performance.now(); const tick = () => { n += 1; if (performance.now() - t < 2500) requestAnimationFrame(tick); else res(Math.round(n / ((performance.now() - t) / 1000))); }; requestAnimationFrame(tick); })).catch(() => 0);
  const hud = await p.evaluate(() => (document.body.innerText || '').replace(/\s+/g, ' ')).catch(() => '');
  const g = (re) => (hud.match(re) || [''])[0].replace(/\s+/g, '');
  console.log(`[${tag}] 就绪 ${readyMs ?? '—'}ms · fps ${fps} · spz ${files} 个/${(bytes/1048576).toFixed(1)}MB · ${g(/就绪\s*·\s*\d+\s*瓦片\s*·\s*[\d,]+\s*高斯/)} · ${g(/加载策略[^镜]{0,24}/)} · ${g(/参与高斯[^保]{0,12}/)}`);
  await p.screenshot({ path: `test-artifacts/big-${tag.replace(/[^\w]+/g, '')}.png`, type: 'png' }).catch(() => {});
  await p.close();
}
await run('按需', '&stream=1');
await run('全量', '&stream=0');
await br.close();
