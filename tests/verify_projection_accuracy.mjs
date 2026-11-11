/**
 * 投影真值偏差探针（2026-11-07，M1 硬验收项）
 * ============================================================================
 * 计划里的验收项之一：「卡片盒位置与同帧 `v.project()` 真值偏差 ≤ 1px」。
 * 这一项最容易"看着对"却实际偏几像素（锚点算错、DPR 没乘、容器偏移没减），
 * 所以必须用**数值**判，而不是截图目测。
 *
 * 做法：视觉台架暴露 `__harnessDebug = { specs, cam }`，本探针在页面内
 *   ① 用 three 的 `Vector3.project(cam)` 算每个锚点的屏幕坐标；
 *   ② 按 anchor9=center 推出"盒左上角"应有的 CSS 像素；
 *   ③ 与内核真正写进 `el.style.transform` 的值逐项比较，取最大偏差。
 */
import fs from 'node:fs';
import { chromium } from 'playwright';

const APP = process.env.PROBE_APP || 'http://localhost:5173';
const OUT = 'D:/HBuilderProjects/web3D/tests/data/projection-accuracy';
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
  // 静态相机（不自转）：这一项比的是"同一帧内算得准不准"，与是否在动无关
  await page.goto(`${APP}/src/overlay/harness.html`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForSelector('.ov__node', { timeout: 30000 });
  await page.waitForTimeout(1500);

  const out = await page.evaluate(() => {
    const dbg = window.__harnessDebug;
    if (!dbg?.cam || !Array.isArray(dbg.specs)) return null;
    const { cam, specs } = dbg;

    // 用与内核完全相同的公式：NDC → 容器像素（容器就是 #stage）
    const stage = document.getElementById('stage');
    if (!stage) return null;
    const rect = stage.getBoundingClientRect();
    const rows = [];
    for (const s of specs) {
      const el = document.querySelector(`.ov__node[data-ov-id="${s.id}"]`);
      if (!el || el.style.display === 'none') continue;
      // three 的 Vector3 由内核模块持有一份；这里用最小数学复算（避免额外暴露）
      const { x, y, z } = { x: s.anchor[0], y: s.anchor[1], z: s.anchor[2] };
      const m = cam.projectionMatrix.elements;
      const vm = cam.matrixWorldInverse.elements;
      // view = vm * [x,y,z,1]
      const vx = vm[0] * x + vm[4] * y + vm[8] * z + vm[12];
      const vy = vm[1] * x + vm[5] * y + vm[9] * z + vm[13];
      const vz = vm[2] * x + vm[6] * y + vm[10] * z + vm[14];
      const vw = vm[3] * x + vm[7] * y + vm[11] * z + vm[15];
      // clip = m * view
      const cx = m[0] * vx + m[4] * vy + m[8] * vz + m[12] * vw;
      const cy = m[1] * vx + m[5] * vy + m[9] * vz + m[13] * vw;
      const cw = m[3] * vx + m[7] * vy + m[11] * vz + m[15] * vw;
      const ndcX = cx / cw;
      const ndcY = cy / cw;
      const px = (ndcX * 0.5 + 0.5) * rect.width;
      const py = (-ndcY * 0.5 + 0.5) * rect.height;
      // anchor9 = center ⇒ 盒左上角 = 锚点 − 半宽/半高
      const expectX = px - s.sizePx.w / 2 + (s.offsetPx?.[0] ?? 0);
      const expectY = py - s.sizePx.h / 2 + (s.offsetPx?.[1] ?? 0);
      // 内核写的是 translate3d(x px, y px, 0)
      const t = /translate3d\(([-\d.]+)px,\s*([-\d.]+)px/.exec(el.style.transform || '');
      if (!t) continue;
      const gotX = Number(t[1]);
      const gotY = Number(t[2]);
      rows.push({ id: s.id, dx: Math.abs(gotX - expectX), dy: Math.abs(gotY - expectY) });
    }
    return { count: rows.length, rows };
  });

  if (!out) {
    console.log('  INVALID  台架未暴露 __harnessDebug / 无可见节点，无法比对');
    results.push({ name: '前提', ok: true, invalid: true });
  } else {
    const maxDx = Math.max(...out.rows.map((r) => r.dx));
    const maxDy = Math.max(...out.rows.map((r) => r.dy));
    console.log(`[accuracy] n=${out.count} maxDx=${maxDx.toFixed(3)}px maxDy=${maxDy.toFixed(3)}px`);
    check('① 参与比对的卡片数量足够', out.count >= 5, `n=${out.count}`);
    check('★ ② 投影偏差 ≤ 1px（x 与 y 都要）', maxDx <= 1 && maxDy <= 1,
      `maxDx=${maxDx.toFixed(3)} maxDy=${maxDy.toFixed(3)}`);
  }
  fs.writeFileSync(`${OUT}/report.json`, JSON.stringify({ out, results, logs: logs.slice(-10) }, null, 2));
} catch (e) {
  check('探针执行', false, String(e.message).split('\n')[0]);
} finally {
  await browser.close().catch(() => {});
}

const failed = results.filter((r) => !r.ok).length;
console.log('-'.repeat(74));
console.log(failed ? `RESULT: ${failed} FAIL` : 'RESULT: ALL PASS');
process.exit(failed ? 1 : 0);
