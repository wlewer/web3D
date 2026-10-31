/**
 * probe-lod-pattern-correspondence.mjs —— LOD(octree) 图案对应性 + 揭幕耗时 单次取证
 * （2026-10-14 改版：直开 viewer26 顶层页，不再依赖 showcase 网格卡片——石头绿植园
 *   DB status 非 approved 时不在网格里，直连 content URL 100% 可复现）
 *
 * 回答四个问题（一次运行采齐，不反复弹审批）：
 *   Q1 闩锁耗时：viewer 打开 → m27 coarseReady 多少秒；[wb:octree-preload]（m29 预热）是否出现。
 *   Q2 注入健康：patched / renderers / hasCenter / radius / invVPOk / invVPNull（静默降级定位）。
 *   Q3 图案对应性：逐 key apply → setProgress(0.5) 钉水位 → 截图 PNG，肉眼比对是否「形对应」；
 *      console 抓 'bounds-missing→random' / 'count-missing→random' 降级行。
 *   Q4 面板支持面：__wbPattern.supports(key) 逐 key 读取（哪些可点、哪些被诚实置灰）。
 *
 * 用法：REALGPU=1 node tests/probe-lod-pattern-correspondence.mjs
 * 输出：tests/out/lod-pattern/summary.json + pattern-<key>.png + console.txt
 */
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const CONTENT = process.env.LOD_CONTENT || '/static-models/supersplat/8c77631c/lod-meta.json';
const BASE = process.env.VIEWER_BASE || 'http://127.0.0.1:5173';
const OUT = join(process.cwd(), 'tests', 'out', 'lod-pattern');
mkdirSync(OUT, { recursive: true });

const KEYS = ['random', 'sequential', 'radial', 'ring', 'disc', 'block', 'grid', 'heart', 'spiral'];
const consoleLines = [];
const T0 = Date.now();
const ts = () => `[${Date.now() - T0}ms]`;

const args = ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs'];
if (process.env.REALGPU !== '1') args.push('--use-angle=swiftshader');
const b = await chromium.launch({ headless: true, args });
const page = await b.newPage({ viewport: { width: 1100, height: 700 } });

page.on('console', (msg) => {
  const txt = `${ts()}[${msg.type()}] ${msg.text()}`;
  consoleLines.push(txt);
  if (/wb:octree-preload|wb:octree-fx|图案切换|包围盒|闩锁|无缝交接|→random|poster/.test(txt)) {
    console.log(txt.slice(0, 240));
  }
});
page.on('pageerror', (err) => consoleLines.push(`${ts()}[pageerror] ${err.message}`));

const url = `${BASE}/app/supersplat-viewer26/index.html?content=${encodeURIComponent(CONTENT)}&webgl&noui=1&noanim=1`;
await page.goto(url, { waitUntil: 'domcontentloaded' });
console.log(`${ts()} viewer 已打开: ${url}`);

const readState = async () => {
  try {
    return await page.evaluate((keys) => {
      const fx = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
      const sup = window.__wbPattern && typeof window.__wbPattern.supports === 'function'
        ? Object.fromEntries(keys.map((k) => [k, !!window.__wbPattern.supports(k)])) : null;
      return { fx, supports: sup };
    }, KEYS);
  } catch (e) { return { err: String(e.message) }; }
};

// ── Q1: 等 coarseReady（上限 90s）─────────────────────────────────────────
let revealAt = -1;
while (Date.now() - T0 < 90000) {
  const s = await readState();
  if (s?.fx?.coarseReady) { revealAt = Date.now() - T0; break; }
  await page.waitForTimeout(300);
}
console.log(`${ts()} coarseReady=${revealAt >= 0}（${revealAt}ms）`);
await page.waitForTimeout(2500);   // 等材质/首帧稳定

// ── Q2: 注入健康快照 ─────────────────────────────────────────────────────
const snap1 = await readState();
console.log('STATE=', JSON.stringify(snap1?.fx ? {
  patched: snap1.fx.patched, renderers: snap1.fx.renderers,
  hasCenter: snap1.fx.hasCenter, radius: snap1.fx.radius,
  invVPOk: snap1.fx.invVPOk, invVPNull: snap1.fx.invVPNull,
  modeKey: snap1.fx.modeKey, count: snap1.fx.count
} : snap1, null, 1));
console.log('SUPPORTS=', JSON.stringify(snap1?.supports));

// ── Q3: 逐图案 apply → 钉水位 0.5 → 截图 ────────────────────────────────
const results = {};
for (const key of KEYS) {
  let applied = false, mode = null, modeKey = null;
  try {
    applied = await page.evaluate((k) => {
      try { return !!(window.__wbOctreeFx && window.__wbOctreeFx.apply && window.__wbOctreeFx.apply(k)); }
      catch (e) { return false; }
    }, key);
    if (applied) {
      await page.waitForTimeout(500);   // 等 apply 的降级 console 行
      await page.evaluate(() => { try { window.__wbOctreeFx.setProgress(0.4); } catch (e) {} });
      await page.waitForTimeout(1400);  // 等水位上屏
      const st = await readState();
      mode = st?.fx?.mode ?? null; modeKey = st?.fx?.modeKey ?? null;
      await page.screenshot({ path: join(OUT, `pattern-${key}.png`) });
    }
  } catch (e) { consoleLines.push(`${ts()}[probe] apply(${key}) 异常: ${e.message}`); }
  results[key] = { applied, mode, modeKey };
  console.log(`${ts()} pattern ${key}: applied=${applied} mode=${mode} modeKey=${modeKey}`);
}

const summary = {
  contentUrl: CONTENT,
  revealAtMs: revealAt,
  state: snap1?.fx ? {
    patched: snap1.fx.patched, renderers: snap1.fx.renderers,
    hasCenter: snap1.fx.hasCenter, radius: snap1.fx.radius,
    invVPOk: snap1.fx.invVPOk, invVPNull: snap1.fx.invVPNull,
    modeKey: snap1.fx.modeKey, count: snap1.fx.count
  } : null,
  supports: snap1?.supports || null,
  patterns: results
};
writeFileSync(join(OUT, 'summary.json'), JSON.stringify(summary, null, 2));
writeFileSync(join(OUT, 'console.txt'), consoleLines.join('\n'));
console.log(`${ts()} 完成 → ${OUT}`);
await b.close();
