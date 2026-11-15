/**
 * _diag_octree.mjs —— 「STREAM 模型 L1 无微尘、全尺寸一坨一坨」WGSL 路径取证探针
 *
 * 背景：m14/m15 的 GLSL 链对 LOD 流式模型（gsplatHybridRenderer/WGSL）零接管；
 *       m27-wb-octree-fx 负责 WGSL 分支注入，本探针查它是否真的落盘并推送 uniform。
 *
 * 取证点：
 *   1. navigator.gpu / __wbDiag（渲染真源）
 *   2. __wbOctreeFx.state() / verify() / LastRenderer / Materials
 *   3. 注册表里 gsplatVS / gsplatHybridVS 源串是否含 wbFxOn/wbDustPx 标记
 *   4. 编译产物 WGSL（钩 GPUDevice.createShaderModule 拿真实 WGSL）扫标记
 *   5. L1-ish / L4 两张截图 + 像素指标
 *
 * 用法：node tests/_diag_octree.mjs "模型名" [秒数]
 */
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { readFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';

const NAME = process.argv[2] || '曾侯乙编钟';
const SECS = Number(process.argv[3] || 50);
const TAG = NAME.slice(0, 8).replace(/\s+/g, '');
const DIR = 'D:/HBuilderProjects/web3D/tests/out/dust';
mkdirSync(DIR, { recursive: true });

const b = await chromium.launch({
  headless: true,
  // ★ 不开 --enable-unsafe-webgpu？不：LOD 流式必须 WebGPU（index.html:90 强制），
  //   这里保留 webgpu 开启以贴近线上 Chrome（Chrome 113+ 桌面默认有 navigator.gpu）。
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
});
// ★ 钩 GPUDevice.createShaderModule 抓编译产物 WGSL（红线：只认编译产物）
await page.addInitScript(() => {
  try {
    if (!navigator.gpu) return;
    const origReq = GPUDevice.prototype.createShaderModule;
    GPUDevice.prototype.createShaderModule = function (desc) {
      try {
        const w = (typeof window !== 'undefined') ? window : globalThis;
        if (!w.__wbWGSL) w.__wbWGSL = [];
        if (desc && typeof desc.code === 'string' && w.__wbWGSL.length < 200) {
          w.__wbWGSL.push({ code: desc.code, label: desc.label || '' });
        }
      } catch (e) { /* noop */ }
      return origReq.call(this, desc);
    };
  } catch (e) { /* noop */ }
});
const logs = [];
page.on('console', m => {
  const t = m.text();
  if (/octree-fx|wb:path|wb:octree|wb:skeleton|wb:reveal|WGSL|webgpu|WebGPU/i.test(t)) logs.push(t.slice(0, 260));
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

const readState = () => page.evaluate(() => {
  try {
    const cands = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='));
    let fr = null, area = -1;
    for (const f of cands) { const rc = f.getBoundingClientRect(); const a = rc.width * rc.height; if (a > area) { area = a; fr = f; } }
    const w = fr && fr.contentWindow;
    if (!w) return { err: 'no iframe win' };
    let fx = null, fxv = null, diag = null, skel = null, ph = null;
    try { fx = w.__wbOctreeFx && w.__wbOctreeFx.state ? w.__wbOctreeFx.state() : null; } catch { }
    try { fxv = w.__wbOctreeFx && w.__wbOctreeFx.verify ? w.__wbOctreeFx.verify() : null; } catch { }
    try { diag = w.__wbDiag ? JSON.parse(JSON.stringify(w.__wbDiag)) : null; } catch { }
    try { skel = w.__wbSkeleton && w.__wbSkeleton.state ? w.__wbSkeleton.state() : null; } catch { }
    try { ph = w.__wbPhase || null; } catch { }
    // 注册表 WGSL 源串标记检查
    let reg = { gsplatVS: null, gsplatHybridVS: null };
    try {
      const langs = ['wgsl'];
      for (const name of ['gsplatVS', 'gsplatHybridVS']) {
        let found = null;
        for (const li of langs) {
          try {
            const regobj = (w.ShaderChunks && w.ShaderChunks.get) ? w.ShaderChunks.get(w.graphicsDevice || undefined, li) : null;
            const src = regobj ? (regobj.get ? regobj.get(name) : regobj[name]) : null;
            if (typeof src === 'string') { found = { hasGate: src.indexOf('wbFxOn') >= 0, hasDust: src.indexOf('wbDustPx') >= 0, len: src.length }; break; }
          } catch { }
        }
        reg[name] = found;
      }
    } catch { }
    const rc = fr && fr.getBoundingClientRect();
    let canvasRect = null;
    try {
      const cs = fr && fr.contentDocument ? [...fr.contentDocument.querySelectorAll('canvas')] : [];
      let big = null, ba = -1;
      for (const c of cs) { const r = c.getBoundingClientRect(); const a = r.width * r.height; if (a > ba) { ba = a; big = c; } }
      if (big) { const r = big.getBoundingClientRect(); canvasRect = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; }
    } catch { }
    return {
      fx, fxv, diag, reg,
      phase: skel ? skel.phase : null,
      skelK: skel ? skel.skelK : null,
      skelScale: ph ? ph.skelScale : null,
      fxPhase: fx ? fx.phase : null, fxProgress: fx ? fx.progress : null,
      fxSkelScale: fx ? fx.skelScale : null, fxTone: fx ? fx.tone : null,
      wgslCount: w.__wbWGSL ? w.__wbWGSL.length : 0,
      canvasInParent: (rc && canvasRect) ? { x: Math.round(rc.x + canvasRect.x), y: Math.round(rc.y + canvasRect.y), w: canvasRect.w, h: canvasRect.h } : null,
    };
  } catch (e) { return { err: String(e).slice(0, 80) }; }
}).catch(e => ({ err: 'eval fail ' + String(e).slice(0, 60) }));

async function shot(label, canvasInParent) {
  if (!canvasInParent) return null;
  const f = `${DIR}/${TAG}-oc-${label}.png`;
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

console.log('  轮询 m27 octree-fx 状态与相位 …');
let early = null, late = null;
let lastPhase = 'init';
for (let s = 0; s < SECS * 5; s++) {
  const st = await readState();
  const t = Date.now() - T0;
  const ph = st.fxPhase != null ? st.fxPhase : st.phase;
  if (ph !== lastPhase) { console.log(`  +${t}ms phase → ${ph}  fxPatched=${st.fxv ? st.fxv.patched : '?'} fxCount=${st.fxv ? st.fxv.count : '?'} skelScale=${st.fxSkelScale ?? st.skelScale}`); lastPhase = ph; }
  if (!early && st.fxv && st.fxv.count > 0 && st.canvasInParent && ((st.fxProgress != null && st.fxProgress < 0.5) || (st.fxPhase === 'L1'))) {
    const px = await shot('early', st.canvasInParent);
    if (px) { early = { ...px, prog: st.fxProgress, phase: ph }; console.log(`  +${t}ms [early] phase=${ph} prog=${st.fxProgress} lit=${px.litRatio} grain=${px.grain}`); }
  }
  if (!late && st.fxv && st.fxv.count > 0 && ((st.fxProgress != null && st.fxProgress >= 0.999) || st.fxPhase === 'done' || st.fxPhase === 'L4')) {
    const px = await shot('late', st.canvasInParent);
    if (px) { late = { ...px, prog: st.fxProgress, phase: ph }; console.log(`  +${t}ms [late] lit=${px.litRatio} grain=${px.grain}`); }
  }
  if (early && late && s > SECS * 3) break;
  await page.waitForTimeout(200);
}

// ── 终态取证汇总 ──
const fin = await readState();
console.log('\n==== 终态取证 ====');
console.log('navigator.gpu(iframe):', await page.evaluate(() => {
  const f = [...document.querySelectorAll('iframe')].find(f => (f.getAttribute('src') || '').includes('content='));
  try { return !!f.contentWindow.navigator.gpu; } catch { return 'x-origin'; }
}).catch(() => '?'));
console.log('__wbDiag:', JSON.stringify(fin.diag)?.slice(0, 300));
console.log('m27 verify:', JSON.stringify(fin.fxv));
console.log('m27 state(截):', JSON.stringify({ phase: fin.fxPhase, progress: fin.fxProgress, skelScale: fin.fxSkelScale, tone: fin.fxTone }));
console.log('注册表标记:', JSON.stringify(fin.reg));
console.log('编译产物 WGSL 数:', fin.wgslCount);

const wgsl = await page.evaluate(() => {
  const f = [...document.querySelectorAll('iframe')].find(f => (f.getAttribute('src') || '').includes('content='));
  try { return (f.contentWindow.__wbWGSL || []).map(x => ({ label: x.label, code: x.code })); } catch { return []; }
}).catch(() => []);
const marks = ['wbFxOn', 'wbDustPx', 'wbTone', 'wbColorMix', 'wbHash', 'wbRevealP'];
const stat = {};
for (const k of marks) stat[k] = 0;
let hybrid = 0, gsplat = 0;
for (const s of wgsl) {
  const isH = s.code.indexOf('gsplatHybrid') >= 0 || (s.code.indexOf('vertex_position') >= 0 && s.code.indexOf('clipToViewZ') >= 0);
  if (s.code.indexOf('clipToViewZ') >= 0) hybrid++;
  else if (s.code.indexOf('fn vertexMain') >= 0) gsplat++;
  for (const k of marks) if (s.code.indexOf(k) >= 0) stat[k]++;
}
console.log(`\n==== WGSL 编译产物扫描（共 ${wgsl.length} 个；疑似 hybrid=${hybrid} 疑似 gsplatVS=${gsplat}）====`);
for (const k of marks) console.log(`  ${k.padEnd(12)} ${String(stat[k]).padStart(3)} 个含 "${k}"`);

console.log('\n==== octree-fx / path 控制台日志（关键行）====');
const uniq = [...new Set(logs)];
for (const l of uniq.slice(0, 30)) console.log('  · ' + l);

console.log('\n==== 裁决 ====');
const v = fin.fxv || {};
if (v.patched && stat.wbFxOn > 0) {
  console.log('  ✅ m27 WGSL 注入在编译产物里。若 early 截图仍实心 ⇒ m27 的尘埃/闸门观感参数需调（非缺位）。');
} else if (v.patched) {
  console.log('  ⚠ m27 自报 patched 但编译产物无 wbFxOn ⇒ 注册表补丁未生效（可能被引擎覆盖/编译走别的源串）。');
} else {
  console.log('  ❌ m27 未 patched：' + JSON.stringify({ reason: v.reason, error: v.error, lastCompileError: (v.lastCompileError || '').slice(0, 120) }));
  console.log('     ⇒ LOD 流式模型（WGSL）四层零接管实锤：L1 微尘/闸门从不参与，用户看到的就是「一坨一坨」LOD 瓦片全尺寸直入。');
}
console.log('\n输出目录: ' + DIR);
await b.close();
