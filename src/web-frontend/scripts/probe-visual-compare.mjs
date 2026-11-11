import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require('C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 视觉复现与对比（供人工/模型看图）
 * -------------------------------------------------------------------------
 * 复现用户截图 1 的 URL（1275×975），并对比：带/不带 noui、25% 降采样 vs 全分辨率。
 * 每张截图落盘 + 打印数值（覆盖率/梯度），之后用 read_image 人工核验。
 */
const BASE = 'http://localhost:5173';
const OUT = resolve('test-artifacts/visual');
mkdirSync(OUT, { recursive: true });
const W = 1275, H = 975;
const DWELL = 11_000;

const CASES = [
  { id: 'G_hetao_modelcam', desc: '核桃·模型自带镜头', url: '/app/supersplat-viewer-next/index.html?content=%2Fstatic-models%2Fconverted%2F%E6%A0%B8%E6%A1%83%2Flod-meta.json&noui=1&noanim=1&budget=8&settings=%2Fviewer-settings%2F%E6%A0%B8%E6%A1%83-model.json' },
  { id: 'H_dafosi_modelcam', desc: '大佛寺(坐标翻转π)·模型镜头', url: '/app/supersplat-viewer-next/index.html?content=%2Fstatic-models%2Fconverted%2F%E5%A4%A7%E4%BD%9B%E5%AF%BA%2Fmeta.json&noui=1&noanim=1&budget=8&settings=%2Fviewer-settings%2F%E5%A4%A7%E4%BD%9B%E5%AF%BA-model.json' },
];

const rows = [];
for (const c of CASES) {
  try {  // 单案例隔离
  const br = await pw.chromium.launch({ channel: 'chrome', headless: false, args: [] });
  const p = await br.newPage({ viewport: { width: W, height: H } });
  await p.addInitScript(() => { try { Object.defineProperty(navigator, 'gpu', { get: () => undefined, configurable: true }); } catch { /* ignore */ } });
  const errs = [];
  p.on('pageerror', (e) => errs.push(String(e).slice(0, 100)));
  const t0 = Date.now();
  await p.goto(BASE + c.url, { waitUntil: 'domcontentloaded', timeout: 300_000 });
  const dl = Date.now() + 90_000;
  while (Date.now() < dl) {
    await sleep(400);
    const buf = await p.screenshot({ type: 'png' }).catch(() => null);
    if (buf && imageStats(decodePng(buf)).coverage > 0.05) break;
  }
  await sleep(DWELL);
  const file = resolve(OUT, `${c.id}.png`);
  const img = decodePng(await p.screenshot({ path: file, type: 'png' }));
  const st = imageStats(img);
  const canvas = await p.evaluate(() => {
    const cv = document.querySelector('canvas');
    return cv ? { w: cv.width, h: cv.height, cssW: Math.round(cv.getBoundingClientRect().width), cssH: Math.round(cv.getBoundingClientRect().height) } : null;
  }).catch(() => null);
  await br.close();
  const row = { id: c.id, desc: c.desc, file, firstMs: Date.now() - t0, coverage: +(st.coverage * 100).toFixed(1), luma: st.luma, grad: st.grad, canvas, errs: errs.slice(0, 2) };
  rows.push(row);
  console.log(`${c.id.padEnd(22)} ${c.desc.padEnd(28)} 覆盖 ${String(row.coverage).padStart(5)}% · 梯度 ${row.grad} · canvas ${canvas ? canvas.w + '×' + canvas.h + ' (css ' + canvas.cssW + '×' + canvas.cssH + ')' : '?'} · 错误 ${row.errs.length}`);
  } catch (e) { console.log(`${c.id.padEnd(22)} 失败: ${String(e).slice(0, 80)}`); rows.push({ id: c.id, desc: c.desc, failed: String(e).slice(0, 120) }); }
}
writeFileSync(resolve(OUT, `visual-${Date.now()}.json`), JSON.stringify(rows, null, 2));
console.log('\n截图目录:', OUT);
