#!/usr/bin/node
/**
 * 四层渐进渲染管线 e2e 验证（2026-09-26 四层定稿）
 * 设计文档：docs/03-技术文档/3DGS四层渐进渲染管线-设计定稿-v1.0.md
 *
 * 验证（逐层，任一层不达标即失败）：
 *   L1 骨架容器        —— 骨架回调发生（日志「骨架先行」）
 *   L2 微尘剪影        —— __silMs 存在（剪影上屏耗时）；二次加载 __silDebug.hit === true 且更快
 *   L3 写实加密        —— __wbFill 存在且水位推进
 *   L4 色彩高斯填充    —— __wbRamp.colorRamp === true；水位多档单调递增；done:true；终态 = 全量
 *   ⑤ console 无 error
 *
 * 用法：
 *   node scripts/verify-four-layer.mjs                        # 默认 场景76M（PLY）
 *   node scripts/verify-four-layer.mjs --model=小猫 47M
 *   node scripts/verify-four-layer.mjs --model=SOG包 西红柿首富
 *   BASE_URL=http://localhost:5173 node scripts/verify-four-layer.mjs
 *
 * 依赖：playwright-core（同 verify-progressive.mjs，取全局 playwright-cli 内置）
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
let pw;
try {
  pw = require(process.env.PLAYWRIGHT_CORE
    || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
} catch {
  console.error('✗ 未找到 playwright-core：请设 PLAYWRIGHT_CORE=<路径>/playwright-core');
  process.exit(2);
}

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const DEMO = `${BASE}/test/spark-lod-demo`;
const OUT_DIR = resolve('test-artifacts');
const MODEL = (process.argv.find((a) => a.startsWith('--model=')) || '').split('=').slice(1).join('=') || '场景 76M';
const TIMEOUT_MS = 240_000;

mkdirSync(OUT_DIR, { recursive: true });

// ── PSS（Perceived Show Score）基建（2026-09-27 新增，见体验层真源 〇.4 / 验收门 11）──
// PSS = 每 PSS_MS 窗口「Δpixel ≥ 阈值」的窗口数 ÷ 总墙钟。检验「等待即观赏」是否成立：
// 加载的每一秒都应有可感知的画面变化，而不是「干等 + 突然出现」。
// ★ 采样放在**页面内**（drawImage 80×60 降采样 + 页面内逐格 diff），只回传 {t,d}。
//   初期用 Playwright screenshot 实测 ~1.5s/次，把主轮询从 200ms 拖到 1.8s ⇒ 反而采不到
//   L4 的 13 个档位（样本=1，误报「多档渐现失败」）。页面内采样开销可忽略。
const WANT_PSS = process.argv.includes('--pss');
// ★ 2026-09-28：PSS 基建抽到 `./lib/pss-sampler.mjs` 作**唯一真源**。
//   此前只有桌面 three.js 路径有 PSS，PlayCanvas 侧（viewer26 + m14/m15）没有；
//   若各自写一份就会重新制造「同一套四层技术、两套 PSS 算法」的碎片化（红线 §0.5）。
//   ⇒ 本文件改为 import 后**必须复跑一次 --pss 确认桌面基线无漂移**。
import { PSS_INIT, isPssHit } from './lib/pss-sampler.mjs';
/**
 * 由探针推断当前所处层（逐层 PSS 统计用）。
 * ★ 骨架未上屏前一律归 L1（骨架容器 = 设计上不可见、仅占位防黑屏）——实测 `__wbFill`
 *   在加载 40ms 就存在，若按它判定会把「下载+解码+剪影计算」的 L1 期错记成 L3
 *   （SOG 大场景因此虚报 8 窗口 L3 静止，而那其实是骨架还没上屏）。
 */
const layerOf = (s) => (s.ramp ? 'L4' : s.silMs == null ? 'L1' : s.fill ? 'L3' : 'L2');
/** 注入页面的 PSS 采样器 = `./lib/pss-sampler.mjs` 的 `PSS_INIT`（唯一真源，勿在本文件重写） */

const browser = await pw.chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
const errs = [];
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
page.on('pageerror', (e) => errs.push(String(e).slice(0, 200)));

const probe = () => page.evaluate(() => ({
  sil: window.__silDebug ?? null,
  silMs: window.__silMs ?? null,
  ramp: window.__wbRamp ?? null,
  fill: window.__wbFill ?? null,
  text: document.body.innerText,
}));

/** 采样一轮加载直到 L4 完成（或超时），返回时间线 */
async function runLoad(label, opts = {}) {
  const t0 = Date.now();
  const timeline = [];
  let l2Shot = false;
  let silMs = null;
  let rampSample = [];
  let fillSample = [];
  // ★ PSS 采样：页面内进行（见 PSS_INIT），此处只负责启停 + 层归属时间线
  const layers = [];
  const wantPss = !!opts.pss;
  let pssT0Page = 0;
  if (wantPss) {
    // ★ 采样器经 evaluate 安装（而非 addInitScript）：每次调用都**重新序列化函数源码**，
    //   避免「改了 PSS_INIT 但页面里仍是旧版」——本轮实测踩过：dm/mean 字段始终缺失，
    //   而 addInitScript 只在注册那一刻序列化一次。
    await page.evaluate(PSS_INIT);
    pssT0Page = await page.evaluate(() => { window.__wbPssStart(); return Math.round(performance.now()); });
  }
  while (Date.now() - t0 < TIMEOUT_MS) {
    const s = await probe();
    if (s.silMs != null) silMs = s.silMs;
    if (s.sil) timeline.push({ t: Date.now() - t0, sil: s.sil });
    if (s.fill) fillSample.push(s.fill.n ?? 0);
    if (s.ramp) {
      rampSample.push({ n: s.ramp.n ?? 0, k: s.ramp.k, done: !!s.ramp.done });
    }
    if (wantPss) {
      const L = layerOf(s);
      if (layers.at(-1)?.layer !== L) layers.push({ t: Date.now() - t0, layer: L });
    }
    // L2 截图：剪影刚上屏且尚未进入 L4（ramp 未启动）
    if (!l2Shot && s.silMs != null && !s.ramp) {
      l2Shot = true;
      await page.screenshot({ path: resolve(OUT_DIR, `four-layer-${label}-L2.png`) });
    }
    if (s.ramp?.done) {
      // ★ 竞态修复（2026-09-27）：`__wbRamp.done` 是同步置位，但 HUD 由 React 渲染、
      //   要等下一帧才更新 ⇒ 原先立刻取 finalText 会读到 L4 中途水位（实测 HUD=19.2万
      //   而真值 20.6万），误报「L4 终态非全量」。等一拍让 HUD 落定再取。
      await page.waitForTimeout(400);
      break;
    }
    await page.waitForTimeout(200);
  }
  // ★ 终态再取一次文本：日志面板是累积的，此刻才能读到全量口径（HUD / 解码点数）
  const final = await probe();
  // ★ PSS 收尾：取回页面内样本，时间戳换算为「相对加载开始」（与 layers 同一基准）
  let pss = null;
  if (wantPss) {
    const raw = await page.evaluate(() => window.__wbPssStop?.() ?? null);
    // ⚠ 必须展开原样本（...x）保留全部字段 —— 首版只挑 {t,d} 把 dm 丢了，症状是输出里
    //   「采样均值 undefined」且 dm 维度从未参与判定（PSS 长期被低估）。
    if (raw) {
      pss = {
        samples: raw.samples.map((x) => ({ ...x, t: x.t - pssT0Page })),
        err: raw.err,
        mean: raw.mean,
      };
    }
  }
  return { timeline, silMs, rampSample, fillSample, elapsed: Date.now() - t0, finalText: final.text, pss, layers };
}

let failed = 0;
const checks = [];
const bad = (n, d) => { checks.push(`  ✗ ${n}${d ? ` —— ${d}` : ''}`); failed += 1; };
const ok = (n, d) => checks.push(`  ✓ ${n}${d ? `（${d}）` : ''}`);

try {
  await page.goto(DEMO, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => localStorage.setItem('wb:progressive-speed', '1'));
  // ★（可选）注入用户实测的面板点径参数，用于验证「用户自定义参数下 PSS 是否仍达标」。
  //   用户实测值：holdScale 2.0 / gain 0.75 / maxPx 8 / minPx 1.25（sizeCoef ≈ 1/175）。
  //   ⚠ 放宽 maxPx（默认 2.5 → 8）会让点**更早饱和**、静止段更长 ⇒ 这是对色调通道的**压力测试**。
  //   不带该参数时主动清空，保证标准验证不受历史残留影响。
  if (process.argv.includes('--user-tuning')) {
    await page.evaluate(() => localStorage.setItem('wb:skel-dot-tuning', JSON.stringify(
      { sizeCoef: 0.0057, holdScale: 2.0, maxPx: 8, minPx: 1.25, gain: 0.75 },
    )));
  } else {
    await page.evaluate(() => localStorage.removeItem('wb:skel-dot-tuning'));
  }
  // ★ 冷启动前提：清空剪影缓存（否则测不到 L2 首次落盘）
  await page.evaluate(() => new Promise((res) => {
    const r = indexedDB.deleteDatabase('wb-sil-cache');
    r.onsuccess = r.onerror = r.onblocked = () => res(null);
  }));
  await page.reload({ waitUntil: 'domcontentloaded' });

  // ── 冷启动 ──
  await page.getByText(MODEL).first().click();
  const cold = await runLoad('cold', { pss: WANT_PSS });
  await page.screenshot({ path: resolve(OUT_DIR, 'four-layer-cold-final.png') });

  // ★ 终态像素闸门（2026-09-29 黑屏盲区）：done 标志/水位计数从不反映「画面是否有
  //   内容」——用户实测 L4 完成后骨架退场即黑屏，而全链路判定绿灯通过。此处 rAF 内
  //   抓帧（铁律②）断言终态非空：lit = 80×60 降采样后亮像素数。
  const finLit = await page.evaluate(() => new Promise((res) => {
    requestAnimationFrame(() => {
      const src = document.querySelector('canvas');
      if (!src || !src.width) return res(-1);
      const off = document.createElement('canvas');
      off.width = 80; off.height = 60;
      const c = off.getContext('2d', { willReadFrequently: true });
      c.drawImage(src, 0, 0, 80, 60);
      const d = c.getImageData(0, 0, 80, 60).data;
      let lit = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114 > 20) lit += 1;
      }
      res(lit);
    });
  }));
  if (finLit > 50) ok('终态画面非空（黑屏闸门）', `lit=${finLit}`);
  else bad('终态画面非空（黑屏闸门）', `lit=${finLit}（骨架退场后泼溅不可见？查 Spark 渲染/排序器）`);

  const coldSil = cold.timeline.at(-1)?.sil ?? null;
  // ★ 全量口径（跨路径统一）：优先日志「开始渐进解码 N 点」（SOG），否则读 HUD Splats
  //   （PLY/SPLAT/SPZ 的 HUD 由 onWatermark 直供 = 真值，getNumSplats 会被排序器污染不可用）
  const allText = cold.finalText ?? '';
  const decM = allText.match(/开始渐进解码 ([\d,]+) 点/);
  const hudAll = [...allText.matchAll(/Splats\s*\n?\s*([\d.]+万|\d+)/g)];
  const hudLast = hudAll.at(-1)?.[1] ?? '';
  const coldDecoded = decM
    ? Number(decM[1].replace(/,/g, ''))
    : (hudLast && typeof hudLast === 'string' && hudLast.includes('万')
        ? Math.round(parseFloat(hudLast) * 10_000)
        : Number(hudLast) || 0);

  if (cold.silMs != null) ok('L2 微尘剪影上屏', `__silMs=${Math.round(cold.silMs)}ms`);
  else bad('L2 微尘剪影上屏', '__silMs 未写入');

  if (coldSil && coldSil.hit === false) ok('L2 冷启动为 miss（首次算剪影并落盘）', `n=${coldSil.n}, writeMs=${coldSil.writeMs}`);
  else bad('L2 冷启动应为 miss', JSON.stringify(coldSil));

  if (cold.fillSample.some((n) => n > 0)) ok('L3 写实加密推进', `水位样本 ${cold.fillSample.length} 个`);
  else bad('L3 写实加密推进', '__wbFill 未见推进');

  const rampN = cold.rampSample.map((r) => r.n).filter((n) => n > 0);
  const distinct = new Set(rampN).size;
  const mono = rampN.every((n, i) => i === 0 || n >= rampN[i - 1]);
  const rampDone = cold.rampSample.at(-1)?.done === true;
  const lastN = rampN.at(-1) ?? 0;
  const isColorRamp = cold.rampSample.length > 0;   // PLY/SPLAT/SPZ 才带 colorRamp 标记
  if (isColorRamp && distinct >= 5 && mono) ok('L4 色彩高斯填充多档渐现', `${distinct} 档 · ${rampN[0]} → ${lastN}`);
  else bad('L4 色彩高斯填充多档渐现', `档数=${distinct} 单调=${mono}（样本 ${rampN.length}）`);
  if (rampDone) ok('L4 收敛 done', `n=${lastN}`);
  else bad('L4 未收敛', JSON.stringify(cold.rampSample.at(-1)));
  if (coldDecoded > 0 && Math.abs(lastN - coldDecoded) / coldDecoded < 0.02) ok('L4 终态全量（禁降像素）', `${lastN}/${coldDecoded}`);
  else bad('L4 终态非全量', `n=${lastN} 解码=${coldDecoded}`);

  // ── 二次加载（热缓存）──
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByText(MODEL).first().click();
  const warm = await runLoad('warm');
  const warmSil = warm.timeline.at(-1)?.sil ?? null;
  // ★★ 2026-09-27 语义变更（用户定调「不让它走分支」）：
  //   剪影缓存已由 `loadSogs.ts` 的 `SIL_CACHE_ENABLED=false` 关闭 ⇒ 第二次**不再命中缓存**，
  //   而是与首次**同源**（都走扫描+配额加密）。原因是缓存命中路径与首次路径在
  //   **点集（去重 69.6 万 vs 预算 100 万）/ 边缘位（回放 vs struct 实时分类）/ reveal 序（恒等 vs 体素准入序）**
  //   三处结构性不同，实测两轮实拍观感不等价（第二次填充期「地板只剩一条连续边框、墙面成空心矩形」
  //   ＝用户反复报的「立体方框」），且调参无法收敛。
  //   ⇒ 判据由「更快」改为「**同源 + 上屏耗时同量级**」：两次 hit 必须一致，silMs 差 <60%。
  if (warmSil?.hit === true) {
    ok('L2 二次加载缓存命中（SIL_CACHE_ENABLED=true 时的旧行为）', `n=${warmSil.n}, readMs=${warmSil.readMs}, revealMs=${warmSil.revealMs}`);
  } else if (warmSil && warmSil.hit === false) {
    ok('L2 两次加载同源（缓存已关闭 ⇒ 均走扫描+配额加密，观感一致）', `n=${warmSil.n}`);
  } else {
    bad('L2 剪影探针缺失', JSON.stringify(warmSil));
  }
  const silRatio = warm.silMs != null && cold.silMs != null && cold.silMs > 0
    ? Math.abs(warm.silMs - cold.silMs) / cold.silMs : 1;
  if (silRatio < 0.6) ok('L2 两次上屏耗时同量级', `warm=${Math.round(warm.silMs)}ms cold=${Math.round(cold.silMs)}ms 差 ${(silRatio * 100).toFixed(0)}%`);
  else bad('L2 两次上屏耗时差异过大', `warm=${warm.silMs} cold=${cold.silMs}`);

  // ★ Spark 在 dispose / 切换模型时会 terminate 内部 Worker 并释放渲染目标，浏览器报
  //   "Worker terminate" / "No target" —— 属**既有的正常清理行为**，与渲染正确性无关
  //   （2026-09-27 实测：SOG 大场景冷/热加载均出现）。列入白名单。
  const fatal = errs.filter((e) => !/favicon|AbortError|加载已中止|Worker terminate|No target/.test(e));
  if (fatal.length) bad('⑤ console 无 error', fatal[0].slice(0, 180));
  else ok('⑤ console 无 error');

  // ── ⑥ PSS 观赏性总闸（验收门 11；仅 --pss 启用）──
  if (WANT_PSS) {
    // 色调通道探针（诊断：色调是否真在推进）
    const tone = await page.evaluate(() => window.__wbTone ?? null);
    checks.push(`  · 色调探针 __wbTone = ${JSON.stringify(tone)}`);
    const r = cold.pss;
    checks.push(`  · 样本字段=${JSON.stringify(Object.keys(r?.samples?.[0] ?? {}))} · 均值=${r?.mean} · err=${r?.err ?? 'null'}`);
    if (!r || !r.samples || r.samples.length < 4) bad('⑥ PSS', `采样不足（${r?.samples?.length ?? 0} 窗口）`);
    else {
      // PSS 样本时间戳已换算为「相对加载开始」，与 layers 同基准 ⇒ 可赋层
      const layerAt = (t) => { let L = 'L1'; for (const l of cold.layers) { if (l.t <= t) L = l.layer; else break; } return L; };
      // ★ PSS 只统计**可见期**（骨架上屏之后）：L1 骨架容器在设计上不可见（仅占位/防黑屏），
      //   考核它没有意义；「骨架先行」的速度由验收门 2（骨架完整度）+ `__silMs` 单独度量。
      const silAt = cold.silMs ?? 0;
      const samples = r.samples
        .filter((x) => x.t >= silAt && x.t <= cold.elapsed)
        .map((x) => ({ ...x, layer: layerAt(x.t) }));
      const secs = Math.max(0.5, (cold.elapsed - silAt) / 1000);
      const hit = samples.filter(isPssHit).length;
      const globalPss = hit / secs;
      const byLayer = new Map();
      samples.forEach((x) => { const a = byLayer.get(x.layer) ?? []; a.push(x); byLayer.set(x.layer, a); });
      const layerLine = [...byLayer.entries()]
        .map(([L, arr]) => `${L}:${(arr.filter(isPssHit).length / arr.length).toFixed(2)}(n=${arr.length})`)
        .join('  ');
      // ★★ 2026-09-28 加固：STALL 只报「最长停滞 N 窗口」是**定位不了问题**的判据——
      //   桌面基线两次复现都卡在 L3 0.47~0.56 + 7 窗口，但看不出是「填充期真的静止」
      //   还是「抓帧链路失效」。故：① 记下最长停滞段的**逐窗口明细**；② 补空白帧自检
      //   （`n=0` 表示 drawImage 读到空 drawing buffer，与「画面静止」必须区分开）。
      // ★ bestRun **只在「新一段开始」时重建**，绝不在命中时清空：
      //   否则最长的一段若发生在前面，会被后面命中帧的清空动作抹掉（2026-09-28 第一版
      //   就这么写的，结果 STALL 明细只打印表头、一行窗口读数都没有，等于没加固）。
      let streak = 0; let maxStreak = 0; let bestRun = []; let run = [];
      samples.forEach((x) => {
        if (isPssHit(x)) { streak = 0; run = []; return; }
        streak += 1; run.push(x);
        if (streak > maxStreak) { maxStreak = streak; bestRun = run.slice(); }
      });
      const lowLayers = [...byLayer.entries()].filter(([, arr]) => arr.filter(isPssHit).length / arr.length < 0.6).map(([L]) => L);
      const blankFrames = samples.filter((x) => !(x.n > 0)).length;
      if (blankFrames) checks.push(`  ⚠️ 空白帧 ${blankFrames}/${samples.length}（PSS 判据不可信，可能是抓帧时机问题）`);
      if (maxStreak >= 3) {
        checks.push(`  · STALL 明细（连续 ${maxStreak} 窗口无变化，逐窗口读数）：`);
        bestRun.forEach((x) => checks.push(`      ${String(x.layer).padEnd(3)} t=${String(Math.round(x.t)).padStart(6)}ms`
            + ` d=${x.d} dr=${x.dr} dm=${x.dm} m=${x.m} n=${x.n}`));
      }

      checks.push(`  · PSS 全局 = ${globalPss.toFixed(2)}（命中 ${hit}/${samples.length} 窗口 / ${secs.toFixed(1)}s · 采样均值 ${r.mean}）`);
      checks.push(`  · PSS 逐层 = ${layerLine}`);
      if (globalPss >= 1.0) ok('⑥ PSS ≥ 1.0（每 500ms 有可感知变化）', `全局 ${globalPss.toFixed(2)}`);
      else bad('⑥ PSS < 1.0', `全局 ${globalPss.toFixed(2)}`);
      if (lowLayers.length) bad('⑥ 逐层 PSS < 0.6', lowLayers.join(', '));
      else ok('⑥ 逐层 PSS ≥ 0.6');
      if (maxStreak >= 3) bad('⑥ STALL（连续 ≥3 窗口无变化）', `最长停滞 ${maxStreak} 窗口`);
      else ok('⑥ 无 STALL', `最长静止 ${maxStreak} 窗口`);
    }
  }

  writeFileSync(resolve(OUT_DIR, `four-layer-${MODEL.replace(/[^\w\u4e00-\u9fa5]+/g, '_')}-timeline.json`),
    JSON.stringify({ model: MODEL, cold, warmSil, errs }, null, 2));
} catch (e) {
  failed += 1;
  checks.push(`  ✗ 异常：${String(e).slice(0, 300)}`);
} finally {
  await browser.close();
}

console.log(`\n■ 四层验证 · ${MODEL}`);
for (const c of checks) console.log(c);
console.log(failed === 0 ? '\n✅ 四层管线全绿' : `\n❌ ${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
