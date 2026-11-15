/**
 * 一次性探针（2026-10-02）：定位「?wbfx=radial 中心 keep 反而低于 random」的两类嫌疑
 *   A. setProgress(0.15) 实际对应的 revealK/count 是多少？（水位映射是否就是 15%）
 *   B. radial 的 center/radius 是不是被**离群点**带偏了？
 *      引擎 getDenseBBox 用逐轴 2%/98% 分位（本项目铁律），m23 用的是全量 min/max。
 *      若 deLogit 后存在大值离群点 ⇒ min/max 中心被拽偏、radius 被放大 ⇒「中心先显」的
 *      3D 中心 ≠ 画面中心。
 *   C. rank 数组的空间语义直证：在浏览器里直接数「前 15% 显形序都落在哪」。
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let pw;
try {
  pw = require(process.env.PLAYWRIGHT_CORE
    || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
} catch {
  console.error('✗ 未找到 playwright-core'); process.exit(2);
}
const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173';
const CONTENT = process.env.CONTENT || '/static-models/butterfly.spz';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await pw.chromium.launch({
  channel: 'chrome',
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  {
    const warm = await browser.newPage({ viewport: { width: 640, height: 480 } });
    await warm.goto(`${BASE}/app/supersplat-viewer26/index.html?wb=1&content=${encodeURIComponent(CONTENT)}`,
      { waitUntil: 'domcontentloaded' }).catch(() => {});
    await sleep(9000); await warm.close();
  }
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  const url = `${BASE}/app/supersplat-viewer26/index.html?wb=1&content=${encodeURIComponent(CONTENT)}&wfbo=1&wbfx=radial`;
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 90; i += 1) {
    const s = await page.evaluate(() => { const m = window.__wbOrderTex; return m && m.state ? m.state() : null; }).catch(() => null);
    if (s && (s.ready || s.reason === 'disabled')) break;
    await sleep(1000);
  }
  for (let i = 0; i < 90; i += 1) {
    const s = await page.evaluate(() => { const m = window.__wbReveal; return m && m.state ? m.state() : null; }).catch(() => null);
    if (s && s.done) break;
    await sleep(1000);
  }

  // A. 水位映射
  const water = await page.evaluate(() => {
    const m = window.__wbReveal;
    const before = m.state();
    m.setProgress(0.15);
    const after = m.state();
    return { beforeCount: before.count, beforeK: before.revealK,
      afterCount: after.count, afterK: after.revealK,
      ratio: after.count ? after.revealK / after.count : null };
  });
  console.log('A. 水位映射：', JSON.stringify(water));

  // B. 位置分布（min/max vs 2%/98% 分位）
  const pos = await page.evaluate(() => {
    const gaf = window.getApplication && window.getApplication();
    const comps = gaf.root.findComponents('gsplat') || [];
    const c = comps[0].gsplat || comps[0];
    const raw = (c.resource || c.gsplatData).centers;
    const n = raw.length / 3;
    const dl = (v) => { const a = Math.abs(v); return a <= 30 ? Math.sign(v) * (Math.exp(a) - 1) : 0; };
    const src = new Float64Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) src[i] = dl(raw[i]);
    const stat = (k) => {
      const arr = Array.from({ length: n }, (_, j) => src[j * 3 + k]).sort((a, b) => a - b);
      const p = (t) => arr[Math.min(n - 1, Math.floor(t * n))];
      return { min: arr[0], max: arr[n - 1], p2: p(0.02), p98: p(0.98) };
    };
    const s0 = stat(0), s1 = stat(1), s2 = stat(2);
    const cenMM = [(s0.min + s0.max) / 2, (s1.min + s1.max) / 2, (s2.min + s2.max) / 2];
    const cenP = [(s0.p2 + s0.p98) / 2, (s1.p2 + s1.p98) / 2, (s2.p2 + s2.p98) / 2];
    const rmax = (c0) => { let m = 0; for (let j = 0; j < n; j += 1) { const dx = src[j * 3] - c0[0], dy = src[j * 3 + 1] - c0[1], dz = src[j * 3 + 2] - c0[2]; const d = dx * dx + dy * dy + dz * dz; if (d > m) m = d; } return Math.sqrt(m); };
    const rMM = rmax(cenMM), rP = rmax(cenP);
    let out = 0;
    for (let j = 0; j < n; j += 1) { const dx = src[j * 3] - cenP[0], dy = src[j * 3 + 1] - cenP[1], dz = src[j * 3 + 2] - cenP[2]; if (Math.sqrt(dx * dx + dy * dy + dz * dz) > rP) out += 1; }
    return { n, rawLen: raw.length, s0, s1, s2, cenMM, rMM, cenP, rP, outOfP: out, ratio: +(out / n).toFixed(4) };
  });
  console.log('B. 位置分布：');
  console.log('   n =', pos.n, ' rawLen =', pos.rawLen);
  for (const k of ['s0', 's1', 's2']) {
    const s = pos[k];
    console.log(`   axis ${k}: min=${s.min.toFixed(3)} max=${s.max.toFixed(3)} p2=${s.p2.toFixed(3)} p98=${s.p98.toFixed(3)}`);
  }
  console.log('   center(min/max) =', pos.cenMM.map((v) => v.toFixed(3)), ' rmax(mm) =', pos.rMM.toFixed(3), ' ← m23 当前用的');
  console.log('   center(p2/p98)  =', pos.cenP.map((v) => v.toFixed(3)), ' rmax(p)  =', pos.rP.toFixed(3));
  console.log('   落在 p 半径外的点占比 =', (pos.ratio * 100).toFixed(2) + '%');

  // C. rank 空间语义直证
  const rank = await page.evaluate(() => {
    const gen = window.__wbOrderTexGen;
    const st = window.__wbReveal.state();
    const count = st.count;
    const r = gen(count);
    if (!r) return { err: 'gen 返回 null' };
    const K = Math.max(1, Math.floor(count * 0.15));
    // 重建位置（同一份 deLogit 口径）
    const gaf = window.getApplication && window.getApplication();
    const comps = gaf.root.findComponents('gsplat') || [];
    const c = comps[0].gsplat || comps[0];
    const raw = (c.resource || c.gsplatData).centers;
    const dl = (v) => { const a = Math.abs(v); return a <= 30 ? Math.sign(v) * (Math.exp(a) - 1) : 0; };
    const n = raw.length / 3;
    const src = new Float64Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) src[i] = dl(raw[i]);
    const cen = window.__wbStrategiesState().center || [0, 0, 0];
    const rad = window.__wbStrategiesState().radius || 1;
    let sumAll = 0, sumRevealed = 0, cntRevealed = 0, farAll = 0, farRev = 0;
    const thr = rad * 0.5;
    for (let j = 0; j < Math.min(n, count); j += 1) {
      const d = Math.hypot(src[j * 3] - cen[0], src[j * 3 + 1] - cen[1], src[j * 3 + 2] - cen[2]) / rad;
      sumAll += d;
      if (d > thr) farAll += 1;
      if (r[j] < K) { sumRevealed += d; cntRevealed += 1; if (d > thr) farRev += 1; }
    }
    return {
      rankLen: r.length, K, cntRevealed,
      meanAll: +(sumAll / Math.min(n, count)).toFixed(4),
      meanRevealed: +(sumRevealed / Math.max(1, cntRevealed)).toFixed(4),
      farRateAll: +(farAll / Math.min(n, count)).toFixed(4),
      farRateRevealed: +(farRev / Math.max(1, cntRevealed)).toFixed(4),
      thrDist: thr.toFixed(3)
    };
  });
  console.log('C. rank 空间语义（前 15% 显形序的 3D 归一化距离）：', JSON.stringify(rank));
} catch (e) {
  console.error('FATAL', e && e.stack);
} finally {
  await browser.close().catch(() => {});
}
process.exit(0);
