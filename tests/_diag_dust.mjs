/**
 * _diag_dust.mjs —— 「L1 应是轮廓微尘，实际一坨一坨」结案探针（只读取证）
 *
 * ★ 问题：用户截图（曾侯乙编钟）L1~L4 期看到全尺寸彩色高斯团块，毫无微尘剪影观感。
 * ★ 两种假设（判据 = 编译产物 GLSL，红线「补丁只认编译产物」）：
 *   A. 尘埃坡道补丁（gsplatCornerVS 的 uWbDust/smoothstep(0.60,0.95)）根本没进编译产物
 *      ⇒ L1 就是全尺寸 splat ⇒ 真 bug，修注入。
 *   B. 补丁在，但 L1 plateau 35%×300万=100万颗 σ≈2px 尘埃点 overdraw ~8× 糊满全屏
 *      ⇒ 调参问题（plateau 水位/点径/时长）。
 * ★ 判据：
 *   · 编译产物含 'uWbDust' 且含 '0.002700' 且含 'smoothstep(0.60, 0.95' ⇒ 补丁在（假设 B）。
 *   · 含 'initCorner' 的主 VS 里没有 uWbDust ⇒ 补丁丢了（假设 A）。
 *   · 对照 uRevealP（闸门，已证实生效）作阳性参照。
 *   · 附 L1 plateau / L2 中段 / L4 三张 canvas 截图 + grain（高频能量）指标：
 *     尘埃雾 grain 高，全尺寸团块 grain 低 —— 供观感裁决。
 *
 * 用法：node tests/_diag_dust.mjs "模型名" [秒数]
 */
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { readFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';

const NAME = process.argv[2] || '曾侯乙编钟';
const SECS = Number(process.argv[3] || 60);
const TAG = NAME.slice(0, 8).replace(/\s+/g, '');
const DIR = 'D:/HBuilderProjects/web3D/tests/out/dust';
mkdirSync(DIR, { recursive: true });

// ★ 2026-10-20：去掉 --enable-unsafe-webgpu / WebGPUAllowUnsafeAPIs。
//   带上它们时 headless 会落到 **WGSL 混合路径**（[wb:path] 报 shader 语言=unknown(no-patch)）
//   ⇒ m14 的 GLSL 注入不生效、frameUpdate 钩子不点火 ⇒ 四层与 m31 都测不到（取证失真）。
//   去掉后固定走 WebGL2/ANGLE D3D11（GLSL）= showcase quad 路线的真实后端。
//   ⚠️ 只改**被测后端**，不改任何判定口径与阈值。
const b = await chromium.launch({
  headless: true,
  args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu-rasterization',
    '--disable-webgpu', '--disable-features=WebGPU']
});
const page = await b.newPage({ viewport: { width: 1280, height: 860 } });
// ★ 强制 preserveDrawingBuffer（同 _diag_195c v2c 教训：否则截图在合成/清屏间抖动）
await page.addInitScript(() => {
  try {
    const orig = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, attrs) {
      if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') {
        attrs = (attrs && typeof attrs === 'object') ? attrs : {};
        attrs.preserveDrawingBuffer = true;
      }
      return orig.call(this, type, attrs);
    };
  } catch (e) { /* noop */ }
});
// ★★ 决定性取证：钩住 shaderSource 真实 GLSL（编译产物），存进每窗 __wbGLSL
await page.addInitScript(() => {
  try {
    for (const C of [window.WebGL2RenderingContext, window.WebGLRenderingContext]) {
      if (!C) continue;
      const proto = C.prototype;
      if (!proto.__wbSsHooked) {
        const orig = proto.shaderSource;
        proto.shaderSource = function (sh, src) {
          try {
            const w = (typeof window !== 'undefined') ? window : globalThis;
            if (!w.__wbGLSL) w.__wbGLSL = [];
            if (typeof src === 'string' && w.__wbGLSL.length < 400) w.__wbGLSL.push(src);
          } catch (e) { /* noop */ }
          return orig.call(this, sh, src);
        };
        proto.__wbSsHooked = true;
      }
    }
  } catch (e) { /* noop */ }
});
// ★ 可选：开启 m31 POINTS 微尘层（`?wbpts=1` 等价，sessionStorage 早于 iframe 注入）
const PTS = process.argv.includes('--pts');
// ★ 2026-10-21 交接窗数值取证开关（见文件尾 xfcheck 块）
const XFCHK = process.argv.includes('--xfcheck');
const PTS2 = process.argv.includes('--pts2');
if (PTS || PTS2) {
  await page.addInitScript((mode) => {
    try { sessionStorage.setItem('__wbPointsOn', mode); } catch (e) { /* noop */ }
  }, PTS2 ? '2' : '1');
}
// 收集 m14 的 fail-soft 告警（锚点缺失会 console.warn）；含 m31 自身取证日志
const warns = [];
page.on('console', m => {
  const t = m.text();
  // ★ 2026-10-20 加 octree-fx：m27 的 [诊断]/停止行不含 m14|m15|wb:points|error，
  //   旧过滤会把它们全丢掉（观测盲区）⇒ LOD/非 LOD 的降噪效果无法取证。
  if (t.includes('⚠') || t.includes('anchor') || /m14|m15|wb:points|wb:centers|octree-fx|error/i.test(t)) warns.push(t.slice(0, 200));
  if ((PTS || PTS2) && /error|shader|compile|wb:points|wb:centers|fit/i.test(t)) warns.push('[ALL] ' + t.slice(0, 240));
});
page.on('pageerror', e => warns.push('[PAGEERROR] ' + String(e && e.stack || e).slice(0, 600)));

await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForTimeout(3500);

let clicked = false;
for (let i = 0; i < 25 && !clicked; i++) {
  const loc = page.getByText(NAME, { exact: false }).first();
  if (await loc.count() > 0) {
    await loc.scrollIntoViewIfNeeded().catch(() => { });
    await page.waitForTimeout(500);
    await loc.click({ force: true }).catch(() => { });
    clicked = true; break;
  }
  // ★ 2026-10-20 修：showcase 的滚动容器是 `.app-main`（非 body，App.css overflow:auto），
  //   只滚 body 会让深页模型（如 spz Butterfly）永远「找不到卡片」。与 probe.mjs 同口径。
  await page.evaluate(() => {
    const el = document.querySelector('.app-main');
    if (el) el.scrollTop = el.scrollHeight;
    window.scrollTo(0, document.body.scrollHeight);
  }).catch(() => { });
  await page.waitForTimeout(700);
}
if (!clicked) { console.log('❌ 没找到卡片：' + NAME); await b.close(); process.exit(2); }
const T0 = Date.now();

async function killPoster() {
  for (let i = 0; i < 40; i++) {
    const ok = await page.evaluate(() => {
      const el = document.querySelector('.sg-modal-poster');
      if (el) { el.style.transition = 'none'; el.style.opacity = '0'; el.style.pointerEvents = 'none'; return true; }
      return false;
    }).catch(() => false);
    if (ok) return true;
    await page.waitForTimeout(150);
  }
  return false;
}
await killPoster();

const readState = () => page.evaluate(() => {
  try {
    const cands = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='));
    let fr = null, area = -1;
    for (const f of cands) { const rc = f.getBoundingClientRect(); const a = rc.width * rc.height; if (a > area) { area = a; fr = f; } }
    const w = fr && fr.contentWindow;
    let skel = null, rev = null, ph = null;
    try {
      skel = w && w.__wbSkeleton && w.__wbSkeleton.state ? w.__wbSkeleton.state() : null;
      rev = (w && w.__wbReveal && w.__wbReveal.state) ? w.__wbReveal.state() : null;
      ph = w && w.__wbPhase ? w.__wbPhase : null;
    } catch { }
    const rc = fr && fr.getBoundingClientRect();
    // ★ 2026-10-20 取证：iframe src 里的 _wbv（VIEWER_VERSION）——区分「文档新旧」，
    //   否则 MODE 对不上时无法分辨是代码问题还是探针选错了 iframe。
    let srcWbv = null;
    try { srcWbv = ((fr.getAttribute('src') || '').match(/_wbv=([\w]+)/) || [])[1] || null; } catch (e) { }
    let canvasRect = null;
    try {
      const cs = fr && fr.contentDocument ? [...fr.contentDocument.querySelectorAll('canvas')] : [];
      let big = null, ba = -1;
      for (const c of cs) { const r = c.getBoundingClientRect(); const a = r.width * r.height; if (a > ba) { ba = a; big = c; } }
      if (big) { const r = big.getBoundingClientRect(); canvasRect = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; }
    } catch { }
    const recCount = rev ? rev.count : null, recRevealK = rev ? rev.revealK : null;
    return {
      phase: skel ? skel.phase : null,
      revCount: recCount, revRevealK: recRevealK,
      uRevealP: (recCount && recRevealK != null) ? Math.max(0, Math.min(1, recRevealK / recCount)) : 0,
      gateMode: rev ? (rev.dataReady ? 'idx' : 'hash') : null,
      skelScale: ph ? ph.skelScale : null, colorMix: ph ? ph.colorMix : null,
      skelK: skel ? skel.skelK : null,
      // ★ #颗粒膜 第五刀：POINTS 微尘层状态（built/ready/active/revealed/alpha）
      points: (w && w.__wbPoints && typeof w.__wbPoints.state === 'function')
        ? w.__wbPoints.state() : null,
      // ★ 2026-10-20：LOD 路线取证（P0-16 双时间轴竞争）——m27 是否在驱动同一 prim.count。
      //   coarseReady=true ⇒ 本模型走 LOD；此时 m14 应已跳过 sync（phase 无效一律不推）。
      oct: (w && w.__wbOctreeFx && w.__wbOctreeFx.state)
        ? (function () { try { const o = w.__wbOctreeFx.state(); return { coarseReady: !!o.coarseReady, count: o.count, renderers: o.materials }; } catch (e) { return null; } })()
        : null,
      glslCount: w && w.__wbGLSL ? w.__wbGLSL.length : 0,
      ssVal: (function(){try{return fr.contentWindow.sessionStorage.getItem("__wbPointsOn")}catch(e){return "ERR"}})(), srch: (function(){try{return (fr.contentWindow.location.search||"").slice(0,1200)}catch(e){return "ERR"}})(), srcWbv: srcWbv, canvasInParent: (rc && canvasRect) ? { x: Math.round(rc.x + canvasRect.x), y: Math.round(rc.y + canvasRect.y), w: canvasRect.w, h: canvasRect.h } : null,
    };
  } catch (e) { return { err: String(e).slice(0, 60) }; }
}).catch(() => ({ err: 'eval fail' }));

// ★ 2026-10-20 点径扫描（P1-4）：`--dotsweep=1.3,1.9,2.5`，在同一 L1 平台期内用
//   `__wbPoints.tune({maxPx})` 现场切值、逐值截图，避免"改常量重跑 N 次"。
//   前置：tune() 必须真写材质（P0-17，已修）。
const DOTS = (process.argv.find(a => a.startsWith('--dotsweep=')) || '')
  .split('=').slice(1).join('=').split(',').map(Number).filter(n => n > 0);
const tuneViewer = (patch) => page.evaluate((p) => {
  const cands = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='));
  let fr = null, area = -1;
  for (const f of cands) { const r = f.getBoundingClientRect(); const a = r.width * r.height; if (a > area) { area = a; fr = f; } }
  try {
    if (!fr || !fr.contentWindow || !fr.contentWindow.__wbPoints) return 'no-api';
    return fr.contentWindow.__wbPoints.tune(p);
  } catch (e) { return 'ERR:' + String(e).slice(0, 60); }
}, patch).catch(() => 'eval-fail');

async function shot(label, canvasInParent) {
  if (!canvasInParent) return null;
  const f = `${DIR}/${TAG}-${label}.png`;
  try {
    await page.screenshot({ path: f });
    const png = PNG.sync.read(await readFile(f));
    const { x, y, w, h } = canvasInParent;
    const x0 = Math.max(0, x), y0 = Math.max(0, y), x1 = Math.min(png.width, x + w), y1 = Math.min(png.height, y + h);
    let lit = 0, sum = 0, n = 0, grad = 0, gn = 0;
    for (let yy = y0; yy < y1; yy += 2) {
      for (let xx = x0; xx < x1; xx += 2) {
        const i = (png.width * yy + xx) << 2;
        const l = 0.299 * png.data[i] + 0.587 * png.data[i + 1] + 0.114 * png.data[i + 2];
        n++; sum += l;
        if (l > 12) lit++;
        if (xx + 2 < x1 && yy + 2 < y1) {
          const j = (png.width * (yy + 2) + xx + 2) << 2;
          const l2 = 0.299 * png.data[j] + 0.587 * png.data[j + 1] + 0.114 * png.data[j + 2];
          grad += Math.abs(l - l2); gn++;
        }
      }
    }
    const meanLuma = sum / n;
    return { litRatio: +(lit / n).toFixed(4), meanLuma: +meanLuma.toFixed(1), grain: +(grad / gn / Math.max(meanLuma, 1)).toFixed(3), file: f };
  } catch { return null; }
}

// ── 采样主循环：L1 plateau / L2 中段(skelScale≈0.35~0.55) / L4(done) 三点 ──
console.log('  等待相位推进并三点采样 …');
// ── ★ 2026-10-21 抽帧模式（--film）：从揭幕起按 ~3fps 连续截图，覆盖 L1→L4 全程，
//   用于**肉眼逐帧核对**分层观感（L1 灰白轮廓 / L2 彩色渐密 / L3 凝结波 / L4 写实），
//   而不是只看聚合指标。跑完会打印每帧指标表，图片在输出目录。
// ★ 凝结窗旋钮取证（--handover=0.6）：写进 sessionStorage（与 iframe 同源共享），
//   让 m15 的 SKEL_HANDOVER_P 用旋钮值，量化"拉长凝结波"的观感收益。
const HV = (process.argv.find((a) => a.startsWith('--handover=')) || '').split('=')[1];
if (HV) { await page.evaluate((v) => sessionStorage.setItem('__wbHandover', v), HV); console.log('[handover] 已设置 __wbHandover=' + HV); }

const FILM = process.argv.includes('--film');
if (FILM) {
  console.log('\n==== 抽帧（--film）：揭幕起连续截图 ====');
  const rows = [];
  const tf = Date.now();
  let n = 0;
  while (Date.now() - tf < 30000) {
    const st = await readState();
    if (st.canvasInParent) {
      const px = await shot('film' + String(n).padStart(3, '0'), st.canvasInParent);
      if (px) {
        rows.push({
          n, ms: Date.now() - tf, ph: st.phase || '?', ss: st.skelScale,
          rev: st.uRevealP, lit: px.litRatio, luma: px.meanLuma, grain: px.grain,
          ptsRev: st.points ? st.points.revealed : null, xf: st.points ? st.points.xfade : null
        });
      }
    }
    n += 1;
    await page.waitForTimeout(60);
  }
  console.log('  帧  时间ms  相位  skelScale  reveal  lit     luma   grain  颗粒数   xf');
  for (const r of rows) {
    console.log(`  ${String(r.n).padStart(3)}  ${String(r.ms).padStart(6)}  ${String(r.ph).padEnd(4)}  ${String(r.ss).padStart(6)}  ${String(r.rev).padStart(5)}  ${String(r.lit).padStart(6)}  ${String(r.luma).padStart(6)}  ${String(r.grain).padStart(5)}  ${String(r.ptsRev).padStart(7)}  ${r.xf}`);
  }
  console.log('\n输出目录: ' + DIR);
  await b.close();
  process.exit(0);
}

const hits = { L1: null, L2mid: null, L2late: null, L4: null, L2dust: null };
let lastPhase = 'init';
for (let s = 0; s < SECS * 6; s++) {
  const st = await readState();
  const t = Date.now() - T0;
  const ph = st.phase;
  if (ph !== lastPhase) { console.log(`  +${t}ms phase ${lastPhase} → ${ph}  skelScale=${st.skelScale} uRevealP=${st.uRevealP?.toFixed?.(3)} colorMix=${st.colorMix}`); lastPhase = ph; }
  const ss = Number(st.skelScale);
  // ★ 2026-10-20 补采样（不改任何判定口径）：m31 POINTS 层状态机取证。
  //   判据必须能分辨「逻辑态 active」与「真的画出了点」⇒ 单独打印 revealed（= 引擎 draw count 真值）
  //   与 reason（fail-soft 原因）。逻辑态 active=true 但 revealed=0 ⇒ 0 点出画 = 假绿。
  if (st.points && st.points.mode > 0) {
    const p = st.points;
    const sig = `${p.built}|${p.ready}|${p.active}|${p.revealed > 0 ? 'R' : 'r0'}|${p.reason || '-'}`;
    if (sig !== globalThis.__wbPtsSig) {
      globalThis.__wbPtsSig = sig;
      console.log(`  +${t}ms [pts] mode=${p.mode} built=${p.built} ready=${p.ready} active=${p.active} count=${p.count} revealed=${p.revealed} alpha=${p.alpha} alphaOut=${p.alphaOut} order=${p.orderSrc || '?'} xf=${p.xfade} reason=${p.reason || '-'}` + (st.oct ? ` oct={cR:${st.oct.coarseReady},cnt:${st.oct.count},rend:${st.oct.renderers}}` : ''));
    }
  } else {
    // ★ 2026-10-20 未接管分支也取证：ssVal/srch/wbv 直接定位「谁把 MODE 拉成 0」
    //   （ssVal=sessionStorage 值；srch=iframe location.search；wbv=iframe 文档版本）
    if (!globalThis.__wbPtsMiss) {
      globalThis.__wbPtsMiss = 1;
      const _m = st.points ? st.points.mode : 'N/A';
      console.log(`  +${t}ms [pts] ⚠ 未接管 mode=${_m} ss=${st.ssVal ?? 'null'} wbv=${st.srcWbv ?? '?'} srch=${st.srch ?? '?'}`);
      // ★ 全量取证：列出所有 viewer26 iframe 的 wbv 与 mode（卡片预览与弹窗可能不同版本）
      if (globalThis.__wbPtsMiss === 1) {
        globalThis.__wbPtsMiss = 2;
        const all = await page.evaluate(() => {
          try {
            return [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('supersplat-viewer26') || (f.getAttribute('src') || '').includes('content='))
              .map(f => { let v = '?', m = '?'; try { v = (f.getAttribute('src').match(/_wbv=([\w]+)/) || [])[1] || '-'; m = f.contentWindow.__wbPoints ? f.contentWindow.__wbPoints.state().mode : 'no-api'; } catch (e) { m = 'ERR'; } return { wbv: v, mode: m, w: Math.round(f.getBoundingClientRect().width) }; });
          } catch (e) { return [{ err: String(e).slice(0, 60) }]; }
        }).catch(e => [{ err: String(e).slice(0, 60) }]);
        console.log(`  [frames] ${JSON.stringify(all)}`);
      }
    }
  }
  // ★ #颗粒膜（2026-10-19）：钉尘高水位膜面取证——skelScale 钉在尘埃值(≤0.06)且水位 40~80%
  //   （SKEL_HANDOVER_P=0.85 之前的「纯尘埃填充段」）。这是用户核心诉求「轮廓颗粒点云
  //   立体感」的直接判据帧；旧曲线下此窗口不存在（sk 匀速爬升），故放在修复后验证。
  if (!hits.L2dust && ph === 'L2' && ss != null && ss <= 0.06 && st.uRevealP > 0.4 && st.uRevealP < 0.8 && st.canvasInParent) {
    const px = await shot('L2dust', st.canvasInParent);
    if (px) { hits.L2dust = { ...px, skelScale: ss, uRevealP: +st.uRevealP.toFixed(3) }; console.log(`  +${t}ms [L2 钉尘高水位] skelScale=${ss} reveal=${st.uRevealP.toFixed(3)} lit=${px.litRatio} luma=${px.meanLuma} grain=${px.grain}`); }
  }
  if (!hits.L1 && ph === 'L1' && ss != null && Math.abs(ss - 0.05) < 0.015 && st.canvasInParent) {
    if (DOTS.length) {
      // 单次运行内扫完所有点径（L1 平台期 3s，每值 650ms 等一帧）
      hits.sweep = [];
      for (const v of DOTS) {
        const ok = await tuneViewer({ maxPx: v });
        await page.waitForTimeout(650);
        const px = await shot(`L1px${v}`, st.canvasInParent);
        if (px) {
          hits.sweep.push({ maxPx: v, ...px });
          console.log(`  +${t}ms [sweep] maxPx=${v} tune=${JSON.stringify(ok)} lit=${px.litRatio} luma=${px.meanLuma} grain=${px.grain}`);
        }
      }
      await tuneViewer({ maxPx: 2.5 });          // 复原默认，避免污染后续帧
      const last = hits.sweep[hits.sweep.length - 1];
      if (last) hits.L1 = { ...last, skelScale: ss, uRevealP: +st.uRevealP.toFixed(3), skelK: st.skelK };
    } else {
      const px = await shot('L1plateau', st.canvasInParent);
      if (px) { hits.L1 = { ...px, skelScale: ss, uRevealP: +st.uRevealP.toFixed(3), skelK: st.skelK }; console.log(`  +${t}ms [L1 plateau] skelScale=${ss} reveal=${st.uRevealP.toFixed(3)} skelK=${st.skelK} lit=${px.litRatio} luma=${px.meanLuma} grain=${px.grain}`); }
    }
  }
  if (!hits.L2mid && (ph === 'L2' || ph === 'L3') && ss != null && ss > 0.3 && ss < 0.6 && st.canvasInParent) {
    const px = await shot('L2mid', st.canvasInParent);
    if (px) { hits.L2mid = { ...px, skelScale: ss, uRevealP: +st.uRevealP.toFixed(3) }; console.log(`  +${t}ms [L2/L3 中段] skelScale=${ss.toFixed(3)} reveal=${st.uRevealP.toFixed(3)} lit=${px.litRatio} luma=${px.meanLuma} grain=${px.grain}`); }
  }
  // ★ 2026-10-21 交接窗关键帧（用户实测「最后写实直接变暗黑屏」的那一帧）：
  //   旧口径 alpha=(1-e)^2 + splat 全程 uRevealK=0 ⇒ 此帧几乎全黑（luma 个位数）。
  //   修复后为互补交叉淡化 ⇒ 此帧应保持可见（luma 明显高于黑屏判据）。
  if (!hits.L2late && (ph === 'L2' || ph === 'L3') && ss != null && ss >= 0.6 && ss < 0.999 && st.canvasInParent) {
    const px = await shot('L2late', st.canvasInParent);
    if (px) {
      hits.L2late = { ...px, skelScale: ss };
      console.log(`  +${t}ms [交接窗 black 判据] skelScale=${ss.toFixed(3)} lit=${px.litRatio} luma=${px.meanLuma} grain=${px.grain} ptsAlphaOut=${st.points ? st.points.alphaOut : '?'} xf=${st.points ? st.points.xfade : '?'}`
        + (px.meanLuma < 12 ? '  ❌ 疑似黑屏' : '  ✅ 无黑屏'));
    }
  }
  if (!hits.L4 && st.revCount && st.revRevealK != null && st.revRevealK >= st.revCount && st.skelScale === 1 && st.canvasInParent) {
    const px = await shot('L4full', st.canvasInParent);
    if (px) { hits.L4 = { ...px, skelScale: 1 }; console.log(`  +${t}ms [L4 终态] lit=${px.litRatio} luma=${px.meanLuma} grain=${px.grain}`); }
  }
  if (hits.L1 && hits.L2mid && hits.L4) break;
  await page.waitForTimeout(120);
}

// ── ★ 2026-10-21 交接窗数值取证（--xfcheck）──────────────────────────────
//   为什么需要：交接窗只占最后 15%（狮子山约 1.4s），截图轮询（~1s/次）极易错过；
//   而「会不会黑屏」在数学上等价于「xfade∈(0,1) 期间 splat 的 uRevealK 是否 >0」。
//   本取证在**页内 50ms 高频轮询**，直接读交接系数与让位闸返回值（不依赖截图时序）。
if (XFCHK) {
  // ★ 2026-10-21 交接窗数值取证：headless 的页内计时器会被节流（50ms setInterval 几乎不触发），
  //   因此改由 **Node 侧 CDP 高频轮询**（不受节流）；并用 replay 从头重演一次拿干净窗口。
  // ★ 必须在 **viewer iframe 内**执行（父页面没有 __wbSkeleton/__wbPoints）
  const inFrame = (arg) => page.evaluate((code) => {
    const fr = [...document.querySelectorAll('iframe')]
      .filter((f) => (f.getAttribute('src') || '').includes('content='))
      .sort((a, b) => (b.getBoundingClientRect().width * b.getBoundingClientRect().height)
        - (a.getBoundingClientRect().width * a.getBoundingClientRect().height))[0];
    if (!fr || !fr.contentWindow) return 'no-frame';
    try { return (new Function('w', code))(fr.contentWindow); }
    catch (e) { return 'ERR:' + e.message; }
  }, arg).catch(() => 'eval-fail');
  const rp = await inFrame('return (w.__wbSkeleton && w.__wbSkeleton.replay) ? w.__wbSkeleton.replay({ fillFrom: 0 }) : "no-replay-api";');
  console.log(`\n==== 交接窗取证（replay ⇒ ${JSON.stringify(rp)}）====`);
  const xs = [];
  const t0 = Date.now();
  while (Date.now() - t0 < 26000) {
    const st = await readState();
    const ss = st.skelScale;
    if (ss != null && ss >= 0.5 && ss < 0.999) {
      const ovr = await inFrame('return w.__wbPoints ? w.__wbPoints.overrideRevealK(0.9) : "no-api";');
      xs.push({ ss, xf: st.points ? st.points.xfade : null, aOut: st.points ? st.points.alphaOut : null, ovr });
    }
    await page.waitForTimeout(25);
  }
  for (const x of xs.slice(0, 10)) {
    console.log(`  ss=${x.ss.toFixed ? x.ss.toFixed(3) : x.ss} xf=${x.xf} ptsAlphaOut=${x.aOut} splatRevealK=${x.ovr === null ? 'null(放行)' : x.ovr}`);
  }
  const mid = xs.filter((x) => x.xf != null && x.xf > 0.05 && x.xf < 0.95);
  const bad = mid.filter((x) => x.ovr === 0 || x.ovr === 'ERR');
  console.log(`  ⇒ 交接中段样本=${mid.length} 条，其中「splat 仍被钉 0/不可用」=${bad.length} 条 `
    + (bad.length === 0 && mid.length > 0 ? '✅ 互补交叉淡化生效（无黑屏窗口）'
      : (mid.length === 0 ? '⚠ 未采到中段（窗口过短或采样过疏）' : '❌ 仍存在黑屏窗口')));
}

// ── ★ 2026-10-21 图案差异取证（--patterncheck=keyA,keyB）────────────────
//   用户诉求「现在切换的图案都是一样的」必须**量化坐实**：同一水位下切换两个图案，
//   填充的空间分布必须有可测差异（否则等于图案没生效）。
//   取证三要素：① rank 数组签名是否随图案变化；② m31 是否触发重排日志；③ 同水位帧像素差异。
const PC = (process.argv.find((a) => a.startsWith('--patterncheck=')) || '').split('=').slice(1).join('=');
if (PC && hits.L4) {
  const keys = PC.split(',').map((x) => x.trim()).filter(Boolean);
  const inF = (code) => page.evaluate((c) => {
    const fr = [...document.querySelectorAll('iframe')]
      .filter((f) => (f.getAttribute('src') || '').includes('content='))
      .sort((a, b) => (b.getBoundingClientRect().width * b.getBoundingClientRect().height)
        - (a.getBoundingClientRect().width * a.getBoundingClientRect().height))[0];
    if (!fr || !fr.contentWindow) return 'no-frame';
    try { return (new Function('w', c))(fr.contentWindow); } catch (e) { return 'ERR:' + e.message; }
  }, code).catch(() => 'eval-fail');
  const shots = [];
  for (const key of keys) {
    const r = await inF(`
      var out = {};
      out.hadPatternAPI = !!w.__wbPattern;
      if (w.__wbPattern && w.__wbPattern.setStrategy) out.set = w.__wbPattern.setStrategy('${key}');
      out.sigBefore = w.__wbOrderTexRanks ? [w.__wbOrderTexRanks[0], w.__wbOrderTexRanks[123], w.__wbOrderTexRanks[4567]] : null;
      if (typeof w.__wbOrderTexRebuild === 'function') out.rebuild = w.__wbOrderTexRebuild();
      else out.rebuild = 'no-entry';
      out.sigAfter = w.__wbOrderTexRanks ? [w.__wbOrderTexRanks[0], w.__wbOrderTexRanks[123], w.__wbOrderTexRanks[4567]] : null;
      out.replay = (w.__wbSkeleton && w.__wbSkeleton.replay) ? w.__wbSkeleton.replay({ fillFrom: 0 }) : 'no-replay';
      return out;
    `);
    console.log(`\n[pattern ${key}] ${JSON.stringify(r)}`);
    const stChk = await inF('return w.__wbPoints ? w.__wbPoints.state() : null;');
    if (stChk) console.log(`  [pattern ${key}] 重排后 state: orderSrc=${stChk.orderSrc} orderRev=${stChk.orderRev} count=${stChk.count}`);
    // 重演后等到填充中段（reveal≈0.4）再截图，保证两个图案可比
    const t2 = Date.now();
    let px = null;
    while (Date.now() - t2 < 30000 && !px) {
      const st = await readState();
      if (st.uRevealP != null && st.uRevealP >= 0.35 && st.uRevealP <= 0.5 && st.canvasInParent) {
        px = await shot('pat-' + key.replace(/[^\w]/g, '_'), st.canvasInParent);
        if (px) console.log(`  [pattern ${key}] 帧 reveal=${st.uRevealP.toFixed(3)} lit=${px.litRatio} luma=${px.meanLuma} grain=${px.grain}`);
      }
      await page.waitForTimeout(120);
    }
    if (px) shots.push({ key, file: `${DIR}/${TAG}-pat-${key.replace(/[^\w]/g, '_')}.png`, ...px });
  }
  // 同公式逐像素比对：两个图案的填充分布必须有差异
  if (shots.length === 2) {
    const { PNG } = await import('pngjs');
    const fs2 = await import('node:fs');
    const load = (n) => PNG.sync.read(fs2.readFileSync(n));
    const a = load(shots[0].file), b = load(shots[1].file);
    let diff = 0, n = 0;
    const W = Math.min(a.width, b.width), H = Math.min(a.height, b.height);
    for (let y = 0; y < H; y += 2) {
      for (let x = 0; x < W; x += 2) {
        const i = (y * a.width + x) * 4, j = (y * b.width + x) * 4;
        const la = a.data[i] * 0.299 + a.data[i + 1] * 0.587 + a.data[i + 2] * 0.114;
        const lb = b.data[j] * 0.299 + b.data[j + 1] * 0.587 + b.data[j + 2] * 0.114;
        if (Math.abs(la - lb) > 8) diff += 1;
        n += 1;
      }
    }
    const pct = (diff / n * 100);
    console.log(`\n[图案差异判据] ${shots[0].key} vs ${shots[1].key} ⇒ 差异像素 ${pct.toFixed(1)}% `
      + (pct >= 3 ? '✅ 图案切换确实改变了填充分布' : '❌ 两图案几乎一致（图案未生效）'));
  }
}

// ── ★ 2026-10-20 图案重演取证（--replay）：L4 后调 replay({fillFrom:0})，
//    断言「phase 回 L1（revealK 掉回微尘水位）→ 重新长回 L4」＝切图案按 L1-L4 渐进渲染。
const REPLAY = process.argv.includes('--replay');
if (REPLAY && hits.L4 && !globalThis.__replayed) {
  globalThis.__replayed = true;
  const r = await page.evaluate(() => { try { return window.__wbSkeleton.replay({ fillFrom: 0 }); } catch (e) { return 'ERR:' + e.message + ' @' + String(e.stack || '').split('\n')[1]; } }).catch((e) => 'eval-fail:' + String(e).slice(0, 80));
  console.log(`  [replay] 调用 __wbSkeleton.replay({fillFrom:0}) ⇒ ${JSON.stringify(r)}`);
  const T1 = Date.now();
  let lastSig = '', sawL1 = false, sawRefill = false;
  while (Date.now() - T1 < 14000) {
    const st = await readState();
    const ph = st.phase, rk = st.uRevealP != null ? +st.uRevealP : null;
    if (ph != null && rk != null) {
      const sig = `${ph}|${rk.toFixed(3)}`;
      if (sig !== lastSig) {
        lastSig = sig;
        console.log(`  +${Date.now() - T1}ms [replay] phase=${ph} revealK=${rk.toFixed(4)}`);
        if (ph === 'L1' && rk < 0.06) sawL1 = true;
        if (ph !== 'L1' && rk > 0.5) sawRefill = true;
      }
    }
    await page.waitForTimeout(400);
  }
  const st2 = await readState();
  const fin = st2.phase + '/' + (st2.uRevealP != null ? (+st2.uRevealP).toFixed(3) : '?');
  console.log(`  [replay] ${sawL1 && sawRefill ? '✅' : '❌'} L1 微尘重现=${sawL1} 按新序补满=${sawRefill} 终态=${fin}`);
}

// ── 编译产物 GLSL 标记扫描（红线：只认编译产物）──
const glsl = await page.evaluate(() => {
  const cands = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='));
  let fr = null, area = -1;
  for (const f of cands) { const rc = f.getBoundingClientRect(); const a = rc.width * rc.height; if (a > area) { area = a; fr = f; } }
  return (fr && fr.contentWindow && fr.contentWindow.__wbGLSL) ? fr.contentWindow.__wbGLSL : [];
}).catch(() => []);

const markers = {
  gate_uRevealP: 'uRevealP',
  gate_uWbHash: 'uWbHash',
  corner_uWbDust: 'uWbDust',
  corner_dustK: '0.002700',
  corner_ramp: 'smoothstep(0.60, 0.95',
  tone_uWbSkelK: 'uWbSkelK',
  tone_uWbTone: 'uWbTone',
  color_uWbColorMix: 'uWbColorMix',
  cornerChunk_initCorner: 'initCorner',
  alphaFloor: 'smoothstep(0.05, 0.7',
  disc_wbDustHard: 'wbDustHard',   // ★ 路径 A：m27 LOD 片段圆盘 mask（LOD 硬颗粒锚点）
};
const stat = {};
for (const k of Object.keys(markers)) stat[k] = 0;
for (const src of glsl) for (const k of Object.keys(markers)) if (src.indexOf(markers[k]) >= 0) stat[k] += 1;

console.log(`\n==== 编译产物 GLSL 扫描（共 ${glsl.length} 个 shader）====`);
for (const k of Object.keys(stat)) console.log(`  ${k.padEnd(24)} ${String(stat[k]).padStart(3)} 个 shader 含 "${markers[k]}"`);
// 主 VS（含 initCorner 的）里 dust ramp 是否在？
let mainVS = 0, mainVSWithDust = 0;
for (const src of glsl) if (src.indexOf('initCorner') >= 0) { mainVS++; if (src.indexOf('uWbDust') >= 0 && src.indexOf('0.002700') >= 0) mainVSWithDust++; }
console.log(`\n  含 initCorner 的主 VS：${mainVS} 个，其中同时含 uWbDust+0.002700（尘埃坡道已注入）：${mainVSWithDust} 个`);
// ★ 路径 A（LOD 硬颗粒圆盘）：扫描编译产物是否含 wbDustHard ⇒ m27 圆盘是否真注入
let discCnt = 0;
for (const src of glsl) if (src.indexOf('wbDustHard') >= 0) discCnt++;
const isLod = (() => { try { const c = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content=')); let fr = null, a = -1; for (const f of c) { const r = f.getBoundingClientRect(); const x = r.width * r.height; if (x > a) { a = x; fr = f; } } const w = fr && fr.contentWindow; return !!(w && w.__wbOctreeFx && w.__wbOctreeFx.state && w.__wbOctreeFx.state().coarseReady); } catch (e) { return false; } })();
console.log(`  LOD 硬颗粒圆盘(路径A) GLSL 含 'wbDustHard'：${discCnt} 个 shader`
  + (discCnt > 0 ? ' ✅ 圆盘已注入（LOD 尘埃期裁硬圆，与 m31 1.3px 硬点同质感）'
    : (isLod ? ' ❌ LOD 模型但圆盘未注入（fail-soft 保留软尘，查 injectGsplatPS 锚点）' : ' （非 LOD 路线，圆盘不应激活——由 m31 POINTS 层接管）')));
console.log(`\n==== m14/m15 控制台告警（fail-soft 锚点缺失会在此现身）====`);
// ★ 2026-10-20：12 → 24。实测 m19 的「✅ 复检通过」行排在第 13 位会被旧的 12 条上限截断
//   （探针观测盲区，不是代码问题）；放宽只为看得全，不参与任何判定。
const uniq = [...new Set(warns)].slice(0, 24);
if (!uniq.length) console.log('  （无 ⚠ 告警）');
for (const w of uniq) console.log('  · ' + w);

console.log('\n==== 裁决 ====');
// ★ 2026-10-21 修订：以「圆盘是否注入」为优先判据（时序无关，避免 LOD 未到 coarseReady 时误报）。
//   LOD 路线（octree）的尘埃机制 = m27 DUST_WORLD 收缩 + 路径A 圆盘裁硬圆，本就不走 m14 的 uWbDust 坡道，
//   故「主 VS 无 uWbDust」属预期，绝不能据此报 ❌ 假设 A（假警）。
if (discCnt > 0) {
  console.log('  ✅ LOD 硬颗粒圆盘(路径A)已注入 wbDustHard ⇒ LOD 尘埃期裁硬圆生效（与 m31 1.3px 硬点同质感）');
  if (mainVSWithDust > 0) console.log('     · 同时含 m14 尘埃坡道（非 LOD 路线亦覆盖）');
  if (hits.L1) console.log(`     · L1 plateau lit=${hits.L1.litRatio} grain=${hits.L1.grain} ⇒ ${hits.L1.litRatio > 0.8 ? '⚠ 覆盖仍偏高' : '✅ 稀疏颗粒剪影，有暗隙、颗粒感保留'}`);
} else if (mainVS > 0 && mainVSWithDust === 0) {
  console.log('  ❌ 假设 A 成立：主 VS 编译产物里【没有】尘埃坡道 ⇒ L1 微尘机制整体未生效（真 bug，修注入锚点/时序）');
} else if (mainVSWithDust > 0) {
  console.log('  ✅ 尘埃坡道在编译产物里 ⇒ 机制已生效；「一坨一坨」是调参/观感问题（假设 B）：');
  if (hits.L1) console.log(`     · L1 plateau skelK=${hits.L1.skelK} lit=${hits.L1.litRatio} grain=${hits.L1.grain} ⇒ ${hits.L1.skelK > 3e5 ? '❌ 仍百万级尘埃点 overdraw 糊满全屏（SKEL_MAX 未生效）' : (hits.L1.litRatio > 0.8 ? '⚠ 覆盖仍偏高' : '✅ 稀疏颗粒剪影：skelK 已落到 demo 量级，有暗隙、颗粒感保留')}`);
  console.log('     · 修正方向：压低 L1 plateau 显形水位（skelRatio）/调 DUST_K/拉长 L1 时长，见结案报告');
} else {
  console.log('  ⚠ 未捕获到含 initCorner 的主 VS（可能模型加载慢/路径不同），看告警与截图');
}
// ── ★ 2026-10-20 换模型验证（P0-15）：同一 iframe 内切到第二个模型，
//    验证 POINTS 层是否「回收旧层 + 用新模型顶点数重建」。
//    判据：built=true 且 revealed>0 且 count（顶点数）变成新模型的值。
//    反例（修复前）：_layer 仍指向已销毁 entity 的 prim ⇒ revealed 恒 0 或写野对象。
const SWITCH = (process.argv.find(a => a.startsWith('--switch=')) || '').split('=').slice(1).join('=');
if (SWITCH) {
  console.log(`\n==== 换模型验证：${NAME} → ${SWITCH} ====`);
  const before = await readState();
  console.log('  切换前: ' + JSON.stringify(before.points));
  await page.keyboard.press('Escape').catch(() => { });
  await page.waitForTimeout(1500);
  let clicked2 = false;
  for (let i = 0; i < 20 && !clicked2; i++) {
    const loc = page.getByText(SWITCH, { exact: false }).first();
    if (await loc.count() > 0) {
      await loc.scrollIntoViewIfNeeded().catch(() => { });
      await page.waitForTimeout(400);
      await loc.click({ force: true }).catch(() => { });
      clicked2 = true; break;
    }
    await page.evaluate(() => { const el = document.querySelector('.app-main'); if (el) el.scrollTop = el.scrollHeight; window.scrollTo(0, document.body.scrollHeight); }).catch(() => { });
    await page.waitForTimeout(700);
  }
  if (!clicked2) {
    console.log('  ❌ 没找到第二模型卡片：' + SWITCH);
  } else {
    await page.waitForTimeout(2500);
    await killPoster();
    const T1 = Date.now();
    let after = null;
    for (let i = 0; i < 80; i++) {
      const st = await readState();
      if (st.points && st.points.built && st.points.revealed > 0) { after = st; break; }
      await page.waitForTimeout(300);
    }
    const dt = Date.now() - T1;
    if (!after) {
      const st = await readState();
      console.log(`  ❌ 切换后未重建（${dt}ms）: ` + JSON.stringify(st.points) + ' err=' + (st.err || '-'));
    } else {
      const ok = after.points.count !== before.points?.count;
      console.log(`  ${ok ? '✅' : '⚠️'} 切换后已重建（${dt}ms）: ` + JSON.stringify(after.points));
      console.log(`     顶点数 ${before.points?.count} → ${after.points.count} ${ok ? '（已换成新模型）' : '（与原模型相同，可能是同一点数或未重建）'}`);
    }
  }
}

console.log('\n输出目录: ' + DIR);
await b.close();
