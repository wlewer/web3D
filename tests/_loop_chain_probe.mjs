/**
 * animate 链是否唯一（2026-10-29，通道：真实 Chrome）
 *
 * 起因（tests/_gesture_sort_ab.mjs 的读数矛盾）：
 *   松手后的 1.2s 尾窗里，应用侧渲染门自报 total=79 个 tick，而探针自己的 rAF 只收到
 *   45 帧 ⇒ 每帧被调用约 1.75 次。全页只有 1 个 perfProfile='editor' 的 Base3DViewer
 *   （grep 已确认），而 __scRenderStat 只在 editor 分支里自增 ⇒ 多出来的 tick 只能来自
 *   **同一个 animate 的第二条 rAF 链**。
 *   双链的代价不是「多算一次判定」这么简单：controls.update()（OrbitControls 阻尼步进）
 *   与 TWEEN.update()（相机飞行/定位补间）都会每帧跑两遍 ⇒ 手感/补间时长与官方口径不一致，
 *   渲染门一半的 tick 被判「未到出画时机」（手势窗 skipped 14~20/46 就是这个形状）。
 *   出生路径候选：Base3DViewer.tsx:2934 直接 `animate()` 调用（不经过 rAF 记账），
 *   此时若已有一条链在飞 ⇒ 立刻变成两条；StrictMode 双挂载（main.tsx:11）再加一次。
 *
 * 本探针只回答一个问题：**每一帧 vsync，animate 被调用了几次？**
 *   逐帧采样三个计数器：
 *     · Δ__scRenderStat.total  —— 渲染门进过几次（= animate 完整 tick 数）
 *     · Δcontrols.update       —— OrbitControls 被步进几次（编辑器那台的相机）
 *     · Δspark.render/update   —— 出画提交几次（GPU 侧真实工作量）
 *   再分「静止 / 按住拖拽 / 松手尾」三段各出一组分布，看双链是常驻还是只在某段出现。
 *
 * 用法：PROBE_HEADED=1 node tests/_loop_chain_probe.mjs
 */
import { openProbePage, gotoComposerAndAwaitSplat } from './_browser_channel.mjs';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';

const { kind, page, logs, close } = await openProbePage({});
console.log('CHANNEL =', kind);
await gotoComposerAndAwaitSplat({ page, logs, url: URL });
await page.waitForTimeout(6000);

const ok = await page.evaluate(() => {
  const W = window;
  if (!W.__editorControls || !W.__editorSpark) return false;
  if (!W.__lcHooked) {
    W.__lcHooked = true;
    W.__lcCount = { ctl: 0, sparkUpdate: 0, sparkRender: 0 };
    const oc = W.__editorControls;
    const oCtl = oc.update.bind(oc);
    oc.update = (...a) => { W.__lcCount.ctl += 1; return oCtl(...a); };
    const sp = W.__editorSpark;
    const oUpd = sp.update.bind(sp);
    sp.update = (...a) => { W.__lcCount.sparkUpdate += 1; return oUpd(...a); };
    const oRnd = sp.render.bind(sp);
    sp.render = (...a) => { W.__lcCount.sparkRender += 1; return oRnd(...a); };
  }
  // 自建逐帧采样链：每帧记录「这一帧里三个计数器各增加了多少」
  W.__lc = { rows: [], running: false };
  W.__lcStart = () => {
    W.__lc = { rows: [], running: true };
    let lastT = performance.now();
    let c = { ...W.__lcCount };
    let st = (W.__scRenderStat && W.__scRenderStat.total) || 0;
    const tick = () => {
      if (!W.__lc.running) return;
      const now = performance.now();
      const s = W.__scRenderStat;
      W.__lc.rows.push({
        dt: +(now - lastT).toFixed(1),
        gate: s ? s.total - st : null,          // 本帧渲染门进过几次
        skip: s ? s.skipped - (W.__lc.lastSkip ?? 0) : null,
        ctl: W.__lcCount.ctl - c.ctl,
        su: W.__lcCount.sparkUpdate - c.sparkUpdate,
        sr: W.__lcCount.sparkRender - c.sparkRender,
      });
      if (s) W.__lc.lastSkip = s.skipped;
      st = s ? s.total : st;
      c = { ...W.__lcCount };
      lastT = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    return true;
  };
  W.__lcStop = () => {
    W.__lc.running = false;
    const rows = W.__lc.rows;
    const key = (k) => rows.map((r) => r[k]).filter((v) => Number.isFinite(v));
    const sum = (xs) => xs.reduce((a, b) => a + b, 0);
    const hist = (xs) => { const h = {}; for (const v of xs) h[v] = (h[v] || 0) + 1; return h; };
    const gate = key('gate');
    const span = sum(rows.map((r) => r.dt));
    return {
      frames: rows.length,
      spanMs: +span.toFixed(0),
      fps: span > 0 ? +(rows.length / (span / 1000)).toFixed(1) : null,
      gateTotal: sum(gate),
      gatePerFrame: rows.length ? +(sum(gate) / rows.length).toFixed(2) : null,
      gateHist: hist(gate),
      ctlPerFrame: rows.length ? +(sum(key('ctl')) / rows.length).toFixed(2) : null,
      ctlHist: hist(key('ctl')),
      sparkUpdate: sum(key('su')),
      sparkRender: sum(key('sr')),
      skipTotal: sum(key('skip')),
    };
  };
  return true;
});
if (!ok) { console.log('HOOK-FAIL 拿不到 __editorControls/__editorSpark ⇒ 本轮无效'); await close(); process.exit(1); }

// 计数器基线（渲染门计数器可能已由其它探针创建；没有就自己建一个，应用侧只累加）
await page.evaluate(() => {
  window.__scRenderStat = window.__scRenderStat || { reasons: {}, total: 0, skipped: 0, locked: 0 };
});

const box = await page.locator('canvas').first().boundingBox();
const cx = box.x + box.width / 2;
const cy = box.y + box.height / 2;

// 循环的常驻条件 + 真实出画计数（只回传原子值：__editorDbg 里有 composer/renderer 实引用，
// 直接跨进程序列化会挂）。paints 才是「画面真的更新了」的硬指标，tick 数不是。
const flags = () => page.evaluate(() => {
  const d = window.__editorDbg ? window.__editorDbg() : null;
  const s = window.__scRenderStat || {};
  return {
    owe: d ? !!d.owesPreciseRepaint : null, lock: d ? !!d.renderingLock : null,
    ptr: d ? !!d.pointerDown : null, frozen: d ? !!d.sortFrozen : null,
    tween: d ? !!d.hasTween : null, keys: d ? d.continuousKeys.length : null,
    paints: s.paints ?? 0, maxGap: s.maxPaintGap ?? null,
  };
});

const seg = async (label, fn) => {
  const before = await flags();
  await page.evaluate(() => window.__lcStart());
  await fn();
  const r = await page.evaluate(() => window.__lcStop());
  const after = await flags();
  console.log('SEG   ', label, JSON.stringify(r));
  console.log('FLAGS ', label, JSON.stringify({
    ...after,
    dTick: after.paints - before.paints,
    tick: r.gatePerFrame,
  }));
  return r;
};

// ① 静止：应用此时应当「halt 自停」⇒ gate 每帧 0 次（除非有 tween/continuous）
await seg('静止 800ms', async () => { await page.waitForTimeout(800); });

// ② 按住拖拽：24 次 pointermove
await seg('拖拽中', async () => {
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'left' });
  for (let i = 1; i <= 24; i += 1) await page.mouse.move(cx + i * 7, cy, { steps: 1 });
  await page.waitForTimeout(200);
});

// ③ 松手尾：1200ms（上一轮在这里读到 1.75 次/帧）
await seg('松手尾 1200ms', async () => {
  await page.mouse.up({ button: 'left' });
  await page.waitForTimeout(1200);
});

// ④ 再次静止：确认尾窗的多余 tick 是否随阻尼收敛而消失
await page.waitForTimeout(600);
await seg('再静止 1200ms', async () => { await page.waitForTimeout(1200); });

const counts = await page.evaluate(() => ({
  canvasCount: document.querySelectorAll('canvas').length,
  viewers: window.__lcCount,
}));
console.log('COUNT ', JSON.stringify(counts));
console.log('LOGS  ', logs.length);
await close();
