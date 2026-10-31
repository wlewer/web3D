/**
 * _diag_uni.mjs —— 「尘埃坡道在编译产物里、画面却全尺寸」运行时 program 级取证
 *
 * 假设：可见渲染用的 program ≠ m15 pushUniform 的材质 ⇒ uWbDust/uWbSkelScale 真值没送达。
 * 手段：
 *   1. addInitScript 钩 WebGL2RenderingContext.prototype.useProgram —— 记录每帧用过的 program
 *   2. 钩 shaderSource 收集编译产物（program ↔ 源串关联不可行，改为：链接后用
 *      getProgramParameter ACTIVE_UNIFORMS 枚举每个 program 的全部 uniform 名 + 位置缓存）
 *   3. L1 plateau 与 L2 中段两个时刻：对「当帧用过的所有 program」回读
 *      uWbDust / uWbSkelScale / uRevealP / uRevealK / uWbSkelK / uWbTone / uWbColorMix
 *   4. 同时截图对照
 *
 * 用法：node tests/_diag_uni.mjs "模型名"
 */
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { readFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';

const NAME = process.argv[2] || '曾侯乙编钟';
const TAG = NAME.slice(0, 8).replace(/\s+/g, '');
const DIR = 'D:/HBuilderProjects/web3D/tests/out/dust';
mkdirSync(DIR, { recursive: true });

const b = await chromium.launch({
  headless: true,
  args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs',
    '--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu-rasterization']
});
const page = await b.newPage({ viewport: { width: 1280, height: 860 } });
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
  // ★ 钩 useProgram：记录最近使用的 program（环形），并给每个 program 建 uniform 位置索引
  try {
    for (const C of [window.WebGL2RenderingContext, window.WebGLRenderingContext]) {
      if (!C) continue;
      const proto = C.prototype;
      if (proto.__wbUniHooked) continue;
      proto.__wbUniHooked = true;
      const w = window;
      if (!w.__wbProgs) {
        w.__wbProgs = new Set();
        w.__wbRecent = [];           // 最近 useProgram 的 program（去重连续）
        w.__wbUniIdx = new WeakMap();// program → {name: location}
        const origUse = proto.useProgram;
        proto.useProgram = function (p) {
          try {
            if (p) {
              w.__wbProgs.add(p);
              const r = w.__wbRecent;
              if (r[r.length - 1] !== p) { r.push(p); if (r.length > 24) r.shift(); }
              if (!w.__wbUniIdx.has(p)) {
                const idx = {};
                try {
                  const gl = this;
                  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
                  for (let i = 0; i < n; i++) {
                    const info = gl.getActiveUniform(p, i);
                    if (!info) continue;
                    const loc = gl.getUniformLocation(p, info.name);
                    if (loc) idx[info.name.replace('[0]', '')] = loc;
                  }
                } catch (e) { }
                w.__wbUniIdx.set(p, idx);
              }
            }
          } catch (e) { /* noop */ }
          return origUse.call(this, p);
        };
      }
    }
  } catch (e) { /* noop */ }
});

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

const findWin = () => page.evaluate(() => {
  const cands = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='));
  let fr = null, area = -1;
  for (const f of cands) { const rc = f.getBoundingClientRect(); const a = rc.width * rc.height; if (a > area) { area = a; fr = f; } }
  return fr ? !!fr.contentWindow : false;
});

// ★ 在页面主世界执行：对最近 program 回读目标 uniform
async function dumpUniforms(label) {
  return await page.evaluate((label) => {
    const cands = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='));
    let fr = null, area = -1;
    for (const f of cands) { const rc = f.getBoundingClientRect(); const a = rc.width * rc.height; if (a > area) { area = a; fr = f; } }
    const w = fr && fr.contentWindow; if (!w) return { err: 'no win' };
    const gls = [];
    try {
      document.querySelectorAll('canvas').forEach(() => { });
      // 找 iframe 里的 canvas 的 gl
      const cs = fr.contentDocument.querySelectorAll('canvas');
      for (const c of cs) {
        try { const g = c.getContext('webgl2') || c.getContext('webgl'); if (g) gls.push(g); } catch (e) { }
      }
    } catch (e) { }
    if (!gls.length) return { err: 'no gl (context already owned)' };
    const gl = gls[0];
    const recent = (w.__wbRecent || []).slice(-12);
    const WANT = ['uWbDust', 'uWbSkelScale', 'uRevealP', 'uRevealK', 'uWbSkelK', 'uWbTone', 'uWbColorMix', 'uWbHash', 'uWbRadius', 'uWbFocus'];
    const out = [];
    recent.forEach((p, i) => {
      let n = '?';
      try { n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); } catch (e) { }
      const idx = w.__wbUniIdx ? w.__wbUniIdx.get(p) : null;
      const vals = {};
      if (idx) {
        for (const name of WANT) {
          const loc = idx[name];
          if (!loc) continue;
          try {
            const t = gl.getActiveUniform(p, loc) ? gl.getActiveUniform(p, loc).type : null;
            if (name === 'uRevealK' || name === 'uWbSkelK' || name === 'uWbHash') {
              const v = gl.getUniform(p, loc);
              vals[name] = (t === gl.INT || t === gl.UNSIGNED_INT || t === gl.BOOL) ? v : +(v).toFixed(4);
            } else if (name === 'uWbFocus') {
              const v = gl.getUniform(p, loc); vals[name] = v ? [ +v[0].toFixed(2), +v[1].toFixed(2), +v[2].toFixed(2) ] : v;
            } else {
              const v = gl.getUniform(p, loc); vals[name] = (typeof v === 'number') ? +v.toFixed(4) : v;
            }
          } catch (e) { vals[name] = 'ERR'; }
        }
      }
      out.push({ i, activeUniforms: n, vals });
    });
    // 骨架状态
    let skel = null, ph = null;
    try { skel = w.__wbSkeleton && w.__wbSkeleton.state ? w.__wbSkeleton.state() : null; } catch { }
    try { ph = w.__wbPhase || null; } catch { }
    return { label, t: Date.now(), recentCount: recent.length, progs: out, skel: skel ? { phase: skel.phase, skelK: skel.skelK, count: skel.count, skelScale: skel.skelScale } : null, phase: ph };
  }, label).catch(e => ({ err: String(e).slice(0, 80) }));
}

async function shot(label) {
  const f = `${DIR}/${TAG}-uni-${label}.png`;
  try { await page.screenshot({ path: f }); return f; } catch { return null; }
}

// ── 等 L1 plateau 与 L2 中段 ──
console.log('  等相位 …');
let gotL1 = null, gotL2 = null;
for (let s = 0; s < 70 * 5; s++) {
  const st = await page.evaluate(() => {
    const cands = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='));
    let fr = null, area = -1;
    for (const f of cands) { const rc = f.getBoundingClientRect(); const a = rc.width * rc.height; if (a > area) { area = a; fr = f; } }
    const w = fr && fr.contentWindow;
    try {
      const skel = w && w.__wbSkeleton && w.__wbSkeleton.state ? w.__wbSkeleton.state() : null;
      const ph = w && w.__wbPhase ? w.__wbPhase : null;
      return { phase: skel ? skel.phase : null, skelScale: ph ? ph.skelScale : null, canvasInParent: null };
    } catch (e) { return { phase: null }; }
  }).catch(() => ({ phase: null }));
  const t = Date.now() - T0;
  if (!gotL1 && st.phase === 'L1' && Math.abs((st.skelScale ?? 1) - 0.05) < 0.015) {
    await page.waitForTimeout(400);   // plateau 中段
    gotL1 = await dumpUniforms('L1');
    gotL1.file = await shot('L1');
    console.log(`  +${t}ms [L1] 抓到 ${gotL1.progs ? gotL1.progs.length : 0} 个近期 program`);
  }
  if (gotL1 && !gotL2 && st.phase === 'L2' && st.skelScale != null && st.skelScale > 0.25 && st.skelScale < 0.5) {
    gotL2 = await dumpUniforms('L2mid');
    gotL2.file = await shot('L2mid');
    console.log(`  +${t}ms [L2mid] skelScale=${st.skelScale.toFixed(3)} 抓到`);
  }
  if (gotL1 && gotL2) break;
  await page.waitForTimeout(200);
}

for (const [k, d] of [['L1', gotL1], ['L2mid', gotL2]]) {
  console.log(`\n======== ${k} ========`);
  if (!d || d.err) { console.log('  ' + JSON.stringify(d)); continue; }
  console.log('  skel:', JSON.stringify(d.skel), ' phase:', JSON.stringify(d.phase));
  for (const p of (d.progs || [])) {
    const v = p.vals || {};
    const has = Object.keys(v).length;
    if (has) console.log(`  prog#${p.i} (active=${p.activeUniforms}) ` + JSON.stringify(v));
  }
}
console.log('\n输出目录: ' + DIR);
await b.close();
