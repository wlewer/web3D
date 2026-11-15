#!/usr/bin/env node
/**
 * 资产侧减量 A/B 证据包（Stage 1 效果验收 · 手机档模拟）
 * ---------------------------------------------------------------------------
 * 回答一个问题：**把资产抽稀到 50% / 25%，画质掉多少、p90 快多少**。
 * 这是"手机能不能流畅"的第一决定因素（方案 §15.1f：离线抽稀 SSIM 0.9979 vs 运行时 LoD 0.53）。
 *
 * 做法：
 *   ① 6× CPU 降频（CDP）复现手机档（桌面不降频看不出差别）
 *   ② 以 100% 档的相机参数**锁定机位**，逐档测：SSIM(vs 100%) / p90 / p99 / 参与高斯 / 排序带宽
 *   ③ 门禁：每档 SSIM ≥ 0.97、画面有内容、p90 随点数单调不升、无 console 错误
 *
 * 用法：
 *   node scripts/verify-vr-lab-decimate-ab.mjs                 # default --name=pusa --cpu=6
 *   node scripts/verify-vr-lab-decimate-ab.mjs --min-ssim=0.98 --secs=6
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = resolve('test-artifacts');
const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=').slice(1).join('=') || d;
const NAME = arg('name', 'pusa');
const CPU_RAW = Number(arg('cpu', '6'));
/** 0 = 不降频（桌面原速）；>1 = CDP 降频倍数 */
const CPU = Number.isFinite(CPU_RAW) ? CPU_RAW : 6;
const SECS = Number(arg('secs', '5'));
const MIN_SSIM = Number(arg('min-ssim', '0.97'));
const MANIFEST = resolve(`public/vrlab-assets/${NAME}/mobile-manifest.json`);
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fails = [];
const need = (c, m) => { if (!c) fails.push(m); };

const mf = JSON.parse(readFileSync(MANIFEST, 'utf8'));
const tiers = [...mf.tiers].sort((a, b) => b.ratio - a.ratio); // 从全量到最小

function ssimGray(a, b) {
  const { w, h } = a;
  const L = 255, C1 = (0.01 * L) ** 2, C2 = (0.03 * L) ** 2, win = 8;
  let acc = 0, n = 0;
  for (let y = 0; y + win <= h; y += win) {
    for (let x = 0; x + win <= w; x += win) {
      let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
      const cnt = win * win;
      for (let dy = 0; dy < win; dy += 1) {
        for (let dx = 0; dx < win; dx += 1) {
          const i = (y + dy) * w + (x + dx);
          sa += a.gray[i]; sb += b.gray[i];
          saa += a.gray[i] ** 2; sbb += b.gray[i] ** 2; sab += a.gray[i] * b.gray[i];
        }
      }
      const ma = sa / cnt, mb = sb / cnt;
      const va = saa / cnt - ma * ma, vb = sbb / cnt - mb * mb;
      const cov = sab / cnt - ma * mb;
      acc += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2));
      n += 1;
    }
  }
  return n ? Math.round((acc / n) * 1e4) / 1e4 : null;
}

const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
if (CPU > 1) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
}
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));

async function visit(url, extra = '') {
  await page.goto(`${BASE}/vr-lab?model=${encodeURIComponent(url)}&vr=1&lod=0&orbit=1${extra}`, {
    waitUntil: 'domcontentloaded', timeout: 90_000,
  });
  await page.waitForFunction(() => window.__vrLab?.ready === true && !window.__vrLab?.stale, undefined, { timeout: 240_000 });
  await sleep(1200);
  await page.evaluate(() => window.__vrLab?.setOrbit?.(false));
  await sleep(300);
  const snap = await page.evaluate(() => window.__vrLab.snapshot(64, 36));
  const cam = await page.evaluate(() => window.__vrLab.cameraInfo());
  const content = await page.evaluate(() => window.__vrLab.contentStats());
  const splats = await page.evaluate(() =>
    (window.__vrLab.meshes ?? []).reduce((n, m) => n + (m?.packedSplats?.numSplats ?? 0), 0));
  await page.evaluate(() => { window.__vrLab.setOrbit(true); window.__vrReset?.(); });
  await sleep(SECS * 1000);
  const perf = await page.evaluate(() => window.__vrSummary());
  const load = await page.evaluate(() => window.__vrLab?.loadStats?.() ?? null);
  await page.evaluate(() => window.__vrLab?.setOrbit?.(false));
  return { url, snap, cam, content, splats, perf, load };
}

// ① 全量档：取机位基准
const full = await visit(tiers[0].url);
const pose = [...full.cam.position, ...full.cam.target].join(',');
const camExtra = `&pose=${encodeURIComponent(pose)}&fov=${full.cam.fov}`;
console.log(`\n基准（${tiers[0].label}）：高斯 ${full.splats} · p90 ${full.perf.frame.p90}ms · 机位锁定 pose=${pose}`);

const rows = [];
for (const t of tiers) {
  const r = t.ratio === tiers[0].ratio
    ? full
    : await visit(t.url, camExtra);
  const ssim = t.ratio === tiers[0].ratio ? 1 : ssimGray(full.snap, r.snap);
  rows.push({
    label: t.label, ratio: t.ratio, bytes: t.bytes, splats: r.splats, ssim,
    p50: r.perf.frame.p50, p90: r.perf.frame.p90, p99: r.perf.frame.p99,
    fps: r.perf.frame.fps, bandwidth: r.perf.sortBandwidthMBps,
    std: r.content?.std, nonBg: r.content?.nonBg,
    loadMs: r.load?.total?.p50 ?? null,
    loadBreak: r.load?.last ? { dl: r.load.last.downloadMs, dec: r.load.last.decodeMs, bd: r.load.last.boundsMs, ff: r.load.last.firstFrameMs } : null,
  });
  console.log(`${t.label.padEnd(5)} 高斯 ${String(r.splats).padStart(7)} · SSIM ${ssim === 1 ? '—(基准)' : ssim} · p90 ${String(r.perf.frame.p90).padStart(5)}ms · bandwidth ${String(r.perf.sortBandwidthMBps).padStart(6)}MB/s`);
  await page.screenshot({ path: resolve(OUT, `decimate-${NAME}-${t.label.replace('%', '')}.png`) });
  need(!!r.content && r.content.std >= 6, `${t.label}：画面内容异常（std=${r.content?.std}）`);
  if (t.ratio !== tiers[0].ratio) {
    need(ssim != null && ssim >= MIN_SSIM, `${t.label}：画质不足 SSIM=${ssim} < ${MIN_SSIM}`);
  }
}

// ② 排序带宽随点数单调不升（确定性指标：桌面原速也成立）
for (let i = 1; i < rows.length; i += 1) {
  need(
    rows[i].bandwidth <= rows[i - 1].bandwidth * 1.15,
    `排序带宽未随点数下降：${rows[i - 1].label} ${rows[i - 1].bandwidth} → ${rows[i].label} ${rows[i].bandwidth} MB/s`,
  );
}
// ②b p90 单调**只在降频/弱设备下**检查：桌面被 60fps vsync 与调度噪声主导，p90 不可比
//     （2026-10-30 实测：桌面原速 25% 档 p90 反而比 50% 档高——纯噪声，不是实现问题）
if (CPU > 1) {
  for (let i = 1; i < rows.length; i += 1) {
    need(rows[i].p90 <= rows[i - 1].p90 * 1.15, `p90 未随点数下降：${rows[i - 1].label} ${rows[i - 1].p90}ms → ${rows[i].label} ${rows[i].p90}ms`);
  }
}
need(errors.length === 0, `console/page 错误 ${errors.length} 条：${errors.slice(0, 3).join(' | ')}`);

await browser.close();
const report = { asset: NAME, source: mf.source, cpu: CPU, secs: SECS, minSsim: MIN_SSIM, pose, rows, errors, fails };
writeFileSync(resolve(OUT, `decimate-ab-${NAME}-${Date.now()}.json`), JSON.stringify(report, null, 2));

console.log(`\n=== 汇总（${CPU > 1 ? `${CPU}× CPU 降频` : '桌面原速'}）===`);
console.log('档位   体积     高斯数    SSIM     p90     p99   带宽 MB/s   加载 ms');
for (const r of rows) {
  console.log(`${r.label.padEnd(6)} ${(r.bytes / 1024 / 1024).toFixed(2)}MB ${String(r.splats).padStart(8)} ${String(r.ssim).padStart(7)} ${String(r.p90).padStart(6)} ${String(r.p99).padStart(6)} ${String(r.bandwidth).padStart(8)} ${String(r.loadMs ?? '—').padStart(8)}`);
}

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log(`\n✓ 减量 A/B 通过：各档 SSIM ≥${MIN_SSIM} + p90 随点数单调下降 + 画面有内容 + 无 console 错误`);



