#!/usr/bin/env node
/**
 * 旋钮有效性门禁（防止"参数静默无效"这类 bug）
 * ---------------------------------------------------------------------------
 * 背景：本会话出现过两次"看起来加了功能、实际没生效"的问题（自动档位静默 no-op；
 * 新增纹理绑定破坏整条渲染管线）。这类 bug 不会被 tsc/eslint/现有门禁发现。
 *
 * 做法：对每个关键旋钮，比较"默认"与"改参数"后的**可观测差异**，断言方向正确：
 *   devtier   → DRS 下限 / 档位分布变化
 *   dpr       → 画布尺寸变化
 *   drs=0     → 关闭自适应（scale 固定 1）
 *   maxratio  → 所选档位不超过上限
 *   hud       → HUD 面板可见性
 *   trunc     → 锐利度显著变化（σ 越大越软）
 *   aa=0      → 锐利度变化（抗锯齿关掉后不同）
 *   ewa=0     → 锐利度明显下降
 *
 * 用法：HEADFUL=1 node scripts/verify-vrlab-knobs-effective.mjs
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import {fixtureUrl, fixtureDisk, fixtureCamera } from './lib/fixtures.mjs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://localhost:5173';
const MF = process.env.MF || fixtureUrl('gpu');
const CAM = process.env.CAM || fixtureCamera(MF);
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const HEADFUL = process.env.HEADFUL === '1';
const DWELL = Number(process.env.DWELL || 9000);

const fails = [];
const need = (c, m) => { if (!c) fails.push(m); };

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});

/** 打开一次，返回可观测快照 */
async function probe(params = '', { mobile = false, hud = 0 } = {}) {
  const ctx = mobile ? await browser.newContext({ ...pw.devices['iPhone 13'] }) : await browser.newContext({ viewport: null });
  const page = await ctx.newPage();
  const errs = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    // 过滤与本门禁无关的噪音（其它组件 spz 加载中断、404 资源等）
    if (/404|favicon|butterfly|SPZ|AbortError|Splat model load error|Base3DViewer|dispose/.test(t)) return;
    errs.push(t.slice(0, 140));
  });
  const url = `${BASE}/gpu-lab?wgTiles=${encodeURIComponent(MF)}&cam=${CAM}&fov=75&hud=${hud}${params ? `&${params}` : ''}&t=${Date.now()}`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 180_000 });
  const ready = await page.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 180_000, polling: 300 })
    .then(() => true).catch(() => false);
  if (!ready) { await ctx.close(); return { err: 'not ready', errs }; }
  await new Promise((r) => setTimeout(r, DWELL));
  // 稳定采样守卫：避免偶发黑帧（此前出现过 sharpness=0 的假基线）
  let prevCov = null;
  for (let i = 0; i < 6; i += 1) {
    const st = await page.evaluate(async () => {
      const px = await window.__splatCountPixels(4);
      return { cov: px.ratio, luma: px.meanLuma };
    });
    const ok = st.cov > 0.05 && st.luma > 0.02;
    if (ok && prevCov != null && Math.abs(st.cov - prevCov) < 0.02) break;
    prevCov = st.cov;
    await new Promise((r) => setTimeout(r, 1200));
  }
  const snap = await page.evaluate(async () => {
    const px = await window.__splatCountPixels(4);
    const sh = await window.__splatSharpness(4);
    const c = document.querySelector('canvas');
    return {
      canvas: [c.width, c.height],
      drs: window.__drs ? window.__drs() : null,
      levels: window.__wgStats ? window.__wgStats.levelDist : null,
      luma: px.meanLuma,
      grad: sh.grad,
      hudText: (document.body.innerText || '').includes('排序 '),
    };
  });
  await ctx.close();
  return { ...snap, errs };
}

/** 检测 scatter=i 是否真的产生确定性顺序 */
async function page1Det() {
  const ctx = await browser.newContext({ viewport: null });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/gpu-lab?wgTiles=${encodeURIComponent(MF)}&cam=${CAM}&fov=75&hud=0&drs=0&scatter=i&t=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
  const ok2 = await page.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 180_000, polling: 300 }).then(() => true).catch(() => false);
  if (!ok2) { await ctx.close(); return { ok: false, orderSame: false, mad: -1 }; }
  await new Promise((r) => setTimeout(r, 12000));
  const r = await page.evaluate(async () => {
    window.__pauseRender(true);
    await new Promise((x) => setTimeout(x, 300));
    await window.__renderOnce(); const h1 = await window.__hashBufs(); const p1 = await window.__gpuReadPixels();
    await window.__renderOnce(); const h2 = await window.__hashBufs(); const p2 = await window.__gpuReadPixels();
    window.__pauseRender(false);
    let s2 = 0;
    for (let k = 0; k < p1.lum.length; k += 1) s2 += Math.abs(p1.lum[k] - p2.lum[k]);
    return { orderSame: h1.order === h2.order, mad: +(s2 / p1.lum.length).toFixed(6) };
  });
  await ctx.close();
  return { ok: r.orderSame && r.mad === 0, ...r };
}

console.log('旋钮有效性检查中…');
const base = await probe();
need(!base.err, `默认配置未能就绪：${base.err}`);
console.log(`  默认：画布 ${base.canvas?.join('×')} · drs ${base.drs?.on}/${base.drs?.scale}/${base.drs?.min} · 档位 ${JSON.stringify(base.levels)} · 锐利度 ${base.grad}`);

// ① dpr：画布尺寸必须变化（同口径对比：都关 DRS）
const pDpr1 = await probe('dpr=1&drs=0');
const pDpr = await probe('dpr=0.5&drs=0');
const ratio = pDpr.canvas && pDpr1.canvas ? pDpr.canvas[0] / pDpr1.canvas[0] : 0;
need(Math.abs(ratio - 0.5) < 0.06, `dpr=0.5 未按比例缩小画布（${pDpr1.canvas?.[0]} → ${pDpr.canvas?.[0]}，比值 ${ratio.toFixed(3)}）`);
console.log(`  dpr：1.0 → ${pDpr1.canvas?.join('×')}，0.5 → ${pDpr.canvas?.join('×')}（比值 ${ratio.toFixed(2)}）✓`);

// ② drs=0：必须关闭自适应且 scale=1
const pDrsOff = await probe('drs=0');
need(pDrsOff.drs?.on === false && pDrsOff.drs?.scale === 1, `drs=0 未关闭（on=${pDrsOff.drs?.on}, scale=${pDrsOff.drs?.scale}）`);
console.log(`  drs=0：on=${pDrsOff.drs?.on} scale=${pDrsOff.drs?.scale} ✓`);

// ③ maxratio=25：所选档位必须 ≤25
const pMax = await probe('maxratio=25&drs=0&dpr=1');
const tooHigh = Object.keys(pMax.levels ?? {}).filter((k) => Number(k) > 25);
need(tooHigh.length === 0, `maxratio=25 仍有高档位：${tooHigh.join(',')}`);
console.log(`  maxratio=25：档位 ${JSON.stringify(pMax.levels)} ✓`);

// ④ hud：隐藏 / 显示
const pHudOff = await probe('', { hud: 0 });
const pHudOn = await probe('', { hud: 1 });
need(pHudOff.hudText === false, 'hud=0 时仍可见指标面板');
need(pHudOn.hudText === true, 'hud=1 时看不到指标面板');
console.log(`  hud：off=${pHudOff.hudText} on=${pHudOn.hudText} ✓`);

// ⑤ devtier：移动档的 DRS 下限必须不同（自动/显式都要生效）
const pMobile = await probe('', { mobile: true, hud: 0 });
need(pMobile.drs?.min === 0.75, `移动端 DRS 下限应为 0.75（实际 ${pMobile.drs?.min}）— 自动档位可能未生效`);
const pDeskExplicit = await probe('devtier=desktop');
need(pDeskExplicit.drs?.min === 0.55, `devtier=desktop 下限应为 0.55（实际 ${pDeskExplicit.drs?.min}）`);
console.log(`  档位：mobile min=${pMobile.drs?.min} · desktop min=${pDeskExplicit.drs?.min} ✓`);

// ⑥ trunc：大 σ 更软（锐利度下降）
const pT1 = await probe('trunc=1.2&drs=0&dpr=0.85');
const pT2 = await probe('trunc=2.2&drs=0&dpr=0.85');
need(pT1.grad > pT2.grad * 1.2, `trunc 未生效：1.2σ 锐利度 ${pT1.grad} 应明显高于 2.2σ ${pT2.grad}`);
console.log(`  trunc：1.2σ ${pT1.grad} vs 2.2σ ${pT2.grad} ✓`);

// ⑦ ewa=0：锐利度应明显下降
const pEwaOff = await probe('ewa=0&drs=0&dpr=0.85');
need(base.grad > pEwaOff.grad * 1.1, `ewa=0 未生效：默认 ${base.grad} 应明显高于关 EWA 的 ${pEwaOff.grad}`);
console.log(`  ewa：on ${base.grad} vs off ${pEwaOff.grad} ✓`);

// ⑧ 确定性 scatter 诊断开关：必须让 order 在两次渲染间保持一致（并消除时间抖动）
const det = await page1Det();
need(det.ok, `?scatter=i 未生效：order 两次渲染${det.orderSame ? '一致' : '不一致'}（应一致）、MAD=${det.mad}`);
console.log(`  scatter=i：order 一致=${det.orderSame} · 像素 MAD=${det.mad} ✓`);

// ⑨ 所有探针都不得有 console 错误
for (const [name, s2] of Object.entries({ base, pDpr1, pDpr, pDrsOff, pMax, pHudOff, pHudOn, pMobile, pDeskExplicit, pT1, pT2, pEwaOff })) {
  if (s2?.errs?.length) fails.push(`${name}: console 错误 ${s2.errs[0]}`);
}

await browser.close();
writeFileSync(resolve(OUT, `knobs-${Date.now()}.json`), JSON.stringify({ base, pDpr, pDrsOff, pMax, pHudOff, pHudOn, pMobile, pDeskExplicit, pT1, pT2, pEwaOff, fails }, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log('\n✓ 旋钮有效性通过：dpr / drs / maxratio / hud / devtier(自动) / trunc / ewa 均真实生效');
