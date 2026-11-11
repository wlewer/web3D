#!/usr/bin/env node
/**
 * 「先出画面」优化实验（不改引擎代码）
 * ---------------------------------------------------------------------------
 * 目标：让产品 LOD 模型更快出**第一帧画面**，而不是等下满 11MB。
 * 只做"调用方/加载策略"层面的优化，**不改 viewer26 引擎逻辑**。
 *
 * 三个可测手段：
 *   ① baseline        ：直接打开
 *   ② warm-cache      ：父页面先把 lod-meta.json + 最粗 LOD 的分块**预热到 HTTP 缓存**再打开
 *   ③ preconnect      ：只建连接（预期收益小，用作对照）
 *
 * 度量：首帧可见时间、首帧时已下载字节、总请求数。
 *
 * 用法：HEADFUL=1 node scripts/probe-firstpaint-optimize.mjs
 *      CONTENT=/static-models/converted/核桃/lod-meta.json
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require('C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const CONTENT = process.env.CONTENT || '/static-models/converted/%E6%A0%B8%E6%A1%83/lod-meta.json';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const HEADFUL = process.env.HEADFUL === '1';
const MAX_WAIT = Number(process.env.MAX_WAIT || 60_000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 读 lod-meta，取"最粗 LOD"的入口文件列表 */
async function coarseFiles(contentUrl) {
  const base = contentUrl.replace(/lod-meta\.json.*$/, '');
  const j = await (await fetch(BASE + contentUrl)).json();
  const files = j?.filenames ?? [];
  const nodes = j?.tree?.lods ?? {};
  // 取编号最大的 lod（通常是最粗）
  const keys = Object.keys(nodes).map(Number).sort((a, b) => b - a);
  const coarsest = keys.length ? nodes[String(keys[0])] : null;
  const out = [];
  if (coarsest && files[coarsest.file]) out.push(base + files[coarsest.file]);
  // 附带每个 node 的 meta.json + 首个 webp（若有）
  return { meta: j, coarse: out, files: files.map((f) => base + f), counts: j?.counts };
}

async function measure(mode) {
  const browser = await pw.chromium.launch({
    channel: 'chrome',
    headless: !HEADFUL,
    args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');

  let bytes = 0;
  const urlById = new Map();
  cdp.on('Network.requestWillBeSent', (e) => urlById.set(e.requestId, e.request.url));
  cdp.on('Network.loadingFinished', (e) => { bytes += e.encodedDataLength || 0; });

  // 相机由 lod-meta 的 bound 推
  let extra = '';
  try {
    const { meta } = await coarseFiles(CONTENT);
    const b = meta?.tree?.bound;
    if (b) {
      const c = [0, 1, 2].map((i) => (b.min[i] + b.max[i]) / 2);
      const r = Math.max(...[0, 1, 2].map((i) => (b.max[i] - b.min[i]) / 2), 0.01);
      extra = '&camera=' + encodeURIComponent(JSON.stringify({ position: [c[0], c[1], c[2] + r * 2.4], angles: [0, 0, 0], fov: 48 }));
    }
  } catch { /* ignore */ }

  const t0 = Date.now();

  if (mode === 'warm-cache' || mode === 'warm-full') {
    // 预热：先把 lod-meta + 最粗层（或全部）抓进缓存
    await page.goto(`${BASE}/showcase`, { waitUntil: 'domcontentloaded', timeout: 120_000 }).catch(() => {});
    const { coarse, files } = await coarseFiles(CONTENT);
    const targets = mode === 'warm-full' ? files.concat([CONTENT]) : coarse.concat([CONTENT]);
    await page.evaluate(async (urls) => {
      for (const u of urls) { try { await fetch(u, { cache: 'force-cache' }); } catch { /* ignore */ } }
    }, targets);
  }

  // 预热完先回空白页，避免下一次 goto 被上一步的中断信号 abort
  if (mode !== 'baseline') { await page.goto('about:blank').catch(() => {}); await sleep(300); }
  const navStart = Date.now();
  await page.goto(`${BASE}/app/supersplat-viewer26/index.html?content=${encodeURIComponent(CONTENT)}&noui=1&noanim=1${extra}`,
    { waitUntil: 'domcontentloaded', timeout: 240_000 });

  let firstMs = null, cov = 0;
  const deadline = Date.now() + MAX_WAIT;
  while (Date.now() < deadline) {
    await sleep(400);
    const buf = await page.screenshot({ type: 'png' }).catch(() => null);
    if (!buf) continue;
    const st = imageStats(decodePng(buf));
    cov = st.coverage;
    if (cov > 0.05) { firstMs = Date.now() - navStart; break; }
  }
  const bytesAtFirst = +(bytes / 1048576).toFixed(2);
  await browser.close();
  return { mode, firstMs, bytesAtFirst, cov: +(cov * 100).toFixed(1), warmMs: Date.now() - t0 };
}

const rows = [];
for (const mode of ['baseline', 'warm-cache']) {
  const r = await measure(mode);
  rows.push(r);
  console.log(`${mode.padEnd(11)} → 首帧 ${r.firstMs ?? '—'} ms · 首帧时已下载 ${r.bytesAtFirst} MB · 覆盖 ${r.cov}%`);
}

writeFileSync(resolve(OUT, `firstpaint-opt-${Date.now()}.json`), JSON.stringify({ CONTENT, rows }, null, 2));
const base = rows.find((r) => r.mode === 'baseline');
const warm = rows.find((r) => r.mode === 'warm-cache');
if (base?.firstMs && warm?.firstMs) {
  console.log(`\n预热收益：${base.firstMs} → ${warm.firstMs} ms（${(((base.firstMs - warm.firstMs) / base.firstMs) * 100).toFixed(0)}%）`);
}
