#!/usr/bin/node
/**
 * 诊断：分块（tiles）与单文件（single）在同一机位下为什么观感不同
 * ---------------------------------------------------------------------------
 * 手法：两侧都用 `__vrLab.snapshot(w,h)` 取灰度缩略图（同一套采样口径），然后
 *   ① 全局 SSIM / MAD / 均值 / 标准差
 *   ② 3×3 分区 SSIM + 均值：判断是"局部缺块"还是"整体色差"
 *   ③ 打印两侧的 cameraInfo（位置/朝向/fov）与 contentStats，确认机位真的一致
 *
 * 用法：node scripts/_probe-tiles-vs-single.mjs
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const POSE = '-0.3148,1.7362,-3.0424,-0.88,2.5418,-0.3072';
const SINGLE = '/vrlab-assets/baoxiang/baoxiang-d100.spz';
const TILES = '/vrlab-tiles/baoxiang-d100/tiles-manifest.json';

const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

async function grab(q, tag) {
  const token = `t=${Date.now()}${Math.random().toString(36).slice(2, 5)}`;
  await page.goto(`${BASE}/vr-lab?${q}&${token}`, { waitUntil: 'domcontentloaded', timeout: 120_000 });
  await page.waitForFunction(
    (tk) => window.__vrLab?.ready === true && !window.__vrLab?.stale && String(window.__vrLab?.config?.query || '').includes(tk),
    token,
    { timeout: 300_000 },
  );
  await sleep(2500);
  await page.evaluate(() => window.__vrLab.setOrbit(false));
  await sleep(600);
  const snap = await page.evaluate(() => window.__vrLab.snapshot(160, 90));
  const meta = await page.evaluate(() => ({
    cam: window.__vrLab.cameraInfo(),
    content: window.__vrLab.contentStats(),
    framing: window.__vrLab.framingVerdict(),
    transform: window.__vrLab.transform(),
    meshes: window.__vrLab.meshes.length,
    splats: window.__vrLab.meshes.reduce((n, m) => n + (m?.packedSplats?.numSplats ?? 0), 0),
  }));
  await page.screenshot({ path: resolve(OUT, `diag-${tag}.png`) });
  return { snap, meta };
}

const single = await grab(`model=${encodeURIComponent(SINGLE)}&vr=1&lod=0&pose=${encodeURIComponent(POSE)}&fov=75`, 'single');
const tiles = await grab(`tiles=${encodeURIComponent(TILES)}&stream=0&vr=1&lod=0&cull=0&pose=${encodeURIComponent(POSE)}&fov=75`, 'tiles');

const mean = (g) => Math.round((g.reduce((a, b) => a + b, 0) / g.length) * 100) / 100;
const std = (g) => {
  const m = g.reduce((a, b) => a + b, 0) / g.length;
  return Math.round(Math.sqrt(g.reduce((a, b) => a + (b - m) ** 2, 0) / g.length) * 100) / 100;
};
function ssimOf(a, b) {
  const { w, h } = a;
  const C1 = (0.01 * 255) ** 2, C2 = (0.03 * 255) ** 2, win = 8;
  let acc = 0, n = 0;
  for (let y = 0; y + win <= h; y += win) {
    for (let x = 0; x + win <= w; x += win) {
      let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
      const cnt = win * win;
      for (let dy = 0; dy < win; dy += 1) {
        for (let dx = 0; dx < win; dx += 1) {
          const i = (y + dy) * w + (x + dx);
          const va = a.gray[i], vb = b.gray[i];
          sa += va; sb += vb; saa += va * va; sbb += vb * vb; sab += va * vb;
        }
      }
      const ma = sa / cnt, mb = sb / cnt;
      const vA = saa / cnt - ma * ma, vB = sbb / cnt - mb * mb, cov = sab / cnt - ma * mb;
      acc += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (vA + vB + C2));
      n += 1;
    }
  }
  return Math.round((acc / n) * 1e4) / 1e4;
}

const A = { w: single.snap.w, h: single.snap.h, gray: single.snap.gray };
const B = { w: tiles.snap.w, h: tiles.snap.h, gray: tiles.snap.gray };

console.log('\n=== 相机与场景 ===');
for (const [tag, r] of [['single', single], ['tiles', tiles]]) {
  const c = r.meta.cam;
  console.log(
    `${tag.padEnd(7)} pos=[${c.position.map((v) => v.toFixed(3))}] target=[${c.target.map((v) => v.toFixed(3))}] fov=${c.fov} · mesh=${r.meta.meshes} splats=${r.meta.splats} · transform=${r.meta.transform?.source}`,
  );
  console.log(`         content mean=${r.meta.content.mean} std=${r.meta.content.std} nonBg=${r.meta.content.nonBg} · framing=${r.meta.framing?.mode} coverage=${r.meta.framing?.coverage}`);
}

console.log('\n=== 缩略图对照（160×90） ===');
console.log(`single: mean=${mean(A.gray)} std=${std(A.gray)}`);
console.log(`tiles : mean=${mean(B.gray)} std=${std(B.gray)}`);
console.log(`SSIM=${ssimOf(A, B)}  尺寸 single=${A.w}×${A.h} tiles=${B.w}×${B.h}`);

// 3×3 分区：定位差异是"整体色差"还是"局部缺块"
console.log('\n=== 3×3 分区（左=single 右=tiles，格式 mean/std）===');
for (let ry = 0; ry < 3; ry += 1) {
  const cells = [];
  for (let rx = 0; rx < 3; rx += 1) {
    const pick = (img) => {
      const vals = [];
      const x0 = Math.floor((img.w * rx) / 3), x1 = Math.floor((img.w * (rx + 1)) / 3);
      const y0 = Math.floor((img.h * ry) / 3), y1 = Math.floor((img.h * (ry + 1)) / 3);
      for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) vals.push(img.gray[y * img.w + x]);
      return { m: mean(vals), s: std(vals) };
    };
    const a = pick(A), b = pick(B);
    cells.push(`${a.m}/${a.s} vs ${b.m}/${b.s}`);
  }
  console.log(`  行${ry}: ${cells.join(' | ')}`);
}

writeFileSync(resolve(OUT, `diag-tiles-vs-single-${Date.now()}.json`), JSON.stringify({ single: single.meta, tiles: tiles.meta, ssim: ssimOf(A, B) }, null, 2));
await browser.close();

