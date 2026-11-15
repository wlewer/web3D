/**
 * 内核性能验收档（2026-11-07，M1 硬指标）
 * ============================================================================
 * 计划门槛：**40 卡 + 12 overlay 面板，内核 tick p95 < 3.5ms**。
 * 之前只测到 6 卡档，本探针把规模补到验收档。
 *
 * 为什么用视觉台架（`/src/overlay/harness.html?n=40&panels=12&spin=1`）：
 *   · 没有点云解码、没有遮挡射线、锚点固定 ⇒ 测的是"内核自己的开销"这一个变量；
 *   · `spin=1` 让相机匀速自转，内核不会进空闲跳过，样本都是**全量投影帧**；
 *   · p95 由**内核自报**（`window.__overlayKernels` 的 p95TickMs），
 *     不是用 rAF 间隔冒充（那≈16.7ms，会把结论整体带偏）。
 */
import fs from 'node:fs';
import { chromium } from 'playwright';

const APP = process.env.PROBE_APP || 'http://localhost:5173';
const OUT = 'D:/HBuilderProjects/web3D/tests/data/overlay-perf';
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const check = (n, ok, d = '') => {
  results.push({ name: n, ok: !!ok, detail: d });
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${n}${ok ? '' : '  -> ' + d}`);
};

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1620, height: 940 } });
const logs = [];
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

try {
  await page.goto(`${APP}/src/overlay/harness.html?n=40&panels=12&spin=1`, {
    waitUntil: 'domcontentloaded',
    timeout: 90000,
  });
  await page.waitForSelector('.ov__node', { timeout: 30000 });
  // 让内核跑满 120 帧样本（30fps 上限 ⇒ 约 4s）
  await page.waitForTimeout(6000);

  const info = await page.evaluate(() => {
    const ns = document.querySelectorAll('.ov__node');
    const m = window.__overlayKernels;
    let k = null;
    if (m && typeof m.forEach === 'function') m.forEach((v, id) => { if (id === 'harness') k = v; });
    return {
      nodes: ns.length,
      ticks: k?.stats?.ticks ?? -1,
      projected: k?.stats?.projected ?? -1,
      culled: k?.stats?.culled ?? -1,
      idleSkips: k?.stats?.idleSkips ?? -1,
      p95: k ? k.p95TickMs() : -1,
    };
  });

  console.log('[perf]', JSON.stringify(info));
  check('① 元素就位（40 卡 + 12 面板 = 52 节点）', info.nodes >= 52, `nodes=${info.nodes}`);
  check('② 样本足够（相机自转下持续全量投影）', info.ticks >= 60 && info.idleSkips < info.ticks / 2,
    `ticks=${info.ticks} idle=${info.idleSkips}`);
  // ★ 不能要求 projected == 52：相机自转时**必然有元素出屏被剔除**，
  //   那是正确行为而不是缺陷。正确的不变量是"投影 + 剔除 = 总数"，且大部分在视口内。
  check('③ 元素全部被结算（投影+剔除=52）', info.projected + info.culled === 52,
    `projected=${info.projected} culled=${info.culled}`);
  check('③ 大部分元素参与投影（剔除属正常）', info.projected >= 44, `projected=${info.projected}`);
  check('★ ④ 内核 tick p95 < 3.5ms（验收档）', info.p95 >= 0 && info.p95 < 3.5, `p95=${info.p95}ms`);

  await page.screenshot({ path: `${OUT}/perf-40x12.png` }).catch(() => {});
  fs.writeFileSync(`${OUT}/report.json`, JSON.stringify({ info, results, logs: logs.slice(-10) }, null, 2));
} catch (e) {
  check('探针执行', false, String(e.message).split('\n')[0]);
} finally {
  await browser.close().catch(() => {});
}

const failed = results.filter((r) => !r.ok).length;
console.log('-'.repeat(74));
console.log(failed ? `RESULT: ${failed} FAIL（${OUT}/report.json）` : 'RESULT: ALL PASS');
process.exit(failed ? 1 : 0);
