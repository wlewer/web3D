import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require('C:/Users/boston/.dsh/../boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core'.replace('/boston/.dsh/../boston', '/boston'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 室内机位候选扫描：同一场景生成多个 yaw 机位，各截一张，人工/模型挑最佳
 * 用法：HEADFUL=1 ASSET=/vrlab-sog/baoxiang-full/lod-meta.json OUTPREFIX=baoxiang node scripts/probe-camera-candidates.mjs
 */
const BASE = process.env.BASE_URL || 'http://localhost:5173';
const ASSET = process.env.ASSET || '/vrlab-sog/baoxiang-full/lod-meta.json';
const PREFIX = process.env.OUTPREFIX || 'scene';
const YAWS = (process.env.YAWS || '0,90,180,270').split(',').map(Number);
const DIST = Number(process.env.DIST || 0.45);
const FOV = Number(process.env.FOV || 75);
const BUDGET = process.env.BUDGET || '8';
const W = 1275, H = 975;
const OUT = resolve('test-artifacts/visual');
mkdirSync(OUT, { recursive: true });
const SETDIR = resolve('public/viewer-settings');
mkdirSync(SETDIR, { recursive: true });

const meta = await (await fetch(BASE + ASSET)).json();
const b = meta.tree?.bound || meta.bound;
if (!b) { console.error('无包围盒'); process.exit(1); }
const c = [0, 1, 2].map((i) => (b.min[i] + b.max[i]) / 2);
const r = Math.max(...[0, 1, 2].map((i) => (b.max[i] - b.min[i]) / 2), 0.01);

const rows = [];
for (const yawDeg of YAWS) {
  const yaw = (yawDeg * Math.PI) / 180;
  const d = r * DIST;
  const eye = [c[0] + Math.sin(yaw) * d, c[1] + 0.12 * r, c[2] + Math.cos(yaw) * d];
  const settings = {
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
    cameras: [{ initial: { position: eye.map((v) => +v.toFixed(4)), target: c.map((v) => +v.toFixed(4)), fov: FOV } }],
    annotations: [], startMode: 'default',
  };
  const setFile = resolve(SETDIR, `${PREFIX}-yaw${yawDeg}.json`);
  writeFileSync(setFile, JSON.stringify(settings, null, 2));

  const br = await pw.chromium.launch({ channel: 'chrome', headless: false, args: [] });
  const p = await br.newPage({ viewport: { width: W, height: H } });
  await p.addInitScript(() => { try { Object.defineProperty(navigator, 'gpu', { get: () => undefined, configurable: true }); } catch { /* ignore */ } });
  const url = `${BASE}/app/supersplat-viewer-next/index.html?content=${encodeURIComponent(ASSET)}&noui=1&noanim=1&budget=${BUDGET}&settings=${encodeURIComponent('/viewer-settings/' + `${PREFIX}-yaw${yawDeg}.json`)}`;
  await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 300_000 });
  const dl = Date.now() + 90_000;
  while (Date.now() < dl) {
    await sleep(400);
    const buf = await p.screenshot({ type: 'png' }).catch(() => null);
    if (buf && imageStats(decodePng(buf)).coverage > 0.05) break;
  }
  await sleep(8000);
  const file = resolve(OUT, `${PREFIX}-yaw${yawDeg}.png`);
  const img = decodePng(await p.screenshot({ path: file, type: 'png' }));
  const st = imageStats(img);
  await br.close();
  rows.push({ yawDeg, file, coverage: +(st.coverage * 100).toFixed(1), grad: st.grad, luma: st.luma });
  console.log(`yaw ${String(yawDeg).padStart(3)}° → 覆盖 ${String(rows[rows.length - 1].coverage).padStart(5)}% · 梯度 ${st.grad} · 亮度 ${st.luma} · ${file.split(/[\\/]/).pop()}`);
}
writeFileSync(resolve(OUT, `${PREFIX}-candidates.json`), JSON.stringify({ ASSET, r, c, rows }, null, 2));
console.log('\n候选机位已生成，可用 read_image 挑选最佳。');
