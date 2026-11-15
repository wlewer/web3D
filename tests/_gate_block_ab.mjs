/**
 * 渲染门 A/B：排序在飞时「挡掉这一帧」还是「照画」（2026-10-29，通道：真实 Chrome）
 *
 * 为什么要这一支探针：前面两次对照（HEAD vs 改后、改前 vs 改后）都是**跨小时跨构建**跑的，
 *   而同一场景、同一探针、中间一行代码没动的 PAIR 像素差从 20.6 漂到 10.7 —— 说明这台机器
 *   上跨小时的绝对读数根本不可比（显存时钟/后台负载/相机基线都在漂）。按「改完必须对着
 *   基线量、量不到就标 invalid」的纪律，只有一种比法算数：**同一构建、同一分钟、交错重复**。
 *   现于 Base3DViewer 渲染门加 DEV-only 对照开关 __scGateBlockSort（true = 复现 HEAD 的
 *   「锁占用 ⇒ 这一帧作废(reason=locked)」；false/不设 = 现方案「锁在飞也走直接提交」），
 *   本探针把两臂交错各跑 3 轮，其余条件全等。
 *
 * 读哪几个数：
 *   · gesture / tail 两段各自的 presentedHz（有新像素的帧率）与最长空窗 —— 体验判据
 *   · locked 计数 —— 机制判据：挡的那一臂应当 >0，照画的一臂应当 =0
 *   · 静止 3s 的 rAF 次数 —— 循环自停是否还成立（改后若恒定 ~180，说明按需渲染被打穿，直接判负）
 *
 * 用法：PROBE_HEADED=1 node tests/_gate_block_ab.mjs
 */
import fs from 'node:fs';
import { openProbePage, gotoComposerAndAwaitSplat, installFidelityCollector, readFidelityCard } from './_browser_channel.mjs';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const OUT = 'D:/HBuilderProjects/web3D/tests/out/gate-block-ab';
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
const home = await poseOf();
console.log('HOME  ', JSON.stringify(home.pos.map((v) => +v.toFixed(3))));

const resetStat = () => page.evaluate(() => {
  window.__scRenderStat = window.__scRenderStat || {};
  const rs = window.__scRenderStat;
  rs.total = 0; rs.skipped = 0; rs.locked = 0; rs.reasons = {}; rs.paints = 0;
  rs.maxPaintGap = 0; rs.paintGaps = []; delete rs.lastPaint;
  window.__fid.loaf = [];
});
const readStat = () => page.evaluate(() => {
  const s = window.__scRenderStat || {};
  return { total: s.total ?? 0, skipped: s.skipped ?? 0, locked: s.locked ?? 0,
    paints: s.paints ?? 0, maxPaintGap: s.maxPaintGap ?? null, reasons: { ...(s.reasons || {}) } };
});

/** 一次拖拽：挡/照画两臂唯一差别是 blockSort 这个布尔 */
async function stroke(label, blockSort) {
  await page.evaluate((v) => {
    if (v) window.__scGateBlockSort = true; else delete window.__scGateBlockSort;
  }, blockSort);
  await setPose(home);
  await page.waitForTimeout(2200);                      // 让上一轮在途排序彻底落地
  await resetStat();
  await page.evaluate(() => window.__fidRafStart());
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'left' });
  for (let i = 1; i <= 24; i += 1) await page.mouse.move(cx + i * 7, cy, { steps: 1 });
  const gesture = await page.evaluate(() => window.__fidRafStop());   // 松手前收口
  const gestureStat = await readStat();
  await resetStat();
  await page.evaluate(() => window.__fidRafStart());
  await page.mouse.up({ button: 'left' });
  await page.waitForTimeout(1200);
  const tail = await page.evaluate(() => window.__fidRafStop());      // 松手尾单独一段
  const tailStat = await readStat();
  // 静止 3s：循环自停是否还成立（60Hz 恒转 = 按需渲染被打穿）
  await resetStat();
  await page.waitForTimeout(3000);
  const idle = await readStat();
  const blockNow = await page.evaluate(() => window.__scGateBlockSort === true);
  await page.waitForTimeout(400);
  const pick = (g) => ({ frames: g.n, hz: g.hz, median: g.median, p95: g.p95, max: g.max,
    presentedHz: g.presentedHz, maxBlankMs: g.maxBlankMs, zeroDraws: g.zeroDrawFrames, over100: g.over100 });
  return { label, blockSort, blockConfirmed: blockNow, gesture: pick(gesture), tail: pick(tail),
    gestureStat, tailStat, idleRaf: idle.total, idlePaints: idle.paints, idleReasons: idle.reasons,
    loafTail: (await page.evaluate(() => window.__fid.loaf.map((l) => ({
      dur: l.dur, blocking: l.blocking,
      hits: (l.scripts || []).filter((s) => s.dur > 30).map((s) => `${s.invoker}#${s.fn || ''}#${(s.src || '').slice(0, 28)}#${s.dur}`),
    })))).slice(0, 5) };
}

const ARMS = [
  { label: '挡（HEAD 语义 locked）', blockSort: true },
  { label: '照画（directSubmit）', blockSort: false },
];
const runs = [];
for (let rep = 0; rep < 3; rep += 1) {
  for (const arm of ARMS) {
    const r = await stroke(`${arm.label} #${rep + 1}`, arm.blockSort);
    runs.push(r);
    console.log('RUN   ', r.label, JSON.stringify({
      blockConfirmed: r.blockConfirmed,
      g: { pHz: r.gesture.presentedHz, blank: r.gesture.maxBlankMs, p95: r.gesture.p95, over100: r.gesture.over100, locked: r.gestureStat.locked },
      t: { pHz: r.tail.presentedHz, blank: r.tail.maxBlankMs, locked: r.tailStat.locked, paints: r.tailStat.paints },
      idleRaf: r.idleRaf, idlePaints: r.idlePaints,
    }));
  }
}

const med = (xs) => { const s = xs.filter((v) => Number.isFinite(v)).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
const summary = ARMS.map((arm) => {
  const rs = runs.filter((r) => r.label.startsWith(arm.label));
  return {
    arm: arm.label,
    gesturePresentedHz: med(rs.map((r) => r.gesture.presentedHz)),
    gestureMaxBlankMs: med(rs.map((r) => r.gesture.maxBlankMs)),
    gestureP95Ms: med(rs.map((r) => r.gesture.p95)),
    gestureOver100: med(rs.map((r) => r.gesture.over100)),
    tailPresentedHz: med(rs.map((r) => r.tail.presentedHz)),
    tailMaxBlankMs: med(rs.map((r) => r.tail.maxBlankMs)),
    lockedInGesture: med(rs.map((r) => r.gestureStat.locked)),
    lockedInTail: med(rs.map((r) => r.tailStat.locked)),
    idleRaf3s: med(rs.map((r) => r.idleRaf)),
    n: rs.length,
  };
});
console.log('SUMMARY');
for (const s of summary) console.log('  ', JSON.stringify(s));

await page.evaluate(() => { delete window.__scGateBlockSort; delete window.__scForceSortMs; });
await setPose(home);
await page.waitForTimeout(900);
const back = await poseOf();
const drift = Math.hypot(...back.pos.map((v, i) => v - home.pos[i]));
console.log('RESTORE', JSON.stringify({ camHomeDrift: +drift.toFixed(5), blockSort: await page.evaluate(() => window.__scGateBlockSort === true) }));

fs.writeFileSync(`${OUT}/report.json`, JSON.stringify({ channel: kind, card, home, runs, summary, restore: { camHomeDrift: +drift.toFixed(5) } }, null, 2));
fs.writeFileSync(`${OUT}/console.log`, logs.join('\n'));
await close();
console.log('WROTE', `${OUT}/report.json`);
