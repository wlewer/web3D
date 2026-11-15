/**
 * _diag_195b.mjs —— #195「揭幕窗口」细粒度取证（只读取证，不改业务代码）
 *
 * 为什么需要它：_diag_195.mjs 每 4 次采样截一张图，而软件渲染下图要数秒，
 *   把轮询间隔从 250ms 拖到 5~15s —— 恰好把「撤封面 → L1 起跑」这段最关键的
 *   盲区整段跳过（实测 +2415ms 撤封面，下一次有像素的采样已在 +7779ms）。
 *
 * 本脚本改为：
 *   · 状态 120ms 高频轮询，全程不截图（保证时间轴不失真）
 *   · **只在海报撤掉之后**才开始截图（预算全花在关键窗口），并在每张图上打时刻
 * 输出：phase 变化时间线（idle→L1→L2→L4）、撤封面时刻、撤后各帧亮度指标。
 *
 * 用法：node tests/_diag_195b.mjs "模型名" [秒数]
 *   前置：frontend 5173 + backend 8000 在线
 */
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { readFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';

const NAME = process.argv[2] || '扬州博物馆国宝厅';
const SECS = Number(process.argv[3] || 25);
// ★ 第 4 参 = 尘埃点径标定因子（0.0009 × 因子）。留空 ⇒ 出厂 1.0。
//   经 sessionStorage 注入：父页与 iframe 同源同 tab ⇒ iframe 内 m14 读得到（见 DUST_K 注释）。
const KF = process.argv[4] || '';
// ★ 传了因子 ⇒ 默认钉住 L1 取证；否则看完整 L1→L4 曲线（不钉）
const DO_PIN = KF !== '';
const TAG = NAME.slice(0, 8) + (KF ? `_k${KF}` : '_k1');
const DIR = 'D:/HBuilderProjects/web3D/tests/out/195b';
mkdirSync(DIR, { recursive: true });

const b = await chromium.launch({
  headless: true,
  args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs',
    '--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu-rasterization']
});
const page = await b.newPage({ viewport: { width: 1280, height: 860 } });
{
  const glInfo = await page.evaluate(() => {
    try {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl2') || c.getContext('webgl');
      if (!gl) return 'no-webgl';
      const d = gl.getExtension('WEBGL_debug_renderer_info');
      return d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    } catch (e) { return 'err'; }
  }).catch(() => '?');
  console.log('  GL RENDERER = ' + glInfo + (KF ? `   [DUST_K 因子=${KF}]` : '   [DUST_K 因子=1 出厂]'));
}

const logs = [];
page.on('console', m => {
  const t = m.text();
  if (/fast-reveal|揭幕|海报|frame:ready|restoreCameraState|wb:stage|L1 起跑|octree-ready|skeleton/.test(t)) logs.push(t.slice(0, 150));
});

await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded', timeout: 30000 });
if (KF) await page.evaluate(k => { try { sessionStorage.setItem('__wbDustK', k); } catch (e) { } }, KF).catch(() => { });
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
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)).catch(() => { });
  await page.waitForTimeout(700);
}
if (!clicked) { console.log('❌ 没找到卡片：' + NAME); await b.close(); process.exit(2); }

const T0 = Date.now();

const readState = () => page.evaluate(() => {
  try {
    const cands = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='));
    let fr = null, area = -1;
    for (const f of cands) { const rc = f.getBoundingClientRect(); const a = rc.width * rc.height; if (a > area) { area = a; fr = f; } }
    const w = fr && fr.contentWindow;
    const el = document.querySelector('.sg-modal-poster');
    let skel = null, live = 0, fl = null;
    try {
      skel = w && w.__wbSkeleton && w.__wbSkeleton.state ? w.__wbSkeleton.state() : null;
      live = w ? (w.__wbLiveSplats || 0) : 0;
      fl = w && w.__wbDiag ? (w.__wbDiag.fourLayer || null) : null;
    } catch { }
    return {
      live, frames: skel ? (skel.frames || 0) : 0,
      phase: skel ? skel.phase : null,
      count: skel ? skel.count : null,
      // ★ 显形模式：dataReady=true ⇒ 索引水位（跟随 splatId 次序）；false ⇒ 空间哈希（均匀散布）
      mode: fl && fl.mode ? (fl.mode.indexOf('index') >= 0 ? 'idx' : 'hash') : null,
      rK: fl && fl.reveal ? fl.reveal.revealK : null,
      posterOp: el ? getComputedStyle(el).opacity : null,
      rect: (() => { const r = fr && fr.getBoundingClientRect(); return r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } : null; })(),
    };
  } catch (e) { return { err: String(e).slice(0, 60) }; }
}).catch(() => ({ err: 'eval fail' }));

/** 把相位钉在 L1 中段（m15.holdAt），返回 ok / rejected / no-api / err */
async function pinL1() {
  return page.evaluate(() => {
    try {
      const cands = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='));
      let fr = null, area = -1;
      for (const f of cands) { const rc = f.getBoundingClientRect(); const a = rc.width * rc.height; if (a > area) { area = a; fr = f; } }
      const w = fr && fr.contentWindow;
      if (!w || !w.__wbSkeleton || typeof w.__wbSkeleton.holdAt !== 'function') return 'no-api';
      return w.__wbSkeleton.holdAt(0.03) ? 'ok' : 'rejected';
    } catch (e) { return 'err'; }
  }).catch(() => 'fail');
}

async function measure(rect, s) {
  const f = `${DIR}/${TAG}-${String(s).padStart(2, '0')}.png`;
  try {
    await page.screenshot({ path: f });
    const png = PNG.sync.read(await readFile(f));
    const { x, y, w, h } = rect;
    const x0 = Math.max(0, x), y0 = Math.max(0, y), x1 = Math.min(png.width, x + w), y1 = Math.min(png.height, y + h);
    let lit = 0, sum = 0, n = 0;
    for (let yy = y0; yy < y1; yy += 2) {
      for (let xx = x0; xx < x1; xx += 2) {
        const i = (png.width * yy + xx) << 2;
        const l = 0.299 * png.data[i] + 0.587 * png.data[i + 1] + 0.114 * png.data[i + 2];
        n++; sum += l;
        if (l > 12) lit++;
      }
    }
    return { litRatio: +(lit / n).toFixed(4), meanLuma: +(sum / n).toFixed(1) };
  } catch { return null; }
}

let rect = null, tReveal = null, shots = 0, pinned = false;
const rows = [];
const phaseEdges = [];
let lastPhase = '__init';

for (let s = 0; s < SECS * 8; s++) {
  const st = await readState();
  const t = Date.now() - T0;
  if (st.rect && !rect) rect = st.rect;
  if (st.phase !== lastPhase) { phaseEdges.push({ t, from: lastPhase, to: st.phase, frames: st.frames, live: st.live }); lastPhase = st.phase; }
  if (st.posterOp != null && Number(st.posterOp) < 0.5 && tReveal == null) tReveal = t;
  // ★ L1 只持续 l1Ms≈2.1s，而截图本身耗时数百 ms ⇒ 自然采样撞不稳。
  //   用 m15 的 holdAt 把相位钉在 L1 中段（f=0.03 ⇒ holdEl≈1.08s < l1Ms），从容取证。
  if (!pinned && st.phase === 'L1' && DO_PIN) {
    const r = await pinL1();
    if (r === 'ok') { pinned = true; console.log(`  +${String(t).padStart(5)}ms 📌 已钉住 L1（从容取证）`); }
  }

  const modeTag = st.mode ? ` ${st.mode}/rK=${st.rK}` : '';

  let px = null;
  // ★ 只在海报撤掉之后采像素；撤前不截图，避免把高频轮询拖垮
  if (tReveal != null && rect && shots < 10) { px = await measure(rect, s); if (px) shots++; }

  rows.push({ t, ...st, ...(px || {}) });
  if (px || (t % 2000 < 130)) {
    console.log(`  +${String(t).padStart(5)}ms phase=${String(st.phase ?? '-').padStart(4)} frames=${String(st.frames).padStart(3)} live=${String(st.live).padStart(8)} poster=${st.posterOp ?? '-'}${modeTag}  ` +
      (px ? `litRatio=${px.litRatio} meanLuma=${px.meanLuma}` : ''));
  }
  await page.waitForTimeout(120);
}

console.log('\n==== phase 边界 ====');
for (const e of phaseEdges) console.log(`  +${String(e.t).padStart(5)}ms  ${e.from} → ${e.to}  (frames=${e.frames}, live=${e.live})`);
console.log(`\n撤封面时刻 tReveal = ${tReveal == null ? '未撤' : '+' + tReveal + 'ms'}`);
const after = rows.filter(r => r.litRatio != null);
console.log('\n==== 撤封面后的亮度序列 ====');
for (const r of after) console.log(`  +${String(r.t).padStart(5)}ms phase=${String(r.phase ?? '-').padStart(4)} frames=${String(r.frames).padStart(3)}  litRatio=${r.litRatio} meanLuma=${r.meanLuma}`);
const firstDark = after.find(r => r.litRatio < 0.02);
console.log(`\n首个 litRatio<0.02（肉眼近似全黑）: ${firstDark ? '+' + firstDark.t + 'ms' : '无'}`);
console.log('\n==== 关键 console 日志 ====');
for (const l of logs) console.log('  · ' + l);
await b.close();
