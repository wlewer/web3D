#!/usr/bin/env node
/**
 * 显形验收（画幅鲁棒性）：竖屏 480×900 与超宽 2560×1080
 * 判据：0.45s 中心先出（中心 lit≥60% 且边缘=0）；4.5s 四条边缘带无暗边（luma≥25）；零 pageerror
 * 用法：node scripts/verify-v26-wipe-aspect.mjs
 */
import { chromium } from 'playwright';
import sharp from 'sharp';

const NAME = '大橘猫';
const VIEWPORTS = [[480, 900], [2560, 1080]];
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
let fail = 0;

const stats = async (buf, r) => {
  const meta = await sharp(buf).metadata();
  const x = Math.floor(meta.width * r[0]), y = Math.floor(meta.height * r[1]);
  const w = Math.max(2, Math.floor(meta.width * r[2])), h = Math.max(2, Math.floor(meta.height * r[3]));
  const raw = await sharp(buf).extract({ left: x, top: y, width: w, height: h }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let s = 0, lit = 0, n = 0;
  for (let i = 0; i < raw.data.length; i += 3) {
    const l = 0.2126 * raw.data[i] + 0.7152 * raw.data[i + 1] + 0.0722 * raw.data[i + 2];
    s += l; if (l > 24) lit++; n++;
  }
  return { luma: s / n, lit: lit / n };
};

for (const [W, H] of VIEWPORTS) {
  const p = await (await b.newContext({ viewport: { width: W, height: H } })).newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(String(e)));
  await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(5000);
  let card = null;
  for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText().catch(() => '')).includes(NAME)) { card = c; break; }
  for (let i = 0; i < 40 && !card; i++) {
    await p.mouse.wheel(0, 3000); await p.waitForTimeout(700);
    for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText().catch(() => '')).includes(NAME)) { card = c; break; }
  }
  if (!card) { console.log('❌ NO_CARD ' + W + 'x' + H); fail++; await p.close(); continue; }
  await card.click();
  let f = null;
  for (let i = 0; i < 300 && !f; i++) { await p.waitForTimeout(250); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
  let t0 = 0;
  for (let i = 0; i < 500; i++) {
    await p.waitForTimeout(70);
    const ph = await f.evaluate(() => window.__wbPhase || null).catch(() => null);
    if (ph && ph.phase && ph.phase !== 'off') { t0 = Date.now(); break; }
  }
  if (!t0) { console.log('❌ ' + W + 'x' + H + ' 无相位起跑'); fail++; await p.close(); continue; }
  const clip = await p.locator('iframe').last().boundingBox();
  const grab = async (ms, file) => { while (Date.now() - t0 < ms) await p.waitForTimeout(40); return p.screenshot({ clip, path: file }); };
  const a = await grab(450, `scripts/_verify-aspect-${W}x${H}-0.45s.png`);
  const c = await grab(4500, `scripts/_verify-aspect-${W}x${H}-4.5s.png`);
  const centre = await stats(a, [0.30, 0.30, 0.40, 0.40]);
  const edge = await stats(a, [0.0, 0.0, 0.12, 0.10]);
  const strips = {
    left: await stats(c, [0, 0.2, 0.03, 0.6]),
    right: await stats(c, [0.97, 0.2, 0.03, 0.6]),
    top: await stats(c, [0.2, 0, 0.6, 0.03]),
    bottom: await stats(c, [0.2, 0.97, 0.6, 0.03]),
  };
  const minEdge = Math.min(strips.left.luma, strips.right.luma, strips.top.luma, strips.bottom.luma);
  const c1 = centre.lit >= 0.60 && edge.lit <= 0.02;
  const c2 = minEdge >= 25;
  const c3 = errs.length === 0;
  console.log(`${c1 ? '✅' : '❌'} ${W}x${H} 中心先出 centre=${(centre.lit * 100).toFixed(0)}% edge=${(edge.lit * 100).toFixed(0)}%`);
  console.log(`${c2 ? '✅' : '❌'} ${W}x${H} 4.5s 无暗边 minEdge=${minEdge.toFixed(1)}（L/R/T/B=${[strips.left.luma, strips.right.luma, strips.top.luma, strips.bottom.luma].map((v) => v.toFixed(0)).join('/')}）`);
  console.log(`${c3 ? '✅' : '❌'} ${W}x${H} 零 pageerror ${errs.slice(0, 1).join('')}`);
  if (!c1 || !c2 || !c3) fail++;
  await p.close();
}
await b.close();
process.exit(fail ? 1 : 0);
