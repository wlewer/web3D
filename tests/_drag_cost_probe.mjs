/**
 * 拖拽每帧 60ms 花在哪（2026-10-29，通道：真实 Chrome）
 *
 * 前情（两份真机读数是因果的两半）：
 *   · tests/_gesture_sort_ab.mjs：手势期排序策略 A(240ms)/B(完全不排)/C(120ms) 三条臂
 *     的「有新像素帧率」全部塌在同一堵墙上 —— presentedHz 17.1 / 17.6 / 17.8。
 *     B 臂（一次排序都没有）over100=0 但中位帧距仍 60.6ms ⇒ **排序不是那堵墙**。
 *   · tests/_loop_chain_probe.mjs：拖拽段浏览器只交付 17.5 帧/秒（rAF 邀请本身掉到 57ms），
 *     渲染门每帧恰好进 1 次（gateHist 全 1 ⇒ 无双链），skip 只来自「相机没动」。
 *     ⇒ 墙是**每帧生产开销 ≈57ms**：GPU 来不及出画，主线程等的是合成器。
 *   LoAF 同时点名了排序自己的两笔主线程账（每 240ms 一次）：
 *     @sparkjsdev `Worker.onmessage` 34.5~131.2ms（32MB ordering 回主线程上传）
 *     three `TimerHandler:setTimeout#probe` 57.4~64.1ms（readRenderTargetPixelsAsync 的
 *     probeAsync 轮询 ⇒ 每轮都在等 GPU 同步）—— 这解释 A/C 的 >100ms 尖峰，B 没有。
 *
 * 本探针量的是那 57ms 的**构成**，用「关掉一档再量一次」的减法：
 *   post-unsharp / post-all / 半分辨率 / 三档组合。每档都在同一相机位姿、同一手势脚本下
 *   取 presentedHz（GL 有新像素的帧率，不是 rAF 邀请数），并对结果图做梯度清晰度，
 *   把「省下的毫秒」和「付出的画质」放在同一张表里。
 *   只有实测赢的档，才允许进代码。
 *
 * 用法：PROBE_HEADED=1 node tests/_drag_cost_probe.mjs
 */
import fs from 'node:fs';
import { openProbePage, gotoComposerAndAwaitSplat, installFidelityCollector, readFidelityCard } from './_browser_channel.mjs';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const OUT = 'D:/HBuilderProjects/web3D/tests/out/drag-cost';
fs.mkdirSync(OUT, { recursive: true });

const { kind, page, logs, close } = await openProbePage({});
console.log('CHANNEL =', kind);
await gotoComposerAndAwaitSplat({ page, logs, url: URL });
await page.waitForTimeout(6000);
await installFidelityCollector(page);

const card = await readFidelityCard(page);
console.log('CARD  ', JSON.stringify({ dpr: card.dpr, canvas: card.canvasCss, buf: card.drawingBuffer, gpu: card.gpu }));

const hook = await page.evaluate(() => {
  const d = window.__editorDbg?.();
  return d ? { passes: d.passes, pixelRatio: d.pixelRatio, buf: d.drawingBufferSize } : null;
});
if (!hook) { console.log('HOOK-FAIL __editorDbg 不存在（需 DEV 构建）⇒ 本轮无效'); await close(); process.exit(1); }
console.log('POST  ', JSON.stringify(hook));

// 静止期循环为什么不自停（needsNext 常驻条件）——直接读实态，不猜
const idleWhy = await page.evaluate(async () => {
  const samples = [];
  for (let i = 0; i < 6; i += 1) {
    const d = window.__editorDbg();
    samples.push({ cont: d.continuousKeys, tween: d.hasTween, lock: d.renderingLock, ptr: d.pointerDown, frozen: d.sortFrozen });
    await new Promise((r) => setTimeout(r, 200));
  }
  return samples;
});
console.log('IDLCK ', JSON.stringify(idleWhy));

const box = await page.locator('canvas').first().boundingBox();
const cx = box.x + box.width / 2;
const cy = box.y + box.height / 2;
const poseOf = () => page.evaluate(() => {
  const c = window.__editorCam; const o = window.__editorControls;
  return { pos: [c.position.x, c.position.y, c.position.z], target: [o.target.x, o.target.y, o.target.z] };
});
const setPose = (p) => page.evaluate(([pos, target]) => {
  const c = window.__editorCam; const o = window.__editorControls;
  c.position.set(pos[0], pos[1], pos[2]);
  o.target.set(target[0], target[1], target[2]);
  o.update();
  window.__editorSpark?.setDirty?.();
}, [p.pos, p.target]);
const home = await poseOf();

/** 逐 pass 开关与分辨率：全部走 DEV 句柄，探针自己负责在 finally 里还原 */
const applyCfg = (cfg) => page.evaluate((c) => {
  const d = window.__editorDbg();
  const el = d.renderer.domElement;
  const w = el.clientWidth; const h = el.clientHeight;
  for (const p of d.composer.passes) {
    const n = p.constructor?.name ?? '';
    p.enabled = !(c.offPasses?.includes(n));
  }
  const pr = c.pixelRatio ?? window.__basePixelRatio;
  d.renderer.setPixelRatio(pr);
  d.composer.setPixelRatio(pr);
  d.composer.setSize(w, h);
  d.renderer.setSize(w, h, false);
  return { pr, buf: [el.width, el.height], enabled: d.composer.passes.map((p) => `${p.constructor?.name}:${p.enabled}`) };
}, cfg);

await page.evaluate(() => { window.__basePixelRatio = window.__editorDbg().pixelRatio; });

async function arm(label, cfg, capture = false) {
  const applied = await applyCfg(cfg);
  await setPose(home);
  await page.waitForTimeout(1500);
  await page.evaluate(() => { window.__fid.loaf = []; window.__fidRafStart(); });
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'left' });
  for (let i = 1; i <= 20; i += 1) await page.mouse.move(cx + i * 8, cy, { steps: 1 });
  const raf = await page.evaluate(() => window.__fidRafStop());
  await page.mouse.up({ button: 'left' });
  await page.waitForTimeout(700);
  const loaf = await page.evaluate(() => window.__fid.loaf
    .map((l) => (l.scripts || []).filter((s) => s.dur > 30)
      .map((s) => `${s.fn || s.invoker}#${(s.src || '').slice(0, 22)}#${s.dur}`))
    .flat().slice(0, 8));
  const out = {
    label, pr: applied.pr, buf: applied.buf, passes: applied.enabled,
    frames: raf.n, deliveredHz: raf.hz, median: raf.median, p95: raf.p95, over100: raf.over100,
    presentedHz: raf.presentedHz, maxBlankMs: raf.maxBlankMs, zeroDraws: raf.zeroDrawFrames,
    spanMs: raf.spanMs, loaf,
  };
  console.log('ARM   ', JSON.stringify(out));
  if (capture) {
    await setPose(home);
    await page.waitForTimeout(1200);
    await page.locator('canvas').first().screenshot({ path: `${OUT}/${label}.png` });
    out.shot = `${OUT}/${label}.png`;
  }
  return out;
}

const results = [];
results.push(await arm('0-baseline', {}, true));
results.push(await arm('1-no-unsharp', { offPasses: ['ShaderPass'] }, true));
results.push(await arm('2-post-off', { offPasses: ['ShaderPass', 'OutputPass'] }, true));
results.push(await arm('3-pr0.75', { pixelRatio: hook.pixelRatio * 0.75 }, true));
results.push(await arm('4-pr0.5', { pixelRatio: hook.pixelRatio * 0.5 }, true));
results.push(await arm('5-pr0.5+post-off', { pixelRatio: hook.pixelRatio * 0.5, offPasses: ['ShaderPass', 'OutputPass'] }, true));

// 还原现场：post 全开 + 原像素比 + 原位姿
await applyCfg({ pixelRatio: await page.evaluate(() => window.__basePixelRatio) });
await setPose(home);
await page.waitForTimeout(900);
const restored = await page.evaluate(() => {
  const d = window.__editorDbg();
  return { pr: d.pixelRatio, enabled: d.composer.passes.map((p) => `${p.constructor?.name}:${p.enabled}`), buf: d.drawingBufferSize };
});
const cam = await poseOf();
console.log('RESTORE', JSON.stringify({ ...restored, camDrift: +Math.hypot(...cam.pos.map((v, i) => v - home.pos[i])).toFixed(5) }));

// 同位姿清晰度对照：以 baseline 为参照，量化每档「省毫秒换多少锐度」
const sharp = await page.evaluate(async (shots) => {
  const load = (src) => new Promise((res) => { const im = new Image(); im.onload = () => res(im); im.src = src; });
  const out = [];
  let base = null;
  for (const s of shots) {
    const im = await load(s.url);
    const c = document.createElement('canvas'); c.width = im.width; c.height = im.height;
    const g = c.getContext('2d'); g.drawImage(im, 0, 0);
    const d = g.getImageData(0, 0, im.width, im.height).data;
    let acc = 0; let sum = 0; let n = 0;
    for (let y = 1; y < im.height - 1; y += 1) {
      for (let x = 1; x < im.width - 1; x += 1) {
        const i = (y * im.width + x) * 4;
        const gx = Math.abs(d[i] - d[i + 4]); const gy = Math.abs(d[i] - d[i + im.width * 4]);
        acc += gx + gy; sum += d[i]; n += 1;
      }
    }
    const grad = +(acc / n / 2).toFixed(3);
    const lum = +(sum / n).toFixed(1);
    if (!base) base = { grad, lum };
    out.push({ name: s.name, grad, gradVsBase: +(grad / base.grad).toFixed(3), lum });
  }
  return out;
}, await Promise.all(results.filter((r) => r.shot).map(async (r) => ({ name: r.label, url: await fileToDataUrl(r.shot) }))));
console.log('SHARP ');
for (const s of sharp) console.log('  ', JSON.stringify(s));

fs.writeFileSync(`${OUT}/report.json`, JSON.stringify({ channel: kind, card, hook, idleWhy, results, sharp, restored }, null, 2));
fs.writeFileSync(`${OUT}/console.log`, logs.join('\n'));
await close();
console.log('WROTE', `${OUT}/report.json`);

/** 本地 PNG → data URL（像素只能在页面里解码） */
async function fileToDataUrl(path) {
  const buf = fs.readFileSync(path);
  return `data:image/png;base64,${buf.toString('base64')}`;
}
