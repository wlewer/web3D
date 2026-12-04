#!/usr/bin/env node
/**
 * 抽帧验证「形→量→色→实」四段阶梯：
 *   加载过程中按相位截帧，量化 亮度 / 饱和度 / 边缘密度，并对照 phase/colorMix。
 */
import { chromium } from 'playwright';
import sharp from 'sharp';

const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
await p.goto('http://localhost:5173/showcase?_wbv=20261119k', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3500);
const cards = await p.locator('.showcase-card').all();
const titles = [];
for (const c of cards) titles.push((await c.innerText()).replace(/\s+/g, ' '));
const idx = titles.findIndex((t) => /数学之美/.test(t));
if (idx < 0) { console.log('❌ 未找到 SOG 模型'); await b.close(); process.exit(1); }
await cards[idx].click();
await p.waitForTimeout(3500);

const f = p.frames().find((fr) => fr !== p.mainFrame());
const box = await p.locator('iframe').last().boundingBox();
const clip = { x: box.x + 20, y: box.y + 20, width: box.width - 40, height: box.height - 40 };

const LAP = [[0, 1, 0], [1, -4, 1], [0, 1, 0]];
const rows = [];
for (let i = 0; i < 140; i++) {
  await p.waitForTimeout(300);
  let st = null;
  try {
    st = await f.evaluate(() => {
      const s = window.__wbSkeleton?.state?.();
      return s ? { phase: s.phase, cm: +Number(s.colorMix).toFixed(2), sk: +Number(s.skelScale).toFixed(2) } : null;
    });
  } catch { continue; }
  if (!st) continue;
  if (st.phase === 'L4' && rows.length && rows[rows.length - 1].phase === 'L4') break;
  const shot = await p.screenshot({ clip });
  const raw = await sharp(shot).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { data } = raw;
  let sum = 0, n = 0, satSum = 0;
  for (let k = 0; k < data.length; k += 3) {
    const r = data[k], g = data[k + 1], bl = data[k + 2];
    sum += 0.2126 * r + 0.7152 * g + 0.0722 * bl; n++;
    const mx = Math.max(r, g, bl), mn = Math.min(r, g, bl);
    satSum += mx === 0 ? 0 : (mx - mn) / mx;
  }
  const edges = await sharp(shot).greyscale()
    .convolve({ width: 3, height: 3, kernel: LAP.flat(), scale: 1, offset: 0 }).stats();
  rows.push({
    t: +((i + 1) * 0.3).toFixed(1),
    phase: st.phase, cm: st.cm, sk: st.sk,
    mean: +(sum / n).toFixed(1), sat: +(satSum / n).toFixed(3),
    grain: +edges.channels[0].stdev.toFixed(1),
  });
  const r = rows[rows.length - 1];
  console.log(`${r.t}s ${r.phase} cm=${r.cm} sk=${r.sk} | mean=${r.mean} sat=${r.sat} grain=${r.grain}`);
}

console.log('\n== 四段抽帧（每段取中位样本）==');
const seg = ['L1', 'L2', 'L3', 'L4'];
for (const s of seg) {
  const g = rows.filter((x) => x.phase === s);
  if (!g.length) { console.log(s, '(未出现)'); continue; }
  const mid = g[Math.floor(g.length / 2)];
  console.log(`${s}: 样本${g.length} 中位 mean=${mid.mean} sat=${mid.sat} grain=${mid.grain}`);
}
await b.close();
