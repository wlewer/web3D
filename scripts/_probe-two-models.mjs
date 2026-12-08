#!/usr/bin/env node
/**
 * 两条通道四段观感对比（默认节奏）：
 *   node scripts/_probe-two-models.mjs --match=京剧旦角
 *   node scripts/_probe-two-models.mjs --match=丽水世界摄影
 * 输出每段的 phase / colorMix / 亮度 / 饱和度 / 边缘密度，并给 L1 可见性结论。
 */
import { chromium } from 'playwright';
import sharp from 'sharp';

const arg = (n, d) => {
  const a = process.argv.find((x) => x.startsWith(`--${n}=`));
  return a ? a.slice(n.length + 3) : d;
};
const MATCH = arg('match', '京剧旦角');
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
const logs = [];
p.on('console', (m) => { const s = m.text(); if (/三路|octree|骨架|四层/.test(s)) logs.push(s.slice(0, 120)); });
await p.goto('http://localhost:5173/showcase?_wbv=20261119l', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4000);
await p.mouse.move(700, 500);
let targetCard = null, targetTitle = '';
for (let round = 0; round < 14 && !targetCard; round++) {
  const cards = await p.locator('.showcase-card').all();
  for (const c of cards) {
    const t = (await c.innerText()).replace(/\s+/g, ' ').trim();
    if (t.includes(MATCH)) { targetCard = c; targetTitle = t; break; }
  }
  if (targetCard) break;
  await p.mouse.wheel(0, 4000);
  await p.waitForTimeout(1200);
}
if (!targetCard) { console.log('❌ 滚动 14 次仍未找到', MATCH); await b.close(); process.exit(1); }
console.log('打开:', targetTitle);
await targetCard.click();
try { await p.waitForSelector('iframe', { timeout: 90000 }); } catch (e) { await p.screenshot({ path: 'scripts/_two-fail.png' }); console.log('❌ iframe 未出现（已截图 scripts/_two-fail.png）'); await b.close(); process.exit(2); }
await p.waitForTimeout(3000);

const f = p.frames().find((fr) => fr !== p.mainFrame());
const box = await p.locator('iframe').last().boundingBox();
const clip = { x: box.x + 20, y: box.y + 20, width: box.width - 40, height: box.height - 40 };
const LAP = [[0, 1, 0], [1, -4, 1], [0, 1, 0]];
const rows = [];
for (let i = 0; i < 160; i++) {
  await p.waitForTimeout(300);
  let st = null;
  try {
    st = await f.evaluate(() => {
      const s = window.__wbSkeleton?.state?.();
      if (s && s.installed && s.phase && s.phase !== 'off') {
        return { route: 'quad', phase: s.phase, cm: +Number(s.colorMix).toFixed(2), sk: +Number(s.skelScale).toFixed(2), cnt: s.count };
      }
      const o = window.__wbOctreeFx?.state?.();
      if (o && o.count > 0) {
        return { route: 'lod', phase: o.phase, cm: null, sk: null, cnt: o.count, prog: +Number(o.progress).toFixed(2) };
      }
      return null;
    });
  } catch { continue; }
  if (!st) continue;
  if (st.phase === 'L4' && rows.length && rows[rows.length - 1].phase === 'L4') break;
  const shot = await p.screenshot({ clip });
  const raw = await sharp(shot).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const d = raw.data;
  let sum = 0, n = 0, sat = 0;
  for (let k = 0; k < d.length; k += 3) {
    const r = d[k], g = d[k + 1], bl = d[k + 2];
    sum += 0.2126 * r + 0.7152 * g + 0.0722 * bl; n++;
    const mx = Math.max(r, g, bl), mn = Math.min(r, g, bl);
    sat += mx === 0 ? 0 : (mx - mn) / mx;
  }
  const edges = await sharp(shot).greyscale().convolve({ width: 3, height: 3, kernel: LAP.flat(), scale: 1, offset: 0 }).stats();
  const row = { phase: st.phase, cm: st.cm, sk: st.sk, mean: +(sum / n).toFixed(1), sat: +(sat / n).toFixed(3), grain: +edges.channels[0].stdev.toFixed(1) };
  rows.push(row);
  console.log(`${(i * 0.3).toFixed(1)}s ${st.route} ${row.phase} cm=${row.cm} sk=${row.sk} | mean=${row.mean} sat=${row.sat} grain=${row.grain}`);
}

console.log('\n== 分段中位 ==');
for (const s of ['L1', 'L2', 'L3', 'L4']) {
  const g = rows.filter((x) => x.phase === s);
  if (!g.length) { console.log(s, '(未出现)'); continue; }
  const gs = [...g].sort((a, b) => a.mean - b.mean);
  const m = gs[Math.floor(gs.length / 2)];
  console.log(`${s}: 样本${g.length} 中位 mean=${m.mean} sat=${m.sat} grain=${m.grain}`);
}
const durations = {};
for (const s of ['L1', 'L2', 'L3', 'L4']) durations[s] = rows.filter((x) => x.phase === s).length * 0.3;
console.log('各段采样时长(s):', JSON.stringify(durations));
await p.screenshot({ path: `scripts/_two-${MATCH.replace(/[^\w\u4e00-\u9fa5]/g, '')}.png` });
console.log('日志尾:', logs.slice(-3));
await b.close();
