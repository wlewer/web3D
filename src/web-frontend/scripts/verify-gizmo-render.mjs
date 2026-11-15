/**
 * 「保存的旋转是否真的影响前端渲染」验收（提交模型最重要的一环）
 *
 * 做法：直接用引擎（viewer26，与官网/画廊同一条渲染通道）加载同一模型两次：
 *   A) modelTransform.rotation = [0, 0, π]     —— 基线（Z180°）
 *   B) modelTransform.rotation = [0.3, 0, π]   —— gizmo 保存出来的姿态（X≈17°）
 * 用引擎自带 captureFrame 取像素，比较两张图的差异。
 *   - 对照组：A vs A（重复加载）差异应≈0，证明比较方法本身不是噪声；
 *   - 实验组：A vs B 差异必须显著（>2 灰度），证明落库角度确实驱动渲染。
 */
import pw from 'playwright-core';

const BASE = 'http://localhost:8000/app/supersplat-viewer26/index.html';
const CONTENT = '/static-models/robot-head.spz';
const check = [];

const launch = async () => {
  const b = await pw.chromium.launch({
    channel: 'chrome', headless: true,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
  });
  const ctx = await b.newContext({ viewport: { width: 720, height: 720 } });
  return { b, ctx };
};

const capture = async (ctx, rot) => {
  const p = await ctx.newPage();
  const url = `${BASE}?content=${encodeURIComponent(CONTENT)}&noui=1&noanim=1&modelTransform=${encodeURIComponent(JSON.stringify({ rotation: rot, position: [0, 0, 0], scale: 1 }))}`;
  await p.goto(url, { waitUntil: 'domcontentloaded' });
  // 等模型首帧 + 相机动画稳定
  await p.waitForTimeout(8000);
  const data = await p.evaluate(async () => {
    const cap = await window.captureFrame({ width: 256, height: 256 });
    return cap && cap.data ? cap.data : null;
  });
  await p.close();
  if (!data) throw new Error('captureFrame 未返回数据');
  const bin = Buffer.from(data, 'base64');
  const arr = new Uint8ClampedArray(bin.buffer, bin.byteOffset, bin.length);
  return arr;
};

const diff = (a, b) => {
  let sum = 0;
  let n = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 4) {
    sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
    n += 3;
  }
  return sum / n;
};

const { b, ctx } = await launch();
try {
  const a1 = await capture(ctx, [0, 0, Math.PI]);
  const a2 = await capture(ctx, [0, 0, Math.PI]);
  const rotated = await capture(ctx, [0.3, 0, Math.PI]);
  const dControl = diff(a1, a2);
  const dChange = diff(a1, rotated);
  check.push(['对照：同姿态重复加载差异≈0（比较方法有效）', dControl < 1.0]);
  check.push(['实验：保存角度改变 ⇒ 渲染确实变化（>2 灰度）', dChange > 2.0]);
  console.log('\n===== RENDER CHECKLIST =====');
  for (const [k, v] of check) console.log(v ? 'PASS' : 'FAIL', '-', k);
  console.log(JSON.stringify({ dControl: +dControl.toFixed(3), dChange: +dChange.toFixed(3) }));
} finally {
  await b.close();
}
