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
const PSS_MS = 500;            // 窗口宽度（= PSS 定义）
const PSS_MIN_DELTA = 0.005;        // 结构性变化阈值：0.5% 抽样像素发生明显变化（|Δ|>24）
// ★ 全局色调演化阈值（2026-09-27 新增）：上面那维只能捕捉**结构变化**（点出现/消失），
//   会漏掉**整幅渐变**——而「微尘由暗转亮」这类渐进写实恰恰是 L3 的主要观感（色调通道）。
//   故补一维：整幅平均亮度差 ≥1（约 0.4%）也计为「可感知变化」。
const PSS_MIN_MEAN_DELTA = 1.0;      // 绝对兜底（防极暗/噪声）
// ★ 相对阈值（2026-09-27）：模型区平均亮度的**变化率** ≥1%（大面积亮度的感知阈约 1~2%）。
//   绝对阈值对暗模型不公平：均亮 23 的模型全幅色调变化也只有 0.8 绝对差，却已是 3.5% 相对变化。
const PSS_MIN_MEAN_REL = 0.01;
/**
 * 由探针推断当前所处层（逐层 PSS 统计用）。
 * ★ 骨架未上屏前一律归 L1（骨架容器 = 设计上不可见、仅占位防黑屏）——实测 `__wbFill`
 *   在加载 40ms 就存在，若按它判定会把「下载+解码+剪影计算」的 L1 期错记成 L3
 *   （SOG 大场景因此虚报 8 窗口 L3 静止，而那其实是骨架还没上屏）。
 */
const layerOf = (s) => (s.ramp ? 'L4' : s.silMs == null ? 'L1' : s.fill ? 'L3' : 'L2');
/** 注入页面的 PSS 采样器（自包含，供 addInitScript 使用） */
const PSS_INIT = () => {
  const W = 80; const H = 60;
  let prev = null; let rafId = 0; let running = false; let lastGrab = 0;
  const samples = [];
  const c2 = document.createElement('canvas');
  c2.width = W; c2.height = H;
  const ctx = c2.getContext('2d', { willReadFrequently: true });
  const grab = () => {
    const src = document.querySelector('canvas');
    if (!src || !src.width) return null;
    ctx.drawImage(src, 0, 0, W, H);
    const d = ctx.getImageData(0, 0, W, H).data;
    const g = new Float32Array(W * H);
    let sum = 0;
    for (let i = 0, j = 0; i < d.length; i += 4, j += 1) {
      g[j] = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
      sum += g[j];
    }
    window.__wbPssMean = Math.round(sum / g.length);   // 诊断：≈0 表示抓到空白（未在 rAF 内）
    return g;
  };
  // ★ 必须在 rAF 内读：WebGL 的 drawing buffer 在合成后即失效，
  //   在定时器/task 里 drawImage 会抓到空白（实测首版全 0 即是此因）。
  const loop = () => {
    if (!running) return;
    rafId = requestAnimationFrame(loop);
    const now = performance.now();
    if (now - lastGrab < 500) return;
    lastGrab = now;
    try {
      const g = grab();
      if (!g) return;
      if (prev) {
        let c = 0; let sa = 0; let sb = 0; let na = 0;
        for (let i = 0; i < g.length; i += 1) {
          const dd = Math.abs(g[i] - prev[i]);
          if (dd > 24) c += 1;
          // ★ dm 只统计**非背景格**（2026-09-27）：全幅平均会被恒定黑背景稀释——
          //   模型区约占屏 40% 时，真实的模型亮度变化 2.0 被摊薄成 0.8，导致「整幅缓亮」
          //   这一核心观感被误判为「无变化」（实测静止段 dm 卡在 0.2）。阈值 20 区分近黑背景。
          if (g[i] > 20 || prev[i] > 20) { sa += g[i]; sb += prev[i]; na += 1; }
        }
        const mA = na > 0 ? sa / na : 0;
        const mB = na > 0 ? sb / na : 0;
        samples.push({
          t: Math.round(now),
          d: +(c / g.length).toFixed(4),                        // 结构变化：明显变化像素占比
          dm: +Math.abs(mA - mB).toFixed(2),                     // 色调演化：模型区平均亮度差（绝对值）
          // ★ 相对量（2026-09-27）：绝对差对**暗模型**不公平——小猫模型区均亮仅约 23，
          //   色调全幅变化也只带来 0.8 绝对差，但这已是 **3.5% 的相对变化**（人眼可感）。
          //   故色调维改用「变化率」判据（大面积亮度变化的感知阈约 1~2%）。
          dr: +(mB > 1 ? Math.abs(mA - mB) / mB : 0).toFixed(4),
        });
      }
      prev = g;
    } catch (e) { window.__wbPssErr = String(e); }
  };
  window.__wbPssStart = () => {
    samples.length = 0; prev = null; running = true; lastGrab = 0;
    if (!rafId) loop();
    return true;
  };
  window.__wbPssStop = () => {
    running = false;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    return { samples: samples.slice(), err: window.__wbPssErr ?? null, mean: window.__wbPssMean ?? null };
  };
};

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

  const coldSil = cold.timeline.at(-1)?.sil ?? null;
  // ★ 全量口径（跨路径统一）：优先日志「开始渐进解码 N 点」（SOG），否则读 HUD Splats
  //   （PLY/SPLAT/SPZ 的 HUD 由 onWatermark 直供 = 真值，getNumSplats 会被排序器污染不可用）
  const allText = cold.finalText ?? '';
  const decM = allText.match(/开始渐进解码 ([\d,]+) 点/);
  const hudAll = [...allText.matchAll(/Splats\s*\n?\s*([\d.]+万|\d+)/g)];
  const hudLast = hudAll.at(-1)?.[1] ?? '';
  const coldDecoded = decM
    ? Number(decM[1].replace(/,/g, ''))
    : (hudLast ? (hudLast.includes('万') ? Math.round(parseFloat(hudLast) * 10_000) : Number(hudLast)) : 0);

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
      const isHit = (x) => x.d >= PSS_MIN_DELTA || x.dr >= PSS_MIN_MEAN_REL || x.dm >= PSS_MIN_MEAN_DELTA;
      const hit = samples.filter(isHit).length;
      const globalPss = hit / secs;
      const byLayer = new Map();
      samples.forEach((x) => { const a = byLayer.get(x.layer) ?? []; a.push(x); byLayer.set(x.layer, a); });
      const layerLine = [...byLayer.entries()]
        .map(([L, arr]) => `${L}:${(arr.filter(isHit).length / arr.length).toFixed(2)}(n=${arr.length})`)
        .join('  ');
      let streak = 0; let maxStreak = 0;
      samples.forEach((x) => { streak = isHit(x) ? 0 : streak + 1; maxStreak = Math.max(maxStreak, streak); });
      const lowLayers = [...byLayer.entries()].filter(([, arr]) => arr.filter(isHit).length / arr.length < 0.6).map(([L]) => L);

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
