import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require('C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 自动朝向校正 + 基线测量
 * -------------------------------------------------------------------------
 * 对每个模型：用 camera_params 渲染一次；再试 180°X 翻转机位；
 * 取"结构更清晰"（图像梯度更高）的那份作为该模型的有效机位，并记录全部指标。
 *
 * 用法：HEADFUL=1 node scripts/probe-baseline-autoorient.mjs
 *      MIN_COUNT=9000000 只测 ≥900 万高斯的模型
 */
const BASE = 'http://localhost:5173';
const API = 'http://localhost:8000/api/v1/models/public';
const VIEWER = '/app/supersplat-viewer-next/index.html';
const OUT = resolve('test-artifacts/baseline');
const SETDIR = resolve('public/viewer-settings');
mkdirSync(OUT, { recursive: true });
mkdirSync(SETDIR, { recursive: true });
const W = 1280, H = 720;
const DWELL = 12_000;
const MIN_COUNT = Number(process.env.MIN_COUNT || 9_000_000);
const SLUG = (s) => s.replace(/[^\w\u4e00-\u9fa5]+/g, '-').replace(/^-|-$/g, '');

// ① 拉全量模型
const all = [];
for (let page = 1; ; page += 1) {
  const b = await (await fetch(`${API}?page=${page}&page_size=50`)).json();
  all.push(...(b.data || []));
  if (page >= (b.total_pages || 1)) break;
}

// ② 只挑"converted/*/lod-meta.json"且够大的
const localMeta = new Map();
const fs = await import('node:fs');
const path = await import('node:path');
const convRoot = resolve('../../models/converted');
for (const name of fs.readdirSync(convRoot)) {
  const p = path.join(convRoot, name, 'lod-meta.json');
  if (fs.existsSync(p)) {
    try { localMeta.set(decodeURIComponent('/static-models/converted/' + encodeURIComponent(name) + '/lod-meta.json'), { name, meta: JSON.parse(fs.readFileSync(p, 'utf8')) }); } catch { /* ignore */ }
  }
}

const targets = [];
for (const m of all) {
  const url = m.model_url || '';
  if (!/\/static-models\/converted\/.*\/lod-meta\.json$/.test(url)) continue;
  const info = localMeta.get(url) || localMeta.get(decodeURIComponent(url));
  const count = info?.meta?.count || 0;
  if (count < MIN_COUNT) continue;
  let cp = m.camera_params;
  if (typeof cp === 'string') { try { cp = JSON.parse(cp); } catch { cp = null; } }
  if (!cp?.position) continue;
  targets.push({ name: m.name, url, count, cp });
}
targets.sort((a, b) => b.count - a.count);
console.log(`候选模型（≥${(MIN_COUNT / 1e6).toFixed(1)}M 高斯）：${targets.length} 个`);
for (const t of targets) console.log(`  ${t.name} · ${t.count.toLocaleString()}`);

function settingsFor(cp, flipX) {
  const p = cp.position;
  const fov = cp.fov || 75;
  let eye, target;
  if (cp.target) { eye = p; target = cp.target; }
  else {
    const a = cp.angles || [0, 0, 0];
    const pitch = (a[0] * Math.PI) / 180, yaw = (a[1] * Math.PI) / 180;
    const f = [-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
    const d = cp.distance || 1;
    eye = p; target = [p[0] + f[0] * d, p[1] + f[1] * d, p[2] + f[2] * d];
  }
  if (flipX) { eye = [eye[0], -eye[1], -eye[2]]; target = [target[0], -target[1], -target[2]]; }
  return {
    version: 2, tonemapping: 'aces', highPrecisionRendering: false,
    background: { color: [0, 0, 0] },
    postEffectSettings: {
      sharpness: { enabled: true, amount: 0.3 },
      bloom: { enabled: true, intensity: 0.2, blurLevel: 2 },
      grading: { enabled: false, brightness: 0, contrast: 1, saturation: 1, tint: [1, 1, 1] },
      vignette: { enabled: true, intensity: 0.15, inner: 0.3, outer: 0.75, curvature: 1 },
      fringing: { enabled: false, intensity: 0.5 },
    },
    animTracks: [],
    cameras: [{ initial: { position: eye.map((v) => +(+v).toFixed(5)), target: target.map((v) => +(+v).toFixed(5)), fov } }],
    annotations: [], startMode: 'default',
  };
}

async function render(t, settingsPath, tag) {
  const br = await pw.chromium.launch({ channel: 'chrome', headless: false, args: [] });
  const p = await br.newPage({ viewport: { width: W, height: H } });
  await p.addInitScript(() => { try { Object.defineProperty(navigator, 'gpu', { get: () => undefined, configurable: true }); } catch { /* ignore */ } });
  const cdp = await p.context().newCDPSession(p);
  await cdp.send('Network.enable');
  const urlById = new Map(); let bytes = 0;
  cdp.on('Network.requestWillBeSent', (e) => urlById.set(e.requestId, e.request.url));
  cdp.on('Network.loadingFinished', (e) => { const u = urlById.get(e.requestId) || ''; if (/[/](static-models|vrlab-sog)[/]/.test(u)) bytes += e.encodedDataLength || 0; });

  const t0 = Date.now();
  await p.goto(`${BASE}${VIEWER}?content=${encodeURIComponent(t.url)}&noui=1&noanim=1&budget=2&settings=${encodeURIComponent(settingsPath)}`, { waitUntil: 'domcontentloaded', timeout: 300_000 });
  let firstMs = null;
  const dl = Date.now() + 120_000;
  while (Date.now() < dl) {
    await sleep(400);
    const buf = await p.screenshot({ type: 'png' }).catch(() => null);
    if (buf && imageStats(decodePng(buf)).coverage > 0.05) { firstMs = Date.now() - t0; break; }
  }
  await sleep(DWELL);
  const file = resolve(OUT, `${SLUG(t.name)}-${tag}.png`);
  const img = decodePng(await p.screenshot({ path: file, type: 'png' }));
  const st = imageStats(img);
  const fps = Math.max(...await Promise.all([0, 1, 2].map(async () => p.evaluate(async () => new Promise((res) => {
    let k = 0; const t1 = performance.now();
    const tick = () => { k += 1; if (performance.now() - t1 < 1200) requestAnimationFrame(tick); else res(k / ((performance.now() - t1) / 1000)); };
    requestAnimationFrame(tick);
  })).catch(() => 0))));
  await br.close();
  return { tag, firstMs, fps: +fps.toFixed(1), payloadMB: +(bytes / 1048576).toFixed(1), coverage: +(st.coverage * 100).toFixed(1), grad: st.grad, file };
}

const rows = [];
for (const t of targets) {
  const baseName = `${SLUG(t.name)}-model`;
  const f1 = resolve(SETDIR, `${baseName}.json`);
  const f2 = resolve(SETDIR, `${baseName}-flipX.json`);
  writeFileSync(f1, JSON.stringify(settingsFor(t.cp, false), null, 2));
  writeFileSync(f2, JSON.stringify(settingsFor(t.cp, true), null, 2));

  const a = await render(t, `/viewer-settings/${baseName}.json`, 'as-is');
  const b = await render(t, `/viewer-settings/${baseName}-flipX.json`, 'flipX');
  const flip = b.grad > a.grad;
  const best = flip ? b : a;
  rows.push({ name: t.name, count: t.count, orientation: flip ? 'flipX' : 'as-is', gradAsIs: a.grad, gradFlip: b.grad, ...best });
  console.log(`${t.name.padEnd(24)} ${String(t.count).padStart(10)} · 原 ${a.grad} / 翻 ${b.grad} → 采用 ${flip ? 'flipX' : '原样'} · 首帧 ${best.firstMs ?? '—'}ms · ${best.fps}fps · ${best.payloadMB}MB · 覆盖 ${best.coverage}%`);
}

writeFileSync(resolve(OUT, `autoorient-${Date.now()}.json`), JSON.stringify(rows, null, 2));
console.log('\n| 模型 | 高斯 | 采用朝向 | 首帧 | fps | 载荷 | 覆盖 |');
console.log('| --- | --- | --- | --- | --- | --- | --- |');
for (const r of rows) console.log(`| ${r.name} | ${r.count.toLocaleString()} | ${r.orientation} | ${r.firstMs ?? '—'} ms | ${r.fps} | ${r.payloadMB} MB | ${r.coverage}% |`);
