#!/usr/bin/env node
/**
 * 双内核对比探针（viewer26 vs 官方 1.29 外壳）
 * ---------------------------------------------------------------------------
 * 目的：同一模型、同一模拟设备、同一机位下，量化"官方内核融合后"的真实体验，
 *       用数据决定灰度范围（而不是凭感觉）。
 *
 * 测量口径（全部基于**真实截图**与页面内 rAF，不依赖引擎内部实现）：
 *   ① firstPaintMs —— 首次"画面有内容"（截图覆盖率 > 5%），最接近用户感知
 *   ② fps          —— 出画 3s 后测 3s 的稳定帧率（best-of-2）
 *   ③ holePct      —— 中心区域"极暗像素"占比（洞/黑屏代理指标）
 *   ④ errors       —— 页面错误数
 *
 * 用法：
 *   HEADFUL=1 node scripts/probe-kernel-compare.mjs
 *   MODELS=a.json 可以用文件指定用例（数组：{ name, content, camera?, budget? }）
 *
 * 说明：
 *   · 内核地址可用 BASE_NEXT / BASE_26 覆盖（默认手机 www 静态服务 :5199 + 官网 :5173）
 *   · 手机外壳需要静态服务：见 docs/03-技术文档/B-full可行性分析-手机主路径换官方内核.md
 */
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync, createReadStream, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join, extname } from 'node:path';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OUT = resolve('test-artifacts/kernel-compare');
mkdirSync(OUT, { recursive: true });

const WEB = process.env.WEB_BASE || 'http://localhost:5173';
const WWW_PORT = Number(process.env.WWW_PORT || 5199);
const HEADFUL = process.env.HEADFUL === '1';
const UA = 'Mozilla/5.0 (Linux; Android 14; LLY-AN00 Build/HONORLLY; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/99.0.4844.88 Mobile Safari/537.36';

/** 手机外壳需要静态服务（www 目录），探针自带一个，避免依赖手工起服务 */
function startWwwServer() {
  const root = resolve('../../mobile-apps/capacitor-app/www');
  if (!existsSync(root)) return null;
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg' };
  const server = createServer((req, res) => {
    let p = decodeURIComponent((req.url || '/').split('?')[0]);
    if (p === '/') p = '/index.html';
    const f = join(root, p);
    if (!f.startsWith(root) || !existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404); res.end('nf'); return; }
    res.writeHead(200, { 'content-type': types[extname(f)] || 'application/octet-stream' });
    createReadStream(f).pipe(res);
  });
  return new Promise((r) => server.listen(WWW_PORT, () => r(server)));
}

const hole = (img) => {
  const { width: W, height: H, rgba } = img;
  let dark = 0, total = 0;
  for (let y = (H * 0.15) | 0; y < (H * 0.85) | 0; y += 3) {
    for (let x = (W * 0.15) | 0; x < (W * 0.85) | 0; x += 3) {
      const i = (y * W + x) * 4;
      const l = (rgba[i] * 0.299 + rgba[i + 1] * 0.587 + rgba[i + 2] * 0.114) / 255;
      total += 1;
      if (l < 0.03) dark += 1;
    }
  }
  return +(dark / Math.max(1, total) * 100).toFixed(1);
};

const MODELS = [
  { name: '冰河期 57M', content: '/static-models/converted/%E5%86%B2%E6%B2%B3%E6%9C%9F%E5%93%BA%E4%B9%B3%E5%8A%A8%E7%89%A9%E5%B1%95%E5%8E%85/lod-meta.json', camera: '/viewer-settings/冰河期哺乳动物展厅-model.json', poster: '/app/covers/47b814a5_thumb.jpg', budget: '2' },
  { name: '核桃 9.1M', content: '/static-models/converted/%E6%A0%B8%E6%A1%83/lod-meta.json', camera: '/viewer-settings/核桃-model.json', poster: '/app/covers/4d593638_thumb.jpg', budget: '2' },
  { name: '梁启超 SOG', content: '/static-models/ztx/11/11/%E6%A2%81%E5%90%AF%E8%B6%85.sog', camera: '', poster: '/app/covers/9ef2e6c1_thumb.jpg', budget: '' },
  { name: '水果店 SOG 单级', content: '/models/84d0f527_%E6%96%B0%E9%B2%9C%E6%B0%B4%E6%9E%9C%E5%BA%97.sog', camera: '', poster: '', budget: '2' },
  { name: 'PLY cat-new', content: '/models/cat-new.ply', camera: '', poster: '', budget: '' },
  { name: 'SPZ penguin（应回退26）', content: '/models/penguin.spz', camera: '', poster: '', budget: '' },
  { name: 'Splat wall', content: '/app/_progressive-test/wall.splat', camera: '', poster: '', budget: '' },
];

async function measure(browser, kind, m, camJson) {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: UA,
  });
  const p = await ctx.newPage();
  await p.addInitScript(() => { try { Object.defineProperty(navigator, 'gpu', { get: () => undefined, configurable: true }); } catch { /* ignore */ } });
  const errs = [];
  p.on('pageerror', (e) => errs.push(String(e).slice(0, 120)));
  p.on('console', (msg) => { if (msg.type() === 'error' && !/404|devlog/.test(msg.text())) errs.push('CE ' + msg.text().slice(0, 100)); });

  const base = kind === 'next-shell' ? `http://localhost:${WWW_PORT}/viewer-next-shell.html` : `${WEB}/app/supersplat-viewer26/index.html`;
  const qs = [`content=${encodeURIComponent(WEB + m.content)}`];
  if (m.poster) qs.push('poster=' + encodeURIComponent(WEB + m.poster));
  if (m.budget) qs.push('budget=' + m.budget);
  if (camJson) qs.push('camera=' + encodeURIComponent(camJson));
  const url = base + '?' + qs.join('&');

  const t0 = Date.now();
  await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 240_000 }).catch(() => {});
  let firstMs = null;
  const dl = Date.now() + 45_000;
  while (Date.now() < dl) {
    await sleep(600);
    const buf = await p.screenshot({ type: 'png' }).catch(() => null);
    if (buf && imageStats(decodePng(buf)).coverage > 0.05) { firstMs = Date.now() - t0; break; }
  }
  await sleep(3000);
  const fps = await p.evaluate(() => new Promise((res) => {
    let n = 0; const t = performance.now();
    const tick = () => { n += 1; if (performance.now() - t < 2600) requestAnimationFrame(tick); else res(Math.round(n / ((performance.now() - t) / 1000))); };
    requestAnimationFrame(tick);
  })).catch(() => 0);
  const shot = await p.screenshot({ path: join(OUT, `${m.name.replace(/[^\w]+/g, '-')}-${kind}.png`), type: 'png' }).catch(() => null);
  const img = shot ? decodePng(shot) : null;
  const st = img ? imageStats(img) : { coverage: 0, luma: 0 };
  const finalUrl = p.url();
  const fellBack = kind === 'next-shell' && /viewer\.html/.test(finalUrl);
  const res = { kind, firstMs, fps, holePct: img ? hole(img) : 100, coverage: +(st.coverage * 100).toFixed(1), luma: st.luma, errors: errs.length, url, finalUrl, fellBack };
  await ctx.close();
  return res;
}

const server = await startWwwServer();
const browser = await pw.chromium.launch({ channel: 'chrome', headless: !HEADFUL, args: ['--enable-unsafe-webgpu'] });
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;
const rows = [];
for (const m of MODELS) {
  if (ONLY && !ONLY.some((k) => m.name.includes(k))) continue;
  let camJson = null;
  if (m.camera) {
    try {
      const cam = JSON.parse(readFileSync(resolve('../..', 'src/web-frontend/public' + m.camera), 'utf8')).cameras[0].initial;
      camJson = JSON.stringify({ position: cam.position, target: cam.target, fov: cam.fov });
    } catch { camJson = null; }
  }
  const a = await measure(browser, 'viewer26', m, camJson);
  const b = await measure(browser, 'next-shell', m, camJson);
  rows.push({ model: m.name, v26: a, next: b });
  const fmt = (r) => `首帧 ${r.firstMs ?? '—'}ms · fps ${r.fps} · 洞 ${r.holePct}% · 覆盖 ${r.coverage}% · 错误 ${r.errors}${r.fellBack ? ' · ⤵ 已降级 viewer26' : ''}`;
  console.log(`\n${m.name}`);
  console.log(`  viewer26   : ${fmt(a)}`);
  console.log(`  next-shell : ${fmt(b)}`);
}
writeFileSync(join(OUT, `compare-${Date.now()}.json`), JSON.stringify(rows, null, 2));
console.log('\n| 模型 | viewer26 首帧/fps/洞 | 官方内核 首帧/fps/洞 |');
console.log('| --- | --- | --- |');
for (const r of rows) {
  console.log(`| ${r.model} | ${r.v26.firstMs ?? '—'}ms / ${r.v26.fps} / ${r.v26.holePct}% | ${r.next.firstMs ?? '—'}ms / ${r.next.fps} / ${r.next.holePct}%${r.next.fellBack ? '（降级26）' : ''} |`);
}
await browser.close();
if (server) server.close();
