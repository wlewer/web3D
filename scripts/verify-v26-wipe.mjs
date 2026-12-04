#!/usr/bin/env node
/**
 * 显形验收（源画质径向擦拭）：中心先出 / 2.5s 覆盖 / L4 非灰度
 * 用法：node scripts/verify-v26-wipe.mjs [模型名]
 * 退出码：0 = 全过；1 = 有判据不过（逐条打印指标）
 */
import { chromium } from 'playwright';
import sharp from 'sharp';

const ARGS = process.argv.slice(2);
const LOD = ARGS.includes('--lod');
const NAME = ARGS.filter((a) => !a.startsWith('--'))[0] || (LOD ? '江山如此多娇' : '大橘猫');
const URL = 'http://localhost:5173/showcase';

const boxStats = async (buf, meta, r) => {
  const x = Math.floor(meta.width * r[0]), y = Math.floor(meta.height * r[1]);
  const w = Math.max(2, Math.floor(meta.width * r[2])), h = Math.max(2, Math.floor(meta.height * r[3]));
  const raw = await sharp(buf).extract({ left: x, top: y, width: w, height: h }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let sum = 0, lit = 0, sat = 0, n = 0;
  for (let i = 0; i < raw.data.length; i += 3) {
    const R = raw.data[i], G = raw.data[i + 1], B = raw.data[i + 2];
    const l = 0.2126 * R + 0.7152 * G + 0.0722 * B;
    sum += l; if (l > 24) lit++;
    const mx = Math.max(R, G, B), mn = Math.min(R, G, B);
    sat += mx ? (mx - mn) / mx : 0;
    n++;
  }
  return { luma: sum / n, lit: lit / n, sat: sat / n };
};

const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e)));

await p.goto(URL, { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(5000);
let card = null;
for (const c of await p.locator('.showcase-card').all()) {
  if ((await c.innerText().catch(() => '')).includes(NAME)) { card = c; break; }
}
if (!card) { console.log('NO_CARD ' + NAME); await b.close(); process.exit(1); }
await card.click();
let f = null;
for (let i = 0; i < 240 && !f; i++) { await p.waitForTimeout(250); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('NO_IFRAME'); await b.close(); process.exit(1); }

let t0 = 0;
if (LOD) {
  for (let i = 0; i < 900; i++) {
    await p.waitForTimeout(120);
    const gone = await p.evaluate(() => {
      const ps = [...document.querySelectorAll('.sg-modal-poster')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
      return ps.length === 0 || ps.every((e) => String(e.className).includes('fading') || getComputedStyle(e).opacity === '0');
    }).catch(() => false);
    if (gone) { t0 = Date.now(); break; }
  }
} else {
  for (let i = 0; i < 400; i++) {
    await p.waitForTimeout(70);
    const ph = await f.evaluate(() => window.__wbPhase || null).catch(() => null);
    if (ph && ph.phase && ph.phase !== 'off') { t0 = Date.now(); break; }
  }
}
if (!t0) { console.log('NO_PHASE'); await b.close(); process.exit(1); }
const clip = await p.locator('iframe').last().boundingBox();

const grab = async (ms, file) => {
  while (Date.now() - t0 < ms) await p.waitForTimeout(40);
  const buf = await p.screenshot({ clip, path: file });
  return buf;
};
const bufA = await grab(450, LOD ? 'scripts/_verify-wipe-lod-0.45s.png' : 'scripts/_verify-wipe-0.45s.png');
const bufB = await grab(2500, LOD ? 'scripts/_verify-wipe-lod-2.5s.png' : 'scripts/_verify-wipe-2.5s.png');
// 等 L4（LOD 无相位 ⇒ 直接等 4.5s 收尾）
if (LOD) { await p.waitForTimeout(4500); }
else {
  for (let i = 0; i < 400; i++) {
    const ph = await f.evaluate(() => window.__wbPhase || null).catch(() => null);
    if (ph && ph.phase === 'L4') break;
    await p.waitForTimeout(200);
  }
  await p.waitForTimeout(900);
}
const bufC = await p.screenshot({ clip, path: LOD ? 'scripts/_verify-wipe-lod-end.png' : 'scripts/_verify-wipe-L4.png' });

const metaA = await sharp(bufA).metadata();
const metaB = await sharp(bufB).metadata();
const metaC = await sharp(bufC).metadata();
const centre = await boxStats(bufA, metaA, [0.36, 0.30, 0.28, 0.34]);
const edge = await boxStats(bufA, metaA, [0.02, 0.02, 0.14, 0.14]);
const cover = await boxStats(bufB, metaB, [0, 0, 1, 1]);
const l4 = await boxStats(bufC, metaC, [0.2, 0.2, 0.6, 0.6]);

const checks = LOD ? [
  ['LOD 中心先出（0.45s 中心 lit ≥ 70% 且边缘 ≤ 10%）', centre.lit >= 0.70 && edge.lit <= 0.10,
    `centre=${(centre.lit * 100).toFixed(0)}% edge=${(edge.lit * 100).toFixed(0)}%`],
  ['LOD 2.5s 覆盖 ≥ 85%', cover.lit >= 0.85, `cover=${(cover.lit * 100).toFixed(1)}% luma=${cover.luma.toFixed(1)}`],
  ['LOD 终态可见（luma ≥ 50）', l4.luma >= 50, `l4 luma=${l4.luma.toFixed(1)} sat=${l4.sat.toFixed(3)}`],
  ['零 pageerror', errs.length === 0, errs.slice(0, 2).join(' | ') || 'ok'],
] : [
  ['中心先出（0.45s 中心亮 ≥ 边缘×2.5 且中心 lit ≥ 15%）', centre.luma >= edge.luma * 2.5 && centre.lit >= 0.15,
    `centre=${centre.luma.toFixed(1)}/${(centre.lit * 100).toFixed(0)}% edge=${edge.luma.toFixed(1)}/${(edge.lit * 100).toFixed(0)}%`],
  ['2.5s 覆盖 ≥ 80%', cover.lit >= 0.80, `cover=${(cover.lit * 100).toFixed(1)}% luma=${cover.luma.toFixed(1)}`],
  ['L4 非灰度（sat ≥ 0.12）且明亮', l4.sat >= 0.12 && l4.luma >= 50, `l4 sat=${l4.sat.toFixed(3)} luma=${l4.luma.toFixed(1)}`],
  ['零 pageerror', errs.length === 0, errs.slice(0, 2).join(' | ') || 'ok'],
];
let fail = 0;
for (const [name, ok, detail] of checks) {
  console.log(`${ok ? '✅' : '❌'} ${name}  ${detail}`);
  if (!ok) fail++;
}
await b.close();
process.exit(fail ? 1 : 0);
