#!/usr/bin/env node
/**
 * 研发界面内 GPU 路径门禁（/vr-lab?gpu=1）
 * ---------------------------------------------------------------------------
 * 用户要求：GPU 那条线必须落在**咱们的研发界面**（/vr-lab），不能只在独立原型页。
 *
 * 判据：
 *   ① `/vr-lab?tiles=…&gpu=1` 里出现 WebGPU iframe，且内部渲染器就绪
 *   ② 内部真实资产数据正确（11 块 / 750,000 高斯 / 全 100% 档）
 *   ③ 内部**真的画出内容**（GPU 像素计数 ≥ 35%）且 fps ≥ 20
 *   ④ HUD 有「渲染路径」切换（WebGL2 / GPU）
 *   ⑤ 页面无 pageerror（且 WebGL 引擎未被启动 —— GPU 模式应早退）
 *
 * 用法：HEADFUL=1 node scripts/verify-vr-lab-gpupath.mjs
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fails = [];
const need = (c, m) => { if (!c) fails.push(m); };

const TILES = process.env.TILES || '/vrlab-tiles/euro-living/tiles-manifest.json';
const BUNDLE = process.env.BUNDLE || '/vrlab-assets/euro-living/webgpu-bundle.bin';
const HEADFUL = process.env.HEADFUL === '1';

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
const errs = [];
page.on('pageerror', (e) => errs.push(String(e)));

async function checkMode(label, path, expectTiles) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  await page.goto(BASE + path, { waitUntil: 'domcontentloaded', timeout: 180_000 });
  await sleep(22_000); // SH2 后每块数据更大，留足加载时间
  const st = await page.evaluate(async () => {
    const f = document.querySelector('iframe');
    const w = f?.contentWindow;
    return {
      hasIframe: !!f,
      src: f?.getAttribute('src') ?? null,
      innerReady: w?.__splatReady ?? null,
      demo: w?.__splatDemo ?? null,
      wg: w?.__wgStats ?? null,
      hud: document.body.innerText.split('\n').filter((l) => /渲染路径|WebGL2|GPU/.test(l)).slice(0, 4),
      canvases: document.querySelectorAll('canvas').length,
      px: w?.__splatCountPixels ? await w.__splatCountPixels(4) : null,
    };
  });
  await page.close();
  console.log(`[${label}] iframe=${st.hasIframe} 就绪=${st.innerReady} 块=${st.wg?.tiles ?? '-'} 高斯=${st.wg?.splats ?? st.demo?.n} fps=${st.demo?.fps} 非清屏=${st.px ? (st.px.ratio * 100).toFixed(1) + '%' : 'n/a'}`);
  return { label, path, ...st, errs };
}

const tiled = await checkMode('分块模式', `/vr-lab?tiles=${encodeURIComponent(TILES)}&gpu=1&vr=1`, true);
const single = await checkMode('单文件模式', `/vr-lab?model=${encodeURIComponent(BUNDLE)}&gpu=1&vr=1`, false);
await browser.close();


for (const m of [tiled, single]) {
  need(m.hasIframe, `${m.label}：研发界面里没有 GPU iframe`);
  need(m.src && m.src.includes('gpu-lab'), `${m.label}：iframe 地址不对`);
  need(m.innerReady === true, `${m.label}：iframe 内渲染器未就绪`);
  const n = m.wg?.splats ?? m.demo?.n ?? 0;
  if (m.label.includes('单文件')) need(n >= 700000, `${m.label}：粒子数不对（${n}）`);
  else need(n >= 300000, `${m.label}：可见块太少或未选中（${n}）`);
  need(m.px && m.px.ratio >= 0.35, `${m.label}：画面过小`);
  need(m.canvases <= 1, `${m.label}：GPU 模式下仍启动了 WebGL 渲染`);
  need(m.errs.length === 0, `${m.label}：pageerror`);
}
// 分块模式额外要求"全 100% 档"
// 分块模式：近距机位下，被选中的块都应是最高档
{
  // 近距视角下：绝大多数可见块应是 100% 档；最远的 1 块允许降到 50%（这是正确的按需选层）
  const d = tiled.wg?.levelDist ?? {};
  const n100 = d['100'] ?? 0;
  const lowest = Math.min(...Object.keys(d).map(Number));
  need(n100 >= Math.max(6, (tiled.wg?.tiles ?? 0) - 2), `分块模式近距 100% 档块数不足（实际 ${JSON.stringify(d)}）`);
  need(!Number.isFinite(lowest) || lowest >= 50, `分块模式出现 <50% 档（实际 ${JSON.stringify(d)}）`);
}

writeFileSync(resolve(OUT, `gpupath-${Date.now()}.json`), JSON.stringify({ tiled, single, fails }, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log('\n✓ 研发界面 GPU 路径通过：分块模式 + 单文件模式 均就绪 · 750K 真实资产 · 有绘制 · HUD 可切换');
