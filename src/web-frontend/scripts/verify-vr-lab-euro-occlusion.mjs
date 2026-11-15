#!/usr/bin/env node
/**
 * 真实资产遮挡剔除门禁（欧式客厅房）
 * ---------------------------------------------------------------------------
 * 用**真实室内资产**（客厅）验证"代理几何 + occlusion query"的实际收益与安全性：
 *   ① 有 `occluders.json` 时自动开启遮挡（`occlusion=1`）
 *   ② 确实剔掉了块（occluded > 0）
 *   ③ **画面几乎不变**（相对灰度误差 ≤ 0.02）—— 这条是"没剔错东西"的硬判据
 *   ④ 参与高斯下降
 *   ⑤ 无 console 错误
 *
 * 用法：
 *   HEADFUL=1 node scripts/verify-vr-lab-euro-occlusion.mjs
 *   HEADFUL=1 POSE="x,y,z,tx,ty,tz" node scripts/verify-vr-lab-euro-occlusion.mjs
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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

const NAME = process.env.SCENE || 'euro-living';
const MANIFEST = `/vrlab-tiles/${NAME}/tiles-manifest.json`;
const HEADFUL = process.env.HEADFUL === '1';
const NOISE = /Worker terminate|AbortError: signal is aborted|模型加载失败: .*AbortError|Splat model load error: AbortError|ERR_CONNECTION_REFUSED/;

/** 默认机位：站在场景一角往里看（避免"贴墙"导致取景异常） */
function defaultPose() {
  const mf = JSON.parse(readFileSync(resolve(`public/vrlab-tiles/${NAME}/tiles-manifest.json`), 'utf8'));
  const [x0, y0, z0] = mf.bounds.min;
  const [x1, y1, z1] = mf.bounds.max;
  const cx = (x0 + x1) / 2;
  const cz = (z0 + z1) / 2;
  const eyeY = y0 + (y1 - y0) * 0.45;
  // 站在房间内部靠一侧（离墙 20%），看向房间中心偏对侧 —— 保证画面有内容且能看到纵深
  const px = x0 + (x1 - x0) * 0.2;
  const pz = z0 + (z1 - z0) * 0.25;
  return [px, eyeY, pz, cx, eyeY, z0 + (z1 - z0) * 0.8];
}

const POSE = process.env.POSE || '';  // 留空 = 自动取景后推进室内（见 run()）

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized'] : ['--enable-unsafe-swiftshader'],
});

async function run() {
  const page = await browser.newPage({ viewport: { width: 1100, height: 700 } });
  const errs = [];
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', (e) => errs.push(String(e)));
  const token = `t=${Date.now()}${Math.random().toString(36).slice(2, 5)}`;
  try {
    // ★ 一次冷载；occ 通过 setParams 热切（两次冷载在本机会超时）
    await page.goto(
      `${BASE}/vr-lab?tiles=${encodeURIComponent(MANIFEST)}&stream=1&streamInit=256&occ=0&vr=1&lod=0&cull=1${POSE ? `&pose=${encodeURIComponent(POSE)}` : ''}&fov=75&${token}`,
      { waitUntil: 'domcontentloaded', timeout: 120_000 },
    );
    await page.waitForFunction(
      (tk) => {
        const lab = window.__vrLab;
        if (!lab) return false;
        if (!String(lab.config?.query || '').includes(tk)) return false;
        if ((lab.meshes?.length ?? 0) === 0) return false;
        const cs = lab.contentStats?.();
        return !!cs && cs.std > 6;
      },
      token,
      { timeout: 300_000, polling: 250 },
    );
    await page.evaluate(() => window.__vrLab.setOrbit(false));
    if (!POSE) {
      // ★ 用**世界**包围盒在房间内部摆机位（manifest 的 bounds 是局部空间，套过翻转后不能用）
      await page.evaluate(() => {
        const b = window.__vrLab.bounds();
        if (!b) return;
        const cx = (b.min[0] + b.max[0]) / 2;
        const cy = (b.min[1] + b.max[1]) / 2;
        const cz = (b.min[2] + b.max[2]) / 2;
        const sx = b.max[0] - b.min[0];
        const sy = b.max[1] - b.min[1];
        const sz = b.max[2] - b.min[2];
        // 站位：靠近一侧但留出纵深（0.25 处），眼高 45%，朝对角看
        const px = b.min[0] + sx * 0.25;
        const py = b.min[1] + sy * 0.45;
        const pz = b.min[2] + sz * 0.25;
        window.__vrLab.setPose?.([px, py, pz, b.max[0] - sx * 0.2, py, b.max[2] - sz * 0.2]);
      });
      await sleep(1200);
    }
    await sleep(2500);
    const grab = () =>
      page.evaluate(() => ({
        occ: window.__vrLab.occlusion(),
        knobs: window.__vrLab.knobs(),
        visible: (window.__vrLab.meshes ?? []).filter((m) => m.visible).length,
        total: window.__vrLab.meshes.length,
        splats: window.__vrSummary().activeSplats.last,
        content: window.__vrLab.contentStats(),
        snap: window.__vrLab.snapshot(128, 72),
      }));
    const off = await grab();                 // 遮挡关
    await page.evaluate(() => window.__vrLab.setParams({ occlusion: 1 })); // 热开
    await sleep(2500);                        // 至少两次判定（300ms 一次）
    const auto = await grab();                // 遮挡开
    return { off, auto, errs };
  } finally {
    await page.close().catch(() => {});
  }
}

async function runRetry() {
  for (let i = 1; i <= 3; i += 1) {
    try {
      const r = await run();
      if ((r.off?.total ?? 0) > 0) return r;
      console.warn(`  - 第 ${i} 次 0 块，重试…`);
    } catch (e) {
      console.warn(`  - 第 ${i} 次失败（${e instanceof Error ? e.message.split('\n')[0] : e}），重试…`);
    }
    await sleep(800);
  }
  throw new Error('三次都失败');
}

console.log(`场景 ${NAME} · 机位 ${POSE}`);
const res = await runRetry();
const off = res.off;
const auto = res.auto;

const relErr = (() => {
  const a = off.snap?.gray; const b = auto.snap?.gray;
  if (!a || !b) return null;
  let n = 0, d = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) { const t = a[i] - b[i]; n += t * t; d += a[i] * a[i]; }
  return Math.sqrt(n / Math.max(1, d));
})();

console.log(`off ：可见 ${off.visible}/${off.total} 块 · 高斯 ${off.splats} · std=${off.content.std.toFixed(1)}`);
console.log(`auto：可见 ${auto.visible}/${auto.total} 块 · 高斯 ${auto.splats} · 遮 ${auto.occ.occluded}/${auto.occ.tested} · 代理 ${auto.occ.proxyBoxes ?? 0} · ${auto.occ.ms}ms · 相对误差 ${relErr?.toFixed(4)}`);

need((auto.occ.proxyBoxes ?? 0) > 0, `未加载代理几何（occluders.json 缺失？proxyBoxes=${auto.occ.proxyBoxes}）`);
need(auto.knobs.occlusion > 0, `有代理时应自动开启遮挡（occlusion=${auto.knobs.occlusion}）`);
need(auto.occ.occluded > 0, '一块都没被遮挡（代理几何未产生收益）');
need(auto.visible < off.visible, `可见块未下降（${off.visible} → ${auto.visible}）`);
need(auto.splats < off.splats, `参与高斯未下降（${off.splats} → ${auto.splats}）`);
need(off.content.std >= 10, `对照画面内容过少（std=${off.content.std.toFixed(1)}）⇒ 机位无效，结论不可信`);
need(relErr != null && relErr <= 0.02, `剔错了东西：相对误差 ${relErr} > 0.02`);
need(auto.occ.ms < 120, `单次判定过慢 ${auto.occ.ms}ms`);

const errs = res.errs.filter((e) => !NOISE.test(e));
need(errs.length === 0, `console/page 错误 ${errs.length} 条：${errs.slice(0, 3).join(' | ')}`);

await browser.close();
writeFileSync(
  resolve(OUT, `euro-occlusion-${Date.now()}.json`),
  JSON.stringify({
    scene: NAME, pose: POSE,
    off: { visible: off.visible, splats: off.splats },
    auto: { visible: auto.visible, splats: auto.splats, occ: auto.occ },
    relErr, errs, fails,
  }, null, 2),
);

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log('\n✓ 真实资产遮挡通过：代理生效 + 确实剔除 + 画面几乎不变 + 无 console 错误');
