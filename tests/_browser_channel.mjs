/**
 * 探针浏览器通道（2026-10-29）
 *
 * 为什么要单独一层：headless 通道已被实测证明会篡改结论 ——
 *   · devicePixelRatio 恒为 1，而本机真实是 1.25（Windows 缩放）⇒ 像素预算低估 1.56 倍；
 *   · 无真实 vsync/前台焦点 ⇒ 同一脚本两轮 rAF 空窗 142ms vs 1568ms，Alt 档 0.051 定性不了；
 *   · 取图必须打 preserveDrawingBuffer 补丁 ⇒ 呈现路径被动过。
 * 于是把「用哪个浏览器取证」抽成可切换的三层通道，并强制每轮把通道身份连同环境卡一起落盘。
 *
 * 三层（优先级从高到低）：
 *   PROBE_CDP=http://127.0.0.1:9222  接管你自己开着的 Chrome（真实登录态/GPU/缩放/焦点）
 *       启动命令（Chrome 136+ 必须给非默认 profile，否则端口被忽略）：
 *       "C:\Program Files\Google\Chrome\Application\chrome.exe" ^
 *         --remote-debugging-port=9222 --user-data-dir="D:\chrome-cdp-profile" --no-first-run
 *   PROBE_HEADED=1                   真窗口 Playwright（真实 vsync + 真实 OS DPR，独立 profile）
 *   （都不设）                        headless 兜底：只允许同机位/同缓冲的相对 A/B
 *
 * 用法：import { openProbePage } from './_browser_channel.mjs'
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

export const REAL_GPU_ARGS = [
  '--use-gl=angle', '--use-angle=d3d11', '--ignore-gpu-blocklist', '--disable-gpu-sandbox',
];

/** 通道身份：每一轮取证都要把它写进报告，绝对值能不能外推由它决定 */
export function channelKind() {
  if (process.env.PROBE_CDP) return 'cdp';
  if (process.env.PROBE_HEADED) return 'headed';
  return 'headless';
}

/**
 * 打开一个可用于取证的页面。
 * cdp 通道：在已登录上下文里**新开标签页**，绝不接管/改写用户当前那个页面。
 * headed 通道：viewport:null ⇒ 交给真实窗口与 OS 缩放（DPR 不再被钉成 1）。
 */
/** 清理遗留的 run-* profile（异常退出不会执行 close）：只删 7 天前的，绝不碰 base profile */
function pruneStaleRunProfiles(baseProfile) {
  try {
    if (!fs.existsSync(baseProfile)) return;
    const cut = Date.now() - 7 * 24 * 3600 * 1000;
    for (const name of fs.readdirSync(baseProfile)) {
      if (!name.startsWith('run-')) continue;
      const dir = `${baseProfile}/${name}`;
      try {
        if (fs.statSync(dir).mtimeMs < cut) fs.rmSync(dir, { recursive: true, force: true });
      } catch { /* 被占用就跳过，下一轮再试 */ }
    }
  } catch { /* 清理失败不影响探针 */ }
}

export async function openProbePage({ url, viewport = { width: 1680, height: 950 } } = {}) {
  const kind = channelKind();
  const logs = [];
  let browser;
  let context;
  let ownsBrowser = true;
  let profDir = '';        // headed 通道的"每轮独立 profile"目录（close 时清掉，见下）

  if (kind === 'cdp') {
    browser = await chromium.connectOverCDP(process.env.PROBE_CDP);
    ownsBrowser = false;                      // 用户的浏览器：只关自己开的页，不关进程
    context = browser.contexts()[0] || (await browser.newContext());
  } else if (kind === 'headed') {
    // ★ 每轮独立 profile：真窗口是「人也会碰」的通道。复用同一个 user-data-dir 时，只要还有
    //   同名实例活着，新 Chrome 会把请求转接给旧实例然后自己退出 ⇒ Playwright 报
    //   「Target page/context/browser has been closed」，长得跟 GPU 崩溃一模一样（本轮就撞上了）。
    //   宁可每轮重新登录一次，也不要这种会被错归因的假崩溃。
    const baseProfile = process.env.PROBE_PROFILE || 'D:/HBuilderProjects/web3D/outputs/_probe/cdp-profile';
    pruneStaleRunProfiles(baseProfile);
    const profile = process.env.PROBE_PROFILE_SHARED === '1'
      ? baseProfile
      : `${baseProfile}/run-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`;
    if (process.env.PROBE_PROFILE_SHARED !== '1') profDir = profile;
    fs.mkdirSync(profile, { recursive: true });
    // ★ 必须显式给窗口尺寸：不设的话 Chrome 从持久化 profile 里恢复上次那扇 ~1038×802 的小窗，
    //   编辑器左右两栏被响应式规则折叠成 24px ⇒ 右栏换内容的延迟（panelMs）根本测不到。
    //   尺子塌了比读数难看的危害大，所以把「首屏可用宽度」当成通道契约的一部分。
    const winSize = process.env.PROBE_WINDOW_SIZE || '1680,980';
    browser = await chromium.launchPersistentContext(profile, {
      headless: false,
      channel: process.env.PROBE_BROWSER || 'chrome',
      viewport: null,                          // ★ 真实窗口尺寸 + 真实 OS DPR
      args: [...REAL_GPU_ARGS, '--enable-gpu-rasterization', '--ignore-gpu-blocklist',
        '--no-first-run', '--no-default-browser-check',
        `--window-size=${winSize}`, '--window-position=0,0'],
    });
    context = browser;                         // persistent context 本身就是 context
  } else {
    browser = await chromium.launch({ args: [...REAL_GPU_ARGS, '--enable-unsafe-swiftshader'] });
    context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  }

  const page = await context.newPage();
  const openedAt = Date.now();
  page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
  page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
  // ★ 存活诊断：真窗口通道的页可能被人关掉、也可能渲染进程崩，两类原因以前都只报
  //   「closed」，导致把通道故障当成被测对象的崩溃。现在记下死亡时刻与原因，抛错时一并给出。
  page.on('close', () => { page.__diedAt = Date.now() - openedAt; });
  page.on('crash', () => { page.__crashedAt = Date.now() - openedAt; logs.push('[crash] 渲染进程崩溃'); });
  browser.on?.('disconnected', () => logs.push('[disconnected] 浏览器连接断开'));

  // 绘制缓冲补丁只在 headless 兜底通道打：真浏览器里一律用 page.screenshot() 取图，
  // 不为了取像素去改呈现路径（这是本轮定下的纪律）。
  if (kind === 'headless' || process.env.PROBE_PDB === '1') {
    await page.addInitScript(() => {
      const orig = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, attrs) {
        if (type === 'webgl2' || type === 'webgl') {
          return orig.call(this, type, Object.assign({}, attrs, { preserveDrawingBuffer: true }));
        }
        return orig.call(this, type, attrs);
      };
    });
  }

  const close = async () => {
    await page.close().catch(() => {});
    if (ownsBrowser) await browser.close().catch(() => {});
    else await browser.close().catch(() => {});   // connectOverCDP 的 close 只断开连接，不杀进程
    // ★ 每轮独立 profile 用完即删：一个 Chrome profile 可达 300~850MB，历史曾累积到 77GB（用户 2026-11-12 反馈）。
    //   需要保留现场时设 PROBE_KEEP_PROFILE=1（排查 profile 相关问题时）。
    if (profDir && process.env.PROBE_KEEP_PROFILE !== '1') {
      for (let i = 0; i < 3; i += 1) {
        try { fs.rmSync(profDir, { recursive: true, force: true, maxRetries: 2 }); break; }
        catch { await new Promise((r) => setTimeout(r, 500)); }
      }
    }
  };

  return { kind, browser, context, page, logs, ownsBrowser, close };
}

/**
 * 等引擎**真正**就绪（2026-10-31 用户要求）：loaded 只是首帧可用，
 * 186MB 高斯还在流式加载，此刻画面稀、帧率低，测出来的行走/速度结论会被污染。
 *
 * 判据：`state.loaded` + 文件进度 100 → 再等 rAF 帧间隔稳定（中位数 ≤ targetDt 秒）
 * → 最后**停留 settleMs** 让 LOD 补齐。若机器本身跑不到该帧率（大场景真实 5fps），
 * 等满 maxWaitMs 后照常返回，并把实测帧间隔一并给出（调用方要在结论里标注低帧率）。
 */
export async function awaitEngineSettled(frame, { settleMs = 5000, maxWaitMs = 180000, targetDt = 0.12 } = {}) {
  await frame.waitForFunction(() => {
    const g = window.__wbGlobal && window.__wbGlobal();
    return !!(g && g.state && g.state.loaded
      && (g.state.progress == null || g.state.progress >= 99));
  }, null, { timeout: maxWaitMs, polling: 1000 });
  const t0 = Date.now();
  let median = 1;
  while (Date.now() - t0 < maxWaitMs) {
    const dts = await frame.evaluate(() => new Promise((res) => {
      const ts = [];
      let n = 0;
      const tick = (t) => {
        ts.push(t);
        if (++n < 40) requestAnimationFrame(tick); else res(ts);
      };
      requestAnimationFrame(tick);
    }));
    const d = dts.slice(1).map((t, i) => (t - dts[i]) / 1000).sort((a, b) => a - b);
    median = d[Math.floor(d.length / 2)] || 1;
    if (median <= targetDt) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  await new Promise((r) => setTimeout(r, settleMs));
  return { medianFrameDt: +median.toFixed(3), waitedMs: Date.now() - t0 };
}

/** 编辑器页登录 + 等真高斯渐现完成（三条通道共用同一段判据） */
export async function gotoComposerAndAwaitSplat({ page, logs, url, timeoutSec = 240 }) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(3000);
  const quick = page.getByRole('button', { name: /快速登录/ });
  if ((await quick.count()) > 0 || page.url().includes('/admin/login')) {
    await quick.first().click({ timeout: 15000 }).catch(() => {});
    for (let i = 0; i < 30; i += 1) {
      await page.waitForTimeout(500);
      if (!page.url().includes('/admin/login')) break;
    }
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
  }
  for (let i = 0; i < timeoutSec; i += 1) {
    try {
      await page.waitForTimeout(1000);
    } catch (e) {
      assertAlive(page, `载入渐现(${i}s)`);
      throw e;
    }
    if (logs.some((l) => l.includes('真高斯渐现完成'))) return true;
  }
  return false;
}

/** 页面是否还活着；死了就把「活了多久 / 是否崩过」摊开，别让它长得像被测对象的 bug */
export function assertAlive(page, stage) {
  if (!page.isClosed()) return;
  throw new Error(`页面在 ${stage} 阶段已关闭（存活 ${page.__diedAt ?? '?'}ms，crash=${page.__crashedAt ? 'yes' : 'no'}）——本轮数据无效`);
}

/**
 * 现场自测采集器（RUM 化）：把「谁让这一帧慢」的归因搬到页面内部，
 * 这样即使探针在远端，读数也来自那台机器的真实合成器/GPU。
 *   · LoAF（Chrome 123+）：duration / renderStart / blockingDuration / scripts[].invoker
 *   · rAF 节奏：真实 vsync 下的帧间隔分布
 *   · glFinishMs：一次 gl.finish() 的等待时长 ≈ 当时 GPU 队列积压（帧生产饥饿的直接读数）
 */
export async function installFidelityCollector(page) {
  await page.evaluate(() => {
    const W = window;
    W.__fid = { loaf: [], longTasks: [] };
    try {
      const po = new PerformanceObserver((l) => {
        for (const e of l.getEntries()) {
          if (W.__fid.loaf.length < 200) {
            W.__fid.loaf.push({
              dur: +e.duration.toFixed(1),
              render: e.renderStart ? +(e.duration - (e.renderStart - e.startTime)).toFixed(1) : null,
              blocking: +(e.blockingDuration ?? 0).toFixed(1),
              // ★ 归因必须带 sourceURL/sourceFunctionName：只记 invoker 的话，
              //   「setTimeout 里那 55ms 是谁」还是查不到（真机首轮就卡在这一步）。
              scripts: (e.scripts || []).slice(0, 5).map((s) => ({
                invoker: s.invoker || null,
                type: s.invokerType || null,
                dur: +(s.duration || 0).toFixed(1),
                fn: s.sourceFunctionName || null,
                src: s.sourceURL ? String(s.sourceURL).split('/').slice(-1)[0] : null,
              })),
            });
          }
        }
      });
      po.observe({ type: 'long-animation-frame', buffered: true });
      W.__fid.loafSupported = true;
    } catch { W.__fid.loafSupported = false; }
    try {
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) if (W.__fid.longTasks.length < 100) W.__fid.longTasks.push(+e.duration.toFixed(1));
      }).observe({ type: 'longtask', buffered: true });
    } catch { /* 无 longtask 支持 */ }
    W.__fidSampleRaf = (ms) => new Promise((res) => {
      const gaps = [];
      let last = performance.now();
      const t0 = last;
      const tick = () => {
        const now = performance.now();
        gaps.push(+(now - last).toFixed(1)); last = now;
        if (now - t0 < ms) requestAnimationFrame(tick);
        else { gaps.shift(); res(gaps); }
      };
      requestAnimationFrame(tick);
    });
    // ★ 连续 rAF 记录器（替代分段 __fidSampleRaf）：分段版每段都要一次 Node→页面 RPC，
    //   手势期间等于每 60ms 插一次远端停顿，测到的节奏混着探针自己的开销。
    //   现改为页面内全程记录，手势结束一次性回读 ⇒ 输入用真实可信事件，读数无 RPC 污染。
    //
    // ★★ 同时记账「这一帧到底有没有向 GPU 提交绘制」：应用侧的 paints / skipped / locked
    //   只能说明渲染门怎么判，说明不了像素有没有出画——异步通道（spark.update 回调里出画）
    //   根本不计进 stalePaint 那个计数器（实测 maxPaintGap 939ms 到底是「没画」还是「画了没记账」
    //   光看应用计数器分不出来）。于是在 GL 入口数 draw call：0 次绘制 = 这一帧用户啥也没看见。
    if (!W.__fidDrawHooked) {
      W.__fidDrawHooked = true;
      W.__fidDraw = { cur: 0 };
      for (const Proto of [window.WebGL2RenderingContext, window.WebGLRenderingContext]) {
        if (!Proto?.prototype) continue;
        for (const m of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']) {
          const orig = Proto.prototype[m];
          if (typeof orig !== 'function' || orig.__fidWrapped) continue;
          const wrapped = function (...args) { W.__fidDraw.cur += 1; return orig.apply(this, args); };
          wrapped.__fidWrapped = true;
          Proto.prototype[m] = wrapped;
        }
      }
    }
    W.__fidRafStart = () => {
      W.__fidRaf = { gaps: [], t: [], draws: [], running: true, pm: 0, wheel: 0 };
      let last = performance.now();
      const t0Global = last;
      const tick = () => {
        if (!W.__fidRaf.running) return;
        const now = performance.now();
        W.__fidRaf.gaps.push(+(now - last).toFixed(1));
        W.__fidRaf.t.push(+(now - t0Global).toFixed(0));
        W.__fidRaf.draws.push(W.__fidDraw.cur);
        W.__fidDraw.cur = 0;
        last = now;
        requestAnimationFrame(tick);
      };
      if (!W.__fidPointerHooked) {
        W.__fidPointerHooked = true;
        const count = (type) => (e) => {
          if (!W.__fidRaf || !W.__fidRaf.running) return;
          if (type === 'pm') W.__fidRaf.pm += 1; else W.__fidRaf.wheel += 1;
          void e;
        };
        document.addEventListener('pointermove', count('pm'), true);
        document.addEventListener('wheel', count('wheel'), true);
      }
      requestAnimationFrame(tick);
      return true;
    };
    W.__fidRafStop = () => {
      if (!W.__fidRaf) return null;
      W.__fidRaf.running = false;
      const rec = W.__fidRaf;
      const g = rec.gaps.slice(1);            // 首段是启动间隔，不计入
      const dz = rec.draws.slice(1);          // 与 gaps 同索引对齐
      const sum = g.reduce((a, b) => a + b, 0);
      const sorted = g.slice().sort((a, b) => a - b);
      // 最长「零绘制连续段」：这段时间画布上是静止的旧像素，用户看到的就是一次冻结
      let streak = 0; let best = 0; let bestFrom = 0; let curFrom = 0;
      for (let i = 0; i < dz.length; i += 1) {
        if (dz[i] === 0) { if (streak === 0) curFrom = i; streak += 1; if (streak > best) { best = streak; bestFrom = curFrom; } }
        else streak = 0;
      }
      const presented = dz.filter((v) => v > 0).length;
      // ★ presentedHz 一律用「间隔之和」当分母，不用时间戳数组：真机里时间戳口径出过
      //   负数（-119.4Hz）——绝对时钟一旦被浏览器换基，整列读数是废的；间隔之和自洽。
      const blankSpan = (from, len) => +g.slice(from, from + len).reduce((a, b) => a + b, 0).toFixed(1);
      return {
        n: g.length,
        spanMs: +sum.toFixed(1),
        hz: sum > 0 ? +(1000 / (sum / g.length)).toFixed(1) : null,
        median: sorted[Math.floor(sorted.length / 2)] ?? null,
        p95: sorted[Math.floor(sorted.length * 0.95)] ?? null,
        max: sorted[sorted.length - 1] ?? null,
        over50: g.filter((v) => v > 50).length,
        over100: g.filter((v) => v > 100).length,
        pointermove: rec.pm, wheel: rec.wheel,
        gaps: g.slice(0, 240),
        draws: dz.slice(0, 240),
        // ★ 出画节奏（真正「有新像素」的帧）才是体验；rAF 节奏只是显示器的邀请
        presentedFrames: presented,
        presentedHz: sum > 0 ? +(presented / (sum / 1000)).toFixed(1) : null,
        zeroDrawFrames: dz.length - presented,
        maxBlankStreak: best,
        // 空窗时长 = 这段连续零绘制各自区间的间隔之和（draws[i] 记的是「上一帧到这一帧之间」
        // 提交了几次绘制；0 次就意味着这 gaps[i] 毫秒里屏幕还是旧像素）
        maxBlankMs: best > 0 ? blankSpan(bestFrom, best) : 0,
        maxBlankAtMs: best > 0 ? +g.slice(0, bestFrom).reduce((a, b) => a + b, 0).toFixed(1) : null,
      };
    };
    W.__fidGlFinishMs = () => {
      const c = [...document.querySelectorAll('canvas')].sort((a, b) => b.width * b.height - a.width * a.height)[0];
      const gl = c && (c.getContext('webgl2') || c.getContext('webgl'));
      if (!gl) return null;
      const t = performance.now();
      gl.finish();
      return +(performance.now() - t).toFixed(2);
    };
  });
}

/** 环境卡 + 通道可信度：每轮探针开头调一次，末尾连同 restore 一起写进 report */
export async function readFidelityCard(page) {
  const kind = channelKind();
  return page.evaluate((ch) => {
    const cs = [...document.querySelectorAll('canvas')];
    const main = cs.sort((a, b) => b.width * b.height - a.width * a.height)[0];
    let gpu = null; let timerQ = null; let glVersion = null;
    if (main) {
      const gl = main.getContext('webgl2') || main.getContext('webgl');
      if (gl) {
        glVersion = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext ? 'webgl2' : 'webgl1';
        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        if (dbg) gpu = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL));
        timerQ = {
          webgl2: !!gl.getExtension('EXT_disjoint_timer_query_webgl2'),
          webgl1: !!gl.getExtension('EXT_disjoint_timer_query'),
        };
      }
    }
    const r = main ? main.getBoundingClientRect() : null;
    return {
      channel: ch,
      dpr: window.devicePixelRatio,
      inner: [innerWidth, innerHeight],
      screen: [screen.width, screen.height],
      visibility: document.visibilityState,
      hasFocus: document.hasFocus(),
      canvasCss: r ? [Math.round(r.width), Math.round(r.height)] : null,
      drawingBuffer: main ? [main.width, main.height] : null,
      canvasCount: cs.length,
      glVersion, gpu, timerQueryExt: timerQ,
      loafSupported: window.__fid ? window.__fid.loafSupported ?? null : null,
      // 可信度判据：绝对清晰度要真实 DPR；绝对帧时要前台 + 真 vsync
      allowAbsolutePixels: ch !== 'headless' && window.devicePixelRatio > 1,
      allowAbsoluteTiming: ch !== 'headless' && document.visibilityState === 'visible',
    };
  }, kind);
}
