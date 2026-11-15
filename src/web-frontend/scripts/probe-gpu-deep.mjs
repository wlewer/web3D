#!/usr/bin/env node
/**
 * GPU 深度探针（长会话，一次拿全信息）
 * ---------------------------------------------------------------------------
 * 为什么这样写：短促的 3–5 秒探测只能看到"结果为零"，拿不到原因。本探针**单页面持续 90 秒**，
 * 同步采集：
 *   · 全部 console（含 WGSL 编译错误、GPU 校验错误）
 *   · window.__gpuDiag（各着色器编译信息 + 校验失败列表）
 *   · 每 3 秒一次的时间线：fps / frames / sortMs / GPU 分段耗时 / 绘制率 / 亮度 / 锐利度 / overdraw
 *   · 多个 splat 的 GPU 颜色回读（与 CPU 参考值逐值比对）
 *   · 20s / 45s / 70s 三张截图
 * 全部落到 test-artifacts/probe-<ts>.json 与 .log，供离线分析（不靠肉眼、不靠短探）。
 *
 * 用法：HEADFUL=1 node scripts/probe-gpu-deep.mjs [url-query]
 */
import { createRequire } from 'node:module';
import { createWriteStream, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const TS = Date.now();
const LOG = resolve(OUT, `probe-${TS}.log`);
const logStream = createWriteStream(LOG, { flags: 'a' });
const log = (s) => { const line = `[${new Date().toISOString()}] ${s}`; logStream.write(line + '\n'); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const HEADFUL = process.env.HEADFUL === '1';
const DURATION = Number(process.env.DURATION_MS || 90_000);
const VIA_LAB = process.env.VIA_LAB === '1';
const QUERY = process.argv[2] || `wgTiles=${encodeURIComponent('/vrlab-tiles/euro-living/webgpu-tiles.json')}&cam=1.35,1.51,4.59,4.49,1.51,-1.72&fov=75&gpuprof=1`;

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});
const page = await browser.newPage({ viewport: { width: 1000, height: 640 } });

const consoleAll = [];
page.on('console', (m) => { const t = `${m.type()}: ${m.text()}`; consoleAll.push(t); log(t); });
page.on('pageerror', (e) => { const t = 'pageerror: ' + String(e); consoleAll.push(t); log(t); });

const url = VIA_LAB ? `${BASE}/vr-lab?${QUERY}&gpu=1&vr=1&t=${TS}` : `${BASE}/gpu-lab?${QUERY}&t=${TS}`;
log('OPEN ' + url);
const t0 = Date.now();
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 180_000 });
let ready = false;
try {
  await page.waitForFunction(() => {
    const w = document.querySelector('iframe')?.contentWindow ?? window;
    return w.__splatReady === true || w.__splatDemo?.ok === false;
  }, undefined, { timeout: 120_000, polling: 250 });
  ready = true;
} catch { log('READY TIMEOUT'); }
log(`READY=${ready} in ${Date.now() - t0}ms`);

const timeline = [];
const shots = [];
const start = Date.now();
let nextShot = 20_000;
while (Date.now() - start < DURATION) {
  await sleep(3000);
  const el = Date.now() - start;
  const s = await page.evaluate(async () => {
    const w = (document.querySelector('iframe') && document.querySelector('iframe').contentWindow) || window;
    const d = w.__splatDemo ?? null;
    const res = {
      frames: d?.frames ?? null, fps: d?.fps ?? null, sortMs: d?.sortMs ?? null,
      prof: w.__splatProf?.() ?? null, wg: w.__wgStats ?? null,
      diag: w.__gpuDiag ?? null,
    };
    try { res.px = await w.__splatCountPixels?.(4); } catch (e) { res.pxErr = String(e).slice(0, 120); }
    try { res.sharp = await w.__splatSharpness?.(4); } catch (e) { res.sharpErr = String(e).slice(0, 120); }
    try { res.overdraw = await w.__splatOverdraw?.(); } catch (e) { res.odErr = String(e).slice(0, 120); }
    try {
      const cols = [];
      for (const i of [0, 1, 12345, 400000, 700000]) cols.push({ i, gpu: await w.__splatReadColor?.(i) });
      res.cols = cols;
      const dat = w.__splatData ? w.__splatData() : null;
      if (dat) {
        res.data = { count: dat.count, posLen: dat.pos.length, shLen: dat.sh1?.length ?? null, per: dat.sh1 ? dat.sh1.length / dat.count : null,
          base0: [dat.col[0], dat.col[1], dat.col[2]], alpha0: dat.col[3] };
      }
    } catch (e) { res.colErr = String(e).slice(0, 200); }
    return res;
  });
  timeline.push({ t: el, ...s });
  log(`t=${(el / 1000).toFixed(0)}s fps=${s.fps} frames=${s.frames} sort=${s.sortMs} prof=${JSON.stringify(s.prof)} px=${JSON.stringify(s.px)} sharp=${JSON.stringify(s.sharp)} od=${JSON.stringify(s.overdraw)}`);
  if (ready && s.cols) log('  cols=' + JSON.stringify(s.cols));
  if (el >= nextShot) {
    const f = resolve(OUT, `probe-${TS}-${Math.round(el / 1000)}s.png`);
    await page.screenshot({ path: f });
    shots.push(f);
    nextShot += 25_000;
  }
}

const finalDiag = await page.evaluate(() => (document.querySelector('iframe')?.contentWindow ?? window).__gpuDiag ?? null);
const report = { ts: TS, url, ready, timeline, shots, finalDiag, console: consoleAll.slice(-300) };
writeFileSync(resolve(OUT, `probe-${TS}.json`), JSON.stringify(report, null, 2));
logStream.end();
await browser.close();

// ── 控制台侧汇总（便于直接看结论）──
const last = timeline[timeline.length - 1] ?? {};
console.log(`\n产生报告：test-artifacts/probe-${TS}.json`);
console.log(`ready=${ready} · 采样 ${timeline.length} 次 · 截图 ${shots.length} 张`);
console.log(`末次：fps=${last.fps} frames=${last.frames} sort=${last.sortMs}ms`);
console.log(`  prof=${JSON.stringify(last.prof)}`);
console.log(`  px=${JSON.stringify(last.px)} sharp=${JSON.stringify(last.sharp)} overdraw=${JSON.stringify(last.overdraw)}`);
console.log(`  data=${JSON.stringify(last.data)}`);
console.log(`  cols=${JSON.stringify(last.cols?.slice(0, 2))}`);
const errs = consoleAll.filter((l) => /error|invalid|Invalid/i.test(l) && !/404/.test(l));
console.log(`  错误 ${errs.length} 条，前 3：`);
for (const e of errs.slice(0, 3)) console.log('   ·', e.slice(0, 220));
console.log(`  编译信息：${JSON.stringify(finalDiag?.compile ?? null)}`);
console.log(`  校验错误：${JSON.stringify((finalDiag?.validation ?? []).slice(0, 3))}`);
