/**
 * CPU 采样归因：viewer 加载期间每个函数的自耗时（self time）
 * ★ 为什么必须这么做：headless SwiftShader 软渲染只有 ~10FPS，
 *   任何「轮询状态/等相位」的打点都会把「渲染帧时间」误记成「加载等待」。
 *   CPU profile 直接按函数归因，不受帧率影响。
 *
 * 用法：INDEX=0 node _probe-load-cpu.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://localhost:5173';
const IDX = parseInt(process.env.INDEX || '0', 10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  headless: true,
  args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox']
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

await page.goto(`${BASE}/showcase`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.showcase-card', { timeout: 60000 });
await sleep(1200);

// 记录 iframe 内真实首帧 + rAF 帧间隔（量化软渲染有多慢）
await page.evaluate(() => {
  window.__F = { ff: 0, gaps: [], last: 0 };
  window.addEventListener('message', (e) => { if (e.data === 'viewer:first-frame' && !window.__F.ff) window.__F.ff = performance.now(); });
  const tick = (t) => {
    if (window.__F.last) window.__F.gaps.push(+(t - window.__F.last).toFixed(1));
    window.__F.last = t;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});

const cdp = await page.context().newCDPSession(page);
await cdp.send('Profiler.enable');
await cdp.send('Profiler.setSamplingInterval', { interval: 200 });   // 0.2ms 采样，抓短函数
await cdp.send('Profiler.start');

const idx = await page.evaluate((i) => {
  const cards = Array.from(document.querySelectorAll('.showcase-card'));
  const el = cards[i];
  if (!el) return -1;
  el.scrollIntoView({ block: 'center' });
  el.setAttribute('data-wb-probe', '1');
  return i;
}, IDX);
const loc = page.locator('.showcase-card[data-wb-probe="1"]');
await loc.waitFor({ state: 'visible', timeout: 20000 });
const tClick = Date.now();
await loc.click({ force: true });

// 等首帧后再多采 3s，涵盖首帧后的收尾
const t0 = Date.now();
let ffSeen = false;
while (Date.now() - t0 < 120000) {
  const ff = await page.evaluate(() => window.__F.ff);
  if (ff) { ffSeen = true; break; }
  await sleep(300);
}
await sleep(3000);

const { profile } = await cdp.send('Profiler.stop');

// ── 聚合 self time
const byId = new Map();
(profile.nodes || []).forEach((n) => byId.set(n.id, n));
const self = new Map();
const dt = profile.timeDeltas || [];
(profile.samples || []).forEach((id, i) => {
  const n = byId.get(id);
  if (!n) return;
  const cf = n.callFrame;
  const key = `${cf.functionName || '(anonymous)'} @ ${(cf.url || '').split('/').pop()}:${cf.lineNumber + 1}`;
  self.set(key, (self.get(key) || 0) + (dt[i] || 0));
});

const total = [...self.values()].reduce((a, b) => a + b, 0);
const rows = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30);

console.log('\n══════════════ CPU self-time Top 30（加载全程，单位ms）══════════════');
console.log(`采样总时长 ≈ ${(total / 1000).toFixed(2)}s   实际墙钟 ≈ ${((Date.now() - tClick) / 1000).toFixed(2)}s`);
console.log(`首帧: ${ffSeen ? '已到达' : '未到达'}\n`);
rows.forEach(([k, v], i) => {
  console.log(`${String(i + 1).padStart(3)}. ${String(Math.round(v)).padStart(7)}ms ${(v / total * 100).toFixed(1).padStart(5)}%  ${k}`);
});

// ── 关键函数分类汇总（这才是结论要用的口径）
const cat = [
  ['PLY 逐点解码', /readGeneralPly|propertyParsingFunctions|readPly|StreamBuf|parseHeader|isFloatPly|dataTypeMap|readFloatPly/],
  ['Morton 排序', /calcMortonOrder|encodeMorton3|calcMinMax/],
  ['Morton 全量重排', /^\s*reorder\b|reorderData|calcAabb|getCenters/],
  ['GPU 数据上传', /updateColorData|updateTransformData|updateSHData|float2Half|GSplatResource|createIterator|SplatIterator/],
  ['排序 Worker(不算)', /SortWorker|UnifiedSortWorker|sortSplats|radixSort/],
  ['★ 自研四层', /wb|m15|m22|m23|m24|skeleton|reveal|strategy|order/i],
];
console.log('\n══════════════ 分类汇总（按函数名匹配，可有重叠）══════════════');
cat.forEach(([label, re]) => {
  let sum = 0;
  const hits = [];
  for (const [k, v] of self) {
    if (re.test(k)) { sum += v; if (v > 20) hits.push(`${k.split(' @')[0]}=${Math.round(v)}ms`); }
  }
  console.log(`  ${label.padEnd(20)} ${String(Math.round(sum)).padStart(7)}ms  ${(sum / total * 100).toFixed(1).padStart(5)}%   ${hits.slice(0, 4).join(', ')}`);
});

// ── 软渲染帧间隔（关键：证明「等相位」不可靠）
const gaps = await page.evaluate(() => window.__F.gaps.filter((g) => g > 0));
if (gaps.length) {
  gaps.sort((a, b) => a - b);
  const med = gaps[Math.floor(gaps.length / 2)];
  console.log(`\n【★ 软渲染帧间隔】样本=${gaps.length} 中位数=${med}ms p90=${gaps[Math.floor(gaps.length * 0.9)]}ms 最大=${gaps[gaps.length - 1]}ms`);
  console.log(`   ⇒ 任何「轮询相位变化」的打点，误差下限就是 ${med}ms；上一轮 9.5s 完全可能只是等了几帧软渲染。`);
}

console.log('\n══════════════════════════════════════════════════════════════════════');
await browser.close();