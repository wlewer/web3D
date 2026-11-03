/**
 * LoD 可行性实测（2026-10-29，通道：真实 Chrome）
 *
 * 背景（docs/04-开发文档/场景编辑器真实浏览器操控审计报告-v1.0.md §4.1）：
 *   一次 Spark 排序的**单价** ∝ 参与排序的 splat 点数（readbackDepth 全量深度回读 +
 *   每次 new Uint32Array(maxSplats) + Worker 回传 + ordering 纹理上传），
 *   minSortIntervalMs 只改频次不改单价 ⇒ 本场景 7,995,728 点下三臂全都只有 17~19.6Hz。
 *   唯一能降单价的方向是降点数，而 Spark 的 LoD 只认 `packedSplats.lodSplats`。
 *
 * 本轮要回答三个问题（答案决定「转 LoD 资产」这条路线走不走）：
 *   Q1 运行时建树 `PackedSplats.createLodSplats({quality:true})` 在 8M 点上要多久？
 *      它跑在 Worker/WASM 里，但会不会把主线程/出画一起拖死（长任务计数一并量）？
 *   Q2 建完树后 Spark 是否真的把参与排序的点数压到预算档（`spark.activeSplats` 直接回读），
 *      以及手势期 presentedHz / p95 / >100ms 次数相对基线改善多少？
 *   Q3 降点数的观感代价：同位姿 LoD ON vs OFF 的中段像素差与梯度清晰度。
 *
 * 纪律（沿用 §6.2 的教训）：A/B 用**同一页、同一构建、交错重复**，只信相对差；
 * 探针只改运行时开关（mesh.enableLod）与相机位姿，结尾自证还原。
 *
 * 用法：PROBE_HEADED=1 node tests/_lod_feasibility.mjs
 *       LOD_BUDGET=2000000 PROBE_HEADED=1 node tests/_lod_feasibility.mjs
 */
import fs from 'node:fs';
import { openProbePage, gotoComposerAndAwaitSplat, installFidelityCollector, readFidelityCard } from './_browser_channel.mjs';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4f7c-83f1-a2e389175b47';
const BUDGET = Number(process.env.LOD_BUDGET || 2_000_000);
const OUT = 'D:/HBuilderProjects/web3D/tests/out/lod-feasibility';
fs.mkdirSync(OUT, { recursive: true });

const { kind, page, logs, close } = await openProbePage({});
console.log('CHANNEL =', kind, '| BUDGET =', BUDGET);
await gotoComposerAndAwaitSplat({ page, logs, url: URL });
await page.waitForTimeout(8000);          // 渐现收尾 + 排序落定，避免把加载尾巴算进基线
await installFidelityCollector(page);

const card = await readFidelityCard(page);
console.log('CARD  ', JSON.stringify({ dpr: card.dpr, buf: card.drawingBuffer, gpu: card.gpu, abs: card.allowAbsoluteTiming }));

// ── 找到场景里的 SplatMesh（Spark 自己挂在 scene 里，从 spark.parent 反查）──────────
const meshes = await page.evaluate((budget) => {
  const spark = window.__editorSpark;
  const scene = spark && spark.parent;
  const found = [];
  scene?.traverse((o) => {
    const p = o?.packedSplats;
    if (p && typeof p.numSplats === 'number') {
      found.push({ name: o.name || o.constructor?.name?.slice(0, 24) || '?', numSplats: p.numSplats, hasLod: !!p.lodSplats });
    }
  });
  // 只拿点数最大的那张（底模）做建树对象
  const main = (found.slice().sort((a, b) => b.numSplats - a.numSplats)[0] || null);
  if (main) {
    scene.traverse((o) => {
      const p = o?.packedSplats;
      if (p && typeof p.numSplats === 'number' && p.numSplats === main.numSplats && !o.packedSplats.lodSplats) {
        window.__lodMesh = o;
      }
    });
  }
  if (spark) {
    window.__lodSparkInfo = {
      enableLod: spark.enableLod, enableDriveLod: spark.enableDriveLod,
      lodSplatCount: spark.lodSplatCount ?? null, lodSplatScale: spark.lodSplatScale ?? null,
      defaultTargetGuess: budget,
    };
  }
  return { found, main, sparkInfo: window.__lodSparkInfo ?? null };
}, BUDGET);
console.log('MESHES', JSON.stringify(meshes.found));
console.log('SPARK ', JSON.stringify(meshes.sparkInfo), '| 建树对象 =', JSON.stringify(meshes.main));
if (!meshes.main) throw new Error('没在场景里找到带 packedSplats 的 SplatMesh ⇒ 无法建树，本轮作废');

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
console.log('HOME  ', JSON.stringify(home.pos.map((v) => +v.toFixed(3))));

/** LoD 开关：mesh.enableLod===false 时 driveLod 过滤掉该 mesh 且着色器停止索引重映射 */
const setLod = (on) => page.evaluate((v) => {
  const m = window.__lodMesh; const s = window.__editorSpark;
  if (m) m.enableLod = v ? undefined : false;
  if (s) { s.lodDirty = true; s.setDirty?.(); }
  return { meshEnableLod: m ? m.enableLod : 'NO-MESH', sparkActiveSplats: s?.activeSplats ?? null };
}, on);

/** 一次环绕拖拽：手势窗口读数 + 窗口内 spark.activeSplats 轨迹（LoD 是否真生效的铁证） */
async function stroke(label, lodOn) {
  const gate = await setLod(lodOn);
  await setPose(home);
  await page.waitForTimeout(2400);                    // 让上一轮在途排序/LoD 计算落地
  const pre = await page.evaluate(() => ({
    lodOn: window.__lodMesh?.enableLod !== false,
    activeSplats: window.__editorSpark?.activeSplats ?? null,
    lodCount: window.__editorSpark?.lodSplatCount ?? null,
    meshLodSplats: window.__lodMesh?.packedSplats?.lodSplats?.numSplats ?? null,
  }));
  await page.evaluate(() => {
    window.__fid.loaf = [];
    window.__scRenderStat = window.__scRenderStat || { reasons: {}, total: 0, skipped: 0, locked: 0 };
    const rs = window.__scRenderStat;
    rs.total = 0; rs.skipped = 0; rs.locked = 0; rs.reasons = {};
    window.__act = [];                                // 手势期 activeSplats 轨迹
    window.__fidRafStart();
  });
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'left' });
  for (let i = 1; i <= 24; i += 1) {
    await page.mouse.move(cx + i * 7, cy, { steps: 1 });
    if (i % 4 === 0) {
      await page.evaluate(() => window.__act.push(window.__editorSpark?.activeSplats ?? null));
    }
  }
  const gesture = await page.evaluate(() => {
    const g = window.__fidRafStop();
    return { g, act: window.__act };
  });
  await page.mouse.up({ button: 'left' });
  await page.waitForTimeout(900);
  const loaf = await page.evaluate(() => window.__fid.loaf.map((l) => ({
    dur: l.dur, blocking: l.blocking,
    hits: (l.scripts || []).filter((s) => s.dur > 30).map((s) => `${s.invoker}#${s.fn || ''}#${(s.src || '').slice(0, 28)}#${s.dur}`),
  })));
  await page.waitForTimeout(400);
  return {
    label, lodOn, gate, pre,
    gesture: {
      frames: gesture.g.n, hz: gesture.g.hz, median: gesture.g.median, p95: gesture.g.p95, max: gesture.g.max,
      presentedHz: gesture.g.presentedHz, maxBlankMs: gesture.g.maxBlankMs, over100: gesture.g.over100,
      zeroDraws: gesture.g.zeroDrawFrames,
    },
    activeSplatsTrace: gesture.act,
    loaf: loaf.slice(0, 5),
  };
}

// ── Q1：建树成本（先测一次基线，再建，再测）─────────────────────────────────────
const baseline = await stroke('基线（尚无 LoD 树）', false);
console.log('BASE  ', JSON.stringify(baseline.gesture), '| activeSplats', JSON.stringify(baseline.activeSplatsTrace));

const build = await page.evaluate(async () => {
  const m = window.__lodMesh;
  const p = m?.packedSplats;
  if (!p?.createLodSplats) return { error: 'packedSplats.createLodSplats 不可用（Spark 版本不符？）' };
  if (p.lodSplats) return { skipped: true, lodCount: p.lodSplats.numSplats };
  window.__lt = [];
  let obs = null;
  try {
    obs = new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__lt.push({ dur: Math.round(e.duration) }); });
    obs.observe({ entryTypes: ['longtask'] });
  } catch { /* 不支持就只报墙钟 */ }
  const t0 = performance.now();
  let error = null;
  try { await p.createLodSplats({ quality: true }); } catch (e) { error = String(e).slice(0, 160); }
  const ms = performance.now() - t0;
  obs?.disconnect();
  return {
    ms: Math.round(ms), error,
    lodSplats: p.lodSplats?.numSplats ?? null,
    baseNumSplats: p.numSplats,
    longTasks: window.__lt.slice(0, 40),
    longTaskSum: (window.__lt || []).reduce((a, x) => a + x.dur, 0),
  };
});
console.log('BUILD ', JSON.stringify({ ms: build.ms, error: build.error, lodSplats: build.lodSplats, longTaskSum: build.longTaskSum, nLong: (build.longTasks || []).length }));

// ── Q2：交错 A/B（同一页同一分钟，LoD OFF / ON 轮换 3 轮）──────────────────────────
const runs = [baseline];
for (let rep = 0; rep < 3; rep += 1) {
  for (const on of [false, true]) {
    const r = await stroke(`${on ? 'ON LoD' : 'OFF 全量'} #${rep + 1}`, on);
    runs.push(r);
    console.log('RUN   ', r.label, JSON.stringify({ active: r.pre.activeSplats, lod: r.pre.meshLodSplats, g: r.gesture }));
  }
}

const med = (xs) => { const s = xs.filter((v) => Number.isFinite(v)).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
const arm = (on) => runs.filter((r) => r.lodOn === on);
const summary = [false, true].map((on) => {
  const rs = arm(on);
  return {
    arm: on ? 'LoD ON' : 'LoD OFF',
    n: rs.length,
    activeSplats: med(rs.map((r) => r.pre.activeSplats)),
    presentedHz: med(rs.map((r) => r.gesture.presentedHz)),
    hz: med(rs.map((r) => r.gesture.hz)),
    p95Gap: med(rs.map((r) => r.gesture.p95)),
    maxBlankMs: med(rs.map((r) => r.gesture.maxBlankMs)),
    over100: med(rs.map((r) => r.gesture.over100)),
  };
});
console.log('SUMMARY');
for (const s of summary) console.log('  ', JSON.stringify(s));

// ── Q3：同位姿画质代价（LoD ON vs OFF 中段截图像素差）──────────────────────────────
async function midShot(name, on) {
  await setLod(on);
  await setPose(home);
  await page.waitForTimeout(2400);
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'left' });
  for (let i = 1; i <= 12; i += 1) await page.mouse.move(cx + i * 7, cy, { steps: 1 });
  await page.waitForTimeout(150);
  await page.locator('canvas').first().screenshot({ path: `${OUT}/${name}.png` });
  await page.mouse.up({ button: 'left' });
  await page.waitForTimeout(1600);
  return `${OUT}/${name}.png`;
}
const shotOff = await midShot('mid-LOD-off.png', false);
const shotOn = await midShot('mid-LOD-on.png', true);
const pair = await page.evaluate(async ([a, b]) => {
  const load = (src) => new Promise((res) => { const im = new Image(); im.onload = () => res(im); im.src = src; });
  const read = async (src) => {
    const im = await load(src);
    const c = document.createElement('canvas'); c.width = im.width; c.height = im.height;
    const g = c.getContext('2d'); g.drawImage(im, 0, 0);
    return { d: g.getImageData(0, 0, im.width, im.height).data, w: im.width, h: im.height };
  };
  const A = await read(a); const B = await read(b);
  if (A.w !== B.w || A.h !== B.h) return { invalid: `尺寸不一致 ${A.w}x${A.h} vs ${B.w}x${B.h}` };
  const gs = (X) => { let acc = 0; for (let y = 1; y < X.h - 1; y += 1) for (let x = 1; x < X.w - 1; x += 1) { const i = (y * X.w + x) * 4; acc += Math.abs(X.d[i] - X.d[i + 4]) + Math.abs(X.d[i] - X.d[i + X.w * 4]); } return acc / ((X.w - 2) * (X.h - 2)) / 2; };
  let sum = 0; let n = 0; let big = 0;
  for (let i = 0; i < A.d.length; i += 4) {
    const d = (Math.abs(A.d[i] - B.d[i]) + Math.abs(A.d[i + 1] - B.d[i + 1]) + Math.abs(A.d[i + 2] - B.d[i + 2])) / 3;
    sum += d; n += 1; if (d > 24) big += 1;
  }
  return { meanAbsDiff: +(sum / n).toFixed(2), ratioDiffOver24: +(big / n).toFixed(4), gradSharpOff: +gs(A).toFixed(3), gradSharpOn: +gs(B).toFixed(3), size: [A.w, A.h] };
}, [await toDataUrl(shotOff), await toDataUrl(shotOn)]);
console.log('PAIR  ', JSON.stringify(pair));

// ── 还原自证：LoD 关回应用默认语义（建树结果留在内存，如实报出），相机回起始位姿 ──
const restore = await page.evaluate(() => {
  const m = window.__lodMesh; const s = window.__editorSpark;
  if (m) m.enableLod = false;                        // 应用原本没有 lodSplats ⇒ 等价恢复全量语义
  if (s) { s.lodDirty = true; s.setDirty?.(); }
  return { meshEnableLod: m?.enableLod ?? null, lodSplatsKept: m?.packedSplats?.lodSplats?.numSplats ?? null };
});
await setPose(home);
await page.waitForTimeout(900);
const back = await poseOf();
const drift = Math.hypot(...back.pos.map((v, i) => v - home.pos[i]));
console.log('RESTORE', JSON.stringify({ ...restore, camHomeDrift: +drift.toFixed(5) }));

fs.writeFileSync(`${OUT}/report.json`, JSON.stringify({
  channel: kind, budget: BUDGET, card, home, meshes, build, runs, summary, pair,
  restore: { ...restore, camHomeDrift: +drift.toFixed(5) },
}, null, 2));
fs.writeFileSync(`${OUT}/console.log`, logs.join('\n'));
await close();
console.log('WROTE', `${OUT}/report.json`);

/** 本地 PNG → data URL（像素差只能在页面里解码，Node 侧没有解码器） */
async function toDataUrl(path) {
  const buf = fs.readFileSync(path);
  return `data:image/png;base64,${buf.toString('base64')}`;
}
