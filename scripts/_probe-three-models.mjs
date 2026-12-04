#!/usr/bin/env node
/**
 * 三类模型完整链路：海报 → 揭幕 → L1/L2/L3/L4，量化中心/边缘亮度
 *   node scripts/_probe-three-models.mjs --match=京剧旦角
 *   node scripts/_probe-three-models.mjs --match=数学之美
 *   node scripts/_probe-three-models.mjs --match=园博园文莱花园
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
await p.goto('http://localhost:5173/showcase?_wbv=20261119p', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4000);
await p.mouse.move(700, 500);
let card = null, title = '';
for (let i = 0; i < 14 && !card; i++) {
  for (const c of await p.locator('.showcase-card').all()) {
    const t = (await c.innerText()).replace(/\s+/g, ' ').trim();
    if (t.includes(MATCH)) { card = c; title = t; break; }
  }
  if (!card) { await p.mouse.wheel(0, 4000); await p.waitForTimeout(1200); }
}
if (!card) { console.log('❌ 未找到', MATCH); await b.close(); process.exit(1); }
console.log('打开:', title);
const t0 = Date.now();
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
const f = p.frames().find((fr) => fr !== p.mainFrame());
await p.waitForTimeout(1500);
const box = await p.locator('iframe').last().boundingBox();
const clip = { x: box.x + 10, y: box.y + 10, width: box.width - 20, height: box.height - 20 };

const LAP = [[0, 1, 0], [1, -4, 1], [0, 1, 0]];
const lum = async (buf) => {
  const raw = await sharp(buf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { data, info } = raw;
  let sum = 0, n = 0, sat = 0;
  for (let k = 0; k < data.length; k += 3) {
    const r = data[k], g = data[k + 1], bl = data[k + 2];
    sum += 0.2126 * r + 0.7152 * g + 0.0722 * bl; n++;
    const mx = Math.max(r, g, bl), mn = Math.min(r, g, bl);
    sat += mx === 0 ? 0 : (mx - mn) / mx;
  }
  return { mean: +(sum / n).toFixed(1), sat: +(sat / n).toFixed(3), w: info.width, h: info.height };
};
const rows = [];
let posterSeenAt = null, posterGoneAt = null, revealPhase = null;
for (let i = 0; i < 140; i++) {
  await p.waitForTimeout(300);
  const poster = await p.evaluate(() => {
    const el = document.querySelector('.sg-modal-poster');
    if (!el) return false;
    const cs = getComputedStyle(el);
    return el.style.display !== 'none' && cs.opacity !== '0' && cs.visibility !== 'hidden';
  });
  if (poster && !posterSeenAt) posterSeenAt = Date.now();
  if (!poster && posterSeenAt && !posterGoneAt) posterGoneAt = Date.now();
  let st = null;
  try {
    st = await f.evaluate(() => {
      const s = window.__wbSkeleton?.state?.();
      if (s && s.installed && s.phase && s.phase !== 'off' && s.phase !== 'idle') {
        return { route: 'quad', phase: s.phase, cm: +Number(s.colorMix).toFixed(2), sk: +Number(s.skelScale).toFixed(2), cnt: s.count };
      }
      const o = window.__wbOctreeFx?.state?.();
      if (o && o.count > 0) return { route: 'lod', phase: o.phase, cnt: o.count, prog: +Number(o.progress).toFixed(2) };
      return null;
    });
  } catch { continue; }
  if (!st) continue;
  if (!revealPhase) revealPhase = st.phase;
  if (st.phase === 'L4' && rows.length && rows[rows.length - 1].phase === 'L4' && !poster) break;
  const shot = await p.screenshot({ clip });
  const all = await lum(shot);
  // 中心 1/4 与四角（判断「前面一片黑」）
  const cw = Math.floor(all.w / 4), ch = Math.floor(all.h / 4);
  const c = await lum(await sharp(shot).extract({ left: Math.floor(all.w / 2 - cw / 2), top: Math.floor(all.h / 2 - ch / 2), width: cw, height: ch }).toBuffer());
  const edges = await sharp(shot).greyscale().convolve({ width: 3, height: 3, kernel: LAP.flat(), scale: 1, offset: 0 }).stats();
  rows.push({ t: +((Date.now() - t0) / 1000).toFixed(1), route: st.route, phase: st.phase, cm: st.cm, sk: st.sk, poster, mean: all.mean, sat: all.sat, junk: c.mean, grain: +edges.channels[0].stdev.toFixed(1) });
  const r = rows[rows.length - 1];
  console.log(`${r.t}s ${r.route} ${r.phase} cm=${r.cm} sk=${r.sk} poster=${r.poster ? 'y' : 'n'} | mean=${r.mean} center=${r.junk} sat=${r.sat} grain=${r.grain}`);
}
console.log('\n== 汇总 ==');
console.log('海报出现→消失:', posterSeenAt && posterGoneAt ? ((posterGoneAt - posterSeenAt) / 1000).toFixed(1) + 's' : 'n/a', '| 揭幕时相位:', revealPhase);
for (const s of ['L1', 'L2', 'L3', 'L4']) {
  const g = rows.filter((x) => x.phase === s);
  if (!g.length) { console.log(s, '(未出现)'); continue; }
  const mid = g[Math.floor(g.length / 2)];
  console.log(`${s}: 样本${g.length} 时长≈${(g.length * 0.3).toFixed(1)}s 中位 mean=${mid.mean} center=${mid.junk} sat=${mid.sat} grain=${mid.grain}`);
}
await p.screenshot({ path: `scripts/_three-${MATCH.replace(/[^\w\u4e00-\u9fa5]/g, '')}.png` });
await b.close();
