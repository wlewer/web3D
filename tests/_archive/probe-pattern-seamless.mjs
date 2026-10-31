/**
 * probe-pattern-seamless.mjs — 图案无缝切换验收（2026-10-14 v5）
 * 验收点：
 *  1. 终态（progress=1）下切图案 ⇒ +0.4s 画面立即可见（不黑屏/不回微尘）
 *  2. 观察窗内（+2.5s）图案纹理在画面上（与终态图 md5 不同）
 *  3. PATTERN_HOLD_MS(8s) 后自动补完 progress=1
 * 用法：REALGPU=1 node tests/probe-pattern-seamless.mjs
 */
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const CONTENT = process.env.LOD_CONTENT || '/static-models/supersplat/8c77631c/lod-meta.json';
const BASE = process.env.VIEWER_BASE || 'http://127.0.0.1:5173';
const OUT = join(process.cwd(), 'tests', 'out', 'lod-seamless');
mkdirSync(OUT, { recursive: true });

const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs'] });
const page = await b.newPage({ viewport: { width: 900, height: 560 } });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto(`${BASE}/app/supersplat-viewer26/index.html?content=${encodeURIComponent(CONTENT)}&webgl&noui=1`, { waitUntil: 'domcontentloaded' });

// 等终态（四层播完：progress>=0.99 且时间轴已停 playing=false）
let ok = false;
for (let i = 0; i < 60; i++) {
  const s = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: f.progress, playing: f.playing } : null; });
  if (s && s.p >= 0.99 && !s.playing) { ok = true; break; }
  await page.waitForTimeout(1000);
}
if (!ok) { console.log('未达终态，终止'); process.exit(1); }
await page.waitForTimeout(1500);

const shot = async (name) => {
  const buf = await page.screenshot({ type: 'png' });
  writeFileSync(join(OUT, name), buf);
  return { md5: createHash('md5').update(buf).digest('hex').slice(0, 10), kb: Math.round(buf.length / 1024) };
};

const full = await shot('full.png');
const results = { full };

for (const key of ['ring', 'block', 'sequential']) {
  await page.evaluate((k) => { window.__wbPattern.setStrategy(k); window.__wbPattern.rebuild(); }, key);
  await page.waitForTimeout(300);
  // ★ 先读状态再截图：本页 screenshot 耗时数秒，先截后读会错过 8s 观察窗（伪影，踩过）
  const st = await page.evaluate(() => {
    const s = window.__wbOctreeFx.state();
    return { modeKey: s.modeKey, mode: s.mode, progress: +s.progress.toFixed(2) };
  });
  const early = await shot(`sw-${key}-04s.png`);
  await page.waitForTimeout(1500);
  const hold = await shot(`sw-${key}-25s.png`);
  results[key] = { early, hold, st };
  console.log(key.padEnd(11), 'early', JSON.stringify(early), 'hold', JSON.stringify(hold), 'state', JSON.stringify(st));
  // 等观察窗结束自动补完（最多 12s）
  let done = false;
  for (let i = 0; i < 12; i++) {
    await page.waitForTimeout(1000);
    const p = await page.evaluate(() => window.__wbOctreeFx.state().progress);
    if (p >= 0.99) { done = true; break; }
  }
  results[key].autoComplete = done;
  console.log(key.padEnd(11), '观察窗后自动补完=', done);
  await page.waitForTimeout(800);   // 等补完画面稳定再切下一个
}
writeFileSync(join(OUT, 'summary.json'), JSON.stringify(results, null, 2));

// 判定：early.kb 与 full 同量级（≥60% full）⇒ 没黑屏；hold 时 progress≈0.55（钉住）且 hold.md5 ≠ full.md5 ⇒ 图案上屏
const okSeamless = ['ring', 'block', 'sequential'].every((k) =>
  results[k].early.kb >= full.kb * 0.6
  && Math.abs(results[k].st.progress - 0.55) < 0.06
  && results[k].hold.md5 !== full.md5 && results[k].autoComplete);
console.log(okSeamless ? '★ 无缝切换验收通过：不黑屏 + 水位钉 0.55 + 图案上屏 + 自动补完' : '✘ 验收未通过（见上明细）');
await b.close();
