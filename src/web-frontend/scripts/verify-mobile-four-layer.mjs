#!/usr/bin/node
/**
 * 四层渐进渲染管线 · 安卓手机端 e2e 验证（2026-09-28）
 *
 * 与 verify-four-layer.mjs 的关系：
 *   - 度量口径（PSS / __silMs / __wbFill / __wbRamp / __wbTone）全部**保持一致**，
 *     保证「桌面 vs 手机」可直接对比，任何退化都能被同一把尺子抓到。
 *   - 差异只有三处：① Chromium 以**安卓设备模拟**启动（UA / touch / DPR / 视口）；
 *     ② 额外采集 **FPS / GPU 渲染分辨率 / 内存**，评估手机端是否扛得住；
 *     ③ 支持 --device= 切换机型档位（低端机 / 中高端）。
 *
 * 用法：
 *   node scripts/verify-mobile-four-layer.mjs                       # 默认 Pixel 7 + 场景76M
 *   node scripts/verify-mobile-four-layer.mjs --device=low
 *   node scripts/verify-mobile-four-layer.mjs --model=小猫 47M
 *   BASE_URL=http://localhost:5173 node scripts/verify-mobile-four-layer.mjs
 *
 * 依赖：playwright-core（同 verify-four-layer.mjs，取全局 playwright-cli 内置）
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
let pw;
try {
  pw = require(process.env.PLAYWRIGHT_CORE
    || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
} catch {
  console.error('✗ 未找到 playwright-core：请设 PLAYWRIGHT_CORE=<路径>/playwright-core');
  process.exit(2);
}

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173';
const DEMO = `${BASE}/test/spark-lod-demo`;
const OUT_DIR = resolve('test-artifacts');
const DEVICE = (process.argv.find((a) => a.startsWith('--device=')) || '').split('=')[1] || 'mid';
const MODEL = (process.argv.find((a) => a.startsWith('--model=')) || '').split('=').slice(1).join('=') || '场景 76M';
const TIMEOUT_MS = 240_000;

mkdirSync(OUT_DIR, { recursive: true });

// ── 机型档位：模拟真实安卓设备的算力分布 ──
// 说明：Playwright 的 devices 会同时改 UA / viewport / DPR / touch。DPR 尤其关键 ——
// 手机 DPR 2.6~3 会让 WebGL 后备缓冲放大 6~9 倍像素，这是手机端最大的性能变量。
// ★ 2026-09-28 更正：'Galaxy S24+' 在当前 playwright-core（207 设备）里 **不存在**，
//   静默取成 undefined 会掉回 mid 档跑完却不报错（实测「high」跑出 Pixel 7 的 UA/DPR）。
//   旗舰档正确键名是 'Galaxy S24'（360×780 @ DPR 3，Android 14）。
const DEVICES = {
  low: 'Pixel 4',      // 353×745 @ DPR 3 · Android 10 —— 低端档
  mid: 'Pixel 7',      // 412×839 @ DPR 2.625 · Android 14 —— 中高端档
  high: 'Galaxy S24',  // 360×780 @ DPR 3 · Android 14 —— 旗舰档（压力测试）
};
for (const [k, name] of Object.entries(DEVICES)) {
  if (!pw.devices[name]) {
    console.error(`✗ 机型档位 ${k} 的 '${name}' 不存在于 playwright-core，请检查键名拼写`);
    process.exit(2);
  }
}

// ── PSS 基建（与 verify-four-layer.mjs 同款口径，勿随意改，否则跨端不可比）──
const PSS_INIT = () => {
  window.__wbPssSamples = [];
  let prev = null; let running = false; let rafId = 0; let lastGrab = 0;
  const W = 80; const H = 60;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const loop = () => {
    rafId = requestAnimationFrame(loop);
    const now = performance.now();
    if (now - lastGrab < 500) return;
    lastGrab = now;
    const gl = document.querySelector('canvas');
    if (!gl) return;
    try {
      ctx.drawImage(gl, 0, 0, W, H);
      const g = ctx.getImageData(0, 0, W, H).data;
      if (!prev) { prev = new Uint8ClampedArray(g); return; }
      let c = 0; let sa = 0; let sb = 0; let na = 0;
      for (let i = 0; i < g.length; i += 1) {
        if (Math.abs(g[i] - prev[i]) > 24) c += 1;
        if (g[i] > 20 || prev[i] > 20) { sa += g[i]; sb += prev[i]; na += 1; }
      }
      const mA = na > 0 ? sa / na : 0;
      const mB = na > 0 ? sb / na : 0;
      window.__wbPssSamples.push({
        t: Math.round(now),
        d: +(c / g.length).toFixed(4),
        dm: +Math.abs(mA - mB).toFixed(2),
        dr: +(mB > 1 ? Math.abs(mA - mB) / mB : 0).toFixed(4),
      });
      prev = new Uint8ClampedArray(g);
    } catch (e) { window.__wbPssErr = String(e); }
  };
  window.__wbPssStart = () => {
    window.__wbPssSamples.length = 0; prev = null; running = true; lastGrab = 0;
    if (!rafId) loop();
    return true;
  };
  window.__wbPssStop = () => {
    running = false;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    return { samples: window.__wbPssSamples.slice(), err: window.__wbPssErr ?? null };
  };

  // ── 手机端附加采集：FPS / GPU 缓冲尺寸 / JS 堆 ──
  window.__wbMobile = { frames: [], t0: 0, rafId: 0 };
  const fpsLoop = (ts) => {
    window.__wbMobile.rafId = requestAnimationFrame(fpsLoop);
    const m = window.__wbMobile;
    m.frames.push(Math.round(ts));
    if (m.frames.length > 5000) m.frames.shift();
  };
  window.__wbFpsStart = () => {
    window.__wbMobile = { frames: [], t0: performance.now(), rafId: 0 };
    fpsLoop(performance.now());
    return true;
  };
  window.__wbFpsStop = () => {
    const m = window.__wbMobile;
    if (m?.rafId) cancelAnimationFrame(m.rafId);
    const f = m?.frames ?? [];
    const gaps = [];
    for (let i = 1; i < f.length; i += 1) gaps.push(f[i] - f[i - 1]);
    gaps.sort((a, b) => a - b);
    const pct = (p) => (gaps.length ? gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * p))] : 0);
    return {
      fps: f.length > 1 ? +((f.length - 1) / ((f.at(-1) - f[0]) / 1000)).toFixed(1) : 0,
      p50ms: pct(0.5), p90ms: pct(0.9), p99ms: pct(0.99),
      heapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null,
    };
  };
  // GPU 后备缓冲实际尺寸（= CSS 尺寸 × DPR），这是手机端像素量的真源
  window.__wbGLSize = () => {
    const anyCanvas = document.querySelector('canvas');
    const gl = anyCanvas?.getContext('webgl2') || anyCanvas?.getContext('webgl');
    const dbg = gl?.getExtension('WEBGL_debug_renderer_info');
    return {
      cssW: anyCanvas?.clientWidth ?? 0,
      cssH: anyCanvas?.clientHeight ?? 0,
      bufW: anyCanvas?.width ?? 0,
      bufH: anyCanvas?.height ?? 0,
      dpr: window.devicePixelRatio,
      renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : (gl ? 'unknown' : 'none'),
    };
  };
};

// 键名校验已在前置 for 里做过，这里必然命中（未知档位回退 mid 只为不炸脚本）
const dev = pw.devices[DEVICES[DEVICE] ?? DEVICES.mid];
console.log(`═══ 安卓端四层管线验证 ═══`);
console.log(`  机型档位 : ${DEVICE}（${DEVICES[DEVICE]} · ${dev.viewport.width}×${dev.viewport.height} @${dev.deviceScaleFactor}x）`);
console.log(`  模型     : ${MODEL}`);
console.log(`  页面     : ${DEMO}`);
console.log(`  UA       : ${String(dev?.userAgent ?? '').slice(0, 90)}…\n`);

const browser = await pw.chromium.launch({ channel: 'chrome' });
const ctx = await browser.newContext({ ...dev });
const page = await ctx.newPage();
const errs = [];
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 240)); });
page.on('pageerror', (e) => errs.push(String(e).slice(0, 240)));

const probe = () => page.evaluate(() => ({
  sil: window.__silDebug ?? null,
  silMs: window.__silMs ?? null,
  ramp: window.__wbRamp ?? null,
  fill: window.__wbFill ?? null,
  tone: window.__wbTone ?? null,
  gl: window.__wbGLSize?.() ?? null,
  text: document.body.innerText,
}));

async function runLoad(label) {
  const t0 = Date.now();
  const timeline = [];
  let silMs = null;
  const rampSample = [];
  const fillSample = [];
  let l2Shot = false;
  let fillTotal = 0;
  // ★ 面板可能已收起（innerText 读不到隐藏日志）⇒ 每轮轮询累积文本，
  //   「开始渐进解码 N 点」在加载早期出现，累积必然能抓到（实测点击瞬间抓会漏）。
  let accText = '';
  await page.evaluate(PSS_INIT);
  await page.evaluate(() => { window.__wbPssStart(); window.__wbFpsStart(); });
  const pssT0 = await page.evaluate(() => Math.round(performance.now()));
  while (Date.now() - t0 < TIMEOUT_MS) {
    const s = await probe();
    if (s.text) accText += `\n${s.text}`;
    if (s.silMs != null) silMs = s.silMs;
    if (s.sil) timeline.push({ t: Date.now() - t0, sil: s.sil });
    if (s.fill) fillSample.push(s.fill.n ?? 0);
    if (s.fill?.count) fillTotal = Math.max(fillTotal, s.fill.count);
    if (s.ramp) rampSample.push({ n: s.ramp.n ?? 0, k: s.ramp.k, done: !!s.ramp.done });
    if (!l2Shot && s.silMs != null && !s.ramp) {
      l2Shot = true;
      await page.screenshot({ path: resolve(OUT_DIR, `mobile-${DEVICE}-${label}-L2.png`) });
    }
    if (s.ramp?.done) { await page.waitForTimeout(400); break; }
    await page.waitForTimeout(200);
  }
  const final = await probe();
  const pss = await page.evaluate(() => window.__wbPssStop?.() ?? null);
  const fps = await page.evaluate(() => window.__wbFpsStop?.() ?? null);
  return {
    timeline, silMs, rampSample, fillSample, fillTotal, finalText: `${accText}\n${final.text}`,
    gl: final.gl,
    pss: pss ? { samples: pss.samples.map((x) => ({ ...x, t: x.t - pssT0 })), err: pss.err } : null,
    fps, elapsed: Date.now() - t0,
  };
}

// 计算 PSS（与桌面同公式）：每 500ms 窗口内任一维（结构 d / 色调 dm / 相对色调 dr）越阈即计 1
function pssScore(pss) {
  if (!pss?.samples?.length) return null;
  const s = pss.samples.slice().sort((a, b) => a.t - b.t);
  let wins = 0; let longest = 0; let run = 0;
  for (let i = 1; i < s.length; i += 1) {
    const a = s[i - 1]; const b = s[i];
    if (b.t - a.t > 900) { run = 0; continue; }
    const changed = b.d >= 0.005 || b.dm >= 1.0 || b.dr >= 0.01;
    if (changed) { wins += 1; run += 1; longest = Math.max(longest, run); } else { run = 0; }
  }
  const total = (s.at(-1).t - s[0].t) / 1000 || 1;
  return {
    score: +(wins / total).toFixed(2),
    windows: wins,
    totalSec: +total.toFixed(1),
    longestStallSec: +((longest * 0.5) || 0).toFixed(1),
  };
}

let failed = 0;
const checks = [];
const bad = (n, d) => { checks.push(`  ✗ ${n}${d ? ` —— ${d}` : ''}`); failed += 1; };
const ok = (n, d) => checks.push(`  ✓ ${n}${d ? `（${d}）` : ''}`);

try {
  await page.goto(DEMO, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => localStorage.setItem('wb:progressive-speed', '1'));
  await page.evaluate(() => localStorage.removeItem('wb:skel-dot-tuning'));
  await page.evaluate(() => new Promise((res) => {
    const r = indexedDB.deleteDatabase('wb-sil-cache');
    r.onsuccess = r.onerror = r.onblocked = () => res(null);
  }));
  await page.reload({ waitUntil: 'domcontentloaded' });

  // ★ 手机端适配后两侧面板默认折叠（窄视口）⇒ 先展开控制面板才能点预设按钮。
  //   注意：reload 后 React 尚未渲染完时 count()===0（实测踩坑），必须 waitFor 出现。
  const expandBtn = page.locator('[title="展开控制面板"]');
  const modelBtn = page.getByText(MODEL).first();
  if (await expandBtn.count() === 0 && await modelBtn.count() === 0) {
    await Promise.race([expandBtn.first().waitFor(), modelBtn.waitFor()]).catch(() => {});
  }
  if (await expandBtn.count()) { await expandBtn.first().click(); await modelBtn.waitFor(); }

  await modelBtn.click();
  // ★ 收起面板前先抓日志文本：面板收起后 innerText 读不到隐藏的阶段日志
  //   （实测踩坑：decoded 解析成 0，误报「终态非全量」）
  const preCollapseText = await page.evaluate(() => document.body.innerText);
  // ★ 选完模型收起面板（贴近真实手机使用：画布占满全宽再看四层效果）
  const collapse = page.locator('[title^="收起控制面板"]');
  if (await collapse.count()) { await collapse.first().click(); await page.waitForTimeout(400); }
  const cold = await runLoad('cold');
  await page.screenshot({ path: resolve(OUT_DIR, `mobile-${DEVICE}-cold-final.png`) });

  // ★ 优先用收起面板前抓的文本（面板收起后隐藏元素不进 innerText）
  // ★ 全量真源 = __wbFill.count（skeleton.totalCount）：手机端面板收起后 HUD/日志
  //   innerText 读不到，改用探针字段（onWatermark 同源的权威口径）
  const decoded = cold.fillTotal || 0;

  const pss = pssScore(cold.pss);

  console.log('── 环境 ──');
  console.log(`  GPU renderer : ${cold.gl?.renderer ?? '?'}`);
  console.log(`  画布 CSS     : ${cold.gl?.cssW}×${cold.gl?.cssH}  →  后备缓冲 ${cold.gl?.bufW}×${cold.gl?.bufH}（${cold.gl?.dpr}x DPR，${((cold.gl?.bufW * cold.gl?.bufH) / 1e6).toFixed(2)} MP）`);

  console.log('\n── 四层判定 ──');
  if (cold.silMs != null) ok('L2 微尘剪影上屏', `__silMs=${Math.round(cold.silMs)}ms`);
  else bad('L2 微尘剪影上屏', '__silMs 未写入');

  if (cold.fillSample.some((n) => n > 0)) ok('L3 写实加密推进', `水位样本 ${cold.fillSample.length} 个`);
  else bad('L3 写实加密推进', '__wbFill 未见推进');

  const rampN = cold.rampSample.map((r) => r.n).filter((n) => n > 0);
  const distinct = new Set(rampN).size;
  const mono = rampN.every((n, i) => i === 0 || n >= rampN[i - 1]);
  if (rampN.length && distinct >= 5 && mono) ok('L4 色彩高斯填充多档渐现', `${distinct} 档 · ${rampN[0]} → ${rampN.at(-1)}`);
  else bad('L4 色彩高斯填充多档渐现', `档数=${distinct} 单调=${mono}`);
  if (cold.rampSample.at(-1)?.done === true) ok('L4 收敛 done', `n=${rampN.at(-1)}`);
  else bad('L4 未收敛', JSON.stringify(cold.rampSample.at(-1)));
  if (decoded > 0 && Math.abs(rampN.at(-1) - decoded) / decoded < 0.02) ok('L4 终态全量（禁降像素）', `${rampN.at(-1)}/${decoded}`);
  else bad('L4 终态非全量', `n=${rampN.at(-1)} 解码=${decoded}`);

  console.log('\n── 手机端体验 ──');
  console.log(`  总耗时       : ${(cold.elapsed / 1000).toFixed(1)}s`);
  console.log(`  PSS          : ${pss ? `${pss.score}（${pss.windows} 个有效窗口 / ${pss.totalSec}s，最长静止 ${pss.longestStallSec}s）` : '无样本'}`);
  console.log(`  FPS          : ${cold.fps?.fps}（p50 ${cold.fps?.p50ms}ms · p90 ${cold.fps?.p90ms}ms · p99 ${cold.fps?.p99ms}ms）`);
  console.log(`  JS 堆        : ${cold.fps?.heapMB ?? '?'} MB`);
  if (errs.length) {
    console.log(`\n── console error（${errs.length}）──`);
    [...new Set(errs)].slice(0, 8).forEach((e) => console.log(`  ! ${e}`));
  }
  if (pss && pss.score < 1.0) bad(`PSS < 1.0（手机端「等待即观赏」不成立）`, `score=${pss.score}`);
  if (errs.length) bad('console 无 error', `${errs.length} 条`);

  console.log('\n═══ 结论 ═══');
  console.log(failed ? `  ✗ ${failed} 项未达标` : '  ✓ 全部达标');
  writeFileSync(resolve(OUT_DIR, `mobile-${DEVICE}-${MODEL.replace(/\s/g, '')}.json`),
    JSON.stringify({ device: DEVICE, model: MODEL, cold, pss, fps: cold.fps, errs: [...new Set(errs)] }, null, 2));
  checks.forEach((c) => console.log(c));
} catch (e) {
  console.error('\n✗ 运行异常:', String(e).slice(0, 600));
  process.exit(1);
} finally {
  await browser.close();
}
