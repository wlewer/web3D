import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require('C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * P-02/P-03 定位：天花板锯齿缝 & fps 偏低 —— 单变量对照
 * -------------------------------------------------------------------------
 * 变体（同机位、同窗口）：
 *   base      默认（smb=64）
 *   smb512    流式内存预算 512MB（看"缺失的 1 块"是否补上、缝是否消失）
 *   fade1     开启 LOD 淡入淡出（看跨档缝隙是否被柔化）
 *   drop0     强制所有块 100% 档（排除档位不一致）
 */
const BASE = 'http://localhost:5173';
const TILES = '/vrlab-tiles/euro-living/webgpu-tiles.json';
const POSE = '1.35,1.51,4.59,4.49,1.51,-1.72';
const OUT = resolve('test-artifacts/seam');
mkdirSync(OUT, { recursive: true });
const W = 1864, H = 1000;

const VARIANTS = [
  ['sig17', ''],
  ['sig19', '&sigmul=1.9'],
  ['sig21', '&sigmul=2.1'],
];

const rows = [];
for (const [tag, extra] of VARIANTS) {
  const br = await pw.chromium.launch({ channel: 'chrome', headless: false, args: ['--enable-unsafe-webgpu'] });
  const p = await br.newPage({ viewport: { width: W, height: H } });
  const url = `${BASE}/vr-lab?tiles=${encodeURIComponent(TILES)}&pose=${POSE}&vr=1&gpu=1&hud=1${extra}`;
  await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 300_000 });
  await sleep(18_000);

  const frame = p.frames().find((f) => f.url().includes('gpu-lab'));
  let hud = '';
  if (frame) {
    hud = await frame.evaluate(() => (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 400)).catch(() => '');
  }
  const file = resolve(OUT, `${tag}.png`);
  const img = decodePng(await p.screenshot({ path: file, type: 'png' }));
  const st = imageStats(img);
  await br.close();

  const blocks = (hud.match(/块\s*([\d]+)\/([\d]+)/) || []).slice(1).join('/');
  const fpsHud = (hud.match(/fps\s*([\d.]+)/) || [])[1] || '';
  rows.push({ tag, extra, file, blocks, fpsHud, coverage: +(st.coverage * 100).toFixed(1), grad: st.grad });
  console.log(`${tag.padEnd(14)} 块 ${String(blocks).padStart(6)} · HUD fps ${String(fpsHud).padStart(5)} · 覆盖 ${String(rows[rows.length - 1].coverage).padStart(5)}% · 梯度 ${st.grad}`);
}
writeFileSync(resolve(OUT, `seam-variants-${Date.now()}.json`), JSON.stringify({ TILES, POSE, rows }, null, 2));
console.log('\n截图目录:', OUT);
