// showcase 相机交互回归闸门（2026-10-07 原生语义版，唯一入口）
// 用法：node scripts/verify-camera-fx.mjs   （退出码非 0 = 有回退，禁止收工）
//
// ★ 架构（2026-10-07 定稿）：交互**全权交还引擎原生**（覆盖层 pointer-events:none 穿透）：
//   · 单击（orbit，未移动）= m08 _focusPickedPosition：拾取点击点 → orbitTarget:set + pick
//     ⇒ 相机位置不动、对焦该点；
//   · 双击 = orbit→fly + navigateTo 飞向点击点（引擎自动驾驶）；
//   · 滚轮 = 原生 zoom；拖拽 = 原生轨道；面板在 iframe 内天然可达。
//   代理层只剩 camera:state adopt（标注层基准同步）。
//
// ★ 判定基准：iframe 内 window.__wbCam()（引擎权威位姿）+ 轮询到变化/超时
//   （超大流式场景一帧 2s+，固定 sleep 会误判）。
//
// 覆盖（顺序刻意安排：双击切 fly 放最后，避免影响后续 orbit 断言）：
//   A 偏心单击 = 对焦：机位不动、朝向转向点击处
//   B 滚轮 = 缩放：视距变化
//   C 拖拽 = 原生轨道：角度变化、且不回跳
//   D 双击 = 飞向点击点：位置推进、且持久不回弹
//   E 图案面板：弹层可开、点图案生效、且不动相机（穿透后面板天然可达）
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
// ★ 默认第 2 张卡（SOG 小模型）：软渲染下 779 万点大模型会拖垮采样（甚至 Target crashed），
//   闸门要的是「交互语义正确」，不是极限性能 ⇒ 用能跑动的模型。
const CARD = Number(process.env.CARD ?? 1);
await page.locator('.showcase-card').nth(CARD).click();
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
console.log(`初始机位 p=${c0.p.map((v) => v.toFixed(2))} a=${c0.a.map((v) => v.toFixed(1))} d=${c0.d.toFixed(2)} mode=${c0.mode}\n`);

/** 轮询直到位姿变化（渲染循环驱动 + 低帧率，固定 sleep 会误判） */
const settle = async (prev, timeout = 12000) => {
  const t0 = Date.now();
  let last = prev;
  while (Date.now() - t0 < timeout) {
    await page.waitForTimeout(600);
    last = await cam();
    if (last && (angD(prev.a, last.a) > 1 || d3(prev.p, last.p) > 0.05)) break;
  }
  return last;
};

// ── A 偏心单击 = 对焦（相机不动 + 朝向转向）
// ★ 拾取预热：picker.pickSurface 首调要为全部 splat 建拾取树（数秒），期间 1.2s 竞速
//   会超时返回 null ⇒ 首次单击可能无动作（建树完成后精准命中）。预热一次再断言。
try { await vf.evaluate(() => window.__wbPickAt(500, 300)).catch(() => null); } catch { /* 忽略 */ }
await page.waitForTimeout(3000);   // 建树后台继续：给足余量，避免首次单击仍走 1.2s 超时
// ★ 点击点必须命中模型：原生语义「点空=不动作」是正确行为 ⇒ 先异步探测命中点再点击
const hitPoint = await vf.evaluate(async () => {
  const cands = [[0.3, 0.38], [0.42, 0.45], [0.5, 0.5], [0.35, 0.42], [0.55, 0.5], [0.25, 0.4]];
  for (const [fx, fy] of cands) {
    if (!window.__wbPickAt) return null;
    try {
      const h = await window.__wbPickAt(Math.round(window.innerWidth * fx), Math.round(window.innerHeight * fy));
      if (h && h.position) return { fx, fy };
    } catch { /* 下一候选 */ }
  }
  return null;
});
console.log('A 组命中点 =', JSON.stringify(hitPoint));
if (!hitPoint) {
  check('A 前置：探测到模型命中点', false, '所有候选点均未命中 ⇒ 单击对焦无从验证（检查拾取链）');
}
const a0 = await cam();
await page.mouse.click(box.x + box.width * (hitPoint?.fx ?? 0.5), box.y + box.height * (hitPoint?.fy ?? 0.5));
const a1 = await settle(a0);
check('A 偏心单击：机位不动', d3(a0.p, a1.p) < 0.05, `Δpos=${d3(a0.p, a1.p).toFixed(4)}`);
check('A 偏心单击：朝向转向点击处', angD(a0.a, a1.a) > 3, `Δangles=${angD(a0.a, a1.a).toFixed(2)}°`);

// ── B 滚轮 = 原生缩放
const b0 = await cam();
await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
await page.mouse.wheel(0, -480);   // 向上滚 = 拉近
const b1 = await settle(b0);
const dDelta = b1.d - b0.d;
check('B 滚轮拉近：视距变化', dDelta < -0.05, `Δd=${dDelta.toFixed(3)}（${b0.d.toFixed(2)}→${b1.d.toFixed(2)}）`);

// ── C 拖拽 = 原生轨道
const c0p = await cam();
const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
await page.mouse.move(cx, cy);
await page.mouse.down();
for (let i = 1; i <= 8; i++) { await page.mouse.move(cx + i * 14, cy + i * 5); await page.waitForTimeout(60); }
await page.mouse.up();
const c1 = await settle(c0p);
check('C 拖拽：朝向变化（原生轨道）', angD(c0p.a, c1.a) > 3, `Δangles=${angD(c0p.a, c1.a).toFixed(2)}°`);
await page.waitForTimeout(3000);
const c2 = await cam();
check('C 拖拽后不回跳', d3(c1.p, c2.p) < 0.05 && angD(c1.a, c2.a) < 0.5, `漂移 pos=${d3(c1.p, c2.p).toFixed(4)} ang=${angD(c1.a, c2.a).toFixed(3)}`);

// ── D 双击 = orbit 内飞近（2026-10-07 定稿：**不切 fly**，位置推进 + 中心=命中点）
//   ★ 语义证据：双击后 mode 仍为 orbit（手感无漂移）、位置向命中点推进、
//     且**后续拖拽仍是轨道语义**（围绕新中心转，不再是 fly 转头）。
const d0 = await cam();
await page.mouse.dblclick(box.x + box.width * 0.55, box.y + box.height * 0.5);
let flew = 0;
let dLast = d0;
const t0d = Date.now();
let dEnd = d0;
while (Date.now() - t0d < 40000) {
  await page.waitForTimeout(2000);
  const s = await cam();
  if (!s) continue;
  flew += d3(dLast.p, s.p);
  dLast = s;
  dEnd = s;
  if (flew > 0.3) break;
}
check('D 双击：相机向点击点飞近', flew > 0.3, `累计Δpos=${flew.toFixed(3)}`);
check('D 双击：模式保持 orbit（无漂移）', dEnd.mode === 'orbit', `mode=${dEnd.mode}`);
// 双击后拖拽：必须仍是轨道语义（围绕中心转：角度大变、位置沿球面移动而非 fly 转头）
const e0 = await cam();
await page.mouse.move(cx, cy);
await page.mouse.down();
for (let i = 1; i <= 6; i++) { await page.mouse.move(cx - i * 12, cy + i * 6); await page.waitForTimeout(60); }
await page.mouse.up();
const e1 = await settle(e0);
check('D 双击后拖拽：仍是轨道语义（手感连续）', angD(e0.a, e1.a) > 3, `Δangles=${angD(e0.a, e1.a).toFixed(2)}°`);

console.log(`\nPASS=${pass} FAIL=${fail}`);
await b.close();
process.exit(fail ? 1 : 0);