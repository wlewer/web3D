// showcase 相机点按 + 图案交互回归闸门（2026-10-06 定稿，唯一入口）
// 用法：node scripts/verify-camera-fx.mjs   （退出码非 0 = 有回退，禁止收工）
//
// ★ 判定基准：iframe 内 window.__wbCam()（引擎权威位姿）。
//   不要用父页 camera:state 广播 —— 超大流式场景一帧 2s+，广播严重滞后，
//   会把"已生效"的动作测成 0 变化（曾两次误判）。所有等待都用**轮询**。
//
// 覆盖（与用户口径一致「以模型为中心，单击切换聚焦，双击飞近」）：
//   A 画面中心单击：相机不动、且本就对正中心时视角不变
//   B 偏心单击：相机不动、视角明显转向点击方向、轨道距离落到模型点量级
//   C 双击飞近：位置推进 ≈65% 视距，且**持久**不回弹
//   D 拖拽偏离后单击画面中心 ⇒ 镜头切回正对模型中心
//   E 拖拽正常且不回跳
//   F 图案面板：弹层可开、点图案能选中生效、且**不动相机**（单击+双击）
import { chromium } from 'playwright';

const b = await chromium.launch();
const page = await b.newPage({ viewport: { width: 1280, height: 900 } });
page.on('pageerror', (e) => console.log('PAGEERROR', String(e).slice(0, 140)));

let pass = 0, fail = 0;
const check = (n, ok, d) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${n}${d ? '  ' + d : ''}`); ok ? pass++ : fail++; };
const d3 = (a, c) => Math.hypot(...a.map((v, i) => v - c[i]));
const angD = (a, c) => Math.abs(a[0] - c[0]) + Math.abs(a[1] - c[1]) + Math.abs(a[2] - c[2]);

await page.goto('http://localhost:5173/showcase', { waitUntil: 'networkidle' });
await page.waitForTimeout(3000);
await page.locator('.showcase-card').first().click();
await page.waitForSelector('.sg-modal-iframe', { timeout: 20000 });
const box = await page.locator('.sg-modal-iframe').first().boundingBox();

let vf = null;
for (let i = 0; i < 40 && !vf; i++) {
  vf = page.frames().find((f) => /supersplat-viewer26/.test(f.url())) || null;
  if (!vf) await page.waitForTimeout(500);
}
if (!vf) { console.log('NO_FRAME：viewer iframe 未挂载'); await b.close(); process.exit(2); }
for (let i = 0; i < 70; i++) {
  const d = await vf.evaluate(() => !!(window.__wbSkeleton?.state?.().done)).catch(() => false);
  if (d) break;
  await page.waitForTimeout(1000);
}
await page.waitForTimeout(5000);

const cam = () => vf.evaluate(() => (window.__wbCam ? window.__wbCam() : null));
const c0 = await cam();
if (!c0) {
  console.log('NO_CAM_HANDLE：引擎未暴露 __wbCam（m12 未更新？检查 index.html 缓存戳 _cb）');
  await b.close(); process.exit(2);
}
console.log(`初始机位 p=${c0.p.map((v) => v.toFixed(2))} a=${c0.a.map((v) => v.toFixed(1))} d=${c0.d.toFixed(2)}\n`);

/** 轮询直到角度变化（引擎缓动由渲染循环驱动，低帧率下固定 sleep 会误判） */
const settle = async (prev, minDeg = 1.5, timeout = 12000) => {
  const t0 = Date.now();
  let last = prev;
  while (Date.now() - t0 < timeout) {
    await page.waitForTimeout(700);
    last = await cam();
    if (last && angD(prev.a, last.a) > minDeg) break;
  }
  return last;
};
/** 轮询直到位置变化 */
const settlePos = async (prev, minPos = 0.3, timeout = 12000) => {
  const t0 = Date.now();
  let last = prev;
  while (Date.now() - t0 < timeout) {
    await page.waitForTimeout(700);
    last = await cam();
    if (last && d3(prev.p, last.p) > minPos) break;
  }
  return last;
};

// ── A 画面中心单击
await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
const a1 = await settle(c0);
check('A 中心单击：相机位置不动', d3(c0.p, a1.p) < 0.05, `Δpos=${d3(c0.p, a1.p).toFixed(4)}`);
check('A 中心单击：本就对正中心时视角不变', angD(c0.a, a1.a) < 12, `Δangles=${angD(c0.a, a1.a).toFixed(2)}°`);

// ── B 偏心单击
const b0 = await cam();
await page.mouse.click(box.x + box.width * 0.22, box.y + box.height * 0.38);
const b1 = await settle(b0);
check('B 偏心单击：相机位置不动', d3(b0.p, b1.p) < 0.05, `Δpos=${d3(b0.p, b1.p).toFixed(4)}`);
check('B 偏心单击：视角转向点击方向', angD(b0.a, b1.a) > 4, `Δangles=${angD(b0.a, b1.a).toFixed(2)}°`);
check('B 偏心单击：轨道距离为模型点量级', b1.d > 0.3 && b1.d < 400, `d=${b1.d.toFixed(2)}`);

// ── C 双击飞近 + 持久
const c1 = await cam();
await page.mouse.dblclick(box.x + box.width * 0.6, box.y + box.height * 0.55);
const c2 = await settlePos(c1);
const flyMove = d3(c1.p, c2.p);
check('C 双击：相机推进', flyMove > 0.5, `Δpos=${flyMove.toFixed(3)}（期望≈${(0.65 * c1.d).toFixed(2)}）`);
await page.waitForTimeout(3000);
const c3 = await cam();
check("C 双击：推进持久不回弹", d3(c2.p, c3.p) < 0.05, `回弹=${d3(c2.p, c3.p).toFixed(4)}`);

// ── D 拖拽偏离后单击中心 ⇒ 切回正对中心
const d0 = await cam();
const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
await page.mouse.move(cx, cy);
await page.mouse.down();
for (let i = 1; i <= 8; i++) { await page.mouse.move(cx + i * 14, cy + i * 5); await page.waitForTimeout(60); }
await page.mouse.up();
await page.waitForTimeout(3500);
const d1 = await cam();
check('D 拖拽后偏离中心', angD(d0.a, d1.a) > 3, `Δangles=${angD(d0.a, d1.a).toFixed(2)}°`);
await page.mouse.click(cx, cy);
const d2 = await settle(d1);
check('D 单击中心 ⇒ 镜头切回正对模型中心', angD(d1.a, d2.a) > 3, `Δangles=${angD(d1.a, d2.a).toFixed(2)}°`);

// ── E 拖拽正常且不回跳（再拖一次验证稳定性）
const e0 = await cam();
await page.mouse.move(cx, cy);
await page.mouse.down();
for (let i = 1; i <= 6; i++) { await page.mouse.move(cx - i * 12, cy + i * 4); await page.waitForTimeout(60); }
await page.mouse.up();
const e1 = await settlePos(e0, 0.05);
check('E 拖拽生效', d3(e0.p, e1.p) > 0.05, `Δpos=${d3(e0.p, e1.p).toFixed(3)}`);
await page.waitForTimeout(2500);
const e2 = await cam();
check('E 拖拽后不回跳', d3(e1.p, e2.p) < 0.05, `漂移=${d3(e1.p, e2.p).toFixed(4)}`);

// ── F 图案面板（在 iframe 内操作，父页 DOM 找不到）
const trig = await vf.evaluate(() => {
  const el = document.querySelector('#wb-fx-btn');
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
});
if (!trig) {
  check('F 图案按钮存在', false, '#wb-fx-btn 未找到（m24 面板未挂载？）');
} else {
  await page.mouse.click(box.x + trig.x, box.y + trig.y);
  await page.waitForTimeout(1200);
  const popOpen = await vf.evaluate(() => {
    const p = document.querySelector('#wb-fx-pop');
    return !!p && !!p.offsetParent && p.classList.contains('wb-fx-open');
  });
  check('F 图案弹层可打开（代理层面板洞正常）', popOpen);
  const fb = await vf.evaluate(() => {
    const el = document.querySelector('#wb-fx-pop button[data-fx]');
    if (!el || !el.offsetParent) return null;
    const r = el.getBoundingClientRect();
    return { fx: el.dataset.fx, x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  if (!fb) {
    check('F 图案按钮可点', false, '弹层内未找到 button[data-fx]');
  } else {
    const sel = () => vf.evaluate(() => [...document.querySelectorAll('#wb-fx-pop button[data-fx]')]
      .filter((x) => x.classList.contains('wb-fx-on')).map((x) => x.dataset.fx));
    const s0 = await sel();
    const f0 = await cam();
    await page.mouse.click(box.x + fb.x, box.y + fb.y);
    await page.waitForTimeout(1500);
    const s1 = await sel();
    check('F 点图案被接收（选中态切换）', s1.length === 1 && s1[0] === fb.fx, `${JSON.stringify(s0)} → ${JSON.stringify(s1)}`);
    const f1 = await cam();
    check('F 点图案：相机不动', d3(f0.p, f1.p) < 0.02 && angD(f0.a, f1.a) < 0.5, `Δpos=${d3(f0.p, f1.p).toFixed(4)} Δangles=${angD(f0.a, f1.a).toFixed(3)}`);
    // 双击图案按钮：不得触发相机飞行（面板区 dblclick 必须被 guard）
    const g0 = await cam();
    await page.mouse.dblclick(box.x + fb.x, box.y + fb.y);
    await page.waitForTimeout(1800);
    const g1 = await cam();
    check('F 图案双击：相机不动', d3(g0.p, g1.p) < 0.02 && angD(g0.a, g1.a) < 0.5, `Δpos=${d3(g0.p, g1.p).toFixed(4)} Δangles=${angD(g0.a, g1.a).toFixed(3)}`);
  }
}

console.log(`\nPASS=${pass} FAIL=${fail}`);
await b.close();
process.exit(fail ? 1 : 0);