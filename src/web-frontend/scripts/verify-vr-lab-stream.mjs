#!/usr/bin/env node
/**
 * 流式按需加载门禁（"视锥外就不加载"这条核心诉求的直接验收）
 * ---------------------------------------------------------------------------
 * 判据：
 *   ① 256 块的场景，初始只加载 ≤25% 的块（`?streamInit=8`）
 *   ② 画面有内容（不能因为少加载而空屏）
 *   ③ 相机移动后**会自动补载**（loaded 增长）—— 证明是"按视野取"，不是"随机丢"
 *   ④ 首帧就绪耗时明显低于全量预载（同场景 `?stream=0` 对照）
 *
 * 用法：node scripts/verify-vr-lab-stream.mjs
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fails = [];
const need = (c, m) => { if (!c) fails.push(m); };

const CITY = '/vrlab-tiles/city-4x4/tiles-manifest.json';

const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));

async function openOnce(q, streamExtra = 2000) {
  const t0 = Date.now();
  // ★ 加唯一 token：否则 goto 之后可能读到**上一页**残留的 __vrLab.ready（实测会把"还在加载"误判为就绪）
  const token = `t=${Date.now()}${Math.random().toString(36).slice(2, 5)}`;
  await page.goto(`${BASE}/vr-lab?${q}&${token}`, { waitUntil: 'domcontentloaded', timeout: 120_000 });
  /**
   * ★ 判据用"**画面真的出内容**"（有块且 std>6），不是内部 ready 旗标：
   *   dev 模式 React StrictMode 会挂载两次，ready 可能来自已销毁实例。
   */
  await page.waitForFunction(
    (tk) => {
      const lab = window.__vrLab;
      if (!lab || lab.stale) return false;
      if (!String(lab.config?.query || '').includes(tk)) return false;
      if ((lab.meshes?.length ?? 0) === 0) return false;
      const cs = lab.contentStats?.();
      return !!cs && cs.std > 6;
    },
    token,
    { timeout: 240_000, polling: 250 },
  );
  const readyMs = Date.now() - t0;
  await sleep(streamExtra);
  const st = await page.evaluate(() => ({
    stream: window.__vrLab.stream(),
    content: window.__vrLab.contentStats(),
    tiles: window.__vrLab.tiles(),
    knobs: window.__vrLab.knobs(),
  }));
  return { readyMs, ...st };
}

/** 失败自动重试一次（dev 态 StrictMode/GL 抖动的隔离手段） */
async function open(q, streamExtra = 2000) {
  try {
    return await openOnce(q, streamExtra);
  } catch (e) {
    console.warn(`⚠ 首次打开失败（${e instanceof Error ? e.message.split('\n')[0] : e}），重试一次…`);
    await sleep(800);
    return await openOnce(q, streamExtra);
  }
}

// ① 流式（初始 8 块）：**以 atReady（首屏那一刻）为判据**，不受后续补载干扰
const streamed = await open(`tiles=${encodeURIComponent(CITY)}&stream=1&streamInit=8&vr=1&lod=0&cull=0`, 3000);
console.log(
  `流式：就绪 ${streamed.readyMs}ms · 首屏载入 ${streamed.stream.atReady}/${streamed.stream.total} · 当前 ${streamed.stream.loaded} · std=${streamed.content.std}`,
);
need(streamed.stream.enabled === true, '流式未启用');
need(streamed.stream.total === 256, `场景块数应为 256，实际 ${streamed.stream.total}`);
need(streamed.stream.atReady > 0, '首屏一块都没加载（应至少有 streamInit 块）');
need(
  streamed.stream.atReady <= Math.ceil(streamed.stream.total * 0.1),
  `首屏加载过多：${streamed.stream.atReady}/${streamed.stream.total}（应 ≤10%）`,
);
need(streamed.content.std >= 6, `画面内容不足 std=${streamed.content.std}（少加载导致空屏）`);

// ③ 转动相机 → 应自动补载，且**常驻不超预算**（LRU 卸载生效）
const beforeRotate = streamed.stream.loaded;
await page.evaluate(() => window.__vrLab.setOrbit(true));
await sleep(9000);
const after = await page.evaluate(() => ({ s: window.__vrLab.stream(), k: window.__vrLab.knobs() }));
console.log(`转动 9s 后：${beforeRotate} → ${after.s.loaded}/${after.s.total}（常驻上限 ${after.k.streamMaxResident}，已卸载 ${after.s.unloaded ?? 0}）`);
need(after.s.loaded > beforeRotate, `转动后未补载（${beforeRotate} → ${after.s.loaded}）`);
if (after.k.streamMaxResident > 0) {
  need(
    after.s.loaded <= after.k.streamMaxResident + 2,
    `常驻超预算：${after.s.loaded} > ${after.k.streamMaxResident}（LRU 卸载未生效）`,
  );
}

// ④ 全量预载对照（等它真的全加载完再比时间）
await page.evaluate(() => window.__vrLab.setOrbit(false));
const full = await open(`tiles=${encodeURIComponent(CITY)}&stream=0&vr=1&lod=0&cull=0`, 3000);
console.log(`全量：就绪 ${full.readyMs}ms · 已加载 ${full.stream.loaded}/${full.stream.total}`);
need(full.stream.loaded === 256, `全量模式应加载全部 256，实际 ${full.stream.loaded}`);
need(
  streamed.readyMs < full.readyMs,
  `流式就绪(${streamed.readyMs}ms) 未快于全量(${full.readyMs}ms)`,
);

await page.screenshot({ path: resolve(OUT, 'stream-full.png') });
await browser.close();
need(errors.length === 0, `console/page 错误 ${errors.length} 条：${errors.slice(0, 3).join(' | ')}`);

const report = { city: CITY, streamed, afterRotate: after, full, errors, fails };
writeFileSync(resolve(OUT, `stream-${Date.now()}.json`), JSON.stringify(report, null, 2));

console.log('\n=== 汇总 ===');
console.log(`流式首屏 ${streamed.readyMs}ms（首屏 ${streamed.stream.atReady}/${streamed.stream.total} 块，之后按视野补到 ${streamed.stream.loaded}）`);
console.log(`全量首屏 ${full.readyMs}ms（${full.stream.loaded}/${full.stream.total} 块）`);
console.log(
  `省下：首屏少下载 ${full.stream.atReady - streamed.stream.atReady} 块 · 首帧快 ${full.readyMs - streamed.readyMs}ms（${Math.round((1 - streamed.readyMs / full.readyMs) * 100)}%）`,
);

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log('\n✓ 流式门禁通过：初始少加载 + 画面有内容 + 转动自动补载 + 就绪快于全量');



