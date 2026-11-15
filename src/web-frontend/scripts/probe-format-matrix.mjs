#!/usr/bin/env node
/**
 * 格式对比矩阵（浏览器端实测）：SPZ / SOG / PLY / LOD(lod-meta) / 我们的 v3 bundle
 * ---------------------------------------------------------------------------
 * 回答两个问题：
 *   ① 哪种格式在浏览器端"最优"（首屏字节 / 首帧可见 / 稳定 fps / 画面覆盖）
 *   ② 大模型是否必须是 LOD 格式？
 *
 * 方法：
 *   - 产品侧（viewer26）用 ?content=<url>&noanim=1 打开，CDP 统计**实际下载字节**；
 *   - 我们侧（gpu-lab）用 ?bundle=<v3>；
 *   - 每个 case 都等"画面真正出现"（覆盖率阈值），再稳定采样测 fps；
 *   - 截图存 test-artifacts/format-matrix-*.png（供人工查看）。
 *
 * 用法：HEADFUL=1 node scripts/probe-format-matrix.mjs
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const HEADFUL = process.env.HEADFUL === '1';
const W = Number(process.env.W || 1280);
const H = Number(process.env.H || 720);
const MAX_WAIT = Number(process.env.MAX_WAIT || 60_000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CASES = [
  { name: 'SPZ（压缩 splat）', kind: 'product', content: '/vrlab-assets/euro-living/euro-d25-sh3.spz', note: '10.8MB / 750k' },
  { name: 'SOG（webp 分块）', kind: 'product', content: '/app/supersplat-viewer26/models/test.sog', note: '29.4MB' },
  { name: 'LOD（lod-meta 流式）', kind: 'product', content: '/app/_lod_lab/lod-meta.json', note: '226k / 2 级' },
  { name: 'v3 bundle（我方 33B/高斯）', kind: 'ours', content: '/vrlab-assets/euro-living/euro-d25s3-webgpu.bin', note: '750k / 23.6MB' },
];

const launch = () => pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});

/** 读 lod-meta.json 的 tree.bound → 自动机位（产品侧镜头参数） */
async function lodCamera(contentUrl) {
  try {
    const res = await fetch(BASE + contentUrl);
    const j = await res.json();
    const b = j?.tree?.bound;
    if (!b) return null;
    const c = [0, 1, 2].map((i) => (b.min[i] + b.max[i]) / 2);
    const r = Math.max(...[0, 1, 2].map((i) => (b.max[i] - b.min[i]) / 2), 0.01);
    const eye = [c[0], c[1], c[2] + r * 2.4];
    return { position: eye, angles: [0, 0, 0], fov: 48 };
  } catch { return null; }
}

async function runCase(c) {
  const browser = await launch();
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  const errs = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/404|favicon|AbortError/.test(m.text())) errs.push(m.text().slice(0, 120)); });

  // CDP 统计下载字节
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  const urlById = new Map();
  let bytes = 0;       // 内容字节
  let pageBytes = 0;   // 页面/JS/模块
  cdp.on('Network.requestWillBeSent', (e) => urlById.set(e.requestId, e.request.url));
  const isContent = (u) => /\.(spz|sog|ply|ksplat|bin)(\?|$)/i.test(u) || /lod-meta\.json|\/0_0\/|\/1_0\/|meta\.json|means_|scales\.|quats\.|sh0\.|shN_/.test(u);
  cdp.on('Network.loadingFinished', (e) => {
    const len = e.encodedDataLength || 0;
    const u = urlById.get(e.requestId) || '';
    if (isContent(u)) bytes += len; else pageBytes += len;
  });

  let extra = '';
  if (c.content.endsWith('lod-meta.json')) {
    const cam = await lodCamera(c.content);
    if (cam) extra = '&camera=' + encodeURIComponent(JSON.stringify(cam));
  }
  const url = c.kind === 'product'
    ? `${BASE}/app/supersplat-viewer26/index.html?content=${encodeURIComponent(c.content)}&noui=1&noanim=1${extra}`
    : `${BASE}/gpu-lab?bundle=${encodeURIComponent(c.content)}&hud=0`;

  const t0 = Date.now();
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 240_000 });

  // 等画面出现
  let firstMs = null, cov = 0;
  const deadline = Date.now() + MAX_WAIT;
  while (Date.now() < deadline) {
    await sleep(700);
    const buf = await page.screenshot({ type: 'png' }).catch(() => null);
    if (!buf) continue;
    const st = imageStats(decodePng(buf));
    cov = st.coverage;
    if (cov > 0.05) { firstMs = Date.now() - t0; break; }
  }
  await sleep(5000);

  // 稳定采样 + fps
  let st = null;
  let prev = null;
  for (let i = 0; i < 5; i += 1) {
    const s2 = imageStats(decodePng(await page.screenshot({ type: 'png' })));
    if (s2.coverage > 0.02 && s2.coverage < 0.95 && prev != null && Math.abs(s2.coverage - prev) < 0.01) { st = s2; break; }
    prev = s2.coverage; st = s2;
    await sleep(1200);
  }
  const fps = await page.evaluate(async () => {
    const n = await new Promise((res) => {
      let k = 0; const t1 = performance.now();
      const tick = () => { k += 1; if (performance.now() - t1 < 2000) requestAnimationFrame(tick); else res(k / ((performance.now() - t1) / 1000)); };
      requestAnimationFrame(tick);
    });
    return n;
  }).catch(() => 0);

  const route = c.kind === 'product'
    ? await page.evaluate(() => window.__wbLodRoute ?? null).catch(() => null)
    : await page.evaluate(() => (window.__splatDemo ? { splats: window.__splatDemo.splats } : null)).catch(() => null);

  const shot = resolve(OUT, `format-matrix-${c.name.replace(/[^\w\u4e00-\u9fa5]+/g, '_')}-${Date.now()}.png`);
  await page.screenshot({ path: shot });
  await page.close();
  await browser.close();

  return {
    name: c.name, note: c.note, firstMs, fps: +fps.toFixed(1),
    coverage: st ? +(st.coverage * 100).toFixed(1) : null,
    luma: st ? st.luma : null, grad: st ? st.grad : null,
    bytesMB: +(bytes / 1048576).toFixed(1), pageMB: +(pageBytes / 1048576).toFixed(1), route, errs: errs.slice(0, 2), shot,
  };
}

const CASE_FILTER = process.env.CASE || '';
const rows = [];
for (const c of CASES) {
  if (CASE_FILTER && !c.name.includes(CASE_FILTER) && !String(c.content).includes(CASE_FILTER)) continue;
  process.stdout.write(`测试 ${c.name} … `);
  let r;
  try { r = await runCase(c); } catch (e) { r = { name: c.name, note: c.note, firstMs: null, fps: 0, coverage: null, bytesMB: 0, pageMB: 0, route: null, errs: [String(e).slice(0, 120)], shot: '(失败)' }; }
  rows.push(r);
  console.log(`${r.firstMs ?? '—'}ms · ${r.fps}fps · 覆盖 ${r.coverage}% · 内容 ${r.bytesMB}MB（页面 ${r.pageMB}MB）· ${JSON.stringify(r.route)}`);
}

writeFileSync(resolve(OUT, `format-matrix-${Date.now()}.json`), JSON.stringify(rows, null, 2));

console.log('\n| 格式 | 首帧可见 | 稳定 fps | 覆盖 | 下载字节 | 渲染器 |');
console.log('| --- | --- | --- | --- | --- | --- |');
for (const r of rows) {
  console.log(`| ${r.name} | ${r.firstMs ?? '—'} ms | ${r.fps} | ${r.coverage}% | **${r.bytesMB} MB** | ${r.route?.renderer ?? r.route?.splats ?? '—'} |`);
}
console.log('\n截图：');
for (const r of rows) console.log('  ' + r.shot);
