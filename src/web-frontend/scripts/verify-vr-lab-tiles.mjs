#!/usr/bin/node
/**
 * VRLab 真瓦片门禁（Stage 2 收口）
 * ---------------------------------------------------------------------------
 * 验收（任一失败即非零退出）：
 *   ① 瓦片全部载入：count = manifest 块数、总点数与清单一致（生成器保证点数守恒）
 *   ② 画面非空（灰度 std / 非背景占比）
 *   ③ 剔除真的生效：窄视角机位下 keptTiles < count（否则"剔除"是空转）
 *   ④ **接缝零缺像素**：同机位 `cull=1` vs `cull=0` 的 SSIM ≥ 0.99
 *      （被剔的都是视锥外整块，理论上不该改变一个像素）
 *   ⑤ 记录"瓦片化代价"：瓦片(cull=0) vs 原始单文件模型 的 SSIM（SPZ→SOG→SPZ 量化损失，仅记录）
 *
 * 用法：
 *   node scripts/verify-vr-lab-tiles.mjs
 *   node scripts/verify-vr-lab-tiles.mjs --manifest=/vrlab-tiles/butterfly8/tiles-manifest.json
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = resolve('test-artifacts');
const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=').slice(1).join('=') || d;
const MANIFEST_URL = arg('manifest', '/vrlab-tiles/butterfly8/tiles-manifest.json');
const MANIFEST_FILE = resolve('public' + MANIFEST_URL);
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fails = [];
const need = (c, m) => { if (!c) fails.push(m); };

const mf = JSON.parse(readFileSync(MANIFEST_FILE, 'utf8'));
const TILE_COUNT = (mf.tiles || []).length;
const TOTAL = Number(mf.total) || 0;

// 用"第一块 bbox"算一个窄视角机位：只盯住这一块，其它块应被视锥剔除
const b0 = mf.tiles[0].bbox;
const tgt = [0, 1, 2].map((i) => (b0.min[i] + b0.max[i]) / 2);
const diag = Math.hypot(...[0, 1, 2].map((i) => mf.bounds.max[i] - mf.bounds.min[i]));
const camPos = [tgt[0] + diag * 0.42, tgt[1] + diag * 0.18, tgt[2] + diag * 0.55];
const POSE = [...camPos.map((v) => Math.round(v * 1e4) / 1e4), ...tgt.map((v) => Math.round(v * 1e4) / 1e4)].join(',');
const FOV = 22;

function ssimGray(a, b) {
  const { w, h } = a;
  const L = 255, C1 = (0.01 * L) ** 2, C2 = (0.03 * L) ** 2, win = 8;
  let acc = 0, n = 0;
  for (let y = 0; y + win <= h; y += win) {
    for (let x = 0; x + win <= w; x += win) {
      let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
      const cnt = win * win;
      for (let dy = 0; dy < win; dy += 1) {
        for (let dx = 0; dx < win; dx += 1) {
          const i = (y + dy) * w + (x + dx);
          sa += a.gray[i]; sb += b.gray[i];
          saa += a.gray[i] ** 2; sbb += b.gray[i] ** 2; sab += a.gray[i] * b.gray[i];
        }
      }
      const ma = sa / cnt, mb = sb / cnt;
      const va = saa / cnt - ma * ma, vb = sbb / cnt - mb * mb;
      const cov = sab / cnt - ma * mb;
      acc += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2));
      n += 1;
    }
  }
  return n ? Math.round((acc / n) * 1e4) / 1e4 : null;
}

const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));

async function visit(query) {
  await page.goto(`${BASE}/vr-lab?${query}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForFunction(() => window.__vrLab?.ready === true && !window.__vrLab?.stale, undefined, { timeout: 180_000 });
  await sleep(1500);
  await page.evaluate(() => window.__vrLab?.setOrbit?.(false));
  await sleep(400);
  return await page.evaluate(() => ({
    snap: window.__vrLab?.snapshot?.(64, 36) ?? null,
    tiles: window.__vrLab?.tiles?.() ?? null,
    splats: (window.__vrLab?.meshes ?? []).reduce((n, m) => n + (m?.packedSplats?.numSplats ?? 0), 0),
    content: window.__vrLab?.contentStats?.() ?? null,
    verdict: window.__vrLab?.framingVerdict?.() ?? null,
    status: document.body.innerText.match(/就绪[^\n]*/)?.[0] ?? null,
  }));
}

const common = `tiles=${encodeURIComponent(MANIFEST_URL)}&pose=${encodeURIComponent(POSE)}&fov=${FOV}&vr=1&lod=0&stream=0`;

console.log(`\nmanifest=${MANIFEST_URL} 块数=${TILE_COUNT} 总点数=${TOTAL}`);
console.log(`窄视角机位 pose=${POSE} fov=${FOV}`);

const off = await visit(`${common}&cull=0`);
await page.screenshot({ path: resolve(OUT, 'tiles-cull-off.png') });
console.log(`cull=0：${off.status}｜splats=${off.splats}｜tiles=${JSON.stringify(off.tiles)}｜content=${JSON.stringify(off.content)}`);

const on = await visit(`${common}&cull=1`);
await page.screenshot({ path: resolve(OUT, 'tiles-cull-on.png') });
console.log(`cull=1：${on.status}｜splats=${on.splats}｜tiles=${JSON.stringify(on.tiles)}｜content=${JSON.stringify(on.content)}`);

const single = await visit(`model=${encodeURIComponent(mf.source.replace(/^.*models[\\/]/, '/models/'))}&pose=${encodeURIComponent(POSE)}&fov=${FOV}&vr=1&lod=0&stream=0&cull=0`);
await page.screenshot({ path: resolve(OUT, 'tiles-single.png') });
console.log(`单文件对照：${single.status}｜splats=${single.splats}`);

await browser.close();

need(off.tiles?.count === TILE_COUNT, `瓦片数不符：${off.tiles?.count} ≠ ${TILE_COUNT}`);
need(off.splats === TOTAL, `总点数不符：${off.splats} ≠ ${TOTAL}（生成器/加载器有丢失）`);
need(!!off.content && off.content.std >= 6, `cull=0 画面几乎无内容（std=${off.content?.std}）`);
need(!!off.content && off.content.nonBg >= 0.02, `cull=0 非背景像素过少（${off.content?.nonBg}）`);
need((on.tiles?.kept ?? 99) < TILE_COUNT, `剔除未生效：kept=${on.tiles?.kept}/${TILE_COUNT}（窄视角下应有瓦片被剔）`);
const seam = off.snap && on.snap ? ssimGray(off.snap, on.snap) : null;
need(seam != null && seam >= 0.99, `接缝不达标：cull on/off SSIM=${seam}（应 ≥0.99，说明被剔的块影响了画面）`);
need(!!on.content && on.content.std >= 6, `cull=1 画面几乎无内容（std=${on.content?.std}）`);
const tileCost = off.snap && single.snap ? ssimGray(off.snap, single.snap) : null;
need(errors.length === 0, `console/page 错误 ${errors.length} 条：${errors.slice(0, 3).join(' | ')}`);

console.log(`\n接缝 SSIM（cull on vs off）= ${seam}（门禁 ≥0.99）`);
console.log(`瓦片化代价 SSIM（瓦片 vs 单文件）= ${tileCost}（仅记录：SPZ→SOG→SPZ 量化损失）`);

const report = { manifest: MANIFEST_URL, tileCount: TILE_COUNT, total: TOTAL, pose: POSE, fov: FOV, off, on, single, seam, tileCost, errors, fails };
writeFileSync(resolve(OUT, `vrlab-tiles-${Date.now()}.json`), JSON.stringify(report, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log('\n✓ 真瓦片门禁通过：块数/点数守恒 + 画面有内容 + 剔除生效 + 接缝零缺像素(SSIM≥0.99) + 无 console 错误');



