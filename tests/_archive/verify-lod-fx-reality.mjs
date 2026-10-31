/**
 * verify-lod-fx-reality.mjs — LOD 四层/图案「真实性」硬验证（一次运行，多用例）
 * --------------------------------------------------------------------------------------------
 * 为什么需要它：日志显示"通道已推送"不等于画面真的被调制。本脚本用**像素统计**做 A/B：
 *   基线 = wb=direct（无四层调制，引擎原生流式）
 *   对照 = wb=1（四层调制开）+ webgl=1（强制 WebGL2 quad 回落 ⇒ 走 m27 的 GLSL 回落通道）
 * 若两者在 L1 时刻的亮度/彩度/覆盖率有显著差异 ⇒ 四层调制真实生效；差异≈0 ⇒ 通道是死的。
 *
 * 用例：
 *   A webgl-quad-wb1      : 强制 WebGL2 + 四层开（GLSL 回落通道）
 *   B webgl-quad-direct   : 强制 WebGL2 + 无调制（基线）
 *   C gpu-hybrid-wb1      : 默认（WebGPU 优先）+ 四层开
 *   D 图案切换（在 A 上） : setStrategy 后画面必须与切换前不同 ⇒ 图案切换真实
 *   E 早揭诊断           : 读 STATE._coarseExpect / _doneN / _fxLoaded（排障早揭为何不触发）
 *   F 预取 URL 校验      : 按 lodPrefetch 同款算法拼 URL，逐条 fetch 校验 HTTP 状态
 */
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';

const META = '/static-models/supersplat/8c77631c/lod-meta.json';
const OUT = 'tests/out/reality';
const BASE = 'http://127.0.0.1:5173/app/supersplat-viewer26/index.html';
const POSTER = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';

function src(params) {
  return `${BASE}?${new URLSearchParams(params).toString()}`;
}

async function openCase(browser, name, params) {
  const page = await browser.newPage({ viewport: { width: 640, height: 400 } });
  const logs = [];
  page.on('console', (m) => { const t = m.text(); if (/wb:|octree-fx|error/i.test(t)) logs.push(t); });
  page.on('pageerror', (e) => logs.push('PAGEERROR ' + e.message));
  await page.goto(src(params), { waitUntil: 'domcontentloaded' });
  return { page, logs };
}

const st = (page) => page.evaluate(() => {
  const fx = window.__wbOctreeFx;
  const s = fx && fx.state ? fx.state() : null;
  return s ? {
    patched: s.patched, renderers: s.renderers, progress: s.progress, playing: s.playing,
    phase: s.phase, coarseReady: s.coarseReady, expect: s._coarseExpect, doneN: s._doneN,
    fxLoaded: s._fxLoaded, modeKey: s.modeKey,
  } : null;
});

// ★ 真 WebGL2：URL 的 webgl=1 对 LOD 无效（引擎对 octree 强制 WebGPU）⇒ 只能禁用 WebGPU
const NOGPU = process.env.NOGPU === '1';
const browser = await chromium.launch({
  args: NOGPU ? ['--use-angle=d3d11', '--disable-features=WebGPU,Vulkan', '--disable-unsafe-webgpu']
              : ['--use-angle=d3d11'],
});
const results = {};

for (const [name, params] of [
  // ★ 不传 noanim：独立打开时引擎需自行 auto-fit，否则相机在模型外 ⇒ 画面全黑（统计无意义）
  ['A_wb1', { content: META, noui: 'true', wb: '1', poster: POSTER }],
  ['B_wb0', { content: META, noui: 'true', wb: '0', poster: POSTER }],
]) {
  const { page, logs } = await openCase(browser, name, params);
  // 等四层起播（progress>0 或 15s 超时）
  const t0 = Date.now();
  let s = null;
  while (Date.now() - t0 < 20000) {
    s = await st(page).catch(() => null);
    if (s && s.progress > 0 && s.progress < 1) break;
    await page.waitForTimeout(400);
  }
  await page.screenshot({ path: `${OUT}/${name}_L1.png` });
  const s1 = await st(page).catch(() => null);
  const g1 = await page.evaluate(() => (window.__wbOctreeFxGlsl ? window.__wbOctreeFxGlsl() : null)).catch(() => null);
  results[`${name}_glslAtL1`] = g1;
  // 等终态
  const t1 = Date.now();
  while (Date.now() - t1 < 40000) {
    const q = await st(page).catch(() => null);
    if (q && q.progress >= 0.999) break;
    await page.waitForTimeout(500);
  }
  await page.screenshot({ path: `${OUT}/${name}_L4.png` });
  results[name] = { L1: s1, L4: await st(page).catch(() => null), logs: logs.slice(0, 6) };
  await page.close();
}

// D 图案切换（A 用例复刻：WebGL2 回落）
{
  const { page, logs } = await openCase(browser, 'D_switch', { content: META, noui: 'true', noanim: 'true', wb: '1', webgl: '1', poster: POSTER });
  await page.waitForTimeout(9000);                                  // 等到 L4 稳定
  await page.screenshot({ path: `${OUT}/D_before.png` });
  const sw = await page.evaluate(async () => {
    if (!window.__wbPattern) return { err: 'no-facade' };
    window.__wbPattern.setStrategy('radial');
    await new Promise((r) => setTimeout(r, 250));
    const fx = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
    return { progress: fx && fx.progress, playing: fx && fx.playing, modeKey: fx && fx.modeKey };
  }).catch((e) => ({ err: e.message }));
  await page.screenshot({ path: `${OUT}/D_after.png` });
  results.D_switch = { sw, logs: logs.filter((l) => /图案|重播|GLSL/.test(l)).slice(0, 4) };
  await page.close();
}

// E 早揭诊断 + F 预取 URL 校验（复用一个页面）
{
  const { page } = await openCase(browser, 'E_diag', { content: META, noui: 'true', noanim: 'true', wb: '1', webgl: '1', poster: POSTER });
  await page.waitForTimeout(12000);
  const diag = await page.evaluate(() => {
    const fx = window.__wbOctreeFx;
    const s = fx && fx.state ? fx.state() : null;
    return s ? { expect: s._coarseExpect, doneN: s._doneN, fxLoaded: s._fxLoaded, coarseReady: s.coarseReady } : null;
  }).catch(() => null);
  // F：按 lodPrefetch.ts 同款算法拼 URL 并 fetch 校验
  const prefetch = await page.evaluate(async (metaUrl) => {
    const dir = metaUrl.replace(/[^/]*$/, '');
    const r = await fetch(metaUrl);
    const meta = await r.json();
    const best = new Map();
    for (const fn of meta.filenames || []) {
      const m = /^(\w+)_(\d+)\/meta\.json$/i.exec(fn);
      if (!m) continue;
      const [node, lod] = [m[1], parseInt(m[2], 10)];
      if (!best.has(node) || lod > best.get(node)) best.set(node, lod);
    }
    const dirs = Array.from(best.entries()).map(([n, l]) => `${n}_${l}`);
    const out = { metaStatus: r.status, dirs, tile: [], tex: [] };
    for (const d of dirs) {
      const tr = await fetch(`${dir}${d}/meta.json`);
      out.tile.push([`${dir}${d}/meta.json`, tr.status]);
      if (!tr.ok) continue;
      const tm = await tr.json();
      for (const k of ['means', 'scales', 'quats', 'sh0', 'shN']) {
        const files = tm[k] && tm[k].files;
        if (Array.isArray(files)) {
          for (const f of files) {
            const fr = await fetch(`${dir}${d}/${f}`);
            out.tex.push([`${dir}${d}/${f}`, fr.status]);
          }
        }
      }
    }
    return out;
  }, META).catch((e) => ({ err: e.message }));
  results.E_diag = diag;
  results.F_prefetch = prefetch && prefetch.tex
    ? { meta: prefetch.metaStatus, dirs: prefetch.dirs, tileOk: prefetch.tile.every((x) => x[1] === 200),
        texTotal: prefetch.tex.length, texOk: prefetch.tex.filter((x) => x[1] === 200).length,
        sample: prefetch.tex.slice(0, 3) }
    : prefetch;
  await page.close();
}

await browser.close();

console.log(JSON.stringify(results, null, 2).slice(0, 4000));

// 像素统计（PIL）：基线 vs 对照
const py = `
from PIL import Image
import numpy as np, json, os
names = ['A_wb1','B_wb0','C_none']
out = {}
for n in names:
    for k in ['L1','L4']:
        p = os.path.join('${OUT}', f'{n}_{k}.png')
        if not os.path.exists(p): out[f'{n}_{k}'] = 'missing'; continue
        a = np.array(Image.open(p).convert('RGB')).astype(float)
        lum = a.mean(axis=2)
        mx = a.max(axis=2); mn = a.min(axis=2)
        sat = np.where(mx > 0, (mx - mn) / np.maximum(mx, 1), 0)
        out[f'{n}_{k}'] = dict(lum=round(float(lum.mean()),2), cov=round(float((lum>25).mean()),3), sat=round(float(sat.mean()),3))
print(json.dumps(out, indent=1))
`;
console.log('--- 像素统计 ---');
console.log(execFileSync('.venv312/Scripts/python.exe', ['-X', 'utf8', '-c', py], { encoding: 'utf8' }));
