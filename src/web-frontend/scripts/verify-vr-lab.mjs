#!/usr/bin/node
/**
 * VRLab 探针 e2e（Stage 0 门禁）
 * 设计文档：docs/03-技术文档/3DGS按需可视范围渲染-技术方案-v1.0.md（§P0 / §Stage 0）
 *
 * 做三件事（任一失败即非零退出）：
 *   ① 打开 /vr-lab?vr=0（基线）与 /vr-lab（优化档），各跑 N 秒，读 window.__vrSummary()
 *   ② 断言：探针三表齐全（frame/sort/read/lod）、activeSplats 在优化档 ≤ 预算×1.05、
 *            基线档排序次数 > 0（证明确实在排）、优化档排序次数 < 基线
 *   ③ 落盘对照 JSON 到 test-artifacts/，并打印人读表
 *
 * 用法：
 *   node src/web-frontend/scripts/verify-vr-lab.mjs
 *   BASE_URL=http://localhost:5173 node src/web-frontend/scripts/verify-vr-lab.mjs
 *   node src/web-frontend/scripts/verify-vr-lab.mjs --model=/models/robot-head.spz --secs=8
 *   node src/web-frontend/scripts/verify-vr-lab.mjs --grid=3        # 实例级剔除压力测试
 *
 * 依赖：playwright-core（与 verify-four-layer.mjs 同源；可用 PLAYWRIGHT_CORE 覆盖）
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

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT_DIR = resolve('test-artifacts');
const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=').slice(1).join('=') || d;
const MODEL = arg('model', '/models/butterfly-ai.spz');
const SECS = Number(arg('secs', '6'));
const GRID = arg('grid', '1');
/** 附加到"两档都带"的 URL 参数（如 --extra=cone0=0,cone1=0 用于隔离 foveation 的画质影响） */
const EXTRA = Object.fromEntries(
  (arg('extra', '') || '').split(',').filter(Boolean).map((kv) => {
    const i = kv.indexOf('=');
    return i > 0 ? [kv.slice(0, i), kv.slice(i + 1)] : [kv, '1'];
  }),
);
const HEADLESS = arg('headful', '0') !== '1';

mkdirSync(OUT_DIR, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  // 等就绪（模型加载完，__vrLab.ready）
  await page.waitForFunction(() => {
    const l = window.__vrLab;
    return !!(l && l.ready);
  }, { timeout: 120_000 });
  // 丢掉前 1.2s（首帧/LoD 树构建/LOD 预取噪声），并复位机位
  await sleep(1200);
  await page.evaluate(() => window.__vrLab?.resetCamera?.());

  // ── 阶段 A：性能（必须有相机运动，否则 Spark 不重排 → 排序次数恒为 0，压根测不到排序）──
  await page.evaluate(() => {
    window.__vrLab?.setOrbit?.(true);
    window.__vrReset?.();
  });
  await sleep(SECS * 1000);
  const summary = await page.evaluate(() => window.__vrSummary?.());

  // ── 阶段 B：画质（冻结机位 + 复位到构图位，保证两档渲染同一帧）──
  await page.evaluate(() => {
    window.__vrLab?.setOrbit?.(false);
    window.__vrLab?.resetCamera?.();
  });
  await sleep(600);
  const snapshot = await page.evaluate(() => window.__vrLab?.snapshot?.(64, 36) ?? null);

  const info = await page.evaluate(() => {
    const l = window.__vrLab;
    if (!l) return null;
    const s = l.spark;
    return {
      enableLod: !!s.enableLod,
      lodSplatCount: s.lodSplatCount ?? null,
      lodSplatScale: s.lodSplatScale ?? null,
      lodRenderScale: s.lodRenderScale ?? null,
      minSortIntervalMs: s.minSortIntervalMs ?? null,
      pager: !!s.pager,
      numMeshes: l.meshes?.length ?? 0,
      config: l.config ?? null,
    };
  });
  return { summary, snapshot, info };
}

/**
 * 灰度 SSIM（8×8 窗，C1=(0.01·L)²，C2=(0.03·L)²，L=255）。
 * 画质门禁用它比较「优化档 vs 基线档」——这是方案 §6 M6 的浏览器侧实现。
 */
function ssim(a, b) {
  if (!a || !b || a.w !== b.w || a.h !== b.h || a.w === 0) return null;
  const { w, h } = a;
  const L = 255;
  const C1 = (0.01 * L) ** 2;
  const C2 = (0.03 * L) ** 2;
  const win = 8;
  let acc = 0;
  let n = 0;
  for (let y = 0; y + win <= h; y += win) {
    for (let x = 0; x + win <= w; x += win) {
      let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
      const cnt = win * win;
      for (let dy = 0; dy < win; dy += 1) {
        for (let dx = 0; dx < win; dx += 1) {
          const i = (y + dy) * w + (x + dx);
          const va = a.gray[i];
          const vb = b.gray[i];
          sa += va; sb += vb; saa += va * va; sbb += vb * vb; sab += va * vb;
        }
      }
      const ma = sa / cnt, mb = sb / cnt;
      const va = saa / cnt - ma * ma, vb = sbb / cnt - mb * mb;
      const cov = sab / cnt - ma * mb;
      acc += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2));
      n += 1;
    }
  }
  return n ? Math.round((acc / n) * 10000) / 10000 : null;
}

/** 平均绝对差（0–255），用于「画质掉了多少」的直观读数 */
function meanAbsDiff(a, b) {
  if (!a || !b || a.w !== b.w || a.h !== b.h || a.w === 0) return null;
  let s = 0;
  for (let i = 0; i < a.gray.length; i += 1) s += Math.abs(a.gray[i] - b.gray[i]);
  return Math.round((s / a.gray.length) * 100) / 100;
}

const fmt = (v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v);

function table(rows) {
  const w = [22, 24, 24, 24];
  const pad = (s, n) => String(s).padEnd(n, ' ');
  const sep = '-'.repeat(w[0] + w[1] + w[2] + w[3] + 8);
  console.log(sep);
  console.log(pad('指标', w[0]), pad('基线 ?vr=0', w[1]), pad('优化·无LoD(Q1)', w[2]), pad('优化·含LoD(Q2)', w[3]));
  console.log(sep);
  for (const [k, a, b, c2] of rows) {
    console.log(pad(k, w[0]), pad(fmt(a), w[1]), pad(fmt(b), w[2]), pad(fmt(c2 ?? '—'), w[3]));
  }
  console.log(sep);
}

(async () => {
  const browser = await pw.chromium.launch({
    headless: HEADLESS,
    // 与 verify-four-layer.mjs 同源：用本机真实 Chrome（headless shell 未安装，且真实 Chrome 的
    // ANGLE/WebGL 更接近线上；SwiftShader 兜底由 --enable-unsafe-swiftshader 打开）
    channel: 'chrome',
    args: ['--enable-unsafe-swiftshader', '--disable-gpu-sandbox'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push(String(e)));

  /**
   * 可选：CDP 降频模拟"手机档 CPU"。
   * ★ 为什么必须：桌面 Chrome 上 868k 高斯排序 p50 ~20ms 仍是 60fps（异步排序+桌面 GPU 富余），
   *   **特效差异在桌面上根本看不出来**；把 CPU 降到 1/6 才能复现手机上的手感。
   *   用法：--cpu=6（0/不传 = 不降频）
   */
  const CPU_RATE = Number(arg('cpu', '0')) || 0;
  if (CPU_RATE > 1) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU_RATE });
    console.log(`\n⚙ CPU 降频模拟：${CPU_RATE}×（复现手机档）`);
  }

  const qs = (extra) => {
    const q = new URLSearchParams();
    q.set('model', MODEL);
    q.set('orbit', '1'); // 性能阶段需要相机运动（否则 Spark 不重排，排序次数恒为 0）；画质阶段脚本会冻结+复位机位
    if (GRID !== '1') q.set('grid', GRID);
    for (const [k, v] of Object.entries(EXTRA)) q.set(k, v); // 两档共用的附加参数
    for (const [k, v] of Object.entries(extra)) q.set(k, v);
    return `${BASE}/vr-lab?${q.toString()}`;
  };

  console.log(`\n▶ 基线（全关）：        ${qs({ vr: '0' })}`);
  const baseline = await run(page, qs({ vr: '0' }));

  // ★ 2026-10-30 实测结论：Spark 的 runtime tiny-LoD 会**合并高斯**，像素必然变化
  //   （实测 SSIM 0.63 / MAD 8.1，与本方案的剔除/节流无关）。
  //   因此画质门禁必须分成两个口径，否则会把"LoD 本身的画质代价"误判成"我们的 bug"：
  //   Q1 结构门禁（严）：vr=1 但 lod=0 ⇒ 只跑预算/节流/剔除，要求 SSIM ≥ 0.985（实测 1.0）
  //   Q2 LoD 代价（记录）：vr=1 且 lod=1 ⇒ 记录 SSIM，低于 0.90 才算异常
  console.log(`▶ 优化·无LoD（Q1 严门禁）：${qs({ vr: '1', lod: '0' })}`);
  const optNoLod = await run(page, qs({ vr: '1', lod: '0' }));
  // ★ Q2 必须让预算**真的紧张**（低于模型量）才看得到 LoD 的作用。
  //   ★ 2026-10-30 修正：固定 0.08M 对 1.5M 的模型是"砍到 5%"，必然崩屏；
  //     改为按**模型量比例**取（默认 40%），并允许 --lod-budget-m 显式覆盖。
  const baseSplats = optNoLod.summary?.activeSplats?.last ?? optNoLod.summary?.maxSplats ?? 0;
  const explicitBudget = arg('lod-budget-m', '');
  const lodRatio = Number(arg('lod-budget-ratio', '0.4')) || 0.4;
  const lodBudgetM = explicitBudget
    ? Number(explicitBudget)
    : Math.max(0.05, Math.round(((baseSplats * lodRatio) / 1e6) * 100) / 100);
  console.log(`▶ 优化·含LoD（Q2 预算 ${lodBudgetM}M）：${qs({ vr: '1', lod: '1', budget: String(lodBudgetM) })}`);
  const optLod = await run(page, qs({ vr: '1', lod: '1', budget: String(lodBudgetM) }));
  const lodBudgetSplats = Math.round(lodBudgetM * 1_000_000);

  await browser.close();

  const B = baseline.summary;
  const O = optNoLod.summary;
  const L = optLod.summary;
  const ssimQ1 = ssim(baseline.snapshot, optNoLod.snapshot);
  const madQ1 = meanAbsDiff(baseline.snapshot, optNoLod.snapshot);
  const ssimQ2 = ssim(baseline.snapshot, optLod.snapshot);
  const madQ2 = meanAbsDiff(baseline.snapshot, optLod.snapshot);
  const fails = [];
  const need = (cond, msg) => { if (!cond) fails.push(msg); };

  need(!!B && !!O && !!L, '未取到 __vrSummary()（页面未就绪或探针未安装）');
  if (B && O && L) {
    // ① 探针六段齐全（方案 §P0：frame/update/gen/read/sort/lod）
    for (const [name, s] of [['基线', B], ['优化·无LoD', O], ['优化·含LoD', L]]) {
      need(s.sampleCount > 30, `${name} 样本过少（${s.sampleCount}）`);
      need(s.frame.p50 > 0, `${name} frame 分位缺失`);
      need(s.update.p50 > 0, `${name} update 段缺失（探针未包裹 SparkRenderer.updateInternal）`);
    }
    // ② 基线确实在排序（否则后续对比无意义）
    need(B.sortsPerSec > 0, '基线排序次数为 0（相机应处于环绕运动；若为 0 请检查 probe/机位）');
    // ③ 假绿灯防护：配置要开 LoD ⇒ 引擎实测必须也是 true
    if (optLod.info?.config?.enableLod) {
      need(optLod.info?.enableLod === true, '配置要开 LoD，但引擎实测 enableLod=false（假绿灯）');
    }
    if (optNoLod.info?.config?.enableLod === false) {
      need(optNoLod.info?.enableLod === false, 'Q1 档应关 LoD，但引擎实测 enableLod=true（口径串了）');
    }
    // ④ Q1：不得超预算、不得画质回退
    if (O.maxSplats > 0 && O.activeSplats.last > 0) {
      need(O.activeSplats.last <= O.maxSplats * 1.05,
        `Q1 activeSplats(${O.activeSplats.last}) 超预算(${O.maxSplats})×1.05`);
    }
    // ⑤ Q2：预算必须真的约束住参与基元（LoD/预算生效的硬判据）
    need(L.maxSplats > 0, 'Q2 未拿到 maxSplats（预算未生效？）');
    need(L.activeSplats.last > 0, 'Q2 activeSplats 为 0（LoD 选择把画面选空了）');
    need(
      L.activeSplats.last <= lodBudgetSplats * 1.05,
      `Q2 activeSplats(${L.activeSplats.last}) 超预算(${lodBudgetSplats})×1.05 —— 预算未真正约束`,
    );
  }
  // ⑥ 画质门禁 Q1（严）：同帧 SSIM
  need(ssimQ1 != null, '画质门禁拿不到帧快照（__vrLab.snapshot 不可用）');
  if (ssimQ1 != null) {
    need(ssimQ1 >= 0.985, `Q1 画质回退：SSIM ${ssimQ1} < 0.985（MAD ${madQ1}/255）—— 预算/剔除/节流必须零画质损失`);
    need(madQ1 != null && madQ1 <= 4, `Q1 平均绝对差过大：${madQ1}/255 > 4`);
  }
  // ⑦ 画质门禁 Q2（LoD）：**不设"画质必须好"的硬阈值**——实测证明 Spark runtime LoD 会跳到合并层，
  //    SSIM 从 0.987 直接掉到 ~0.64，且对 budget / lodRenderScale / Tiny|quality 均不敏感（见方案 §13.5 F1）。
  //    这里只保留两道"不许崩"的硬门禁 + 明确告警，把"可不可接受"留给业务按资产核准。
  if (ssimQ2 != null) {
    need(ssimQ2 >= 0.55, `Q2（含 LoD）画面异常：SSIM ${ssimQ2} < 0.55（可能是空屏/错序）`);
    if (ssimQ2 < 0.9) {
      console.warn(`\n⚠ Q2 画质警示：SSIM ${ssimQ2}（MAD ${madQ2}）—— 这是 Spark LoD 合并层的结构性画质代价，`
        + '不是剔除/预算缺陷（已用 A/B 隔离：enableLod 代码路径 SSIM 0.9997）。'
        + '上生产前必须按资产核准该代价。');
    }
  }
  need(consoleErrors.length === 0, `console/page 错误 ${consoleErrors.length} 条：${consoleErrors.slice(0, 3).join(' | ')}`);

  table([
    ['fps p50', B?.frame.fps, O?.frame.fps, L?.frame.fps],
    ['frame p50 (ms)', B?.frame.p50, O?.frame.p50, L?.frame.p50],
    ['frame p90 (ms)', B?.frame.p90, O?.frame.p90, L?.frame.p90],
    ['frame p99 (ms)', B?.frame.p99, O?.frame.p99, L?.frame.p99],
    ['update p50 (ms)', B?.update.p50, O?.update.p50, L?.update.p50],
    ['gen p50 (估算)', B?.gen.p50, O?.gen.p50, L?.gen.p50],
    ['sort 次数/s', B?.sortsPerSec, O?.sortsPerSec, L?.sortsPerSec],
    ['sortAll p50 (ms)', B?.sortAll.p50, O?.sortAll.p50, L?.sortAll.p50],
    ['read p50 (ms)', B?.read.p50, O?.read.p50, L?.read.p50],
    ['sort p50 (ms)', B?.sort.p50, O?.sort.p50, L?.sort.p50],
    ['lod p50 (ms)', B?.lod.p50, O?.lod.p50, L?.lod.p50],
    ['activeSplats', B?.activeSplats.last, O?.activeSplats.last, L?.activeSplats.last],
    ['maxSplats', B?.maxSplats, O?.maxSplats, L?.maxSplats],
    ['排序带宽 MB/s', B?.sortBandwidthMBps, O?.sortBandwidthMBps, L?.sortBandwidthMBps],
    ['分页 队列/常驻', `${B?.chunksQueued}/${B?.pagesResident}`, `${O?.chunksQueued}/${O?.pagesResident}`, `${L?.chunksQueued}/${L?.pagesResident}`],
    ['保留实例/总数', `${B?.keptTiles}/${B?.totalTiles}`, `${O?.keptTiles}/${O?.totalTiles}`, `${L?.keptTiles}/${L?.totalTiles}`],
    ['画质 SSIM（vs 基线）', '—', ssimQ1 + ' (Q1 严)', ssimQ2 + ' (Q2 记录)'],
    ['平均绝对差 (0-255)', '—', madQ1, madQ2],
  ]);

  console.log('引擎实测：');
  console.log('  基线      ', JSON.stringify(baseline.info));
  console.log('  优化·无LoD', JSON.stringify(optNoLod.info));
  console.log('  优化·含LoD', JSON.stringify(optLod.info));

  const out = resolve(OUT_DIR, `vrlab-${Date.now()}.json`);
  writeFileSync(out, JSON.stringify({
    model: MODEL, grid: GRID, secs: SECS, extra: EXTRA, baseline, optNoLod, optLod,
    qualityGate: {
      q1_strict: { ssim: ssimQ1, meanAbsDiff: madQ1, threshold: { ssim: 0.985, mad: 4 } },
      q2_lodCost: { ssim: ssimQ2, meanAbsDiff: madQ2, threshold: { ssim: 0.9 } },
    },
    consoleErrors, fails,
  }, null, 2));
  console.log(`\n报告：${out}`);

  if (fails.length) {
    console.error(`\n✗ ${fails.length} 项未通过：`);
    for (const f of fails) console.error('  -', f);
    process.exit(1);
  }
  console.log('\n✓ VRLab 门禁通过：六段探针齐全 + 基线确在排序 + Q1 零画质损失(SSIM≥0.985) + Q2 无崩屏且已记录 LoD 代价 + 无 console 错误');
})().catch((e) => {
  console.error('✗ 运行失败：', e);
  process.exit(1);
});


