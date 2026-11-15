#!/usr/bin/env node
/**
 * 真实大资产基线（包厢 1,064,693 高斯）
 * ---------------------------------------------------------------------------
 * ★ 测法：**一个场景一个子进程**（各自独立浏览器进程 + 独立 GL 上下文）。
 *   原因：106 万高斯 × 6 个场景挤在一个会话里，SwiftShader 侧会累积显存/句柄，
 *   出现"后续场景 meshes=0 / p90 虚高 / AbortError"的假失败（本项目实测踩过多次）。
 *   一个场景一次会话，数值才可复现——这也正是真机复核应采用的测法。
 *
 * 用法：
 *   node scripts/verify-vr-lab-baoxiang.mjs              # 跑全部场景并断言
 *   node scripts/verify-vr-lab-baoxiang.mjs --case=full  # 只跑单个场景（内部用）
 */
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = resolve('test-artifacts');
const SELF = fileURLToPath(import.meta.url);
const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=').slice(1).join('=') || d;
const CASE = arg('case', '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// DB 里该模型保存的机位（站在包厢内部）
const POSE = '-0.3148,1.7362,-3.0424,-0.88,2.5418,-0.3072';
const T100 = '/vrlab-tiles/baoxiang-d100/tiles-manifest.json';
const T25 = '/vrlab-tiles/baoxiang-d25/tiles-manifest.json';
const S100 = '/vrlab-assets/baoxiang/baoxiang-d100.spz';
const S25 = '/vrlab-assets/baoxiang/baoxiang-d25.spz';

/** 场景表：name → {label, q, waitMs} */
const CASES = {
  full: {
    label: '100% 分块·全量预载',
    q: `tiles=${encodeURIComponent(T100)}&stream=0&vr=1&lod=0&cull=0&pose=${encodeURIComponent(POSE)}&fov=75`,
    waitMs: 3000,
  },
  stream: {
    label: '100% 分块·流式按需',
    q: `tiles=${encodeURIComponent(T100)}&stream=1&streamInit=8&vr=1&lod=0&cull=1&pose=${encodeURIComponent(POSE)}&fov=75`,
    waitMs: 3000,
  },
  cull75: {
    label: '100% 分块·剔除 ON(75°)',
    q: `tiles=${encodeURIComponent(T100)}&stream=0&vr=1&lod=0&cull=1&pose=${encodeURIComponent(POSE)}&fov=75`,
    waitMs: 2500,
  },
  cull25: {
    label: '100% 分块·剔除 ON(25°)',
    q: `tiles=${encodeURIComponent(T100)}&stream=0&vr=1&lod=0&cull=1&pose=${encodeURIComponent(POSE)}&fov=25`,
    waitMs: 2500,
  },
  quarter: {
    label: '25% 分块·流式+剔除',
    q: `tiles=${encodeURIComponent(T25)}&stream=1&streamInit=8&vr=1&lod=0&cull=1&pose=${encodeURIComponent(POSE)}&fov=75`,
    waitMs: 2500,
  },
  single100: {
    label: '100% 单文件（无分块）',
    q: `model=${encodeURIComponent(S100)}&vr=1&lod=0&pose=${encodeURIComponent(POSE)}&fov=75`,
    waitMs: 3000,
  },
  single25: {
    label: '25% 单文件（无分块）',
    q: `model=${encodeURIComponent(S25)}&vr=1&lod=0&pose=${encodeURIComponent(POSE)}&fov=75`,
    waitMs: 3000,
  },
};

function ssimGray(a, b) {
  if (!a || !b) return null;
  const w = Math.min(a.w, b.w);
  const h = Math.min(a.h, b.h);
  const C1 = (0.01 * 255) ** 2, C2 = (0.03 * 255) ** 2, win = 8;
  let acc = 0, n = 0;
  for (let y = 0; y + win <= h; y += win) {
    for (let x = 0; x + win <= w; x += win) {
      let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
      const cnt = win * win;
      for (let dy = 0; dy < win; dy += 1) {
        for (let dx = 0; dx < win; dx += 1) {
          const va = a.gray[(y + dy) * a.w + (x + dx)];
          const vb = b.gray[(y + dy) * b.w + (x + dx)];
          sa += va; sb += vb; saa += va * va; sbb += vb * vb; sab += va * vb;
        }
      }
      const ma = sa / cnt, mb = sb / cnt;
      const vA = saa / cnt - ma * ma, vB = sbb / cnt - mb * mb, cov = sab / cnt - ma * mb;
      acc += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (vA + vB + C2));
      n += 1;
    }
  }
  return n ? Math.round((acc / n) * 1e4) / 1e4 : null;
}

/** 跑单个场景（子进程模式） */
async function runOneOnce(name) {
  const c = CASES[name];
  if (!c) throw new Error(`未知场景 ${name}`);
  mkdirSync(OUT, { recursive: true });
  const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });
  const errors = [];
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  const token = `t=${Date.now()}${Math.random().toString(36).slice(2, 5)}`;
  const t0 = Date.now();
  try {
    await page.goto(`${BASE}/vr-lab?${c.q}&${token}`, { waitUntil: 'domcontentloaded', timeout: 120_000 });
    /**
     * ★ 首屏判据用"**画面真的出内容**"（content.std > 6 且至少一块已加载），而不是内部的 ready 旗标。
     *   理由：dev 模式 React StrictMode 会挂载两次，内部旗标的最小值和"用户看到的首帧"不是一回事；
     *   用画面内容判据既贴近用户体感，也能免疫实例重挂（谁先出画面就算谁）。
     */
    await page.waitForFunction(
      (tk) => {
        const lab = window.__vrLab;
        if (!lab || lab.stale) return false;
        if (!String(lab.config?.query || '').includes(tk)) return false;
        const loaded = (lab.meshes?.length ?? 0) > 0;
        if (!loaded) return false;
        const cs = lab.contentStats?.();
        return !!cs && cs.std > 6;
      },
      token,
      { timeout: 60_000, polling: 250 },
    );
    const readyMs = Date.now() - t0;
    await sleep(c.waitMs);
    await page.evaluate(() => window.__vrLab.setOrbit(false));
    await sleep(400);
    const data = await page.evaluate((r) => ({
      readyMs: r,
      stream: window.__vrLab.stream(),
      tiles: window.__vrLab.tiles(),
      content: window.__vrLab.contentStats(),
      summary: window.__vrSummary(),
      snap: window.__vrLab.snapshot(128, 72),
      transform: window.__vrLab.transform(),
    }), readyMs);
    await page.screenshot({ path: resolve(OUT, `baoxiang-${name}.png`) }).catch(() => {});
    const out = { name, label: c.label, ...data, errors };
    writeFileSync(resolve(OUT, `baoxiang-case-${name}.json`), JSON.stringify(out));
    return out;
  } finally {
    await browser.close().catch(() => {});
  }
}

/**
 * 单场景跑一次；失败自动重试（最多 3 次）。
 * ★ 为什么需要：dev 模式 React StrictMode 双挂载 + Vite HMR 会让"某个实例在加载中被销毁"，
 *   表现为首屏长时间无内容（生产构建无此现象）。重试 = 换一次干净的会话，指数上等价于真机单次启动。
 */
async function runOne(name) {
  let lastErr = null;
  for (let i = 1; i <= 3; i += 1) {
    try {
      return await runOneOnce(name);
    } catch (e) {
      lastErr = e;
      console.warn(`⚠ ${name} 第 ${i} 次失败（${e instanceof Error ? e.message.split('\n')[0] : e}），重试…`);
      await sleep(800);
    }
  }
  throw lastErr;
}

if (CASE) {
  const r = await runOne(CASE);
  console.log(
    `${r.label}: ready=${r.readyMs}ms atReady=${r.stream.atReady} loaded=${r.stream.loaded}/${r.stream.total} kept=${r.tiles.kept} splats=${r.summary.activeSplats.last} p90=${r.summary.frame.p90} std=${r.content.std}`,
  );
  process.exit(0);
}

// ── 编排：逐场景开子进程 ────────────────────────────────────────────────
for (const p of [T100, T25]) {
  if (!existsSync(resolve('public' + p))) throw new Error(`缺少分块清单 ${p}（先跑 build-vrlab-asset.mjs）`);
}

const results = {};
for (const name of Object.keys(CASES)) {
  process.stdout.write(`▶ ${CASES[name].label} …\n`);
  execFileSync(process.execPath, [SELF, `--case=${name}`], { stdio: 'inherit' });
  results[name] = JSON.parse(readFileSync(resolve(OUT, `baoxiang-case-${name}.json`), 'utf8'));
}

const fails = [];
const need = (c, m) => { if (!c) fails.push(m); };
const R = results;
const keptRatio = R.cull75.tiles.total ? R.cull75.tiles.kept / R.cull75.tiles.total : null;
const narrowRatio = R.cull25.tiles.total ? R.cull25.tiles.kept / R.cull25.tiles.total : null;
const seam = ssimGray(R.full.snap, R.cull75.snap);
const tileVsSingle = ssimGray(R.full.snap, R.single100.snap);

console.log('\n=== 真实资产基线（包厢 1,064,693 高斯，相机在包厢内）===');
console.log('场景                      就绪ms  首屏块  加载/总  参与高斯    p90ms  std');
for (const k of Object.keys(CASES)) {
  const r = R[k];
  console.log(
    `${r.label.padEnd(24)} ${String(r.readyMs).padStart(6)} ${String(r.stream.atReady).padStart(6)} ${String(`${r.stream.loaded}/${r.stream.total}`).padStart(8)} ${String(r.summary.activeSplats.last).padStart(9)} ${String(r.summary.frame.p90).padStart(6)} ${String(r.content.std).padStart(5)}`,
  );
}
console.log(
  `\n剔除率：75° kept ${R.cull75.tiles.kept}/${R.cull75.tiles.total}=${(keptRatio * 100).toFixed(0)}% · 25° kept ${R.cull25.tiles.kept}/${R.cull25.tiles.total}=${(narrowRatio * 100).toFixed(0)}%`,
);
console.log(`剔除前后画面 SSIM=${seam} · 分块 vs 单文件 SSIM=${tileVsSingle}`);

// ── 判据 ────────────────────────────────────────────────────────────────
need(R.full.stream.loaded === R.full.stream.total, `全量应加载全部块：${R.full.stream.loaded}/${R.full.stream.total}`);
need(R.stream.readyMs < R.full.readyMs, `流式首屏(${R.stream.readyMs}) 未快于全量(${R.full.readyMs})`);
need(R.stream.stream.atReady < R.full.stream.total * 0.5, `流式首屏加载过多 ${R.stream.stream.atReady}/${R.full.stream.total}`);
need(seam != null && seam >= 0.99, `剔除前后画面不一致 SSIM=${seam}`);
need(keptRatio != null && keptRatio < 1, `剔除未生效 ${keptRatio}`);
need(narrowRatio != null && narrowRatio <= keptRatio + 1e-6, `窄视角剔除率(${narrowRatio}) 不应高于宽视角(${keptRatio})`);
need(R.quarter.summary.activeSplats.last < R.cull75.summary.activeSplats.last, '25% 档参与高斯应少于 100% 档');
need(
  R.full.transform?.source === R.single100.transform?.source,
  `分块朝向(${R.full.transform?.source}) 与单文件(${R.single100.transform?.source}) 不一致 ⇒ 会整体倒立`,
);
need(tileVsSingle != null && tileVsSingle >= 0.98, `分块 vs 单文件画面不一致 SSIM=${tileVsSingle}`);
for (const k of Object.keys(CASES)) need(R[k].content.std >= 6, `${R[k].label}：画面内容异常 std=${R[k].content.std}`);
const errCount = Object.values(R).reduce((n, r) => n + (r.errors?.length ?? 0), 0);
need(errCount === 0, `console/page 错误 ${errCount} 条`);

writeFileSync(
  resolve(OUT, `baoxiang-all-${Date.now()}.json`),
  JSON.stringify({ cases: R, keptRatio, narrowRatio, seam, tileVsSingle, fails }, null, 2),
);

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log('\n✓ 真实资产基线通过：流式首屏更快 + 剔除不误杀 + 分块与单文件同朝向同画面 + 各场景有内容');

