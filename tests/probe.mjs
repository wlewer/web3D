/**
 * probe.mjs —— showcase「网格→海报→L1-L4 揭幕」闭环验收·全局唯一标准探针（2026-10-18 整合）
 *
 * 本文件替代（已废弃，勿再用）：
 *   - tests/probe-closed-loop.mjs  ← 机位比 r + 像素裁剪 + octree 取证
 *   - tests/probe-timeline-1017.mjs ← 时间线 + 缓存命中/双倍下载
 *   - tests/probe-verify-fix.mjs    ← 网格稳定性 + 坏镜头拦截
 * 三者能力全部并入本文件，今后所有 showcase 闭环问题**只用这一支探针**，避免换探针折腾。
 *
 * 覆盖（一次运行）：
 *  G1 网格卡片 src 8s 稳定性（无兜底迟到 reload → 黑卡根因已消）
 *  G2 网格 src 无撑爆 camera=（坏保存镜头被拦截 → 引擎自动取景）
 *  C1 弹窗 src 无坏 camera=
 *  C2 机位比 r = d / sceneBound.halfLen：r>8 萎缩 / r<0.35 内部碎片 / 1.2~4 健康
 *  C3 像素（裁剪到 iframe）：litRatio / bboxFrac（headless 仅参考，真机才定论帧级画质）
 *  C4 时序：首个数据请求 / revealPoster / 海报撤除 / count@揭幕（黑屏闸门：撤除时 count=0 ⇒ 黑屏）
 *  C5 缓存命中：webp/瓦片 fromCache + 同一文件名重复请求（双倍下载 ⇒ 预热未复用）
 *  C6 LOD 取景紧凑化取证（octree 资源内省 + 取景紧凑化日志）
 *  --cache2：同模型开两次，判「首次慢/二次快」（浏览器 HTTP 缓存），直接回答用户疑问
 *
 * 用法：node tests/probe.mjs 模型名1 模型名2 ... [--all] [--cache2] [--list]
 *       node tests/probe.mjs --model-cache          # 底模跨挂载缓存闭环（2026-10-25）：
 *         「每次进编辑器都重新渲染画布」根因验证 —— 首次进发请求 / 跳走保留 / 二次进零请求+命中缓存
 *       node tests/probe.mjs --cam-drag             # 镜头拖拽灵敏度闭环（2026-10-25）：
 *         拖 1cm 应 ~3° 而非绕大半圈；rotateSpeed 是否真生效；切工具是否重建场景
 *       node tests/probe.mjs --sc-diag [sceneId]   # 场景编排器/前台诊断（2026-10-25）：
 *         ④ 拖面板 gizmo → 底模 wrapper/相机/选中链路四路 diff（「拖展签拉动底模」取证）
 *         ③ manifest panels 锚点 Y vs 底模分位数地板（「面板悬空/在地下」量化）
 *         ② 前台标注锚点近旁 THREE 对象清单 + 徽章纹理采样 + DOM 命中（「蓝色小圆点」识别）
 * 截图留档：tests/data/closed-loop/<模型名>/*.png（tests/data 归一口径）
 */
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { mkdirSync } from 'fs';
import { readFile } from 'fs/promises';

const ARGS = process.argv.slice(2);
// ★ 2026-10-20 新增 `--dur=N`：把面板档位（localStorage['wb:fxdur']）先写入再打开模型，
//   用于验证「面板显示 N 秒 ⇔ 实际 L1→L4 墙钟总时长」是否对齐（用户第 3 问的口径闸门）。
//   写法与面板/m18/m27 完全同源（同一个 localStorage key，不做第二套传递）。
const _durArg = ARGS.find(a => a.startsWith('--dur='));
const FLAGS = { all: ARGS.includes('--all'), cache2: ARGS.includes('--cache2'), list: ARGS.includes('--list'), dbl: ARGS.includes('--dbl'), scDiag: ARGS.includes('--sc-diag'), camDrag: ARGS.includes('--cam-drag'), modelCache: ARGS.includes('--model-cache'), sensFlow: ARGS.includes('--sens-flow'), dur: _durArg ? Number(_durArg.split('=')[1]) : 0 };
const NAMES = ARGS.filter(a => !a.startsWith('-'));
const POLL_MS = 300, MAX_MS = 90000, OUT_ROOT = 'tests/data/closed-loop';

// ── 观赏性时间线分析（逻辑态驱动，headless 下比像素 luminance 可靠）──
//   非LOD 走 __wbPhase（逐帧渲染态：phase/revealK/tone/skelScale/colorMix）；
//   LOD    走 __wbOctreeFx.state()（phase/progress/tone/skelScale/colorMix）。
//   返回：相位时长表、开屏写实闪现、切换写实闪现、切换是否退回 L1、L1 最短观赏是否达标。
function analyzeTimeline(samples, posterGone, fadeStart, switchT) {
  const out = { route: null, segs: [], L1ms: null, openIdleReveal: false, switchFlash: false, switchRestartL1: false, switchMaxToneFirst1s: null };
  // 选路线：优先有 oct 的（LOD），否则 skel/wbPhase（非LOD）
  const useOct = samples.some(s => s.oct && s.oct.phase);
  const useSkel = samples.some(s => s.wbPhase && s.wbPhase.phase);
  if (!useOct && !useSkel) return out;
  out.route = useOct ? 'LOD' : 'non-LOD';
  const getPhase = s => { let p = useOct ? (s.oct && s.oct.phase) : (s.wbPhase && s.wbPhase.phase); if (p === 'off') p = 'idle'; return p; };
  const getTone = s => useOct ? (s.oct && typeof s.oct.tone === 'number' ? s.oct.tone : null) : (s.wbPhase && typeof s.wbPhase.tone === 'number' ? s.wbPhase.tone : null);
  let prev = null, prevT = null;
  for (const s of samples) {
    const ph = getPhase(s); if (!ph) continue;
    if (ph !== prev) {
      if (prev != null && prevT != null) out.segs.push({ phase: prev, from: prevT, to: s.t, dur: s.t - prevT });
      // L1 时长（首段 L1）
      if (ph === 'L1' && prev && (prev === 'idle' || prev === 'L2')) { /* L1 起点记录见下 */ }
      if (prev === 'L1' && out.L1ms == null) out.L1ms = s.t - prevT;
      prev = ph; prevT = s.t;
    }
    // 开屏写实闪现：海报已撤(posterGone)但相位仍 idle（引擎原生全量写实）⇒ 写实直接暴露
    if (posterGone != null && s.t >= posterGone && ph === 'idle') out.openIdleReveal = true;
  }
  // 切换写实闪现 + 退回 L1：看 switchT 之后的窗口
  // ★ 排除切换动作延迟 + 切换前残留 L4 写实帧（前 500ms 不可信）；看切换后近 1s 写实度是否回落。
  //   correct（修复后）= 切换后跌到尘态（revealK/progress<0.95）；bug=始终满写实冻结 ⇒ 闪现。
  //   ⚠ headless 软渲染首帧延迟 + stall 补偿会把四层时间轴拉伸，本指标仅作「是否回落」的相对判据，
  //     最终以真机为准；但「写实度始终不回落」在两种环境下都指向同一 bug（冻结在写实满模）。
  if (switchT != null) {
    // ★ 切换后整段观测（含 headless 软渲染低帧率延迟）：只要尘态出现过即说明修复逻辑生效
    //   （真机更快），全程≥0.95 不回落才是真 bug（冻结在写实满模）。
    const win = samples.filter(s => s.t >= switchT + 500);
    let minReveal = Infinity, sawL1 = false;
    for (const s of win) {
      const rv = useOct ? (s.oct && typeof s.oct.progress === 'number' ? s.oct.progress : null)
                        : (s.wbPhase && typeof s.wbPhase.revealK === 'number' ? s.wbPhase.revealK : null);
      if (rv != null && rv < minReveal) minReveal = rv;
      if (getPhase(s) === 'L1') sawL1 = true;
    }
    out.switchMinReveal = isFinite(minReveal) ? +minReveal.toFixed(3) : null;
    out.switchFlash = isFinite(minReveal) && minReveal >= 0.95;
    out.switchRestartL1 = sawL1;
  }
  return out;
}

// ── 跨 frame 触发图案切换（FX 面板在引擎 iframe 文档内）──
async function doPatternSwitch(page) {
  return page.evaluate(() => {
    try {
      const fr = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='))
        .sort((a, b) => b.getBoundingClientRect().width * b.getBoundingClientRect().height - a.getBoundingClientRect().width * a.getBoundingClientRect().height)[0];
      const d = fr && fr.contentDocument; if (!d) return { err: 'no iframe doc' };
      const btn = d.querySelector('#wb-fx-btn'); if (!btn) return { err: 'no fx btn' };
      btn.click();
      const pop = d.querySelector('#wb-fx-pop');
      const cards = [...(pop ? pop.querySelectorAll('button[data-fx]') : [])].filter(b => !b.classList.contains('wb-fx-off'));
      const target = cards.find(b => !b.classList.contains('wb-fx-on')) || cards[1] || cards[0];
      if (!target) return { err: 'no pattern card' };
      const key = target.getAttribute('data-fx');
      target.click();
      return { clickedKey: key };
    } catch (e) { return { err: String(e).slice(0, 80) }; }
  }).catch(e => ({ err: String(e).slice(0, 80) }));
}
mkdirSync(OUT_ROOT, { recursive: true });

// 跨函数共享的日志/时间缓冲（模块级，供 gridChecks/modalRun/main 共用）
const logsRef = [], T0Ref = { t: 0, capture: false };

const VERDICT = [];
const log = (...a) => console.log(...a);

// ── 服务器预检（避免无意义的长时间超时）──
async function serverUp() {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 4000);
    const r = await fetch('http://127.0.0.1:5173/showcase', { signal: ctrl.signal });
    clearTimeout(t);
    return r.ok;
  } catch { return false; }
}

async function listModels() {
  try {
    const r = await fetch('http://127.0.0.1:8000/api/v1/models/public?page=1&page_size=100');
    const j = await r.json();
    const arr = j.data || j.items || [];
    log(`库内模型（${arr.length}）：`);
    for (const m of arr) {
      const u = (m.streamUrl || m.stream_url || '');
      const kind = /lod-meta/i.test(u) ? 'LOD' : (/sog|stream/i.test(u) ? 'SOG/流式' : '其他');
      log('  -', m.name, `【${kind}】`, u.slice(-50));
    }
  } catch (e) { log('列出模型失败（后端 8000 不通）：', e.message.slice(0, 60)); }
}

// ── 像素分析（裁剪到 iframe 区域，否则页面 UI 污染 bbox/lit）──
function pixelAnalyze(path, rect, png) {
  const cx0 = rect ? Math.max(0, Math.round(rect.x)) : 0, cy0 = rect ? Math.max(0, Math.round(rect.y)) : 0;
  const cx1 = rect ? Math.min(png.width, Math.round(rect.x + rect.w)) : png.width;
  const cy1 = rect ? Math.min(png.height, Math.round(rect.y + rect.h)) : png.height;
  let lit = 0, minx = cx1, maxx = cx0, miny = cy1, maxy = cy0, sum = 0, n = 0;
  for (let y = cy0; y < cy1; y += 2) for (let x = cx0; x < cx1; x += 2) {
    n++;
    const i = (y * png.width + x) * 4;
    const l = 0.299 * png.data[i] + 0.587 * png.data[i + 1] + 0.114 * png.data[i + 2];
    sum += l;
    if (l > 14) { lit++; if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y; }
  }
  const litRatio = n ? lit / n : 0;
  const bboxArea = lit > 50 ? ((maxx - minx) * (maxy - miny)) / ((cx1 - cx0) * (cy1 - cy0)) : 0;
  return { litRatio: +litRatio.toFixed(4), bboxFrac: +bboxArea.toFixed(4), meanLuma: +(sum / (n || 1)).toFixed(1) };
}

// ── 网格卡片 src 稳定性 + 坏镜头拦截（G1/G2）──
async function gridChecks(page, name) {
  const loc = page.getByText(name, { exact: false }).first();
  if (await loc.count() === 0) return { ok: false };
  await loc.scrollIntoViewIfNeeded().catch(() => {});
  await page.waitForTimeout(400);
  await loc.hover({ force: true }).catch(() => {});
  await page.waitForTimeout(4000);
  const grab = async () => {
    for (const f of await page.$$('iframe')) {
      const s = await f.getAttribute('src').catch(() => null);
      if (s && s.includes('noui=1')) return s;
    }
    return null;
  };
  // ★ 预览 iframe 懒挂载：悬浮后轮询最多 5s 抓取（原只等 400ms 一锤子 ⇒ 长期误报「未捕获」）
  let g1 = null;
  for (let i = 0; i < 10 && !g1; i++) { g1 = await grab(); if (!g1) await page.waitForTimeout(500); }
  if (!g1) return { ok: false };
  await page.waitForTimeout(8000); // 兜底迟到窗口（旧 bug 在此 reload）
  const g2 = await grab();
  return {
    ok: true,
    stable: g2 === g1,
    hasBadCam: /[?&]camera=/.test(g1),
    src: g1,
  };
}

// ── 弹窗闭环采集（C1-C6）──
async function modalRun(page, name, dir) {
  const net = [];
  let T0 = 0, firstDataT = null, dupUrls = {};
  const onResp = r => {
    if (!T0) return;
    const u = r.url();
    const cleanU = u.split('?')[0]; // 去掉查询串，否则带 ?v=cache 的瓦片/SOG 请求会被 $ 锚点漏判，导致首数据时刻与双倍下载检测失效
    if (/\.(webp|ply|sog)$/i.test(cleanU) && !/meta\.json$|api\//.test(u)) {
      if (firstDataT === null) firstDataT = Date.now() - T0;
      // ★ 去重键用【完整路径】(去掉查询串)，不能用 basename：LOD 瓦片是节点前缀路径
      //   (node0/means_l.webp、node1/means_l.webp…)，按 basename 折叠会误判为「双倍下载」。
      dupUrls[cleanU] = (dupUrls[cleanU] || 0) + 1;
      let fromCache = false; try { fromCache = r.fromCache(); } catch {}
      net.push({ t: Date.now() - T0, u: cleanU, fromCache });
    }
  };
  page.on('response', onResp);

  // 点开卡片
  // ★ 2026-10-19 滚动容器修正：闭环规范契约「网格滚动容器是 .app-main 不是 body」——
  //   旧实现只 window.scrollTo ⇒ 深页模型（分页 24/页）永远不加载 ⇒「网格里没找到卡片」。
  //   现在同时滚 window + .app-main，并在滚到后再问一次（IntersectionObserver 哨兵异步取页）。
  const scrollGrid = async () => {
    await page.evaluate(() => {
      window.scrollTo(0, document.body.scrollHeight);
      const main = document.querySelector('.app-main');
      if (main) main.scrollTop = main.scrollHeight;
    }).catch(() => {});
  };
  let clicked = false;
  for (let i = 0; i < 40 && !clicked; i++) {
    const loc = page.getByText(name, { exact: false }).first();
    if (await loc.count() > 0) { await loc.scrollIntoViewIfNeeded().catch(() => {}); await page.waitForTimeout(500); await loc.click({ force: true }).catch(() => {}); clicked = true; break; }
    await scrollGrid();
    await page.waitForTimeout(700);
  }
  T0 = Date.now();
  if (!clicked) { page.off('response', onResp); return { err: '网格里没找到卡片' }; }

  const readState = () => page.evaluate(() => {
    try {
      // ★ 取【面积最大】的 content= iframe（=弹窗全屏窗）：网格悬浮预览 iframe 同样带
      //   content=，按 DOM 顺序取第一个可能命中预览窗（无引擎状态）⇒ 取证假 false/串味。
      const _all = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content=') && f.isConnected);
      // ★ 2026-10-20 多窗串味修复：弹窗重挂后旧 iframe 可能仍 connected 且面积并列，
      //   取到它会读到「已停摆的旧窗」（典型假象：m14 frames=0 却画面在更新）。
      //   优先只认 `checkVisibility()` 为真的窗（会穿透祖先 display:none/visibility:hidden）。
      const _vis = _all.filter(f => { try { return f.checkVisibility ? f.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : true; } catch { return true; } });
      const _cands = _vis.length ? _vis : _all;
      let fr = null, _area = -1;
      for (const f of _cands) { const rc = f.getBoundingClientRect(); const a = rc.width * rc.height; if (a >= _area) { _area = a; fr = f; } }
      const w = fr && fr.contentWindow;
      if (!w) return { iframe: false };
      const cam = w.__wbCam ? w.__wbCam() : null;
      // ★ 2026-10-20：iframe 自身可见性——display:none / visibility:hidden 会让该文档的
      //   rAF 停摆 ⇒ 引擎不渲染 ⇒ m13/m14/m15 的 frameUpdate 钩子不跑 ⇒ 四层永不推进
      //   ⇒ 父页「等相位」闸门只能等 12s 硬顶 ⇒ 用户看到的「海报占太久」。
      const _cs = getComputedStyle(fr);
      const frameVis = { d: _cs.display, v: _cs.visibility, o: _cs.opacity, cv: _cs.contentVisibility || '' };
      const sb = w.__wbSceneBound;
      const skel = w.__wbSkeleton && w.__wbSkeleton.state ? w.__wbSkeleton.state() : null;
      const oct = w.__wbOctreeFx && w.__wbOctreeFx.state ? (() => { try { return w.__wbOctreeFx.state(); } catch { return null; } })() : null;
      const phase = w.__wbPhase || null;   // 非LOD 逐帧渲染态（revealK/tone/skelScale/colorMix/phase）
      const el = document.querySelector('.sg-modal-poster');
      return {
        iframe: true, src: (fr.getAttribute('src') || ''), frameVis, cands: { all: _all.length, vis: _vis.length },
        cam: cam ? { d: cam.d, p: cam.p.map(v => +v.toFixed(2)) } : null,
        halfLen: sb && sb.halfExtents ? +sb.halfExtents.length().toFixed(2) : null,
        skel: skel ? { phase: skel.phase, count: skel.count, done: skel.done, hold: skel.hold, holdPainted: skel.holdPainted, el: skel.el, l1Ms: skel.l1Ms, spanMs: skel.spanMs } : null,
        // ★ 2026-10-20「海报占时」取证：活点数出口（m13 钩 assignSplatOffsets，早于 rebuilt）
        //   与 m13 阀门读数。用来分辨「海报久」到底是 ① 解码未完成（live 也 0） 还是
        //   ② m15 播种滞后（live>0 但 skel.count 仍 0 ⇒ 逻辑 bug，可修）。
        live: (typeof w.__wbLiveSplats === 'number') ? w.__wbLiveSplats : null,
        // ★ 2026-10-20「四层迟迟不起跑」根因取证：m17 是否捕获到 app / 强制出帧计数。
        //   appFound=false ⇒ 四层时间轴拿不到渲染帧 ⇒ 相位永远 idle（海报只能等硬顶）。
        loop: (() => { try { return w.__wbLoop ? { app: !!w.__wbLoop.appFound(), forced: w.__wbLoop.forced() } : null; } catch { return null; } })(),
        // ★ m14 时间轴真身（判 m17 的 fourLayerDone 到底怎么算的）+ 启用开关
        rev: (() => { try { const r = w.__wbReveal && w.__wbReveal.state ? w.__wbReveal.state() : null; return r ? { installed: r.installed, done: r.done, count: r.count, revealK: r.revealK, frames: r.frames, ms: r.ms } : null; } catch { return null; } })(),
        flags: { m14: w.__wbM14 === true, core: !!(w.__wbCore && w.__wbCore.enabled === true), oct: w.__wbOctreeRouteActive === true },
        // ★ m13 阀门真身（含 installed/reason）：installed=false 时 reason 直接指出
        //   「哪个引擎类不可见」——这是「四层对某条渲染路径空转」的唯一权威判据。
        prog: (() => {
          try {
            const P = w.__wbProgressive;
            if (!P) return null;
            const p = P.state ? P.state() : null;
            return { installed: (p && p.installed !== false), reason: P.reason || null, renderers: p ? p.renderers : null, lastCount: p ? p.lastCount : null, frames: p ? p.frames : null };
          } catch { return null; }
        })(),
        oct: oct ? { phase: oct.phase, progress: oct.progress, tone: oct.tone, skelScale: oct.skelScale, colorMix: oct.colorMix, wbFxOn: oct.wbFxOn, coarseReady: oct.coarseReady, count: oct.count, durTotalMs: oct.durTotalMs, l1WatchMs: oct.l1WatchMs, l1Ms: oct.l1Ms, spanMs: oct.spanMs, elapsed: oct.elapsed, speed: oct.speed } : null,
        wbPhase: phase ? { phase: phase.phase, revealK: phase.revealK, tone: phase.tone, skelScale: phase.skelScale, colorMix: phase.colorMix } : null,
        poster: el ? { fading: el.className.includes('--fading'), op: getComputedStyle(el).opacity, vis: getComputedStyle(el).visibility, dim: el.className.includes('--dimmed') } : null,
        rect: (() => { try { const r = fr.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; } catch { return null; } })(),
      };
    } catch (e) { return { iframe: false, err: String(e).slice(0, 60) }; }
  }).catch(() => ({ iframe: false }));

  const samples = [];
  let posterGone = null, fadeStart = null, fadeHiddenAt = null, shotDone = new Set(), diag = null, diagDone = false, countAtReveal = null;
  let prevPhase = null, finalT = null, switched = false, switchT = null, switchInfo = null;
  // ★ 2026-10-20 `--dbl`：tween 窗口内的第二次切换（P0 回归闸，见采样循环）
  let switched2 = false;
  const shotAt = {};   // tag → 真实采集时刻(相对点击)：主线程饥饿时截图远晚于标签名，必须记录真值
  const shot = async tag => { if (shotDone.has(tag)) return; shotDone.add(tag); shotAt[tag] = Date.now() - T0; try { await page.screenshot({ path: `${dir}/${tag}.png` }); } catch {} };
  // ★ C6 取证必须等 sceneBound 就绪(s.halfLen)才采：oct 状态对象(m27)注册即真，早于 m10 写
  //   __wbSceneBound ⇒ 非 LOD 模型在此窗口期会采到 sbExists:false 假象（2026-10-18 新鲜水果店实锤）。
  const runDiag = () => page.evaluate(() => {
    try {
          // ★★ 选窗口径**必须与 readState 完全同源**（仅 isConnected + 面积最大 ⇒ 会读到
          //   弹窗重挂后残留的旧窗，C6 与 P1b 就会各自读不同窗口 = 同一轮报告自相矛盾）。
          //   ⚠ 三处（readState / runDiag / countAtReveal）是刻意复制的同一段逻辑：
          //     page.evaluate 的函数体跑在浏览器上下文、无法共享外层闭包；用 eval 注入
          //     字符串会踩 CSP 风险（失败会让整支探针静默失效）。**改一处必须同步改三处。**
          const _all = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content=') && f.isConnected);
          const _vis = _all.filter(f => { try { return f.checkVisibility ? f.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : true; } catch { return true; } });
          const _cands = _vis.length ? _vis : _all;
          let fr = null, _area = -1;
          for (const f of _cands) { const rc = f.getBoundingClientRect(); const a = rc.width * rc.height; if (a >= _area) { _area = a; fr = f; } }
          const iw = fr && fr.contentWindow;
          if (!iw) return { err: 'no iframe win' };
          const r = iw.__wbOctreeFxLastRenderer && iw.__wbOctreeFxLastRenderer();
          const res = r && (r.resource || r._resource || (r.asset && r.asset.resource)) || null;
          return {
            sbExists: !!iw.__wbSceneBound,
            sbHalf: iw.__wbSceneBound ? +iw.__wbSceneBound.halfExtents.length().toFixed(2) : null,
            resType: res ? (res.constructor && res.constructor.name) : null,
            hasDataTree: !!(res && res.data && res.data.tree),
          };
        } catch (e) { return { err: String(e).slice(0, 80) }; }
  }).catch(e => ({ err: String(e).slice(0, 80) }));
  const t0 = Date.now();
  while (Date.now() - t0 < MAX_MS) {
    const s = await readState();
    const t = Date.now() - T0;
    // ★ 视觉让位时刻：海报 opacity 首次 <1（引擎内联淡出=合成器驱动=用户真实感知的「海报让位」）；
    //   posterGone(DOM卸载) 会被父页被解码饿死的 setTimeout 拖后数秒，不代表观感（2026-10-18 实锤）。
    if (fadeStart === null && s.poster && (s.poster.fading || (s.poster.op != null && parseFloat(s.poster.op) < 0.99))) fadeStart = t;
    // ★ CSS 延迟 visibility 收尾：淡出完后 ~300ms 图层应切 hidden（饥饿免疫，不等父页卸载定时器）
    if (fadeHiddenAt === null && s.poster && s.poster.vis === 'hidden') fadeHiddenAt = t;
    if (!diagDone && s.iframe && s.halfLen) {
      diagDone = true;
      diag = await runDiag();
    }
    if (s.poster === null && posterGone === null) {
      posterGone = t;
      countAtReveal = await page.evaluate(() => {
        try {
          // ★★ 选窗口径**必须与 readState 完全同源**（黑屏判定/C6/P1b 若各读一个窗口，
          //   同一轮报告会自相矛盾）。三处是刻意复制的同一段逻辑，改动请同步三处。
          const _all = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content=') && f.isConnected);
          const _vis = _all.filter(f => { try { return f.checkVisibility ? f.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : true; } catch { return true; } });
          const _cands = _vis.length ? _vis : _all;
          let fr = null, _area = -1;
          for (const f of _cands) { const rc = f.getBoundingClientRect(); const a = rc.width * rc.height; if (a >= _area) { _area = a; fr = f; } }
          const w = fr && fr.contentWindow;
          const stt = w && w.__wbSkeleton && w.__wbSkeleton.state ? w.__wbSkeleton.state()
            : (w && w.__wbOctreeFx && w.__wbOctreeFx.state ? w.__wbOctreeFx.state() : null);
          return stt ? { count: stt.count, coarseReady: stt.coarseReady, phase: stt.phase } : null;
        } catch { return null; }
      }).catch(() => null);
    }
    samples.push({ t, ...s });
    // ★ 相位关键帧截图（依逻辑状态触发，不依赖像素）
    const curPhase = (s.wbPhase && s.wbPhase.phase) || (s.oct && s.oct.phase) || null;
    if (curPhase && curPhase !== 'idle' && curPhase !== prevPhase) {
      if (curPhase === 'L1') await shot('L1');
      else if (curPhase === 'L2') await shot('L2');
      else if (curPhase === 'L3') await shot('L3');
      else if (curPhase === 'L4' || s.skel?.done || (s.oct && s.oct.progress >= 0.99)) await shot('L4');
      prevPhase = curPhase;
    }
    if (t > 2500) await shot('01-2.5s');
    if (fadeStart !== null && t >= fadeStart + 350) await shot('fadeEnd');
    if (posterGone !== null) {
      if (t >= posterGone + 200) await shot('02-reveal+0.2s');
      if (t >= posterGone + 1200) await shot('03-reveal+1.2s');
    }
    // ★ 终态判定（非LOD done / LOD progress≈1）⇒ 不再提前 break，继续采到终态稳定
    const finalReached = (s.skel && s.skel.done) || (s.oct && s.oct.progress != null && s.oct.progress >= 0.99);
    if (finalReached && finalT == null) finalT = t;
    // ★ 终态达成且稳态 ≥1.2s 后，自动触发一次图案切换，实测「是否写实闪现 / 是否退回 L1」
    if (finalReached && !switched && finalT != null && t >= finalT + 1200) {
      switched = true; switchT = t;
      switchInfo = await doPatternSwitch(page);
      log(`  [P-switch] 触发图案切换: ${JSON.stringify(switchInfo).slice(0, 120)}`);
    }
    // ★★ 2026-10-20 `--dbl` P0 回归闸：在主切换后 +1300ms（= 观察窗 1.2s 刚结束、
    //   补满 tween 正在跑的窗口）再切一次图案。这个时点专门检验
    //   「补满链被打断后是否仍有通往终态 1 的出口」——修复前会永久卡在 0.93~0.99。
    if (FLAGS.dbl && switched && !switched2 && switchT != null && t >= switchT + 1300) {
      switched2 = true;
      const sw2 = await doPatternSwitch(page);
      log(`  [P4b] tween 窗口内二次切换: ${JSON.stringify(sw2).slice(0, 100)}`);
    }
    // ★ 退出条件：终态后，已切换则多采 4500ms 看切换观感；未切换则终态后 1500ms 即可
    if (finalReached && (switched ? (switchT != null && t >= switchT + 4500) : (finalT != null && t >= finalT + 1500))) {
      await shot('04-final'); break;
    }
    if (t > MAX_MS) { await shot('04-final'); break; }
    await page.waitForTimeout(POLL_MS);
  }
  if (!diagDone) { diagDone = true; diag = await runDiag(); } // 兜底：极慢加载下循环结束仍未就绪也补采一次
  // 截图后等待一拍确保写入
  await page.waitForTimeout(300);
  page.off('response', onResp);

  // 像素：逐文件
  const px = {};
  const rect = samples.map(s => s.rect).find(r => r && r.w > 100);
  for (const f of shotDone) {
    try {
      const png = PNG.sync.read(await readFile(`${dir}/${f}.png`));
      px[f] = pixelAnalyze(`${dir}/${f}.png`, rect, png);
    } catch (e) { px[f] = { err: String(e).slice(0, 40) }; }
  }

  // 判定
  const settled = samples.filter(s => s.cam && s.halfLen).pop() || {};
  const r = settled.cam && settled.halfLen ? settled.cam.d / settled.halfLen : null;
  // ★★ 2026-10-19 判据修正（勿回退成「r<0.35 即 ❌」）：
  //   旧口径把 r<0.35 当「相机在模型内部 ⇒ 只见碎片」，但**同模型 A/B 实锤它是假阳性**：
  //     | 模型 | 放行保存机位(r<0.35) | 退回 auto-fit(r≈1.64) |
  //     | 叁月陶艺 r=0.09 | litRatio 0.973 / meanLuma 111.8 内景清晰 | 0.364 / 34.9 灰糊 |
  //     | 好八连   r=0.26 | litRatio 0.998 / meanLuma 150.4 展板可读 | 0.477 / 38.7 拉丝碎片 |
  //   ⇒ 内景/展馆类场景「相机在室内」本来就是正确取景，r 小只代表轨道距离相对取景盒小。
  //   ⇒ 机位质量不再由 r 单因子下结论：r 只保留「太远(>8) ⇒ 萎缩」这一条硬判定，
  //     近景一律放行，**画面好坏以 C3 像素指标（litRatio/bboxFrac/meanLuma）为准**。
  const camVerdict = r == null ? '无机位数据'
    : r > 8 ? `❌ 太远(r=${r.toFixed(1)}) ⇒ 萎缩一团`
    : r < 0.35 ? `✅ 正常(r=${r.toFixed(2)}，近景/内景；质量看 C3)`
    : `✅ 正常(r=${r.toFixed(2)})`;
  // ★ 黑屏闸门：以「海报刚撤除后的窗口」判，而非撤除那一瞬（LOD 的 octree state 在揭幕瞬间常返回 idle/0，是竞态不是真黑屏）
  const revealWin = posterGone != null ? samples.filter(s => s.t >= posterGone && s.t <= posterGone + 1500) : [];
  const contentAtReveal = revealWin.length ? revealWin.some(s => (s.skel?.count ?? 0) > 0 || s.oct?.coarseReady || (s.oct?.count ?? 0) > 0) : null;
  const blackScreen = posterGone != null && contentAtReveal === false;
  const srcCam = settled.src ? /[?&]camera=/.test(settled.src) : null;
  const revealLog = logsRef.find(l => /revealPoster/.test(l.m));
  const tightenLog = logsRef.find(l => /取景紧凑化/.test(l.m));
  const l1Log = logsRef.find(l => /L1 起跑/.test(l.m) || /四层链路可生效/.test(l.m));
  const dup = Object.entries(dupUrls).filter(([, c]) => c > 1);
  const cacheHits = net.filter(n => n.fromCache).length;
  // ★ 观赏性时间线分析（300ms 逻辑态驱动）
  const tl = analyzeTimeline(samples, posterGone, fadeStart, switchT);
  const L1ok = tl.L1ms == null ? null : (tl.L1ms >= 2500);  // L1 最短观赏（用户定稿 3s，放宽到 2.5s 容差）

  return {
    err: null, firstDataT, posterGone, fadeStart, fadeHiddenAt, r, camVerdict, srcCam, blackScreen, contentAtReveal,
    countAtReveal, net, px, diag, dup, cacheHits, revealLog, tightenLog, l1Log,
    settledSrc: settled.src, settledCam: settled.cam, halfLen: settled.halfLen, samples, shotAt,
    timeline: tl, L1ok, switchInfo,
  };
}

// ════════ 场景编排器/前台诊断（--sc-diag [sceneId]）════════
// 证据链对应 2026-10-25 用户三图：拖面板(图1→2) → 相机飞进模型+右栏跳回底模(图3)
const scDiag = async (page) => {
  // ── 登录拿 token ──
  await page.goto('http://127.0.0.1:5173/admin/scene-composer', { waitUntil: 'domcontentloaded', timeout: 40000 });
  if (await page.waitForSelector('input[type=password]', { timeout: 8000 }).then(x => !!x).catch(() => false)) {
    await page.fill('#login_username', 'admin');
    await page.fill('#login_password', 'Admin123456');
    await page.press('#login_password', 'Enter').catch(() => {});
    await page.waitForFunction(() => !document.querySelector('#login_password'), { timeout: 15000 }).catch(() => {});
  }
  const token = await page.evaluate(() => localStorage.getItem('access_token'));
  const authFetch = (url) => page.evaluate(async ({ url, token }) => {
    const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    return r.json();
  }, { url, token });

  // ── 选场景：未给 sceneId 时自动选第一个带 panels 的 ──
  let sceneId = NAMES[0] || null;
  if (!sceneId) {
    const list = await authFetch('http://127.0.0.1:8000/api/v1/scenes?page=1&page_size=50');
    const items = list.items || list.data || list || [];
    log(`[SC0] 场景共 ${items.length} 个，逐个查 panels...`);
    for (const s of items) {
      try {
        const d = await authFetch(`http://127.0.0.1:8000/api/v1/scenes/${s.id}`);
        const doc = d.data ?? d;
        const np = (doc.panels || []).length;
        if (np > 0) { sceneId = s.id; log(`[SC0] 选定 ${s.id}（${s.name || ''} panels=${np}）`); break; }
      } catch { /* skip */ }
    }
  }
  if (!sceneId) { log('[SC0] ❌ 没找到带面板的场景（也没给 sceneId）——④ 无法取证'); return; }

  // 文档真源（未发布场景也有）：panels / notes 都从 doc 取（manifest 只服务已发布）
  const dres = await authFetch(`http://127.0.0.1:8000/api/v1/scenes/${sceneId}`);
  const doc = dres.data ?? dres;
  const docPanels = doc.panels || [];
  const docNotes = [];
  for (const it of (doc.instances || [])) for (const n of (it.notes || [])) docNotes.push({ anchor: n.anchor, title: n.title, alias: it.alias || it.instanceId });
  log(`[SC0] doc: panels=${docPanels.length} notes=${docNotes.length} instances=${(doc.instances || []).length}`);

  const s38 = [];
  page.on('console', m => { const t = m.text(); if (/S3\.8|S3\.24|面板Gizmo/.test(t)) s38.push(t.slice(0, 200)); });

  // ── ④ 编辑器：等 3DGS/面板真正挂进场景（轮询 canvas 纹理网格），再选面板 → gizmo 拖拽 → 三路 diff ──
  await page.goto(`http://127.0.0.1:5173/admin/scene-composer?scene=${sceneId}`, { waitUntil: 'domcontentloaded', timeout: 40000 });
  await page.waitForSelector('canvas', { state: 'attached', timeout: 60000 });
  let panelHit = { err: 'poll not run' };
  {
    let found = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 150000) {   // 大 PLY/SOG 解码可达 ~110s：等到面板网格真挂进场景
      found = await page.evaluate(() => {
        const v = window.__viewer && window.__viewer.current; if (!v) return { err: 'no viewer' };
        const scene = v.getScene && v.getScene();
        if (!scene) return { err: 'no scene' };
        const cam = v.getCamera();
        const el = document.querySelector('canvas'); const r = el.getBoundingClientRect();
        let best = null;
        scene.traverse((o) => {
          const map = o.material && o.material.map;
          if (!o.isMesh || !map || !map.isTexture || !map.image || !map.image.width) return;
          const ws = o.getWorldScale(new o.position.constructor());
          if (ws.x < 0.5) return;                      // 面板 ≥0.5m（徽章更小）
          const wp = o.getWorldPosition(new o.position.constructor());
          const p = wp.clone().project(cam);
          if (p.z > 1) return;
          const cand = { world: [+wp.x.toFixed(2), +wp.y.toFixed(2), +wp.z.toFixed(2)], sx: +ws.x.toFixed(2) };
          if (!best || cand.sx > best.sx) best = { ...cand, sxScreen: r.left + (p.x * 0.5 + 0.5) * r.width, syScreen: r.top + (-p.y * 0.5 + 0.5) * r.height };
        });
        return best ? { ok: best } : { wait: scene.children.length };
      });
      if (found && found.ok) break;
      await page.waitForTimeout(3000);
    }
    panelHit = found && found.ok ? { ...found.ok } : { err: JSON.stringify(found).slice(0, 200) };
  }

  const snapRoom = () => page.evaluate(() => {
    const v = window.__viewer && window.__viewer.current; if (!v) return null;
    const m = v.getModel(); if (!m || !m.parent) return null;
    const w = m.parent;
    const c = v.getCamera();
    return {
      p: [w.position.x, w.position.y, w.position.z].map(n => +n.toFixed(4)),
      q: [w.quaternion.x, w.quaternion.y, w.quaternion.z, w.quaternion.w].map(n => +n.toFixed(5)),
      cam: [c.position.x, c.position.y, c.position.z].map(n => +n.toFixed(2)),
    };
  });
  log(`[SC4] 面板网格: ${JSON.stringify(panelHit).slice(0, 500)}`);
  if (!panelHit.err) {
    // evaluate 返回的屏幕坐标字段统一
    const PSX = panelHit.sxScreen ?? panelHit.sx, PSY = panelHit.syScreen ?? panelHit.sy;
    const before = await snapRoom();
    await page.mouse.click(PSX, PSY);   // 点面板 → 选中
    await page.waitForTimeout(600);
    const sel1 = await page.evaluate(() => {
      const t = document.body.innerText || '';
      return { panel: t.includes('数语面板'), room: t.includes('记录机位') };
    });
    log(`[SC4] 点选后右栏: 数语面板=${sel1.panel} 底模机位页=${sel1.room}`);
    // 拖 gizmo：X 箭头近似 center+56px（TransformControls 屏幕恒定尺寸的经验值）
    await page.mouse.move(PSX + 56, PSY);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) { await page.mouse.move(PSX + 56 + i * 6, PSY); await page.waitForTimeout(30); }
    await page.mouse.up();
    await page.waitForTimeout(900);            // 等 click 补发 + 守卫/动画落地
    const after = await snapRoom();
    const same = JSON.stringify(before) === JSON.stringify(after);
    log(`[SC4] 拖拽前 wrapper+cam: ${JSON.stringify(before)}`);
    log(`[SC4] 拖拽后 wrapper+cam: ${JSON.stringify(after)}`);
    log(`[SC4] 底模 wrapper ${same ? '✅ 未被牵动' : '❌ 被牵动！（④实锤）'}`);
    if (before && after) log(`[SC4] 相机位移: ${Math.hypot(before.cam[0] - after.cam[0], before.cam[1] - after.cam[1], before.cam[2] - after.cam[2]).toFixed(2)}m`);
    const sel2 = await page.evaluate(() => {
      const t = document.body.innerText || '';
      return { panel: t.includes('数语面板'), room: t.includes('记录机位') };
    });
    log(`[SC4] 拖拽后右栏: 数语面板=${sel2.panel} 底模机位页=${sel2.room}  ← 变成底模=拖后 click 未被吞（选中链路实锤）`);
    if (s38.length) log(`[SC4] 守卫/互斥日志 ${s38.length} 条: ${s38.slice(0, 3).join(' ┃ ')}`);
  }

  // ── ③ 面板贴地：doc.panels 锚点 Y vs 底模分位数地板（未发布场景也有 doc）──
  const floor = await page.evaluate(() => {
    try {
      const v = window.__viewer && window.__viewer.current; const m = v && v.getModel(); if (!m) return { minY: null, err: 'no model' };
      const ps = m.packedSplats;
      if (ps && ps.getNumSplats && ps.getSplat) {
        const total = ps.getNumSplats();
        if (!total) return { minY: null, err: 'splats not ready (total=0)' };
        const step = Math.max(1, Math.floor(total / 8000));
        let mn = Infinity;
        const tmp = new ps.getSplat(0).center.constructor();
        for (let i = 0; i < total; i += step) { tmp.copy(ps.getSplat(i).center); if (tmp.y < mn) mn = tmp.y; }
        return { minY: +mn.toFixed(2) };
      }
      return { minY: null, err: 'no packedSplats (mesh?)' };
    } catch (e) { return { minY: null, err: String(e).slice(0, 80) }; }
  });
  log(`[SC3] 底模分位数地板: ${JSON.stringify(floor)}`);
  for (const p of docPanels) {
    const a = p.anchor || [0, 0, 0];
    const rel = floor && floor.minY != null ? (a[1] - floor.minY).toFixed(2) + 'm' : '?';
    log(`[SC3] 面板「${p.title || p.id}」anchor=[${a.map(n => +(+n).toFixed(2)).join(', ')}] ${floor && floor.minY != null && a[1] < floor.minY ? `❌ 在地板下 ${rel}` : `离地 ${rel}`}`);
  }

  // ── ② 前台蓝点识别：走「预览」通道（未发布场景公开清单拉不到）+ doc.notes 锚点 ──
  const docStr = JSON.stringify({ doc, at: Date.now() });
  await page.addInitScript(({ s }) => { try { sessionStorage.setItem('showroom:preview-doc', s); } catch { /* 配额 */ } }, { s: docStr });
  await page.goto(`http://127.0.0.1:5173/showroom?preview=1&scene=${sceneId}`, { waitUntil: 'domcontentloaded', timeout: 40000 });
  await page.waitForSelector('canvas', { state: 'attached', timeout: 60000 });
  await page.waitForTimeout(12000);
  log(`[SC2] 前台标注 ${docNotes.length} 条，逐条识别锚点近旁对象：`);
  for (const nt of docNotes) {
    const info = await page.evaluate(({ x, y, z }) => {
      const v = window.__viewer && window.__viewer.current; if (!v) return { err: 'no __viewer' };
      const cam = v.getCamera();
      const anchor = new cam.position.constructor(x, y, z);
      const out = [];
      const scene = v.getScene && v.getScene();
      scene?.traverse((o) => {
        if (!o.isMesh || !o.material) return;
        const wp = o.getWorldPosition(new o.position.constructor());
        if (wp.distanceTo(anchor) > 1.0) return;
        const map = o.material.map;
        let px = null;
        if (map && map.image && map.image.width) {
          try {
            const g = map.image.getContext('2d');
            const d = g.getImageData((map.image.width / 2) | 0, (map.image.height / 2) | 0, 1, 1).data;
            px = [d[0], d[1], d[2], d[3]];
          } catch { /* 非 2d canvas */ }
        }
        out.push({
          name: o.name || '(anon)',
          type: o.type,
          matType: o.material.type,
          color: o.material.color ? '#' + o.material.color.getHexString() : null,
          gsize: (() => { try { const g = o.geometry; g.computeBoundingBox(); const s = g.boundingBox.getSize(new o.position.constructor()); return [+s.x.toFixed(2), +s.y.toFixed(2), +s.z.toFixed(2)]; } catch { return null; } })(),
          sx: +o.getWorldScale(new o.position.constructor()).x.toFixed(3),
          tex: map && map.image ? [map.image.width, map.image.height, px] : null,
          op: +(o.material.opacity ?? 1).toFixed(2),
        });
      });
      const el = document.querySelector('canvas'); const r = el.getBoundingClientRect();
      const pr = anchor.clone().project(cam);
      const domEl = document.elementFromPoint(r.left + (pr.x * 0.5 + 0.5) * r.width, r.top + (-pr.y * 0.5 + 0.5) * r.height);
      return { near: out, dom: domEl ? `${domEl.tagName}.${String(domEl.className || '').slice(0, 40)}` : null };
    }, { x: nt.anchor[0], y: nt.anchor[1], z: nt.anchor[2] });
    log(`[SC2] 「${nt.title}」${JSON.stringify(info)}`);
  }
  log('[SC-DIAG] DONE');
};

// ════════ 相机拖拽灵敏度闭环（--cam-drag [sceneId]）════════
// 用法：node tests/probe.mjs --cam-drag
// 回答用户质询：「鼠标拖 1cm，镜头绕大半圈」——不再靠猜，直接量化 px→度。
// 判据（慢档）：拖 40px（≈1cm@96dpi）方位变化应 < 30°；且与理论值
//   360 × dx × rotateSpeed / canvas.clientHeight 吻合（吻合=rotateSpeed 真的生效）。
const PREFS_KEY = 'web3d:scene-composer:editorPrefs:v1';
const camDragDiag = async (page) => {
  // ── 登录 ──
  await page.goto('http://127.0.0.1:5173/admin/scene-composer', { waitUntil: 'domcontentloaded', timeout: 40000 });
  if (await page.waitForSelector('input[type=password]', { timeout: 8000 }).then(x => !!x).catch(() => false)) {
    await page.fill('#login_username', 'admin');
    await page.fill('#login_password', 'Admin123456');
    await page.press('#login_password', 'Enter').catch(() => {});
    await page.waitForFunction(() => !document.querySelector('#login_password'), { timeout: 15000 }).catch(() => {});
  }
  const token = await page.evaluate(() => localStorage.getItem('access_token'));
  const authFetch = (url) => page.evaluate(async ({ url, token }) => {
    const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    return r.json();
  }, { url, token });

  // ── 选场景（优先带底模的）──
  let sceneId = NAMES[0] || null;
  if (!sceneId) {
    const list = await authFetch('http://127.0.0.1:8000/api/v1/scenes?page=1&page_size=50');
    const items = list.items || list.data || list || [];
    for (const s of items) {
      try {
        const d = await authFetch(`http://127.0.0.1:8000/api/v1/scenes/${s.id}`);
        const doc = d.data ?? d;
        if (doc.room && doc.room.model) { sceneId = s.id; break; }
      } catch { /* skip */ }
    }
  }
  if (!sceneId) { log('[CD0] ❌ 没找到带底模的场景'); return; }
  log(`[CD0] 场景=${sceneId}`);

  // ── 固定偏好：慢档 + 关「单击改方位」（隔离出纯旋转，避免单击改 target 污染测量）──
  await page.evaluate((k) => {
    try {
      const raw = JSON.parse(localStorage.getItem(k) || '{}');
      localStorage.setItem(k, JSON.stringify({ ...raw, sensLevel: 'low', clickToOrient: false, followSelected: false }));
    } catch { /* ignore */ }
  }, PREFS_KEY);

  await page.goto(`http://127.0.0.1:5173/admin/scene-composer?scene=${sceneId}`, { waitUntil: 'domcontentloaded', timeout: 40000 });
  await page.waitForSelector('canvas', { state: 'attached', timeout: 60000 });

  // ── 等底模就绪（viewer 暴露 getModel / getOrbitControls）──
  let ready = false;
  {
    const t0 = Date.now();
    while (Date.now() - t0 < 150000) {
      // ★ 只等「相机 + OrbitControls」就绪即可测旋转灵敏度——**不依赖底模**。
      //   无头 swiftshader 下 3DGS/PLY 底模常加载不出来（项目已知局限），但 OrbitControls
      //   在 Viewer 挂载时就已创建，旋转数学与其无关，照样能量化 px→度。
      ready = await page.evaluate(() => {
        const v = window.__viewer && window.__viewer.current;
        return !!(v && v.getCamera && v.getCamera() && v.getOrbitControls && v.getOrbitControls());
      });
      if (ready) break;
      await page.waitForTimeout(2000);
    }
  }
  if (!ready) { log('[CD1] ❌ 底模一直没就绪（无头 swiftshader 可能极慢）——测量取消'); return; }
  log(`[CD1] 底模就绪`);

  // ── 读控制器实况 ──
  const params = await page.evaluate(() => {
    const v = window.__viewer.current;
    const oc = v.getOrbitControls();
    const el = document.querySelector('canvas');
    const cam = v.getCamera();
    return {
      rotateSpeed: oc.rotateSpeed, panSpeed: oc.panSpeed, zoomSpeed: oc.zoomSpeed,
      damping: oc.enableDamping, dampingFactor: oc.dampingFactor,
      zoomToCursor: !!oc.zoomToCursor, enabled: oc.enabled,
      clientW: el.clientWidth, clientH: el.clientHeight,
      dist: +cam.position.distanceTo(oc.target).toFixed(2),
      minDistance: oc.minDistance, maxDistance: oc.maxDistance,
    };
  });
  log(`[CD2] rotateSpeed=${params.rotateSpeed} panSpeed=${params.panSpeed} zoomSpeed=${params.zoomSpeed}`);
  log(`[CD2] canvas=${params.clientW}x${params.clientH} damping=${params.damping}/${params.dampingFactor} zoomToCursor=${params.zoomToCursor} oc.enabled=${params.enabled}`);
  log(`[CD2] 相机距目标=${params.dist}m 距离钳制=[${params.minDistance}, ${params.maxDistance}]`);

  // oc.enabled=false 时 OrbitControls 不收输入 ⇒ 测不出旋转。灵敏度测量只关心 rotateSpeed 的
  // 数学，故此处强制打开并如实记录（无头环境底模加载不完，应用侧可能还停在"加载中禁用"）。
  if (!params.enabled) {
    await page.evaluate(() => { const oc = window.__viewer.current.getOrbitControls(); oc.enabled = true; });
    log(`[CD2] ⚠ oc.enabled 原为 false（无头加载未完成常见）——已强制置 true 以便测量旋转`);
  }

  const azimuth = () => page.evaluate(() => {
    const v = window.__viewer.current;
    const oc = v.getOrbitControls(); const c = v.getCamera();
    const dx = c.position.x - oc.target.x, dy = c.position.y - oc.target.y, dz = c.position.z - oc.target.z;
    return {
      az: Math.atan2(dx, dz) * 180 / Math.PI,
      polar: Math.acos(Math.max(-1, Math.min(1, dy / Math.hypot(dx, dy, dz)))) * 180 / Math.PI,
      cam: [c.position.x, c.position.y, c.position.z].map(n => +n.toFixed(2)),
      target: [oc.target.x, oc.target.y, oc.target.z].map(n => +n.toFixed(2)),
    };
  });

  // ── 拖 40px（≈1cm@96dpi）测方位变化 ──
  const box = await page.locator('canvas[data-engine]').first().boundingBox({ timeout: 15000 });
  const cx = box.x + box.width * 0.5, cy = box.y + box.height * 0.5;
  const DX = 40;
  const before = await azimuth();
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(cx + (DX * i) / 8, cy);
  await page.mouse.up();
  await page.waitForTimeout(1200);   // 等阻尼沉降（dampingFactor 0.12 ≈ 0.4s，留足）
  const after = await azimuth();

  let dAz = Math.abs(after.az - before.az);
  if (dAz > 180) dAz = 360 - dAz;    // 跨 ±180 折算
  const dPolar = Math.abs(after.polar - before.polar);
  const theory = (360 * DX * params.rotateSpeed) / params.clientH;
  const perCm = dAz * (37.8 / DX);   // 1cm ≈ 37.8px @96dpi

  log(`[CD3] 拖 ${DX}px → 方位变化 ${dAz.toFixed(1)}°（俯仰 ${dPolar.toFixed(1)}°）`);
  log(`[CD3] 理论值 = 360×${DX}×${params.rotateSpeed}/${params.clientH} = ${theory.toFixed(1)}°`);
  log(`[CD3] 换算：每 1cm（≈37.8px）≈ ${perCm.toFixed(1)}°`);

  // ── 判据 ──
  const okSpeed = Math.abs(dAz - theory) <= Math.max(3, theory * 0.35);
  const okBand = perCm < 30;
  log(`[CD4] rotateSpeed 生效（实测≈理论）: ${okSpeed ? '✅ PASS' : '❌ FAIL —— rotateSpeed 没真正应用或有第二个控制器叠加'}`);
  log(`[CD4] 慢档手感（1cm < 30°）: ${okBand ? '✅ PASS' : `❌ FAIL —— ${perCm.toFixed(1)}°/cm 过快`}`);
  if (!okBand) {
    log(`[CD4] 建议：把 CAM_SPEED_BASE.rotate 再降（当前慢档 rotateSpeed=${params.rotateSpeed}，需降到 ≈${(params.rotateSpeed * 30 / perCm).toFixed(3)} 才达标）`);
  }

  // ── 切工具：验证不再重建场景（enableControls 修复的回归判据）──
  const sceneTagBefore = await page.evaluate(() => {
    const v = window.__viewer.current; const s = v.getScene();
    return { uuid: s.uuid, children: s.children.length, camUuid: v.getCamera().uuid };
  });
  await page.keyboard.press('p').catch(() => {});   // 落内容面板工具
  await page.waitForTimeout(2500);
  const sceneTagAfter = await page.evaluate(() => {
    const v = window.__viewer.current; const s = v.getScene();
    return { uuid: s.uuid, children: s.children.length, camUuid: v.getCamera().uuid };
  });
  const sameScene = sceneTagBefore.uuid === sceneTagAfter.uuid && sceneTagBefore.camUuid === sceneTagAfter.camUuid;
  log(`[CD5] 切工具后场景未被重建（scene/camera 同一实例）: ${sameScene ? '✅ PASS' : '❌ FAIL —— 仍在重建（底模会重新解码）'}`);
  log(`[CD5] 场景 children ${sceneTagBefore.children} → ${sceneTagAfter.children}`);
};

/**
 * --sens-flow：视角速度「真实加载流程」闭环（2026-10-26）
 *
 * 用户质询：「右上角视角速度选慢了，怎么鼠标拖拽还是非常快」。
 * 上一轮 --cam-drag 是「进场景后再强制写 low」——它改 sensLevel 触发灵敏度 effect 设 0.275，
 * 但不再触发 room?.model.url 变化 ⇒ 换底模 reset（旧 1984 行）没机会覆盖 ⇒ 测成 0.275 假绿。
 * 真实用户是「存了 low → 进场景时 url 变化 → reset 把 0.275 覆盖回 0.55」，于是"选慢了还是快"。
 *
 * 本模式按真实流程验证：
 *   SF1 先存 sensLevel:'low' → 整页 reload（模拟存了慢的用户进场景）→ 读 rotateSpeed 应是 0.275（修复后）
 *       阴性对照：若仍是 0.55 ⇒ 换底模 reset 仍在覆盖（回归变红）。
 *   SF2~SF4 点真实 UI「视角速度」Segmented 的 中/快/慢，逐个读 rotateSpeed，验证 UI→effect 链路真的联动。
 *   SF5 真实拖 40px 测方位变化，确认慢档手感达标。
 */
const sensFlowDiag = async (page) => {
  // ── 登录 ──
  await page.goto('http://127.0.0.1:5173/admin/scene-composer', { waitUntil: 'domcontentloaded', timeout: 40000 });
  if (await page.waitForSelector('input[type=password]', { timeout: 8000 }).then(x => !!x).catch(() => false)) {
    await page.fill('#login_username', 'admin');
    await page.fill('#login_password', 'Admin123456');
    await page.press('#login_password', 'Enter').catch(() => {});
    await page.waitForFunction(() => !document.querySelector('#login_password'), { timeout: 15000 }).catch(() => {});
  }
  const token = await page.evaluate(() => localStorage.getItem('access_token'));
  const authFetch = (url) => page.evaluate(async ({ url, token }) => {
    const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    return r.json();
  }, { url, token });

  // ── 选场景 ──
  let sceneId = NAMES[0] || null;
  if (!sceneId) {
    const list = await authFetch('http://127.0.0.1:8000/api/v1/scenes?page=1&page_size=50');
    const items = list.items || list.data || list || [];
    for (const s of items) {
      try {
        const d = await authFetch(`http://127.0.0.1:8000/api/v1/scenes/${s.id}`);
        const doc = d.data ?? d;
        if (doc.room && doc.room.model) { sceneId = s.id; break; }
      } catch { /* skip */ }
    }
  }
  if (!sceneId) { log('[SF0] ❌ 没找到带底模的场景'); return; }
  log(`[SF0] 场景=${sceneId}`);

  // ── 真实加载流程：先存 low → 整页 reload（让 app 在挂载时读到 stored low）──
  await page.evaluate((k) => {
    try {
      const raw = JSON.parse(localStorage.getItem(k) || '{}');
      localStorage.setItem(k, JSON.stringify({ ...raw, sensLevel: 'low', followSelected: false, clickToOrient: false }));
    } catch { /* ignore */ }
  }, PREFS_KEY);
  await page.goto(`http://127.0.0.1:5173/admin/scene-composer?scene=${sceneId}`, { waitUntil: 'domcontentloaded', timeout: 40000 });

  // ── 等相机 + OrbitControls 就绪（不依赖底模，见 camDragDiag 说明）──
  let ready = false;
  { const t0 = Date.now();
    while (Date.now() - t0 < 150000) {
      ready = await page.evaluate(() => {
        const v = window.__viewer && window.__viewer.current;
        return !!(v && v.getCamera && v.getCamera() && v.getOrbitControls && v.getOrbitControls());
      });
      if (ready) break;
      await page.waitForTimeout(2000);
    }
  }
  if (!ready) { log('[SF1] ❌ OrbitControls 一直没就绪——测量取消'); return; }
  log('[SF1] OrbitControls 就绪');

  const readSpeed = () => page.evaluate(() => {
    const v = window.__viewer.current;
    const oc = v.getOrbitControls();
    if (!oc.enabled) oc.enabled = true;   // 无头加载未完成时 oc 被禁，强制打开以读/测
    return { rotateSpeed: oc.rotateSpeed, panSpeed: oc.panSpeed, zoomSpeed: oc.zoomSpeed, enabled: oc.enabled };
  });

  const clickSeg = (val) => page.evaluate((val) => {
    // 优先匹配「慢,中,快」这组（视角速度专属 Segmented）
    const segs = Array.from(document.querySelectorAll('.ant-segmented'));
    const pick = (() => {
      for (const seg of segs) {
        const items = Array.from(seg.querySelectorAll('.ant-segmented-item'));
        const texts = items.map(it => (it.textContent || '').trim());
        if (texts.join(',') === '慢,中,快') {
          const t = items.find(it => (it.textContent || '').trim() === val);
          if (t) return t;
        }
      }
      for (const seg of segs) {
        const t = Array.from(seg.querySelectorAll('.ant-segmented-item')).find(it => (it.textContent || '').trim() === val);
        if (t) return t;
      }
      return null;
    })();
    if (!pick) return 'no-item:' + val;
    pick.click();
    return 'ok';
  }, val);

  // ── SF1：加载后（stored low）rotateSpeed 应是 0.275，而非被换底模 reset 覆盖成 0.55 ──
  await page.waitForTimeout(800);   // 让灵敏度 effect 在 ready 翻转后稳定
  const s1 = await readSpeed();
  const expectLow = +(CAM_SPEED_BASE_ROTATE * 0.5).toFixed(3);
  log(`[SF1] 加载后(stored low) rotateSpeed=${s1.rotateSpeed}（期望≈${expectLow}，即慢档；若=0.55 说明被 reset 覆盖=回归）`);
  const okLoadLow = Math.abs(s1.rotateSpeed - expectLow) < 0.02;
  log(`[SF1] 加载即应用「慢」档（未被覆盖）: ${okLoadLow ? '✅ PASS' : '❌ FAIL —— 换底模 reset 仍把慢覆盖成中'}`);

  // ── SF2~SF4：点真实 UI 验证联动 ──
  const seq = [['mid', '中', 1.0], ['high', '快', 1.8], ['low', '慢', 0.5]];
  for (const [val, label, mult] of seq) {
    const clicked = await clickSeg(label);
    await page.waitForTimeout(700);
    const s = await readSpeed();
    const expect = +(CAM_SPEED_BASE_ROTATE * mult).toFixed(3);
    const ok = Math.abs(s.rotateSpeed - expect) < 0.02;
    log(`[SF] 点UI「${label}」→ clicked=${clicked} rotateSpeed=${s.rotateSpeed}（期望≈${expect}）: ${ok ? '✅' : '❌ 联动失效'}`);
  }

  // ── SF5：真实拖 40px 测方位变化（回到 low 档再测）──
  await clickSeg('low');
  await page.waitForTimeout(700);
  const params = await readSpeed();
  const azimuth = () => page.evaluate(() => {
    const v = window.__viewer.current;
    const oc = v.getOrbitControls(); const c = v.getCamera();
    const dx = c.position.x - oc.target.x, dy = c.position.y - oc.target.y, dz = c.position.z - oc.target.z;
    return { az: Math.atan2(dx, dz) * 180 / Math.PI, polar: Math.acos(Math.max(-1, Math.min(1, dy / Math.hypot(dx, dy, dz)))) * 180 / Math.PI };
  });
  // ★ 绕过 boundingBox 在 Playwright 下偶发取不到布局 box 的问题：用视口中心作拖拽起点，
  //   canvas 尺寸直接 evaluate 读取（canvas 已存在但 layout box 计算可能超时）。
  const dims = await page.evaluate(() => {
    const c = document.querySelector('canvas[data-engine]');
    return c ? { w: c.clientWidth, h: c.clientHeight } : { w: 1280, h: 800 };
  });
  const vp = page.viewportSize() || { width: 1280, height: 800 };
  const cx = vp.width / 2, cy = vp.height / 2;
  const DX = 40;
  const before = await azimuth();
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(cx + (DX * i) / 8, cy);
  await page.mouse.up();
  await page.waitForTimeout(1200);
  const after = await azimuth();
  let dAz = Math.abs(after.az - before.az);
  if (dAz > 180) dAz = 360 - dAz;
  const perCm = dAz * (37.8 / DX);
  const theory = (360 * DX * params.rotateSpeed) / dims.h;
  log(`[SF5] 拖 ${DX}px → 方位 ${dAz.toFixed(1)}°（理论 ${theory.toFixed(1)}°）｜ 每 1cm ≈ ${perCm.toFixed(1)}°`);
  log(`[SF5] 慢档手感（1cm < 30°）: ${perCm < 30 ? '✅ PASS' : '❌ FAIL'}`);

  // ── 结论 ──
  const allPass = okLoadLow && perCm < 30;
  log(`[SF6] 结论: ${allPass ? '✅ 视角速度档位真实生效（选慢=慢、加载即生效、UI 联动）' : '❌ 视角速度仍不生效，需继续查'}`);
};
// CAM_SPEED_BASE.rotate 在源码 SceneCanvas 113 行定义为 0.55；此处镜像常量用于判据。
const CAM_SPEED_BASE_ROTATE = 0.55;

/**
 * --model-cache：底模「跨挂载缓存」闭环验证（2026-10-25）
 *
 * 用户主诉：「每次加载都重新渲染画布等待。编辑器这里不应该老加载。」
 * 根因：Base3DViewer 卸载时把上屏底模 dispose 掉、并从 globalModelCache 删除
 *       ⇒ 每次进场景编辑器都要重新下载 + 重新解码 + 重新上传 GPU。
 * 修复：卸载只从 SparkRenderer 摘下、对象本体留给全局缓存；命中时走快路径。
 *
 * 判据（**不依赖底模能否在无头环境渲染出来**——网络请求与 console 都在 GPU 之前）：
 *   MC1 首次进入：确实发起了底模请求（否则本测试是空转）
 *   MC2 离开编辑器：console 出现「底模保留在全局缓存」
 *   MC3 再次进入：**零新的底模请求**
 *   MC4 再次进入：console 出现「命中全局缓存」
 * 阴性对照：MC3/MC4 任一条不成立 ⇒ 说明仍在冷加载（回归即变红）。
 */
const modelCacheDiag = async (page) => {
  const MODEL_RE = /(\.sog|\.ply|\.spz|\.splat|\.ksplat|\.glb|\.gltf|meta\.json)(\?|$)/i;
  const HIT_RE = /命中全局缓存|命中局部缓存/;
  const KEEP_RE = /底模保留在全局缓存/;
  const DEAD_RE = /缓存模型已失效/;

  let net = [];
  let con = [];
  const onReq = (r) => { const u = r.url(); if (MODEL_RE.test(u)) net.push(u); };
  const onCon = (m) => { try { con.push(String(m.text())); } catch { /* ignore */ } };
  page.on('request', onReq);
  page.on('console', onCon);

  // ── 登录 ──
  await page.goto('http://127.0.0.1:5173/admin/scene-composer', { waitUntil: 'domcontentloaded', timeout: 40000 });
  if (await page.waitForSelector('input[type=password]', { timeout: 8000 }).then(x => !!x).catch(() => false)) {
    await page.fill('#login_username', 'admin');
    await page.fill('#login_password', 'Admin123456');
    await page.press('#login_password', 'Enter').catch(() => {});
    await page.waitForFunction(() => !document.querySelector('#login_password'), { timeout: 15000 }).catch(() => {});
  }
  const token = await page.evaluate(() => localStorage.getItem('access_token'));
  const authFetch = (url) => page.evaluate(async ({ url, token }) => {
    const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    return r.json();
  }, { url, token });

  // ── 选一个带底模的场景 ──
  let sceneId = NAMES[0] || null;
  if (!sceneId) {
    const list = await authFetch('http://127.0.0.1:8000/api/v1/scenes?page=1&page_size=50');
    const items = list.items || list.data || list || [];
    for (const s of items) {
      try {
        const d = await authFetch(`http://127.0.0.1:8000/api/v1/scenes/${s.id}`);
        const doc = d.data ?? d;
        if (doc.room && doc.room.model) { sceneId = s.id; break; }
      } catch { /* skip */ }
    }
  }
  if (!sceneId) { log('[MC0] ❌ 没找到带底模的场景'); return; }
  log(`[MC0] 场景=${sceneId}`);

  /**
   * ★ 等底模**真正就绪**（而不是睡固定时长）。
   *   底模是 32~84MB 的 3DGS，无头 swiftshader 下解码可能要几十秒；
   *   若只睡固定时长就断言「没命中缓存」，得到的其实是「还没加载完」的无效结论。
   */
  const waitModelReady = async (timeoutMs = 150000) => {
    await page.waitForSelector('canvas', { state: 'attached', timeout: 60000 }).catch(() => {});
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      const ok = await page.evaluate(() => {
        try {
          const v = window.__viewer && window.__viewer.current;
          return !!(v && v.getModel && v.getModel());
        } catch { return false; }
      }).catch(() => false);
      if (ok) return { ok: true, ms: Date.now() - t0 };
      await page.waitForTimeout(2000);
    }
    return { ok: false, ms: Date.now() - t0 };
  };

  /** 只做测量，不导航（调用方负责把页面送到编辑器）*/
  const measure = async (label) => {
    const ready = await waitModelReady();
    const r = {
      label, ready: ready.ok, readyMs: ready.ms,
      reqs: net.length, sample: net[0] ? net[0].slice(-90) : '—',
      hits: con.filter(t => HIT_RE.test(t)).length,
      keep: con.filter(t => KEEP_RE.test(t)).length,
      dead: con.filter(t => DEAD_RE.test(t)).length,
    };
    log(`[MC·${label}] 底模就绪=${r.ready ? `✅ ${(r.readyMs / 1000).toFixed(1)}s` : `❌ 超时(${Math.round(r.readyMs / 1000)}s)`} ｜ 底模请求数=${r.reqs} ｜ 命中缓存=${r.hits} ｜ 卸载保留=${r.keep} ｜ 死对象拒绝=${r.dead}`);
    if (r.reqs) log(`[MC·${label}] 例: …${r.sample}`);
    return r;
  };

  // ── 首次进入（冷）── 用整页打开，确保是干净会话 ──
  net = []; con = [];
  await page.goto(`http://127.0.0.1:5173/admin/scene-composer?scene=${sceneId}`, { waitUntil: 'domcontentloaded', timeout: 40000 });
  const a = await measure('首次');
  const okFirst = a.reqs > 0;
  log(`[MC1] 首次进入确已发起底模请求: ${okFirst ? '✅ PASS' : '⚠️ 未捕获到底模请求（可能是纯 GLB/已缓存于磁盘——本轮结论不成立，需换场景重测）'}`);
  if (!a.ready) {
    log('[MC1b] ❌ 无头环境下底模始终未就绪 —— 无法形成有效样本（缓存只可能在加载成功后才写入）');
    // 取证：把这段时间里的失败/告警日志挑出来，区分「加载失败」与「单纯太慢」
    const bad = con.filter(t => /失败|错误|error|Error|timeout|超时|❌|⚠️|WebGL|unsupported/i.test(t)).slice(0, 10);
    if (bad.length) { log('[MC1b] 相关日志：'); bad.forEach(t => log(`        · ${t.slice(0, 160)}`)); }
    else log('[MC1b] 期间无任何失败/告警日志 —— 属于「无头 swiftshader 解码极慢/卡住」');
    log('[MC1b]   对策：换更小的底模场景重跑（node tests/probe.mjs --model-cache <sceneId>），或在真机手测。');
    page.off('request', onReq); page.off('console', onCon);
    return;
  }

  // ── SPA 内跳走（触发编辑器卸载）→ 再 SPA 回退（触发重挂载，同一 JS 会话）──
  //    ★ 绝不能用 page.goto 做第二次进入：整页刷新会清空 JS 堆，全局缓存必然消失，
  //      那样测出来的是「浏览器 HTTP 缓存」而不是「跨挂载内存缓存」，结论无效。
  net = []; con = [];
  const navInfo = await page.evaluate(() => {
    const lis = Array.from(document.querySelectorAll('li[data-menu-id]'));
    // ★ 侧边栏只渲染出「仪表盘 /admin」一项时也要认（registry: /admin → 仪表盘）
    const target = lis.find(li => /(\/admin|\/admin\/dashboard|\/admin\/models)$/.test(li.getAttribute('data-menu-id') || ''));
    if (target) { target.click(); return { ok: true, used: target.getAttribute('data-menu-id') }; }
    return { ok: false, ids: lis.map(li => li.getAttribute('data-menu-id')).slice(0, 12) };
  });
  if (!navInfo.ok) {
    log(`[MC2] ⚠️ 未找到侧边栏菜单项（现有 data-menu-id: ${JSON.stringify(navInfo.ids)}）——无法做 SPA 跳转，本轮结论不成立`);
  } else {
    log(`[MC2] 已点击侧边栏菜单: ${navInfo.used}`);
  }
  await page.waitForTimeout(8000);
  const keepLogs = con.filter(t => KEEP_RE.test(t)).length;
  log(`[MC2] 编辑器已卸载且底模保留（console「♻️ 底模保留在全局缓存」=${keepLogs}）: ${keepLogs > 0 ? '✅ PASS' : '❌ FAIL —— 卸载仍在销毁底模'}`);

  // ── 回退（SPA popstate，保持 JS 堆 ⇒ 全局缓存应仍在）──
  net = []; con = [];
  await page.goBack({ waitUntil: 'domcontentloaded', timeout: 40000 }).catch(() => {});
  const url2 = page.url();
  const b = await measure('二次');

  // ★ 空转闸门：第二次必须真的回到「同一场景的编辑器」，否则「零请求」只是因为
  //   压根没加载任何底模（比如回退到了无 scene 参数的页面）——那是最典型的假绿。
  const backOnSameScene = url2.includes(`scene=${sceneId}`);
  log(`[MC2b] 回退后确实回到同一场景编辑器: ${backOnSameScene ? '✅ PASS' : `❌ FAIL —— 回退到 ${url2}（不含 scene=${sceneId}），本轮 MC3/MC4 无效`}`);

  if (!backOnSameScene) {
    log('[MC5] 结论: ⚠️ 未测得有效样本（SPA 回退没回到同一场景），请人工确认侧边栏菜单渲染后再跑');
  } else if (!b.ready) {
    log('[MC5] 结论: ⚠️ 二次进入底模未就绪 —— 无法判定（若命中缓存本应在 1~2s 内就绪，这本身也是红灯）');
  } else {
    const okNoRefetch = b.reqs === 0;
    const okHit = b.hits > 0;
    const speedup = a.readyMs / Math.max(1, b.readyMs);
    log(`[MC3] 二次进入零新底模请求: ${okNoRefetch ? '✅ PASS' : `❌ FAIL —— 仍重新下载 ${b.reqs} 个底模资源`}`);
    log(`[MC4] 二次进入命中缓存快路径: ${okHit ? '✅ PASS' : '❌ FAIL —— 未见「命中全局缓存」，走的仍是冷加载'}`);
    log(`[MC6] 就绪耗时：首次 ${(a.readyMs / 1000).toFixed(1)}s → 二次 ${(b.readyMs / 1000).toFixed(1)}s（加速 ${speedup.toFixed(1)}×）: ${speedup >= 2 ? '✅ PASS' : '❌ FAIL —— 二次没有明显更快'}`);
    log(`[MC5] 结论: ${okNoRefetch && okHit && speedup >= 2 ? '✅ 底模跨挂载复用生效（进编辑器不再重新下载/解码）' : '❌ 仍在冷加载，缓存链路未打通'}`);
  }

  page.off('request', onReq);
  page.off('console', onCon);
};

async function main() {
  if (!(await serverUp())) {
    log('❌ dev server (127.0.0.1:5173) 不通 —— 请先在 HBuilderX/终端启动前端后再跑探针。');
    process.exit(2);
  }
  if (FLAGS.list) { await listModels(); return; }

  const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs'] });
  const page = await b.newPage({ viewport: { width: 1280, height: 860 } });
  page.on('console', m => {
    const t = m.text();
    if (T0Ref.t && T0Ref.capture && logsRef.length < 600) logsRef.push({ t: Date.now() - T0Ref.t, m: t.slice(0, 160) });
  });

  // ★ 2026-10-25 场景编排器/前台诊断模式（④②③ 取证），跑完即退，不进模型闭环
  if (FLAGS.scDiag) { await scDiag(page); await b.close(); return; }
  if (FLAGS.camDrag) { await camDragDiag(page); await b.close(); return; }
  if (FLAGS.modelCache) { await modelCacheDiag(page); await b.close(); return; }
  if (FLAGS.sensFlow) { await sensFlowDiag(page); await b.close(); return; }

  const models = NAMES.length ? NAMES : (FLAGS.all ? null : ['新鲜水果店', '叁月陶艺工作室']);
  let allNames = models;
  if (FLAGS.all) {
    try {
      const r = await fetch('http://127.0.0.1:8000/api/v1/models/public?page=1&page_size=100');
      const j = await r.json(); allNames = (j.data || j.items || []).map(m => m.name).slice(0, 10);
    } catch { allNames = ['新鲜水果店', '叁月陶艺工作室']; }
  }

  for (const NAME of allNames) {
    log(`\n======== [${NAME}] ========`);
    // 每个模型前都重新进入网格页（清掉上一次弹窗/iframe 残留，避免读取串味）
    await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    // ★ --dur=N：写面板档位真源（同源 iframe 共享 localStorage），用于验证 8s/15s 口径
    if (FLAGS.dur > 0) {
      await page.evaluate(n => { try { localStorage.setItem('wb:fxdur', String(n)); } catch { /* 隐私模式忽略 */ } }, FLAGS.dur).catch(() => {});
    }
    await page.waitForTimeout(3500);
    // G1/G2 网格检查（只需一次）
    const g = await gridChecks(page, NAME);
    if (g.ok) {
      log(`  [G1] 网格 src 8s 稳定性: ${g.stable ? '✅ 稳定（无兜底迟到 reload）' : '❌ src 中途变化（仍有重载黑卡风险）'}`);
      log(`  [G2] 网格坏镜头 camera=: ${g.hasBadCam ? '❌ 存在（被透传）' : '✅ 不存在（走自动取景）'}`);
    } else log('  [G1/G2] 未捕获网格预览 iframe（悬浮未触发）');

    // C1-C6 弹窗闭环
    T0Ref.t = 0; T0Ref.capture = true; logsRef.length = 0;
    // ★ 2026-10-19 目录名消毒：库内模型名可含引号等 Windows 非法文件名字符（实测「"铜马首像"」）
    //   ⇒ mkdir 直接抛 ENOENT 探针崩溃。仅影响落盘目录名，不影响模型匹配与判定口径。
    const SAFE_NAME = NAME.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60);
    const dir = `${OUT_ROOT}/${SAFE_NAME}`; mkdirSync(dir, { recursive: true });
    const res = await modalRun(page, NAME, dir);
    if (res.err) { log('  ', res.err); VERDICT.push({ NAME, verdict: res.err }); continue; }

    // ★ C1 修正（2026-10-18）：旧口径「有 camera= 即 ❌ 坏镜头透传」建于「所有保存镜头都该被拒」的旧设计；
    //   现设计是「好镜头应用、坏镜头拦截」⇒ 必须结合 C2 的 r 判定：r 健康=好镜头已应用(✅)，
    //   r 萎缩/碎片=坏镜头透传(❌)。这才是 C1 本意「无坏 camera= 透传」。
    const c1Good = res.srcCam && /✅/.test(res.camVerdict || '');
    const c1Bad = res.srcCam && /❌/.test(res.camVerdict || '');
    log(`  [C1] 弹窗 camera=: ${res.srcCam == null ? '?' : !res.srcCam ? '✅ 无（坏/缺失保存镜头→自洽校验拦截→自动取景）' : c1Good ? '✅ 存在（好镜头已应用，r 健康）' : c1Bad ? '❌ 存在（坏镜头透传，r 萎缩/碎片）' : '? 存在但 r 未定'}`);
    if (res.srcCam && res.settledSrc) { try { const c = JSON.parse(decodeURIComponent(new URL(res.settledSrc).searchParams.get('camera'))); log(`        src camera.distance = ${c.distance}`); } catch {} }
    log(`  [C2] 终态机位 r=${res.r == null ? '?' : res.r.toFixed(2)}  ${res.camVerdict}  (d=${res.settledCam?.d} halfLen=${res.halfLen})`);
    if (res.diag) log(`  [C6] 运行时取证: ${JSON.stringify(res.diag).slice(0, 260)}`);
    if (res.tightenLog) log(`  [C6] LOD 取景紧凑化日志: ${res.tightenLog.t}ms ${res.tightenLog.m.slice(0, 120)}`);
    const coverWin = (res.fadeStart != null && res.firstDataT != null) ? res.fadeStart - res.firstDataT : null;
    log(`  [C4] 首个数据请求: ${res.firstDataT ?? '?'}ms ｜ 海报视觉让位(fadeStart): ${res.fadeStart ?? '未观测'}ms（遮挡窗口 ${coverWin != null ? coverWin + 'ms' : '?'}）｜ 图层visibility隐藏: ${res.fadeHiddenAt != null ? res.fadeHiddenAt + 'ms' : '未观测'} ｜ 海报纸DOM移除: ${res.posterGone ?? '未观测'}ms`);
    // ★ 2026-10-20：把判据来源写进输出。LOD 模型的 `countAtReveal` 常显示 `count:0/phase:idle`
    //   （那是 `__wbSkeleton` 的读数，LOD 走 m27 的 coarseReady 通道）——若只打印 count，
    //   复审者会误判成「假绿」。真实判据见 :420 三条件 OR。
    log(`       count@揭幕: ${res.countAtReveal ? JSON.stringify(res.countAtReveal) : '?'}  ⇒ ${res.blackScreen ? '❌ 黑屏（撤除时仍无内容）' : (res.contentAtReveal ? '✅ 有内容 [判据: skel.count>0 ∨ oct.coarseReady ∨ oct.count>0；LOD 靠后两者]' : '?')}`);
    const uniq = new Set(res.net.map(n => n.u)).size;
    const _short = u => u.replace(/^https?:\/\/[^/]+/, '');
    log(`  [C5] 缓存: 命中=${res.cacheHits}/${res.net.length} ｜ 唯一=${uniq} ｜ ${res.dup.length ? '❌ 双倍下载(同完整URL) ' + JSON.stringify(res.dup.map(([u, c]) => [_short(u), c]).slice(0, 8)) : '✅ 无重复请求'}`);
    log(`       数据请求(前6): ${res.net.slice(0, 6).map(n => n.t + 'ms ' + (n.fromCache ? 'HIT' : 'MISS') + ' ' + _short(n.u)).join(' | ') || '无'}`);
    for (const [f, v] of Object.entries(res.px)) log(`  [C3] [${f}@${res.shotAt?.[f] ?? '?'}ms] litRatio=${v.litRatio} bboxFrac=${v.bboxFrac} meanLuma=${v.meanLuma}${v.err ? ' err=' + v.err : ''}`);

    // ★ 观赏性时间线（300ms 逻辑态驱动，headless 比像素可靠）
    const tl = res.timeline || {};
    if (tl.route) {
      const segStr = (tl.segs || []).map(s => `${s.phase}:${s.dur}ms`).join(' → ') || '?';
      // ★ 合计 = **进入 L4 之前**的 L1+L2 墙钟之和（= 面板语义「total L1→L4 time」）。
      //   不能把「L4 之后」的段算进来：P4 会在终态后故意切一次图案，那时的 0.93 观察窗
      //   会被判成 L2（如 2328ms），把它计入就凭空放大演出时长、误判档位失准。
      let _totalMs = 0;
      for (const s of (tl.segs || [])) { if (s.phase === 'L4') break; _totalMs += s.dur || 0; }
      log(`  [P1] 路线=${tl.route} ｜ 相位时长: ${segStr} ｜ L1→L4 合计=${_totalMs}ms${FLAGS.dur > 0 ? '（面板档位 ' + FLAGS.dur + 's）' : ''}`);
      log(`  [P2] L1 最短观赏: ${tl.L1ms == null ? '?' : tl.L1ms + 'ms ' + (res.L1ok ? '✅(≥2.5s)' : '⚠️(<2.5s 太短)')}`);
      // ★ 2026-10-20「海报占时」诊断（只输出，**不参与任何判读**）：
      //   海报撤除晚有两种完全不同的病：① 海报赖着（父页闸门）② 四层自己迟迟不起跑（本行判定）。
      //   打印 iframe 的 wb 参数 + 首个可读骨架状态 + 首个非 idle 相位时刻，供定位起跑被谁挡住。
      try {
        const _ss = res.samples || [];
        const _src = (_ss.find(s => s.src) || {}).src || '';
        const _wm = /[?&]wb=([^&#]*)/.exec(_src);
        const _firstSkel = _ss.find(s => s.skel) || null;
        const _firstNonIdle = _ss.find(s => (s.wbPhase && s.wbPhase.phase && s.wbPhase.phase !== 'idle')
          || (s.oct && s.oct.phase && s.oct.phase !== 'idle')) || null;
        const _firstLive = _ss.find(s => typeof s.live === 'number' && s.live > 0) || null;
        log(`  [P1b] 四层起跑诊断: wb=${_wm ? _wm[1] : '(未带)'} ｜ 首skel@${_firstSkel ? _firstSkel.t + 'ms ' + JSON.stringify(_firstSkel.skel) : '无'}`);
        const _loop = (_ss.find(s => s.loop) || {}).loop || null;
        log(`        活点数>0@${_firstLive ? _firstLive.t + 'ms live=' + _firstLive.live : '从未'} ｜ 首个非idle相位@${_firstNonIdle ? _firstNonIdle.t + 'ms' : '无'}（海报DOM移除@${res.posterGone ?? '?'}ms）`);
        log(`        m17 循环: ${_loop ? 'appFound=' + _loop.app + ' 强制出帧=' + _loop.forced : '模块未暴露'}`);
        // ★ 四层/循环相关 console（前 8 条 + 末 3 条）：判断时间轴是否起跑、被谁挡住
        const _wbLogs = logsRef.filter(l => /\[wb:(loop|skeleton|reveal|progressive|octree)\]/.test(l.m));
        const _head = _wbLogs.slice(0, 8).map(l => l.t + 'ms ' + l.m.replace(/^\[wb:\w+\]\s*/, ''));
        const _tail = _wbLogs.length > 8 ? _wbLogs.slice(-3).map(l => l.t + 'ms ' + l.m.replace(/^\[wb:\w+\]\s*/, '')) : [];
        log(`        wb 日志(${_wbLogs.length}): ${_head.join(' ⟂ ') || '无'}${_tail.length ? ' ⟂ … ' + _tail.join(' ⟂ ') : ''}`);
        // ★★ 2026-10-20 口径修正：**必须首/末对比**，不能用首帧快照下结论。
        //   早期版本只看首个 rev 样本的 frames=0 就判「四层从未跑帧」，而实际 tick 可能
        //   在数据就绪后才开始跑 —— 这属于「判据口径错」，会误导修复方向（务必保留首/末）。
        const _revFirst = (_ss.find(s => s.rev) || {}).rev || null;
        const _revLast = (_ss.slice().reverse().find(s => s.rev) || {}).rev || null;
        const _progFirst = (_ss.find(s => s.prog) || {}).prog || null;
        const _progLast = (_ss.slice().reverse().find(s => s.prog) || {}).prog || null;
        log(`        m13 阀门: 首=${_progFirst ? JSON.stringify(_progFirst) : '未暴露'} ｜ 末=${_progLast ? ('installed=' + _progLast.installed + ' renderers=' + _progLast.renderers + ' frames=' + _progLast.frames) : '?'}`);
        log(`        m14 时间轴: 首=${_revFirst ? ('frames=' + _revFirst.frames + ' count=' + _revFirst.count + ' done=' + _revFirst.done) : '?'} ｜ 末=${_revLast ? ('frames=' + _revLast.frames + ' count=' + _revLast.count + ' done=' + _revLast.done) : '?'}${_revLast && _revFirst ? (_revLast.frames > _revFirst.frames ? ' ✅ tick 在跑' : ' ❌ tick 全程 0（四层未接上这条渲染路径）') : ''}`);
        const _firstCount = _ss.find(s => s.skel && s.skel.count > 0) || null;
        const _firstL1 = _ss.find(s => (s.wbPhase && s.wbPhase.phase === 'L1') || (s.skel && s.skel.phase === 'L1')) || null;
        log(`        活点数>0@${_firstLive ? _firstLive.t + 'ms live=' + _firstLive.live : '从未'} ｜ 首个标定(count>0)@${_firstCount ? _firstCount.t + 'ms count=' + _firstCount.skel.count : '从未'} ｜ 首个 L1@${_firstL1 ? _firstL1.t + 'ms' : '从未'}`);
        // ★ LOD 路线的时长真源（面板档位是否生效的唯一证据）
        const _octLast = (_ss.slice().reverse().find(s => s.oct) || {}).oct || null;
        if (_octLast && _octLast.durTotalMs !== undefined) {
          log(`        LOD 时长真源: durTotal=${_octLast.durTotalMs}ms l1Watch=${_octLast.l1WatchMs}ms l1=${_octLast.l1Ms}ms span=${_octLast.spanMs}ms speed=${_octLast.speed}`);
        // ★★ 2026-10-20 闭环断言（防「补满 tween 被打断 ⇒ 永久卡在预览水位」这类静默冻结）：
        //   采样在 switchT+4500ms 结束，而观察窗(1.2s)+补满(0.4s) 早该走完 ⇒ 末次 progress
        //   必须回到 1。若 <0.999 说明存在「钉住非 1 水位却无出口」的路径（P0 级）。
        const _tailOct = (_ss.slice().reverse().find(s => s.oct && typeof s.oct.progress === 'number') || {}).oct || null;
        if (tl.route === 'LOD' && _tailOct) {
          log(`        切换后终态回位: progress=${_tailOct.progress}${_tailOct.progress >= 0.999 ? ' ✅ 已回满' : ' ❌ 未回满（钉在预览水位且无出口）'}`);
        }
        }
        const _fv = (_ss.find(s => s.frameVis) || {}).frameVis || null;
        log(`        iframe 可见性: ${_fv ? JSON.stringify(_fv) : '?'} ｜ 候选: ${((_ss.find(s => s.cands) || {}).cands) ? JSON.stringify(_ss.find(s => s.cands).cands) : '?'}`);
        // ★ 弹窗 iframe 的 src 是否中途变化（= 迟到 reload ⇒ 四层重新起跑 ⇒ 海报只能等新一轮）
        //   ★ 不用 Object.keys(window) 枚举 wb 模块：跨 document 的 WindowProxy 枚举不可靠
        //     （实测返回空数组却又能读到 __wbSkeleton）⇒ 已废弃该判据，勿再加回。
        const _srcs = [...new Set(_ss.map(s => s.src).filter(Boolean))];
        log(`        弹窗 src 变体数: ${_srcs.length}${_srcs.length > 1 ? ' ❌ 中途重载' : ' ✅ 单次'}`);
      } catch { /* 诊断失败不影响判读 */ }
      log(`  [P3] 开屏写实闪现(海报撤时仍 idle 写实): ${tl.openIdleReveal ? '❌ 有' : '✅ 无'}`);
      if (res.switchInfo) {
        log(`  [P4] 图案切换实测: 点 ${res.switchInfo.clickedKey || '(失败:' + (res.switchInfo.err || '?') + ')'}`);
        // ★ 2026-10-20 定稿反转：切图案**从 L1 彩色微尘重演**（用户：按 L1-L4 渐进渲染）——
        //   10-18 旧口径「退回 L1=❌」作废（当时 L1 是灰白空窗；现在 L1=1.3px 彩色细颗粒，重演有观赏价值）。
        //   仍保留为问题项的只有 switchFlash（切图案瞬间写实冻结闪现，#199 病灶）。
        log(`       切换后 500~1300ms 最低写实度(revealK/progress)=${tl.switchMinReveal} ｜ 写实闪现: ${tl.switchFlash ? '❌ 有(始终满写实冻结)' : '✅ 无(已回落尘态)'} ｜ L1 重演(新定稿): ${tl.switchRestartL1 ? '✅ 是(按 L1-L4 渐进)' : '—(未触发,续播口径)'}`);
      } else log('  [P4] 图案切换: 未触发（未达终态/无 FX 面板）');
    } else log('  [P1] 观赏性时间线: 无相位数据');

    // --cache2：同模型再开一次，判首慢次快
    if (FLAGS.cache2) {
      log('  [cache2] —— 二次打开验证浏览器缓存：');
      await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
      await page.waitForTimeout(3000);
      const dir2 = `${dir}/run2`; mkdirSync(dir2, { recursive: true });
      const res2 = await modalRun(page, NAME, dir2);
      if (!res2.err) {
        log(`       首次首数据请求: ${res.firstDataT}ms ｜ 二次首数据请求: ${res2.firstDataT}ms`);
        log(`       二次重复请求数: ${res2.dup.length} ｜ 二次缓存命中: ${res2.cacheHits}/${res2.net.length}`);
        log(`       ⇒ ${res2.firstDataT < res.firstDataT ? '✅ 二次更快（缓存生效）' : '⚠️ 二次未更快（可能 no-cache 回源）'}`);
      }
    }

    // ★ 2026-10-20 定稿反转：switchRestartL1（切图案 L1 重演）从失败项移除（见 P3 打印处注释）。
    //   pOk 仍守：开屏写实闪现 / 切换写实冻结闪现 / L1 观赏时长 / 黑屏。
    const pOk = tl.route ? (!tl.openIdleReveal && (!tl.switchFlash) && res.L1ok !== false && (res.blackScreen !== true)) : true;
    VERDICT.push({ NAME, cam: res.camVerdict, reveal: res.blackScreen ? '❌黑屏' : (res.contentAtReveal ? '✅' : '?'), cache: res.dup.length ? '❌双倍下载' : '✅', 观赏: pOk ? '✅' : '❌(看P3/P4/L1)' });
  }
  await b.close();
  log('\n==== 总 verdict ====');
  for (const v of VERDICT) log(`  [${v.NAME}] 镜头:${v.cam} ｜ 揭幕:${v.reveal} ｜ 缓存:${v.cache} ｜ 观赏:${v.观赏}`);
  log('截图留档: tests/data/closed-loop/<模型名>/');
  log('DONE');
}

main().catch(e => { console.error('探针异常:', e?.stack || e?.message || e); process.exit(1); });
