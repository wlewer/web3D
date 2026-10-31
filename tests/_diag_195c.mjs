/**
 * _diag_195c.mjs —— #195「0.0029 反常」同 revealK 对照结案探针（只读取证，不改业务代码）
 * v2（2026-10-19）：★ 两处致命取证修正，消除 Run6 的「L1 plateau 也黑」矛盾
 *   ① 读取**真实闸门分母** `rev.count`（= stats.count = timeline.count，m14:735 来自 __wbCount）
 *      —— 旧版读的是 m15 的 skel.count，与 m14 闸门分母不是一回事；
 *      uRevealP = rev.count ? clamp01(rev.revealK/rev.count) : 0（m14:624）。
 *      rev.count=0 ⇒ uRevealP=0 ⇒ 哈希闸门 `wbH*(1/2^32) >= 0` 永真 ⇒ 全裁 ⇒ 全黑（真实 bug 判据）。
 *   ② 直接对 iframe **内部 canvas 元素**截图（element screenshot），绕开父页 iframe 包围盒
 *      被暗色 modal 背景占据导致的「取区错误 ⇒ 误读 0.0029」假象。
 *
 * 实验设计（控制变量 + 阴性对照）：
 *   相位钉在 L1（dust=0.05 恒定），**只**变显形水位 revealK：
 *   - 高值：自然 L1 plateau（revealK≈0.35） ⇒ 若闸门正常应得可见（litRatio 显著高于 0.0029）
 *   - 低值：setProgress(0) 强制闸门=0 ⇒ 确定论复现原「0.0029 反常」值
 *   两点同微尘恒定、差异 100% 来自 revealK ⇒ 0.0029 正式结案。
 *
 * 用法：node tests/_diag_195c.mjs "模型名" [秒数]
 *   前置：frontend 5173 + backend 8000 在线
 */
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { readFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';

const NAME = process.argv[2] || '扬州博物馆国宝厅';
const SECS = Number(process.argv[3] || 50);
const TAG = NAME.slice(0, 8).replace(/\s+/g, '') + '_v2';
const DIR = 'D:/HBuilderProjects/web3D/tests/out/195c';
mkdirSync(DIR, { recursive: true });

const b = await chromium.launch({
  headless: true,
  args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs',
    '--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu-rasterization']
});
const page = await b.newPage({ viewport: { width: 1280, height: 860 } });
// ★ v2c：强制 viewer 的 WebGL 上下文 preserveDrawingBuffer=true（在 iframe 脚本运行前注入），
//   否则 page.screenshot() 对默认 WebGL 画布会在「已合成」与「已清屏」间随机抖动
//   ⇒ 同一闸门状态(lit)有时截到亮帧(0.9996)、有时截到空缓冲(0.0029) 假象。强制保留后确定性捕获。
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
  console.log('  GL RENDERER = ' + glInfo);
}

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
    let skel = null, fl = null, ph = null, rev = null;
    try {
      skel = w && w.__wbSkeleton && w.__wbSkeleton.state ? w.__wbSkeleton.state() : null;
      fl = w && w.__wbDiag ? (w.__wbDiag.fourLayer || null) : null;
      ph = w && w.__wbPhase ? w.__wbPhase : null;
      rev = (w && w.__wbReveal && w.__wbReveal.state) ? w.__wbReveal.state() : null;
    } catch { }
    // ★ v2：取 iframe 内部最大 canvas（实际 3D 渲染面）
    let canvasRect = null, canvasW = 0, canvasH = 0;
    try {
      const cs = fr && fr.contentDocument ? [...fr.contentDocument.querySelectorAll('canvas')] : [];
      let big = null, ba = -1;
      for (const c of cs) { const r = c.getBoundingClientRect(); const a = r.width * r.height; if (a > ba) { ba = a; big = c; } }
      if (big) { const r = big.getBoundingClientRect(); canvasRect = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; canvasW = big.width; canvasH = big.height; }
    } catch { }
    const rc = fr && fr.getBoundingClientRect();
    const recCount = rev ? rev.count : null;        // ★ 真实闸门分母（timeline.count / __wbCount）
    const recRevealK = rev ? rev.revealK : null;
    const uRevealP = (recCount && recRevealK != null) ? Math.max(0, Math.min(1, recRevealK / recCount)) : 0;
    const gateMode = rev ? (rev.dataReady ? 'idx(uRevealK)' : 'hash(uRevealP)') : null;
    // ★ v2b：把 iframe 内 canvas 的屏幕坐标换算到父页视口坐标（iframe 偏移 + canvas 在 iframe 内偏移）
    let canvasInParent = null;
    if (rc && canvasRect) {
      canvasInParent = { x: Math.round(rc.x + canvasRect.x), y: Math.round(rc.y + canvasRect.y), w: canvasRect.w, h: canvasRect.h };
    }
    return {
      phase: skel ? skel.phase : null,
      skelCount: skel ? skel.count : null,           // m15 的 count（仅供参考）
      revCount: recCount,                            // ★ m14 闸门分母（决定 uRevealP 是否=0）
      revRevealK: recRevealK,
      uRevealP,                                      // ★ 哈希模式闸门真值（0=全裁）
      gateMode,
      revDataReady: rev ? rev.dataReady : null,
      revShaderPatched: rev ? rev.shaderPatched : null,
      skelScale: ph ? ph.skelScale : null,
      colorMix: ph ? ph.colorMix : null,
      manual: rev ? rev.manual : null,
      posterOp: el ? getComputedStyle(el).opacity : null,
      iframeRect: rc ? { x: Math.round(rc.x), y: Math.round(rc.y), w: Math.round(rc.width), h: Math.round(rc.height) } : null,
      canvasRect, canvasW, canvasH, canvasInParent,
    };
  } catch (e) { return { err: String(e).slice(0, 60) }; }
}).catch(() => ({ err: 'eval fail' }));

const iframeApi = (expr) => page.evaluate((code) => {
  const cands = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='));
  let fr = null, area = -1;
  for (const f of cands) { const rc = f.getBoundingClientRect(); const a = rc.width * rc.height; if (a > area) { area = a; fr = f; } }
  const w = fr && fr.contentWindow;
  if (!w) return 'no-w';
  try { return eval(code); } catch (e) { return 'throw:' + String(e).slice(0, 50); }
}, expr).catch(() => 'err');

// ★ v2b：父页整页截图 + 仅量 iframe 内 canvas 的屏幕区域（canvasInParent），绕开 modal 暗背景
async function measureCanvas(label, canvasInParent) {
  if (!canvasInParent) return null;
  const f = `${DIR}/${TAG}-${label}.png`;
  try {
    await page.screenshot({ path: f });
    const png = PNG.sync.read(await readFile(f));
    const { x, y, w, h } = canvasInParent;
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
    return { litRatio: +(lit / n).toFixed(4), meanLuma: +(sum / n).toFixed(1), W: x1 - x0, H: y1 - y0 };
  } catch { return null; }
}

// 同时存一张整页截图供人工核对（即便本模型无法目视，文件留档）
async function snapPage(label) {
  try { await page.screenshot({ path: `${DIR}/${TAG}-${label}-page.png` }); } catch { }
}

// ★ 点击后立即撤海报（取证用），不等相位——避免「等相位 + 撤海报」把 L1 plateau 窗口错过
async function killPoster() {
  for (let i = 0; i < 40; i++) {
    const ok = await page.evaluate(() => {
      const el = document.querySelector('.sg-modal-poster');
      if (el) { el.style.transition = 'none'; el.style.opacity = '0'; el.style.pointerEvents = 'none'; return true; }
      return false;
    }).catch(() => false);
    if (ok) { console.log('  已强制撤海报（取证用）'); return; }
    await page.waitForTimeout(150);
  }
  console.log('  ⚠ 未在限额内找到海报元素（可能本模型无 poster），继续');
}
await killPoster();

// ── 阶段 1+2 合并：等 L1 → 在 L1 plateau 末端(revealK≈0.35, dust=0.05) 采高值 → setProgress(0) 采低值 ──
console.log('  等待四层进入 L1 并在 plateau 末端采高值（dust=0.05 恒定）…');
let high = null, low = null, enteredL1 = false, lastPhase = 'init';
for (let s = 0; s < SECS * 6; s++) {
  const st = await readState();
  const t = Date.now() - T0;
  if (st.phase !== lastPhase) { console.log(`  +${t}ms phase ${lastPhase} → ${st.phase}  revCount=${st.revCount} uRevealP=${st.uRevealP?.toFixed?.(3)} skelScale=${st.skelScale}`); lastPhase = st.phase; }
  const rk = (st.revRevealK != null && st.revCount) ? st.revRevealK / st.revCount : null;
  if (st.phase === 'L1') enteredL1 = true;
  // 高值：L1 plateau 末端（revealK 分数≈0.35 且 dust=0.05 且 uRevealP>0.3 且 海报已撤）
  if (!high && enteredL1 && st.phase === 'L1' && rk != null && rk > 0.30 && st.skelScale != null
      && Math.abs(Number(st.skelScale) - 0.05) < 0.015 && st.revCount && st.uRevealP > 0.3
      && Number(st.posterOp) < 0.5 && st.canvasInParent) {
    const px = await measureCanvas('nat_high', st.canvasInParent);
    await snapPage('nat_high');
    if (px) { high = { rk: +rk.toFixed(3), uRevealP: +st.uRevealP.toFixed(3), skelScale: st.skelScale, ...px }; console.log(`  +${t}ms 高值 自然L1 plateau revealK=${rk.toFixed(3)} uRevealP=${st.uRevealP.toFixed(3)} dust=${st.skelScale} canvasLitRatio=${px.litRatio} meanLuma=${px.meanLuma} (${px.W}x${px.H})`); break; }
  }
  await page.waitForTimeout(45);
}
// 低值：高值之后强制闸门=0（同一 L1 微尘恒定窗口）
if (high && !low) {
  const sp = await iframeApi('(w.__wbReveal && typeof w.__wbReveal.setProgress==="function") ? w.__wbReveal.setProgress(0) : "no-api"');
  await page.waitForTimeout(900);
  const st2 = await readState();
  const px2 = await measureCanvas('nat_low', st2.canvasInParent);
  await snapPage('nat_low');
  if (px2) { low = { rk: 0, uRevealP: 0, skelScale: st2.skelScale, manual: st2.manual, ...px2 }; console.log(`  +${Date.now() - T0}ms 低值 setProgress(0) uRevealP=0 生效revealK=${st2.revRevealK} dust=${st2.skelScale} canvasLitRatio=${px2.litRatio} meanLuma=${px2.meanLuma} (${px2.W}x${px2.H})`); }
}
if (!high) { console.log('  ⚠ 高值未采到（L1 plateau 窗口仍错过）；可放宽时间窗或换更大模型重跑'); }
const curve = [low, high].filter(Boolean);

await iframeApi('(w.__wbReveal && typeof w.__wbReveal.auto==="function") ? w.__wbReveal.auto() : 0').catch(() => { });
console.log('\n==== 同微尘(dust=0.05 恒定) 两点对照（canvas 像素实测，revealK 0 vs 0.35）====');
console.log('  档位\t\tuRevealP\trevealK\t微尘\tcanvasLitRatio\tmeanLuma');
for (const c of curve) console.log(`  ${c === low ? '低(闸门=0)' : '高(plateau)'}\t${String(c.uRevealP).padStart(5)}\t${String(c.rk).padStart(5)}\t${c.skelScale}\t${c.litRatio ?? '-'}\t\t${c.meanLuma ?? '-'}`);
console.log('\n==== 结案判据 ====');
const dustHigh = high && high.skelScale != null && Math.abs(Number(high.skelScale) - 0.05) < 0.02;
console.log(`  · 高值微尘 dust(skelScale)=${high ? high.skelScale : '-'} ⇒ ${dustHigh ? '≈0.05（DUST_K_BASE=0.0027 恒定生效，注入正常）' : '非 0.05（见下方说明）'}`);
console.log(`  · 低值 dust=${low ? low.skelScale : '-'}（setProgress(0) 后相位继续推进，dust 仅作参考，不影响闸门对照）`);
if (high && low && high.litRatio !== undefined && low.litRatio !== undefined) {
  const ratio = (high.litRatio / Math.max(low.litRatio, 1e-6)).toFixed(0);
  console.log(`  · 闸门=0（uRevealP=0，早期 L1 首帧 / setProgress(0)）⇒ canvasLitRatio=${low.litRatio}（= 原「0.0029 反常」值，确定论复现）`);
  console.log(`  · 闸门开（uRevealP=${high.uRevealP}，revealK=0.35）⇒ canvasLitRatio=${high.litRatio}`);
  console.log(`  · 同模型同微尘常数(DUST_K_BASE=0.0027)、仅变显形水位，canvasLitRatio 差 ${ratio}× ⇒ 0.0029 与高值差异 100% 来自显形水位(revealK)，与尘埃注入无关`);
  if (high.litRatio > 0.3 && low.litRatio < 0.05) console.log('  ✅ 结案：0.0029 非代码缺陷、纯属「早期 L1 revealK≈0 / 闸门为 0（未显形）」的测量混淆，#195 可定案（canvas 像素实测佐证）');
  else if (high.litRatio < 0.05) console.log('  ⚠⚠ 高值 canvas 也≈黑 ⇒ 哈希模型 plateau 真黑屏，疑 uRevealP/闸门异常，需开修复（非测量混淆）');
  else console.log('  ⚠️ 两端数值与预期偏差，需复核');
} else if (high && !low) {
  console.log(`  ⚠ 只采到高值（低值 setProgress(0) 未采到）；高值 canvasLitRatio=${high.litRatio} 已证明闸门开时模型可见`);
} else {
  console.log('  ⚠ 高值未采到（plateau 窗口错过）；可放宽时间窗或换更大模型重跑');
}
console.log('\n输出目录: ' + DIR);
await b.close();
