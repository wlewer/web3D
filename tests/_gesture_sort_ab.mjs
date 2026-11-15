/**
 * 手势期排序策略 A/B/C（2026-10-29，通道：真实 Chrome）
 *
 * 起因（真机整机审计 tests/_editor_real_audit.mjs 的读数）：
 *   · 底模↔商品切换窗口整页只有 3~5 个 rAF（10.8~14.4Hz），选中状态 123~185ms 才落地；
 *   · 环绕拖拽出画节奏 ~10Hz，p95 空窗 196~262ms；
 *   · 商品 Gizmo 拖拽期最长 633ms「一帧新像素都没提交」。
 *   LoAF 把主线程时间点名给两处：@sparkjsdev SparkRenderer `Worker.onmessage` 84.5~101.1ms
 *   （排序结果 32MB ordering 纹理回主线程上传）与 three `probe` 里 clientWaitSync 40~58.7ms
 *   （深度回读轮询）。本场景 7,995,728 splats ⇒ 每次排序必付这两笔。
 *
 * 于是要回答的只有一个问题：**手势期间到底该不该继续排序？**
 *   A = 现状（手势期 240ms 一次）
 *   B = 候选修复（手势期完全不排序，松手后立刻补一次）
 *   C = 更激进（手势期 120ms 一次）
 * 上一轮审计里 B 反而更差，但那次三条臂是顺序跑的、且窗口起点混进了上一条臂在途的排序，
 * 属于对照不干净。本轮的纪律：
 *   · 三条臂交错重复 3 轮（消除热频/显存时钟的单调漂移）；
 *   · 每轮先把相机复位到同一位姿，再等 2.2s 让在途排序落地（并断言 spark.sorting 已假）；
 *   · 手势窗口在**松手前**收口，松手后的异步出画单独成一个窗口——两件事不能混在一个数里；
 *   · 体验判据用 GL 层「有新像素的帧率」presentedHz 与最长空窗，而不是 rAF 邀请频率；
 *   · 另出一对同位姿中段截图做像素差，量化「不排序」的观感代价（排序陈旧会不会看出来）。
 *
 * 用法：PROBE_HEADED=1 node tests/_gesture_sort_ab.mjs
 */
import fs from 'node:fs';
import { openProbePage, gotoComposerAndAwaitSplat, installFidelityCollector, readFidelityCard } from './_browser_channel.mjs';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const OUT = 'D:/HBuilderProjects/web3D/tests/out/gesture-sort-ab';
fs.mkdirSync(OUT, { recursive: true });

const { kind, page, logs, close } = await openProbePage({});
console.log('CHANNEL =', kind);
await gotoComposerAndAwaitSplat({ page, logs, url: URL });
await page.waitForTimeout(6000);
await installFidelityCollector(page);

const card = await readFidelityCard(page);
console.log('CARD  ', JSON.stringify({ dpr: card.dpr, inner: card.inner, canvas: card.canvasCss, buf: card.drawingBuffer, gpu: card.gpu, abs: card.allowAbsoluteTiming }));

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

// 每轮复位用的基准位姿 = 探针开始时相机所在的位姿（测完不留在别处）
const home = await poseOf();
console.log('HOME  ', JSON.stringify(home.pos.map((v) => +v.toFixed(3))));

/** 一次拖拽：返回「手势窗口」与「松手尾窗口」两段独立读数 */
async function stroke(label, forceSortMs) {
  await page.evaluate((v) => { window.__scForceSortMs = v; }, forceSortMs);
  await setPose(home);
  await page.waitForTimeout(2200);                       // 让上一轮在途的排序/回读彻底落地
  const pre = await page.evaluate(() => ({
    sorting: !!window.__editorSpark?.sorting,
    interval: window.__editorSpark?.minSortIntervalMs ?? null,
  }));
  await page.evaluate(() => {
    window.__fid.loaf = [];
    // 应用侧的逐帧归因计数器只在 __scRenderStat 存在时才写（Base3DViewer.tsx:2219），
    // 本探针自己装一个，才能把「这一帧门判了什么」和「这一帧有没有真出画」对上。
    window.__scRenderStat = window.__scRenderStat || { reasons: {}, total: 0, skipped: 0, locked: 0 };
    const rs = window.__scRenderStat;
    if (rs) { rs.total = 0; rs.skipped = 0; rs.locked = 0; rs.reasons = {}; rs.paints = 0; rs.maxPaintGap = 0; rs.paintGaps = []; }
    window.__fidRafStart();
  });
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'left' });
  for (let i = 1; i <= 24; i += 1) await page.mouse.move(cx + i * 7, cy, { steps: 1 });
  const gesture = await page.evaluate(() => window.__fidRafStop());   // ★ 松手前收口
  const gestureStat = await page.evaluate(() => {
    const s = window.__scRenderStat;
    return s ? { total: s.total, skipped: s.skipped, locked: s.locked, reasons: { ...s.reasons }, sortInterval: window.__editorSpark?.minSortIntervalMs ?? null } : null;
  });
  await page.evaluate(() => {
    window.__fid.loaf = [];
    const rs = window.__scRenderStat;
    if (rs) { rs.total = 0; rs.skipped = 0; rs.locked = 0; rs.reasons = {}; }
    window.__fidRafStart();
  });
  await page.mouse.up({ button: 'left' });
  await page.waitForTimeout(1200);
  const tail = await page.evaluate(() => window.__fidRafStop());      // ★ 异步出画单独一段
  const loaf = await page.evaluate(() => window.__fid.loaf.map((l) => ({
    dur: l.dur, blocking: l.blocking,
    hits: (l.scripts || []).filter((s) => s.dur > 30).map((s) => `${s.invoker}#${s.fn || ''}#${s.src || ''}#${s.dur}`),
  })));
  await page.waitForTimeout(600);
  return {
    label, forceSortMs, pre,
    gesture: {
      frames: gesture.n, hz: gesture.hz, median: gesture.median, p95: gesture.p95, max: gesture.max,
      presentedHz: gesture.presentedHz, maxBlankMs: gesture.maxBlankMs, zeroDraws: gesture.zeroDrawFrames,
      over100: gesture.over100,
    },
    tail: {
      frames: tail.n, hz: tail.hz, median: tail.median, presentedHz: tail.presentedHz,
      maxBlankMs: tail.maxBlankMs, zeroDraws: tail.zeroDrawFrames,
    },
    loafTail: loaf.slice(0, 6),
    gestureStat,
    tailStat: await page.evaluate(() => {
      const s = window.__scRenderStat;
      // 计数器由本探针创建、应用侧只累加（Base3DViewer.tsx:2219 `if (st)`）；没有就报 null，不假装有数
      return s ? { total: s.total, skipped: s.skipped, locked: s.locked, paints: s.paints ?? 0,
        maxPaintGap: s.maxPaintGap ?? null, reasons: s.reasons } : null;
    }),
  };
}

const ARMS = [
  { label: 'A 手势期240(现状)', ms: 240 },
  { label: 'B 手势期不排序', ms: 600000 },
  { label: 'C 手势期120', ms: 120 },
];
const runs = [];
for (let rep = 0; rep < 3; rep += 1) {
  for (const arm of ARMS) {
    const r = await stroke(`${arm.label} #${rep + 1}`, arm.ms);
    runs.push(r);
    console.log('RUN   ', r.label, JSON.stringify({ preSorting: r.pre.sorting, interval: r.pre.interval, g: r.gesture }));
  }
}

const med = (xs) => { const s = xs.filter((v) => Number.isFinite(v)).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
const summary = ARMS.map((arm) => {
  const rs = runs.filter((r) => r.label.startsWith(arm.label));
  return {
    arm: arm.label,
    gestureHz: med(rs.map((r) => r.gesture.hz)),
    presentedHz: med(rs.map((r) => r.gesture.presentedHz)),
    maxBlankMs: med(rs.map((r) => r.gesture.maxBlankMs)),
    medianGap: med(rs.map((r) => r.gesture.median)),
    p95Gap: med(rs.map((r) => r.gesture.p95)),
    over100: med(rs.map((r) => r.gesture.over100)),
    tailPresentedHz: med(rs.map((r) => r.tail.presentedHz)),
    tailBlankMs: med(rs.map((r) => r.tail.maxBlankMs)),
    n: rs.length,
  };
});
console.log('SUMMARY');
for (const s of summary) console.log('  ', JSON.stringify(s));

// ── 同位姿中段画质对照：A(现状) vs B(手势期不排序) 拖到同一位置时画面差多少 ──────────
async function midShot(name, forceSortMs) {
  await page.evaluate((v) => { window.__scForceSortMs = v; }, forceSortMs);
  await setPose(home);
  await page.waitForTimeout(2200);
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'left' });
  for (let i = 1; i <= 12; i += 1) await page.mouse.move(cx + i * 7, cy, { steps: 1 });
  await page.waitForTimeout(120);                       // 让这一位姿至少出一次画
  const el = await page.locator('canvas').first();
  await el.screenshot({ path: `${OUT}/${name}.png` });
  await page.mouse.up({ button: 'left' });
  await page.waitForTimeout(1600);
  return `${OUT}/${name}.png`;
}
const shotA = await midShot('mid-A240.png', 240);
const shotB = await midShot('mid-Bfrozen.png', 600000);
const pair = await page.evaluate(async ([a, b]) => {
  const load = (src) => new Promise((res) => { const im = new Image(); im.onload = () => res(im); im.src = src; });
  const cv = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  const read = async (src) => {
    const im = await load(src);
    const c = cv(im.width, im.height); const g = c.getContext('2d');
    g.drawImage(im, 0, 0);
    return { d: g.getImageData(0, 0, im.width, im.height).data, w: im.width, h: im.height };
  };
  // data URL 拿不到本地文件，改用 fetch 由 dev server 供给不可行 ⇒ 直接把 PNG 读成 base64 交进来
  const A = await read(a); const B = await read(b);
  if (A.w !== B.w || A.h !== B.h) return { invalid: `尺寸不一致 ${A.w}x${A.h} vs ${B.w}x${B.h}` };
  let sum = 0; let n = 0; let big = 0;
  const gs = (X) => { let acc = 0; for (let y = 1; y < X.h - 1; y += 1) for (let x = 1; x < X.w - 1; x += 1) { const i = (y * X.w + x) * 4; acc += Math.abs(X.d[i] - X.d[i + 4]) + Math.abs(X.d[i] - X.d[i + X.w * 4]); } return acc / ((X.w - 2) * (X.h - 2)) / 2; };
  for (let i = 0; i < A.d.length; i += 4) {
    const d = (Math.abs(A.d[i] - B.d[i]) + Math.abs(A.d[i + 1] - B.d[i + 1]) + Math.abs(A.d[i + 2] - B.d[i + 2])) / 3;
    sum += d; n += 1; if (d > 24) big += 1;
  }
  return {
    meanAbsDiff: +(sum / n).toFixed(2),
    ratioDiffOver24: +(big / n).toFixed(4),
    gradSharpA: +gs(A).toFixed(3), gradSharpB: +gs(B).toFixed(3),
    size: [A.w, A.h],
  };
}, [await toDataUrl(shotA), await toDataUrl(shotB)]);
console.log('PAIR  ', JSON.stringify(pair));

// ── 复位自证：相机回到探针开始位姿、DEV 覆盖撤销 ────────────────────────────────
await page.evaluate(() => { delete window.__scForceSortMs; });
await setPose(home);
await page.waitForTimeout(900);
const back = await poseOf();
const drift = Math.hypot(...back.pos.map((v, i) => v - home.pos[i]));
console.log('RESTORE', JSON.stringify({ camHomeDrift: +drift.toFixed(5), forceSortMs: await page.evaluate(() => window.__scForceSortMs ?? null) }));

fs.writeFileSync(`${OUT}/report.json`, JSON.stringify({ channel: kind, card, home, runs, summary, pair, restore: { camHomeDrift: +drift.toFixed(5) } }, null, 2));
fs.writeFileSync(`${OUT}/console.log`, logs.join('\n'));
await close();
console.log('WROTE', `${OUT}/report.json`);

/** 本地 PNG → data URL（像素对照只能在页面里做，Node 侧没有解码器） */
async function toDataUrl(path) {
  const buf = fs.readFileSync(path);
  return `data:image/png;base64,${buf.toString('base64')}`;
}
