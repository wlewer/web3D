#!/usr/bin/env node
/**
 * 一次性长会话测试（避免反复开关浏览器）
 * ---------------------------------------------------------------------------
 * 用户反馈："每次验证界面开一会就退出去了，拿不到真实信息；请一次跑久一点、把日志收全"。
 *
 * 本脚本：**单浏览器、单次运行**，依次做两页，每页停留足够久并连续采样：
 *
 *   A. /vr-lab（真实客厅资产，11 块 / 750K 高斯，scene.json 室内机位）
 *      - 连续 30s 采样：fps / 帧 p50 / 排序 ms / 常驻 MB / 档位分布 / 可见块数 / Governor 档位
 *      - 交互全套：鼠标拖拽环绕、滚轮缩放、行走+W、飞行+E、数字键切模式、面板方向键
 *      - 参数变体：fpr=25 vs 100、smb=8、occlusion on/off
 *      - 每个阶段截图 + 相机状态 + 画面统计
 *   B. /webgpu-splat-demo.html（GPU 排序 + 绘制）
 *      - 停留 20s 采样 fps/排序
 *      - dump keys/hist/order 头部（定位"排序没写入"的根因）
 *      - 收集 validation 错误
 *
 * 产物：test-artifacts/session-<ts>.json（结构化）+ session-<ts>.log（原始 console）
 *
 * 用法：HEADFUL=1 node scripts/verify-vr-lab-session.mjs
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TS = Date.now();
const LOG_FILE = resolve(OUT, `session-${TS}.log`);
const logStream = createWriteStream(LOG_FILE, { flags: 'a' });
const log = (s) => { const line = `[${new Date().toISOString()}] ${s}`; logStream.write(line + '\n'); console.log(line); };

const HEADFUL = process.env.HEADFUL === '1';
const TILES = '/vrlab-tiles/euro-living/tiles-manifest.json';
const report = { startedAt: new Date(TS).toISOString(), phases: {}, errors: [], todos: [] };

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});

// ═══════════════════════ A. /vr-lab 长会话 ═══════════════════════
const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
const vrLogs = [];
page.on('console', (m) => { const t = `${m.type()}: ${m.text()}`; vrLogs.push(t); log('[vrlab] ' + t.slice(0, 240)); });
page.on('pageerror', (e) => { const t = 'pageerror: ' + String(e); vrLogs.push(t); log('[vrlab] ' + t.slice(0, 240)); });

log('=== A. 打开 /vr-lab（真实客厅资产）===');
await page.goto(`${BASE}/vr-lab?tiles=${encodeURIComponent(TILES)}&stream=1&streamInit=256&vr=1&lod=0&cull=1&t=s${TS}`, {
  waitUntil: 'domcontentloaded', timeout: 120_000,
});
await page.waitForFunction(
  () => {
    const l = window.__vrLab;
    if (!l || (l.meshes?.length ?? 0) === 0) return false;
    return (l.contentStats?.()?.nonBg ?? 0) > 0.05;
  },
  undefined,
  { timeout: 240_000, polling: 250 },
);
log('就绪，开始 30s 连续采样（每秒一次）');

const sample = () =>
  page.evaluate(() => {
    const s = window.__vrSummary?.() ?? {};
    const g = window.__vrLab.snapshot(96, 54).gray;
    let sum = 0, max = 0, dark = 0;
    for (const v of g) { sum += v; if (v > max) max = v; if (v < 20) dark += 1; }
    const c = window.__vrLab.cameraInfo();
    return {
      fps: s.frame?.fps ?? null,
      p50: s.frame?.p50 ?? null,
      sortP50: s.sort?.p50 ?? null,
      splats: s.activeSplats?.last ?? null,
      level: window.__vrLab.levelStats(),
      stream: window.__vrLab.stream(),
      vis: (window.__vrLab.meshes ?? []).filter((m) => m.visible).length,
      total: (window.__vrLab.meshes ?? []).length,
      gov: window.__vrLab.governor(),
      cam: { pos: c.position.map((v) => Math.round(v * 100) / 100), dist: +Math.hypot(...c.position.map((v, i) => v - c.target[i])).toFixed(2) },
      img: { mean: +(sum / g.length).toFixed(1), max, darkPct: +((dark / g.length) * 100).toFixed(0) },
      knobs: window.__vrLab.knobs(),
      occ: window.__vrLab.occlusion(),
    };
  });

const timeline = [];
for (let i = 0; i < 30; i += 1) {
  const s = await sample();
  s.t = i;
  timeline.push(s);
  if (i % 5 === 0) log(`[样本 ${i}] fps=${s.fps} p50=${s.p50} sort=${s.sortP50} 高斯=${s.splats} 常驻=${s.stream?.mb}MB 档位=${JSON.stringify(s.level.dist)} 可见=${s.vis}/${s.total} 画面=${JSON.stringify(s.img)}`);
  await sleep(1000);
}
report.phases.timeline = timeline;
await page.screenshot({ path: resolve(OUT, `session-${TS}-A1-timeline.png`) });

// 交互全套
const interact = async (label, fn, file) => {
  const before = await sample();
  await fn();
  await sleep(1500);
  const after = await sample();
  await page.screenshot({ path: resolve(OUT, `session-${TS}-${file}.png`) });
  const moved = Math.hypot(...before.cam.pos.map((v, i) => v - after.cam.pos[i]));
  log(`[交互 ${label}] 相机位移=${moved.toFixed(2)} 距离 ${before.cam.dist}→${after.cam.dist} 模式=${after.knobs ? after.occ && after.gov && '' : ''}${after.cam ? '' : ''}画面=${JSON.stringify(after.img)}`);
  return { label, before, after, moved: +moved.toFixed(3) };
};

const interactions = [];
interactions.push(await interact('拖拽环绕', async () => {
  await page.mouse.move(700, 420);
  await page.mouse.down();
  await page.mouse.move(880, 450, { steps: 16 });
  await page.mouse.up();
}, 'A2-orbit'));
interactions.push(await interact('滚轮拉近', async () => { await page.mouse.wheel(0, -900); }, 'A3-zoom'));
interactions.push(await interact('行走+W', async () => {
  await page.evaluate(() => window.__vrLab.setCameraMode('walk'));
  await page.keyboard.down('KeyW'); await sleep(1200); await page.keyboard.up('KeyW');
}, 'A4-walk'));
interactions.push(await interact('飞行+E', async () => {
  await page.evaluate(() => window.__vrLab.setCameraMode('fly'));
  await page.keyboard.down('KeyE'); await sleep(400); await page.keyboard.up('KeyE');
}, 'A5-fly'));
interactions.push(await interact('面板方向键', async () => {
  await page.evaluate(() => window.__vrLab.pressCamera('forward', true));
  await sleep(900);
  await page.evaluate(() => window.__vrLab.pressCamera('forward', false));
}, 'A6-dpad'));
interactions.push(await interact('数字键2切行走', async () => { await page.keyboard.press('Digit2'); }, 'A7-mode2'));
interactions.push(await interact('回环绕', async () => { await page.evaluate(() => window.__vrLab.setCameraMode('orbit')); }, 'A8-orbit-back'));
report.phases.interactions = interactions;

// 参数变体（同页热切，避免再开浏览器）
const variant = async (label, patch, dwellMs = 4000) => {
  await page.evaluate((p) => window.__vrLab.setParams(p), patch);
  await sleep(dwellMs);
  const s = await sample();
  log(`[变体 ${label}] fps=${s.fps} 常驻=${s.stream?.mb}MB 档位=${JSON.stringify(s.level.dist)} 高斯=${s.splats} 遮挡=${s.occ.occluded}/${s.occ.tested}`);
  return { label, patch, s };
};
const variants = [];
variants.push(await variant('fpr=25', { firstPaintRatio: 25 }));
variants.push(await variant('smb=8（预算8MB）', { streamMaxResidentMB: 8 }, 6000));
variants.push(await variant('smb=0 复原', { streamMaxResidentMB: 0 }, 3000));
variants.push(await variant('遮挡开', { occlusion: 1 }, 5000));
const occOn = await sample();
await page.screenshot({ path: resolve(OUT, `session-${TS}-A9-occlusion-on.png`) });
variants.push(await variant('遮挡关', { occlusion: 0 }, 3000));
report.phases.variants = variants;
report.phases.occCompare = { on: occOn.occ, onImg: occOn.img, visibleOn: occOn.vis };

await page.close();
log('=== A 结束 ===');

// ═══════════════════════ B. WebGPU demo 长会话 ═══════════════════════
log('=== B. 打开 WebGPU demo（排序 + 绘制）===');
const p2 = await browser.newPage({ viewport: { width: 1000, height: 640 } });
const demoLogs = [];
p2.on('console', (m) => { const t = `${m.type()}: ${m.text()}`; demoLogs.push(t); if (/error|invalid/i.test(t)) log('[demo] ' + t.slice(0, 240)); });
p2.on('pageerror', (e) => { log('[demo] pageerror: ' + String(e).slice(0, 240)); demoLogs.push('pageerror: ' + String(e)); });

await p2.goto(`${BASE}/webgpu-splat-demo.html?n=150000`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
await p2.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 90_000, polling: 300 });
log('demo 就绪，采样 20s');
const demoTimeline = [];
for (let i = 0; i < 20; i += 1) {
  const s = await p2.evaluate(() => window.__splatDemo ?? null);
  demoTimeline.push({ t: i, ...s });
  if (i % 5 === 0) log(`[demo ${i}s] fps=${s?.fps} 排序=${s?.sortMs}ms err=${s?.err ?? 'none'}`);
  await sleep(1000);
}
const dump = await p2.evaluate(() => window.__splatDump?.() ?? null);
const compile = await p2.evaluate(() => window.__splatCompile ?? null);
report.phases.demoCompile = compile;
log('demo dump: ' + JSON.stringify(dump));
await p2.screenshot({ path: resolve(OUT, `session-${TS}-B1-demo.png`) });
report.phases.demo = { timeline: demoTimeline, dump };
await p2.close();
await browser.close();

// ═══════════════════════ 汇总 ═══════════════════════
const errs = [...vrLogs, ...demoLogs].filter((l) => /^error|pageerror/i.test(l) && !/404/.test(l));
report.errors = errs.slice(0, 20);
report.logs = { vrlab: vrLogs.length, demo: demoLogs.length };
const JSON_FILE = resolve(OUT, `session-${TS}.json`);
writeFileSync(JSON_FILE, JSON.stringify(report, null, 2));
logStream.end();

console.log('\n──────── 汇总 ────────');
const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
console.log(`vr-lab：30s 平均 fps ${avg(timeline.map((t) => t.fps ?? 0)).toFixed(1)} · 平均帧 p50 ${avg(timeline.map((t) => t.p50 ?? 0)).toFixed(2)}ms · 平均排序 ${avg(timeline.map((t) => t.sortP50 ?? 0)).toFixed(2)}ms`);
console.log(`常驻 ${timeline[timeline.length - 1].stream?.mb}MB · 档位 ${JSON.stringify(timeline[timeline.length - 1].level.dist)} · 可见 ${timeline[timeline.length - 1].vis}/${timeline[timeline.length - 1].total}`);
console.log(`交互：${interactions.map((i) => `${i.label}(位移 ${i.moved})`).join(' · ')}`);
console.log(`变体：${variants.map((v) => `${v.label}(常驻 ${v.s.stream?.mb}MB, 遮挡 ${v.s.occ.occluded})`).join(' · ')}`);
console.log(`demo：平均 fps ${avg(demoTimeline.map((d) => d.fps ?? 0)).toFixed(1)} · order=${(dump?.order ?? []).slice(0, 8).join(',')} · keys=${(dump?.keys ?? []).slice(0, 8).join(',')}`);
console.log(`报告：${JSON_FILE}`);
console.log(`原始日志：${LOG_FILE}`);
