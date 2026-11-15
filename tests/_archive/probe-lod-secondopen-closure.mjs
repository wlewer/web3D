/**
 * probe-lod-secondopen-closure.mjs — 二次打开（热缓存）海报→可见闭环取证（2026-10-14）
 *
 * 背景：用户真机反馈「第二次十来秒进来」，截图显示海报已揭但画布黑着多秒。
 * 方法：第一次打开（冷，把瓦片填进 HTTP 缓存）→ reload（模拟二次打开，全 disk cache）
 *       → 逐 500ms 截图，用 PNG 体积做「画面可见度」代理（纯黑≈几KB，点云画面≈数百KB+），
 *       结合 console 时间戳（m30 预热 / 闩锁 / 无缝交接）算出：闩锁→首帧可见 的空窗。
 *
 * 用法：REALGPU=1 node tests/probe-lod-secondopen-closure.mjs
 * 输出：tests/out/lod-closure/（console.txt + shot-*.png + summary.json）
 */
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const CONTENT = process.env.LOD_CONTENT || '/static-models/supersplat/8c77631c/lod-meta.json';
const BASE = process.env.VIEWER_BASE || 'http://127.0.0.1:5173';
const OUT = join(process.cwd(), 'tests', 'out', 'lod-closure');
mkdirSync(OUT, { recursive: true });

const T0 = Date.now();
const ts = () => Date.now() - T0;
const lines = [];
const log = (s) => { lines.push(`[${ts()}ms] ${s}`); console.log(`[${ts()}ms] ${s}`); };

const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs'] });
const page = await b.newPage({ viewport: { width: 900, height: 560 } });

let latchAt = -1, revealAt = -1;
page.on('console', (m) => {
  const t = m.text();
  if (/闩锁/.test(t) && latchAt < 0) { latchAt = ts(); log(`闩锁: ${t.slice(0, 100)}`); }
  if (/无缝交接/.test(t) && revealAt < 0) { revealAt = ts(); log(`无缝交接: ${t.slice(0, 110)}`); }
});
page.on('pageerror', (e) => log(`[pageerror] ${e.message}`));

const url = `${BASE}/app/supersplat-viewer26/index.html?content=${encodeURIComponent(CONTENT)}&webgl&noui=1&noanim=1&poster=1`;

// ── 第 1 次打开：冷启动，等闩锁 + 8s 把缓存填热 ────────────────────────
await page.goto(url, { waitUntil: 'domcontentloaded' });
log('第 1 次打开（填缓存）');
for (let i = 0; i < 90 && (latchAt < 0); i++) await page.waitForTimeout(500);
await page.waitForTimeout(8000);

// ── 第 2 次打开：reload，热缓存，逐帧取证 ─────────────────────────────
latchAt = -1; revealAt = -1;
const T2 = Date.now();
const t2 = () => Date.now() - T2;
log('=== reload（二次打开，热缓存）===');
await page.reload({ waitUntil: 'domcontentloaded' });

const shots = [];
let firstVisible = -1, revealT2 = -1;
for (let i = 0; i < 48; i++) {   // 24s
  const buf = await page.screenshot({ type: 'png' });
  const kb = Math.round(buf.length / 1024);
  shots.push({ t: t2(), kb });
  if (kb > 60 && firstVisible < 0) { firstVisible = t2(); log(`★ 画面首次可见（PNG ${kb}KB > 60KB 阈值）t2=${firstVisible}ms`); }
  if (i % 4 === 0) log(`t2=${t2()}ms png=${kb}KB latch=${latchAt < 0 ? '-' : (latchAt - (T2 - T0)) + 'ms'} reveal=${revealAt < 0 ? '-' : (revealAt - (T2 - T0)) + 'ms'}`);
  writeFileSync(join(OUT, `shot-${String(t2()).padStart(6, '0')}.png`), buf);
  await page.waitForTimeout(500);
}

const summary = {
  latchAt_ms: latchAt < 0 ? null : latchAt - (T2 - T0),
  revealAt_ms: revealAt < 0 ? null : revealAt - (T2 - T0),
  firstVisible_ms: firstVisible < 0 ? null : firstVisible,
  gap_reveal_to_visible_ms: (revealAt > 0 && firstVisible > 0) ? firstVisible - (revealAt - (T2 - T0)) : null,
  shots: shots.filter((_, i) => i % 2 === 0),
};
writeFileSync(join(OUT, 'summary.json'), JSON.stringify(summary, null, 2));
writeFileSync(join(OUT, 'console.txt'), lines.join('\n'));
log(`完成: latch=${summary.latchAt_ms}ms reveal=${summary.revealAt_ms}ms firstVisible=${summary.firstVisible_ms}ms 空窗=${summary.gap_reveal_to_visible_ms}ms → ${OUT}`);
await b.close();
