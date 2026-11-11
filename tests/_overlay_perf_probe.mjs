/**
 * 悬浮层/贴片性能探针（M1 验收，治理审查项 #2/#3/#9）
 * ============================================================================
 * 只测和印，不吹：四组数字全部来自页内计数器，量不到就 INVALID + 非零退出——
 * 一个假装成功的探针比没有探针更坏（仓库纪律，见 _browser_channel.mjs 头注）。
 *
 *   ① 活跃 rAF 循环数（审查项 #2 的直接判据）：
 *        · window.__overlayTickers —— 共享 ticker（src/overlay/ticker.ts），loops 必须 ≤1；
 *        · window.__overlayLoops   —— 悬浮层内核登记表（kernel.ts）；
 *        · 页级 rAF 回调速率（劫持 requestAnimationFrame 记账）÷ 60 ≈ 真实"链"数。
 *        "改动前"无法在同一构建里重演，按改动前代码结构给模型值：每个 PanelBridge
 *        一条自起 rAF（12 面板=12 条）+ 图层循环 1 条 = subscribers 条数 + 1。
 *   ② 静止时 WebGL 出画率：_browser_channel 的 GL draw-call 钩子（presentedFrames），断言 0。
 *   ③ 数据不变时面板 Canvas2D 重绘次数：window.__panelPaintCount()（ScenePanelSurfaceLayer
 *      在 DEV 下暴露的 renderer.paintCount 桥），3s 窗口增量断言 0（审查项 #3）。
 *   ④ 主线程 rAF tick p95（间隔分布，非断言项，供对账）。
 *
 * 用法：node tests/_overlay_perf_probe.mjs            （需 dev server 5173 + 后端 + 已发布带面板场景）
 *       PROBE_HEADED=1 / PROBE_CDP=http://127.0.0.1:9222 切换通道（见 _browser_channel.mjs）
 *       PROBE_URL=http://localhost:5173/showroom?scene=<id> 覆盖被测场景
 */
import {
  openProbePage, installFidelityCollector, readFidelityCard,
  awaitEngineSettled, assertAlive, channelKind,
} from './_browser_channel.mjs';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/showroom?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const IDLE_WINDOW_MS = Number(process.env.PROBE_IDLE_MS || 3000);

function invalid(reason) {
  console.log(`INVALID: ${reason}`);
  process.exit(1);
}

let ch;
try {
  ch = await openProbePage({});
} catch (e) {
  invalid(`浏览器通道无法启动（channel=${channelKind()}）：${e.message}`);
}
const { page, logs, close } = ch;
console.log('CHANNEL =', ch.kind);

// rAF 记账钩子：必须早于页面脚本注入 ⇒ addInitScript + 首次导航
try {
  await page.context().addInitScript(() => {
    window.__rafStat = { total: 0 };
    const orig = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => orig((t) => {
      window.__rafStat.total += 1;
      return cb(t);
    });
  });
} catch (e) {
  await close();
  invalid(`无法注入 rAF 记账钩子：${e.message}`);
}

try {
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
} catch (e) {
  await close();
  invalid(`页面加载失败（dev server 5173 是否在跑？URL=${URL}）：${e.message}`);
}

// 等贴片层探针桥出现：__panelPaintCount 只在「场景有面板且渲染器已建」时存在
try {
  await page.waitForFunction(
    () => typeof window.__panelPaintCount === 'function' && !!window.__overlayTickers,
    null, { timeout: 120000, polling: 1000 },
  );
} catch {
  const where = await page.evaluate(() => location.pathname).catch(() => '?');
  await close();
  invalid(`等不到 window.__panelPaintCount/__overlayTickers（当前路径 ${where}）——`
    + '场景未发布/无面板/未走 ScenePanelSurfaceLayer，或 dev server 非 DEV 构建，本探针无效');
}

// 等底模渐现与流式加载稳定。判据分通道：showroom 未暴露 __wbGlobal 时（它只在 showcase iframe
// 里），退化为 networkidle + 固定静置——读不到就绪就明说，绝不假装数字干净。
let settled = null;
const hasWbGlobal = await page.evaluate(() => typeof window.__wbGlobal === 'function').catch(() => false);
if (hasWbGlobal) {
  try {
    settled = await awaitEngineSettled(page, { maxWaitMs: 60000 });
  } catch {
    await page.waitForTimeout(20000);
  }
} else {
  await page.waitForLoadState('networkidle', { timeout: 90000 }).catch(() => {});
  await page.waitForTimeout(12000);
}
console.log('ENGINE  =', settled ? `settled medianDt=${settled.medianFrameDt}s`
  : hasWbGlobal ? 'NOT-CONFIRMED（__wbGlobal 在但未就绪声明，已静置 20s，读数含加载尾噪）'
    : 'NETWORK-IDLE+12s（页面无 __wbGlobal 就绪通道，加载尾噪未完全排除）');

try {
  await installFidelityCollector(page);
  assertAlive(page, '测量窗口开始前');
} catch (e) {
  await close();
  invalid(`采集器注入失败：${e.message}`);
}

const envCard = await readFidelityCard(page).catch(() => null);
console.log('ENV     =', JSON.stringify(envCard));

// ── 测量窗口（相机与数据都不碰：纯静止）──────────────────────────────────────
const probe = await page.evaluate(async (windowMs) => {
  const readLoops = () => {
    let kernel = 0;
    const m = window.__overlayLoops;
    if (m && typeof m.forEach === 'function') m.forEach((v) => { if (v > 0) kernel += 1; });
    return kernel;
  };
  const t0 = performance.now();
  const paints0 = window.__panelPaintCount();   // {total, frame}：frame=活数据帧重绘（判据），total 含视频出画
  const raf0 = window.__rafStat.total;
  const tickers0 = { ...window.__overlayTickers };
  window.__fidRafStart();
  await new Promise((r) => setTimeout(r, windowMs));
  const fid = window.__fidRafStop();
  const wallS = (performance.now() - t0) / 1000;
  const after = window.__panelPaintCount();
  return {
    wallS: +wallS.toFixed(2),
    // ① rAF 循环数
    tickers: { ...window.__overlayTickers },
    kernelLoops: readLoops(),
    rafCallbacksPerSec: +(((window.__rafStat.total - raf0)) / wallS).toFixed(1),
    rafChainsEstimate: +(((window.__rafStat.total - raf0) / wallS) / 60).toFixed(2),
    paints0,
    paintsTotalDelta: after.total - paints0.total,
    paintsFrameDelta: after.frame - paints0.frame,
    // ② 静止出画 + ④ tick p95
    idle: {
      frames: fid.n,
      presentedFrames: fid.presentedFrames,
      presentedHz: fid.presentedHz,
      zeroDrawFrames: fid.zeroDrawFrames,
      medianGapMs: fid.median,
      p95GapMs: fid.p95,
      maxGapMs: fid.max,
    },
  };
}, IDLE_WINDOW_MS);

// ── 读数打印与判据 ────────────────────────────────────────────────────────────
console.log('TICKERS =', JSON.stringify(probe.tickers), '| kernelLoops =', probe.kernelLoops,
  '| paintBase =', JSON.stringify(probe.paints0));
console.log('RAF     =', JSON.stringify({
  callbacksPerSec: probe.rafCallbacksPerSec,
  chainsEstimate: probe.rafChainsEstimate,
  // 改动前模型值（审查 #2 实测代码结构）：每 PanelBridge 一条自起 rAF（=subscribers-1 条）
  // + 图层循环一条 + boot 等待循环一条 = subscribers + 1 条常驻 60fps 循环
  beforeModel: { loops: probe.tickers.subscribers + 1, note: '改动前=subscribers+1 条独立 60fps 循环（桥接逐条自起）' },
}));
console.log('IDLE-GL =', JSON.stringify(probe.idle));
console.log('PAINTS  =', JSON.stringify({
  windowMs: Math.round(probe.wallS * 1000),
  // frame = 活数据帧视图触发的重绘（审查项 #3 判据，要求 0）；
  // total  = 全部 Canvas2D 重绘（含视频 rVFC 出画与 LOD 重建，非断言项）
  frameRepaintsUnchangedData: probe.paintsFrameDelta,
  totalRepaints: probe.paintsTotalDelta,
}));

const fails = [];
if (probe.tickers.loops > 1) fails.push(`共享 ticker 循环数=${probe.tickers.loops}（契约要求 ≤1）`);
if (probe.rafChainsEstimate > probe.tickers.subscribers + 1) {
  fails.push(`页级 rAF 链估数 ${probe.rafChainsEstimate} 明显超出「每订阅者一条」上界，疑似又多了循环`);
}
if (probe.idle.presentedFrames > 0) {
  fails.push(`静止 ${probe.wallS}s 内 WebGL 出画 ${probe.idle.presentedFrames} 帧（要求 0）`);
}
if (probe.paintsFrameDelta !== 0) {
  fails.push(`数据不变的 ${probe.wallS}s 窗口内活数据帧重绘 ${probe.paintsFrameDelta} 次（要求 0；若期间活数据真的变了，读数应非 0，属判据外因，需人工核）`);
}
if (!Number.isFinite(probe.idle.p95GapMs)) fails.push('主线程 tick p95 无量（rAF 未跑？）');

console.log('P95-TICK =', probe.idle.p95GapMs, 'ms');

// 通道可信度：headless 通道的绝对值只作相对 A/B（_browser_channel.mjs 的纪律）
if (ch.kind === 'headless') {
  console.log('NOTE: headless 通道无真实 vsync/前台焦点，绝对帧时与出画判据仅作参考；'
    + '正式对账用 PROBE_HEADED=1 或 PROBE_CDP。');
}

if (fails.length) {
  fails.forEach((f) => console.log('FAIL:', f));
  await close();
  process.exit(1);
}
console.log(`VERDICT PASS（channel=${ch.kind}，logs=${logs.length}）`);
await close();
