#!/usr/bin/env node
/**
 * 能力包线测量（不同视口 + 不同节流下单次跑一遍）
 * ---------------------------------------------------------------------------
 * 目的：给出"这台机器 + 这批资产"的性能包线，便于判断 DRS 收敛点与可支持分辨率。
 * 输出每档：窗口尺寸、内部渲染尺寸、DRS scale、fps(best/median)、覆盖率、GPU 分段。
 *
 * 用法：HEADFUL=1 node scripts/probe-capability-envelope.mjs
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://localhost:5173';
const MF = process.env.MF || '/vrlab-tiles/euro-living/webgpu-tiles.json';
const CAM = process.env.CAM || '1.35,1.51,4.59,4.49,1.51,-1.72';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const HEADFUL = process.env.HEADFUL === '1';
const DW = Number(process.env.DWELL || 12000);

const CASES = [
  { name: '桌面 1280×720', viewport: { width: 1280, height: 720 }, cpu: 0 },
  { name: '桌面 1536×826（最大化）', viewport: null, cpu: 0 },
  { name: '桌面 1920×1080', viewport: { width: 1920, height: 1080 }, cpu: 0 },
  { name: '桌面 2560×1440', viewport: { width: 2560, height: 1440 }, cpu: 0 },
  { name: '移动仿真 iPhone13 + CPU 6×', device: 'iPhone 13', cpu: 6 },
];

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});

const rows = [];
for (const c of CASES) {
  const ctx = c.device ? await browser.newContext({ ...pw.devices[c.device] }) : await browser.newContext({ viewport: c.viewport });
  const page = await ctx.newPage();
  if (c.cpu) {
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: c.cpu });
  }
  const url = `${BASE}/gpu-lab?wgTiles=${encodeURIComponent(MF)}&cam=${CAM}&fov=75&hud=0&gpuprof=1&t=${Date.now()}`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 240_000 });
  const ok = await page.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 240_000, polling: 300 })
    .then(() => true).catch(() => false);
  if (!ok) { rows.push({ name: c.name, err: 'not ready' }); await ctx.close(); continue; }
  await new Promise((r) => setTimeout(r, DW));
  const s = [];
  for (let i = 0; i < 4; i += 1) {
    const v = await page.evaluate(async () => {
      const d = window.__splatDemo; const f1 = d.frames; const t1 = performance.now();
      await new Promise((r) => setTimeout(r, 1000));
      return (d.frames - f1) / ((performance.now() - t1) / 1000);
    });
    s.push(+v.toFixed(1));
  }
  const info = await page.evaluate(async () => {
    const px = await window.__splatCountPixels(4);
    return { drs: window.__drs ? window.__drs() : null, cov: +(px.ratio * 100).toFixed(1), prof: window.__splatProf ? window.__splatProf() : null, splats: window.__splatDemo.splats };
  });
  s.sort((a, b) => a - b);
  const row = {
    name: c.name,
    window: c.device ? '仿真视口' : (c.viewport ? `${c.viewport.width}×${c.viewport.height}` : '最大化'),
    internal: info.drs ? `${info.drs.canvas[0]}×${info.drs.canvas[1]}` : '?',
    scale: info.drs ? info.drs.scale : '?',
    fpsBest: s[s.length - 1],
    fpsMedian: s[Math.floor(s.length / 2)],
    cov: info.cov,
    splats: info.splats,
    gpu: info.prof ? `proj ${info.prof.proj} / sort ${info.prof.sort} / render ${info.prof.render} / 总 ${info.prof.total}` : '?',
  };
  rows.push(row);
  console.log(`${row.name.padEnd(26)} 窗口 ${String(row.window).padEnd(10)} 内部 ${row.internal.padEnd(9)} drs ${String(row.scale).padEnd(5)} fps ${String(row.fpsMedian).padStart(5)}/${row.fpsBest} · 覆盖 ${row.cov}% · GPU ${row.gpu}`);
  await ctx.close();
}
await browser.close();
writeFileSync(resolve(OUT, `capability-envelope-${Date.now()}.json`), JSON.stringify(rows, null, 2));
console.log('\n（fps 为本机相对值；连续压测会降频）');
