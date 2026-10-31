/**
 * 通道可信度自检（2026-10-29）
 *
 * 目的不是测产品，是测**尺子**：同一套动作分别在 headless / headed 真窗口 / 接管真实 Chrome
 * 三条通道上做一遍，把「DPR、真实 GPU、vsync 节奏、LoAF 归因、GPU 队列积压、拖拽角度」
 * 并排打出来，直接看哪些结论在这条通道上根本不许下。
 *
 * 用法：
 *   node tests/_fidelity_channel_probe.mjs                          # headless 兜底
 *   PROBE_HEADED=1 node tests/_fidelity_channel_probe.mjs           # 真窗口 Chrome（会弹窗）
 *   PROBE_CDP=http://127.0.0.1:9222 node tests/_fidelity_channel_probe.mjs   # 接管你的 Chrome
 */
import fs from 'node:fs';
import { openProbePage, gotoComposerAndAwaitSplat, installFidelityCollector, readFidelityCard, channelKind } from './_browser_channel.mjs';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const OUT = 'D:/HBuilderProjects/web3D/tests/out/channel-fidelity';
fs.mkdirSync(OUT, { recursive: true });

const { kind, page, logs, close } = await openProbePage({ url: URL });
console.log('CHANNEL =', kind, kind === 'headless'
  ? '（兜底：只允许同机位/同缓冲相对 A/B）'
  : '（真浏览器：允许绝对像素/绝对帧时判据）');

await gotoComposerAndAwaitSplat({ page, logs, url: URL });
if (!(await page.evaluate(() => !!window.__editorSpark))) {
  await browser_close_safe();
  throw new Error('SparkRenderer 未就绪，本轮数据无效');
}
async function browser_close_safe() { await close(); }
await page.waitForTimeout(6000);
await installFidelityCollector(page);

const pose = () => page.evaluate(() => {
  const c = window.__editorCam; const o = window.__editorControls;
  return {
    pos: [c.position.x, c.position.y, c.position.z],
    quat: [c.quaternion.x, c.quaternion.y, c.quaternion.z, c.quaternion.w],
    target: o ? [o.target.x, o.target.y, o.target.z] : null,
    clientH: o?.domElement?.clientHeight ?? null,
    rotateSpeed: o?.rotateSpeed ?? null,
  };
});
const restore = (p) => page.evaluate((v) => {
  const c = window.__editorCam; const o = window.__editorControls;
  c.position.set(v.pos[0], v.pos[1], v.pos[2]);
  if (v.target) o.target.set(v.target[0], v.target[1], v.target[2]);
  o?.update();
}, p);
const azim = (p) => (180 / Math.PI) * Math.atan2(p.pos[0] - p.target[0], p.pos[2] - p.target[2]);
const signed = (d) => { const m = ((d % 360) + 360) % 360; return m > 180 ? m - 360 : m; };

const report = { channel: kind, card: null, idleRaf: null, drag: null, loafDuringDrag: null, glFinish: null, restore: null };

report.card = await readFidelityCard(page);
console.log('CARD  ', JSON.stringify(report.card));

const stat = (gaps) => {
  const s = gaps.slice().sort((a, b) => a - b);
  return {
    frames: gaps.length,
    hz: +(1000 / (gaps.reduce((a, b) => a + b, 0) / gaps.length)).toFixed(1),
    median: s[Math.floor(s.length / 2)], p95: s[Math.floor(s.length * 0.95)], max: s[s.length - 1],
  };
};
const idleGaps = await page.evaluate(() => window.__fidSampleRaf(1500));
report.idleRaf = stat(idleGaps);
report.idleGlFinishMs = await page.evaluate(() => window.__fidGlFinishMs());
console.log('IDLE  ', JSON.stringify(report.idleRaf), 'glFinishMs=', report.idleGlFinishMs);

// ── 真指针拖 100px：官方基准 0.3°/px ⇒ 期望 30°；同时收 LoAF 归因 ──────────────
const box = await page.locator('canvas').first().boundingBox();
const cx = box.x + box.width / 2;
const cy = box.y + box.height / 2;
const p0 = await pose();
await page.evaluate(() => { window.__fid.loaf = []; });
await page.mouse.move(cx, cy);
await page.mouse.down({ button: 'left' });
for (let i = 1; i <= 12; i += 1) {
  await page.mouse.move(cx + (100 * i) / 12, cy);
  await page.waitForTimeout(22);
}
const dragGaps = await page.evaluate(() => window.__fidSampleRaf(300));
await page.mouse.up({ button: 'left' });
await page.waitForTimeout(1200);
const p1 = await pose();
report.drag = {
  expectDeg: +(360 * 100 * p0.rotateSpeed / p0.clientH).toFixed(2),
  officialDeg: 30,
  actualDeg: +signed(azim(p1) - azim(p0)).toFixed(2),
  duringDrag: stat(dragGaps),
};
report.loafDuringDrag = await page.evaluate(() => window.__fid.loaf.slice(0, 12));
report.glFinishAfterDrag = await page.evaluate(() => window.__fidGlFinishMs());
console.log('DRAG  ', JSON.stringify(report.drag));
console.log('LOAF  ', JSON.stringify(report.loafDuringDrag));
console.log('GLFIN ', 'idle=', report.idleGlFinishMs, 'afterDrag=', report.glFinishAfterDrag);

await restore(p0);
await page.waitForTimeout(800);
const p2 = await pose();
report.restore = {
  poseDelta: +Math.hypot(...p2.pos.map((v, i) => v - p0.pos[i])).toFixed(4),
  targetDelta: p2.target ? +Math.hypot(...p2.target.map((v, i) => v - p0.target[i])).toFixed(4) : null,
  visibility: report.card.visibility,
};
console.log('RESTORE', JSON.stringify(report.restore));

report.verdict = {
  absolutePixelsAllowed: report.card.allowAbsolutePixels,
  absoluteTimingAllowed: report.card.allowAbsoluteTiming,
  gpuTimerQuery: report.card.timerQueryExt,
  notes: [
    report.card.allowAbsolutePixels ? 'DPR 真实 ⇒ 可下绝对清晰度/像素预算判据' : 'DPR 非真实 ⇒ 像素类只能同机位相对 A/B',
    report.card.allowAbsoluteTiming ? '前台可见 ⇒ 可下绝对帧时判据' : '后台/无头 ⇒ 帧时读数一律标 invalid',
    report.card.timerQueryExt?.webgl2 ? 'GPU 定时器查询可用 ⇒ 可测真 GPU 帧耗时' : 'GPU 定时器查询不可用 ⇒ 用 gl.finish() 等待时长作队列积压代理',
  ],
};
console.log('VERDICT', JSON.stringify(report.verdict, null, 1));

try { await page.screenshot({ path: `${OUT}/${kind}-final.png` }); } catch { /* 截图失败不影响判据 */ }
fs.writeFileSync(`${OUT}/${kind}.json`, JSON.stringify(report, null, 2));
fs.writeFileSync(`${OUT}/${kind}-console.log`, logs.join('\n'));
await close();
console.log('WROTE', `${OUT}/${kind}.json`);
