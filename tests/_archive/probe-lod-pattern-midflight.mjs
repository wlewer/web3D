/**
 * probe-lod-pattern-midflight.mjs — 图案「起播中途」抓拍对照（2026-10-14）
 *
 * 背景：旧探针 apply→setProgress(0.5) 钉水位后截图，但 replay() 的 rAF 时间轴会继续跑，
 *       截图时已 progress=1 ⇒ 各模式全量可见 ⇒ MD5 必然相同（假阴性）。
 * 本版：apply 后等 2.5s（时间轴中途）立刻抓拍，另读当时 progress，判定各模式中途是否可辨异。
 *
 * 用法：REALGPU=1 node tests/probe-lod-pattern-midflight.mjs
 * 输出：tests/out/lod-midflight/（mid-<key>.png + summary.json）
 */
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const CONTENT = process.env.LOD_CONTENT || '/static-models/supersplat/8c77631c/lod-meta.json';
const BASE = process.env.VIEWER_BASE || 'http://127.0.0.1:5173';
const OUT = join(process.cwd(), 'tests', 'out', 'lod-midflight');
mkdirSync(OUT, { recursive: true });

const KEYS = ['random', 'radial', 'block', 'ring', 'grid', 'wave'];
const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs'] });
const page = await b.newPage({ viewport: { width: 900, height: 560 } });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));

await page.goto(`${BASE}/app/supersplat-viewer26/index.html?content=${encodeURIComponent(CONTENT)}&webgl&noui=1`, { waitUntil: 'domcontentloaded' });
// 等闩锁 + 进度跑满一轮（首载自动揭幕），保证每次 apply 前状态一致
for (let i = 0; i < 90; i++) {
  const s = await page.evaluate(() => (window.__wbOctreeFx?.state ? window.__wbOctreeFx.state() : null));
  if (s && s.coarseReady && s.progress > 0.98) break;
  await page.waitForTimeout(500);
}
await page.waitForTimeout(2000);

const results = {};
for (const key of KEYS) {
  await page.evaluate((k) => {
    window.__wbPattern.setStrategy(k);
    window.__wbPattern.rebuild();   // ★ setStrategy 只记 key 不 apply，必须 rebuild 触发
  }, key);
  await page.waitForTimeout(2500);   // 时间轴中途
  const st = await page.evaluate(() => {
    const s = window.__wbOctreeFx.state();
    return { modeKey: s.modeKey, mode: s.mode, progress: Number(s.progress).toFixed(3), phase: s.phase };
  });
  const buf = await page.screenshot({ type: 'png' });
  const f = join(OUT, `mid-${key}.png`);
  writeFileSync(f, buf);
  results[key] = { ...st, md5: createHash('md5').update(buf).digest('hex').slice(0, 10), kb: Math.round(buf.length / 1024) };
  console.log(key.padEnd(10), JSON.stringify(results[key]));
  await page.waitForTimeout(20000);  // 让时间轴跑完再切下一个
}
writeFileSync(join(OUT, 'summary.json'), JSON.stringify(results, null, 2));
const uniq = new Set(Object.values(results).map((r) => r.md5));
console.log(`唯一画面数: ${uniq.size} / ${KEYS.length} → ${uniq.size > 1 ? '图案可辨异 ✔' : '全部相同 ✘'}`);
await b.close();
