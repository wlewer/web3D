import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require('C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const BASE = 'http://localhost:5173';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const W = Number(process.env.W || 1920);
const H = Number(process.env.H || 1080);
const ASSET = process.env.ASSET || '/vrlab-sog/euro-d50/lod-meta.json';
const DWELL = Number(process.env.DWELL || 22_000);

const rows = [];
const br = await pw.chromium.launch({ channel: 'chrome', headless: false, args: [] });

for (const drs of [0, 1]) {
  const p = await br.newPage({ viewport: { width: W, height: H } });
  await p.addInitScript(() => { try { Object.defineProperty(navigator, 'gpu', { get: () => undefined, configurable: true }); } catch {} });
  const url = `${BASE}/app/_viewer_drs/index.html?asset=${encodeURIComponent(ASSET)}&drs=${drs}&target=60`;
  const t0 = Date.now();
  await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 240_000 });

  // 等出画
  let firstMs = null;
  const dl = Date.now() + 60_000;
  while (Date.now() < dl) {
    await sleep(400);
    const buf = await p.screenshot({ type: 'png' }).catch(() => null);
    if (buf && imageStats(decodePng(buf)).coverage > 0.05) { firstMs = Date.now() - t0; break; }
  }
  await sleep(DWELL);
  const hud = await p.evaluate(() => ({
    scale: document.getElementById('hScale')?.textContent,
    res: document.getElementById('hRes')?.textContent,
    fps: document.getElementById('hFps')?.textContent,
  }));
  const st = imageStats(decodePng(await p.screenshot({ type: 'png' })));
  await p.screenshot({ path: resolve(OUT, `drs-${drs ? 'on' : 'off'}-${W}x${H}.png`) });
  await p.close();
  rows.push({ drs, firstMs, ...hud, coverage: +(st.coverage * 100).toFixed(1) });
  console.log(`DRS=${drs ? 'on ' : 'off'} → 首帧 ${firstMs ?? '—'}ms · scale ${hud.scale} · 内部 ${hud.res} · fps ${hud.fps} · 覆盖 ${(st.coverage * 100).toFixed(1)}%`);
}

await br.close();
writeFileSync(resolve(OUT, `drs-ab-${Date.now()}.json`), JSON.stringify({ W, H, ASSET, rows }, null, 2));

const off = rows.find((r) => r.drs === 0), on = rows.find((r) => r.drs === 1);
const fails = [];
if (!off || !on) fails.push('未采集到两组数据');
else {
  if (Number(on.fps) < 55) fails.push(`DRS 开启后 fps ${on.fps} < 55`);
  // 断言：DRS 不得使帧率变差，且必须达标；若基线已达标则只要求不退化
  if (Number(on.fps) < Number(off.fps) - 2) fails.push(`DRS 反而变差（${off.fps} → ${on.fps}）`);
  if (Number(off.fps) < 55 && Number(on.fps) < 55) fails.push(`基线 ${off.fps} 与 DRS ${on.fps} 均未达 55`);
}
if (fails.length) { console.error('\n✗ ' + fails.join(' | ')); process.exit(1); }
const gained = Number(on.fps) - Number(off.fps);
console.log(`\n✓ DRS 体验层通过：fps ${off.fps} → ${on.fps}（${gained >= 0 ? '+' : ''}${gained.toFixed(0)}）· 内部 ${on.res} · scale ${on.scale}`);
