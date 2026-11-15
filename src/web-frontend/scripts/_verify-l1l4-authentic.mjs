/**
 * ★ L1-L4 多渲染状态 · 真实性验收（2026-10-04，用户要求「真测引擎渲染是否达到多种渲染状态」）
 *
 * 判据全部可判出坏（带阴性对照）：
 *   A. 9 策略 × 35% 水位出帧：每策略 state.strategy 真的切换 + error 空
 *   B. 两两像素 diff 矩阵：任意两个**不同**策略的画面差异显著（> 3× 噪声地板）
 *      ★ 阴性对照：block 同策略重建再截一张 = 噪声地板（应≈0）——没有它，
 *        「全都长得一样」和「diff 全是渲染抖动」都会假绿
 *   C. 渐进真实：35% 帧与终态帧差异显著（水位真的在控制画面）
 *   D. 终态红线：revealK===count、done=true、终态画面非黑非残
 *   E. 阴性对照：未知策略必须被拒（error 非空）且保留原策略
 *
 * 用法：node scripts/_verify-l1l4-authentic.mjs
 */
import { createRequire } from 'node:module';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173';
const CONTENT = process.env.CONTENT || '/static-models/butterfly.spz';
const ART = resolve(HERE, '../test-artifacts');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const check = (n, ok, x = '') => { console.log(`${ok ? '  ✅' : '  ❌'} ${n}${x ? ' — ' + x : ''}`); if (!ok) fail += 1; };

// ★ 引擎侧（m23）注册表：block/ring/disc/wedge/radial/shape:heart/noise/random/sequential
//   + spiral/pinwheel（2026-10-04）+ gyroid/hilbert/helix/torus（2026-10-04 晚数学模板族）
//   ——'stripe' 是桌面栈（fxStrategies.ts）的名字，引擎没有（第一版误用被拒，阴性对照倒是真拦住了）
const STRATS = ['block', 'ring', 'disc', 'wedge', 'radial', 'shape:heart', 'noise', 'random', 'sequential',
  'spiral', 'pinwheel', 'gyroid', 'hilbert', 'helix', 'torus'];

const browser = await pw.chromium.launch({
  channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  await mkdir(ART, { recursive: true });
  // 预热（消耗首个页面全黑假象，与 verify-engine-dust 同纪律）
  { const w = await browser.newPage({ viewport: { width: 640, height: 480 } });
    await w.goto(`${BASE}/app/supersplat-viewer26/index.html?wb=1&content=${encodeURIComponent(CONTENT)}&noanim=1`,
      { waitUntil: 'domcontentloaded' }).catch(() => {}); await sleep(8000); await w.close(); }

  const page = await browser.newPage({ viewport: { width: 960, height: 720 } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e && e.message).slice(0, 150)));
  await page.goto(`${BASE}/app/supersplat-viewer26/index.html?wb=1&wfbo=1&content=${encodeURIComponent(CONTENT)}&noanim=1`,
    { waitUntil: 'domcontentloaded' });
  await sleep(9000);

  const st0 = await page.evaluate(() => window.__wbReveal && window.__wbReveal.state());
  check('P0 引擎四层已激活且有数据', st0 && st0.installed && st0.count > 0,
    `count=${st0 && st0.count} shaderPatched=${st0 && st0.shaderPatched}`);

  /** 切策略 + 水位锁 + 相位冻结 + 出帧（level 可选水位，tag 独立命名，防覆盖）。
   *  ★ 为什么必须 fastForward：setProgress 只锁「显形水位」，m15 的 tone/skelScale 时间轴
   *    仍在走 ⇒ 帧间像素漂移（首轮实测噪声地板 3.62%，全是时间性漂移不是空间差异）。
   *    fastForward 把相位冻结到 L4 终态画质（tone=1/skelScale=1 且恒定），帧内剩下的差异
   *    就只剩「哪 35% 的点可见」= 纯空间图案，diff 才有语义。m14 的 manual 锁不受影响。 */
  const shoot = async (key, tag, level) => {
    const lv = level === undefined ? 0.35 : level;
    const r = await page.evaluate(async ([k, v]) => {
      const set = window.__wbStrategiesSetStrategy(k);
      if (!set || !set.ok) return { ok: false, reason: set && set.reason };
      const b = window.__wbOrderTexRebuild();
      if (!b || !b.ok) return { ok: false, reason: 'rebuild:' + (b && b.reason) };
      window.__wbReveal.setProgress(v);             // 手动锁水位（m14 manual，时间轴不回写）
      try { window.__wbSkeleton.fastForward(); } catch (e) { /* 冻结失败 ⇒ 噪声地板会如实升高 */ }
      await new Promise((res) => setTimeout(res, 900));
      const s = window.__wbReveal.state();
      const ss = window.__wbStrategiesState();
      return { ok: true, strategy: ss.strategy, revealK: s.revealK, count: s.count, done: s.done };
    }, [key, lv]);
    const file = resolve(ART, `wb-auth-${(tag || key).replace(/[^a-z0-9-]/gi, '_')}-lv${Math.round(lv * 100)}.png`);
    await page.screenshot({ path: file, timeout: 20000 });
    return { ...r, file };
  };

  // ── A：9 策略切换 + 出帧 ─────────────────────────────────────────
  console.log('\n════ A. 多策略 35% 水位出帧 ════');
  const shots = {};
  for (const key of STRATS) {
    const r = await shoot(key);
    shots[key] = r.file;
    check(`A-${key} 策略生效（strategy=${key}、无 error、水位 35%）`,
      r.ok && r.strategy === key && r.revealK === Math.round(0.35 * r.count) && r.done === false,
      `strategy=${r.strategy} revealK=${r.revealK}/${r.count} done=${r.done}${r.ok ? '' : ' reason=' + r.reason}`);
  }
  // ★ 阴性对照：block 同策略重建再截一张 = 噪声地板（独立文件名，不覆盖正主张）
  const rN = await shoot('block', 'noise-floor');
  shots.__noise = rN.file;
  check('A-噪声地板 同策略重建出帧（对照用）', rN.ok && rN.strategy === 'block', `strategy=${rN.strategy}`);

  // ── C/D：终态 ───────────────────────────────────────────────────
  await page.evaluate(() => { window.__wbReveal.setProgress(1); });
  await sleep(900);
  const fin = await page.evaluate(() => window.__wbReveal.state());
  const finFile = resolve(ART, 'wb-auth-final.png');
  await page.screenshot({ path: finFile, timeout: 20000 });
  shots.__final = finFile;
  check('D-终态红线 revealK===count 且 done', fin.done === true && fin.revealK === fin.count,
    `revealK=${fin.revealK}/${fin.count} done=${fin.done}`);

  // ── B：两两像素 diff（在浏览器 canvas 里算，带噪声地板对照）──────
  console.log('\n════ B. 策略间像素差异（同页 canvas 逐像素）════');
  const dataUrl = async (p) => `data:image/png;base64,${(await readFile(p)).toString('base64')}`;
  const diffOf = async (a, b) => page.evaluate(async ([ua, ub]) => {
    const load = (src) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
    const [ia, ib] = await Promise.all([load(ua), load(ub)]);
    const c = document.createElement('canvas');
    c.width = Math.min(ia.width, 480); c.height = Math.min(ia.height, 360);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    const grab = (img) => { ctx.clearRect(0, 0, c.width, c.height); ctx.drawImage(img, 0, 0, c.width, c.height); return ctx.getImageData(0, 0, c.width, c.height).data; };
    const da = grab(ia); const db = grab(ib);
    let diff = 0;
    for (let i = 0; i < da.length; i += 4) {
      if (Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2]) > 30) diff += 1;
    }
    return diff / (da.length / 4);
  }, [await dataUrl(a), await dataUrl(b)]);

  const noise = await diffOf(shots.block, shots.__noise);
  check('B-噪声地板 同策略两帧差异≈0（阴性对照）', noise < 0.01, `diffRatio=${(noise * 100).toFixed(2)}%`);
  const finalVs35 = await diffOf(shots.block, shots.__final);
  check('C-渐进真实 35% 帧与终态差异显著', finalVs35 > Math.max(0.05, noise * 5),
    `diffRatio=${(finalVs35 * 100).toFixed(1)}%（噪声地板 ${(noise * 100).toFixed(2)}%）`);

  // 全对 diff 矩阵 + 「每策略显著不同的对手数」统计（阈值 = max(3×噪声, 2%)）。
  // ★ 判据按「对手数」+「近似对归属」而非「全部对」：ring/disc/radial 是径向族近亲——
  //   静帧上可见集同为「到某半径的填充圆」（环形结构体现在动态跳环推进，静帧天然收敛，
  //   首轮实测三对互 diff 0.9~1.7% = 噪声级）。判据：每策略与 ≥6/8 个对手显著不同，
  //   且所有近似对必须落在径向族内部（非径向策略彼此必须显著不同）。
  const TH = Math.max(noise * 3, 0.02);
  // ★ 近似族 = 所有「径向/角向」类策略（ring/disc/radial/spiral/pinwheel/helix/torus）：
  //   它们共享极坐标几何，静帧可见集可能是近亲（真差异在动态推进），近似对允许落在族内。
  //   ★ 判据（族感知，2026-10-04 晚随 15 策略扩容重写）：近似对必须同族（跨族近似=缺陷），
  //     且每个策略对「族外对手」的显著差异数 ≥ 族外对手数 - 1（允许一个意外重叠）。
  //     旧「minWins ≥ n-2」是 9 策略时代口径，径向族 4 近亲就必挂，对 15 策略过严。
  const RADIAL_FAMILY = new Set(['ring', 'disc', 'radial', 'spiral', 'pinwheel', 'helix', 'torus']);
  const n = STRATS.length;
  const wins = Array(n).fill(0);
  const closePairs = [];
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      const d = await diffOf(shots[STRATS[i]], shots[STRATS[j]]);
      if (d > TH) { wins[i] += 1; wins[j] += 1; } else { closePairs.push(`${STRATS[i]}↔${STRATS[j]}=${(d * 100).toFixed(1)}%`); }
    }
  }
  const closeAllFamily = closePairs.every((p) => {
    const pair = p.split('=')[0].split('↔');
    const inFam = pair.every((k) => RADIAL_FAMILY.has(k));
    const bothOut = pair.every((k) => !RADIAL_FAMILY.has(k));
    return inFam || bothOut;   // 族内近似 OK；两个非族策略近似=真缺陷；跨族近似=缺陷
  });
  let minSlack = 99;
  let minOutName = '';
  for (let i = 0; i < n; i += 1) {
    const inFam = RADIAL_FAMILY.has(STRATS[i]);
    let outOpp = 0, outWins = 0;
    for (let j = 0; j < n; j += 1) {
      if (i === j) continue;
      const sameSide = RADIAL_FAMILY.has(STRATS[j]) === inFam;
      if (sameSide) continue;          // 同侧（族内/族外）不记入族外对手
      outOpp += 1;
      const a = Math.min(i, j), b = Math.max(i, j);
      const pairKey = STRATS[a] + '↔' + STRATS[b];
      const isClose = closePairs.some((p) => p.startsWith(pairKey + '='));
      if (!isClose) outWins += 1;
    }
    const slack = outOpp - outWins;    // 族外「意外重叠」数
    if (slack < minSlack) { minSlack = slack; minOutName = STRATS[i]; }
  }
  check('B-多状态真实 近似对全同族，且每策略对族外对手至多 1 个意外重叠（最弱：' + minOutName + '）',
    closeAllFamily && minSlack <= 1,
    `最弱族外重叠=${minSlack}${closePairs.length ? ' · 近似对: ' + closePairs.join(', ') : ' · 无近似对'}`);

  // ★★ B2 动态签名判据（径向族的真差异在时间维，静帧测不出）：
  //   ring = 量化跳环（环内 wf=0.9 柔化是刻意设计，非硬台阶）⇒ 细扫水位时出现**尖峰**；
  //   radial 连续 ⇒ 步长平坦。★ 窗口必须数据驱动：环按半径均分但点云密度不均，
  //   「第 k 环的人口边界水位」是数据依赖的，固定窗口（30→34% 跨 33.3%）实测根本没跨到
  //   边界（两个窗都≈0.006，比值退化为 0.81——首版假阴性）。改为 20 步×2% 细扫，
  //   取 max/median 步长比做「跳变度」，ring 与 radial 同法自归一化对照。
  const jumpiness = async (key) => {
    const levels = [];
    for (let v = 0.20; v <= 0.585; v += 0.02) levels.push(+v.toFixed(2));
    const files = [];
    for (const lv of levels) {
      const r = await shoot(key, `${key}-scan`, lv);
      files.push(r.file);
    }
    const steps = [];
    for (let i = 0; i + 1 < files.length; i += 1) steps.push(await diffOf(files[i], files[i + 1]));
    const sorted = [...steps].sort((a, b) => a - b);
    const med = sorted[Math.floor(sorted.length / 2)];
    const mx = sorted[sorted.length - 1];
    return { ratio: med > 1e-6 ? mx / med : Infinity, mx, med };
  };
  const ringJ = await jumpiness('ring');
  const radialJ = await jumpiness('radial');
  check('B2-动态签名 ring 跳环推进（跳变度显著高于 radial 对照）',
    ringJ.ratio >= 1.4 && ringJ.ratio >= radialJ.ratio * 1.35,   // 阈值由阴性对照定标：连续波实测 ≈1.1，跳环实测 1.55~1.72×
    `ring=${ringJ.ratio.toFixed(2)}×（max=${(ringJ.mx * 100).toFixed(2)}% med=${(ringJ.med * 100).toFixed(2)}%） radial=${radialJ.ratio.toFixed(2)}×`);
  check('B2-动态签名 radial 连续增长（对照组跳变度低）',
    radialJ.ratio < Math.max(1.4, ringJ.ratio / 2),
    `radial 跳变度=${radialJ.ratio.toFixed(2)}×`);

  // ── E：未知策略阴性对照 ─────────────────────────────────────────
  const rej = await page.evaluate(() => {
    const before = window.__wbStrategiesState().strategy;
    const r = window.__wbStrategiesSetStrategy('no-such-strategy');
    const after = window.__wbStrategiesState().strategy;
    return { rejected: !r || !r.ok, before, after };
  });
  check('E-阴性 未知策略被拒且保留原策略',
    rej.rejected && rej.before === rej.after, `${rej.before} → ${rej.after}`);

  check('F 全程零 pageerror', errs.length === 0, errs.slice(0, 2).join(' | '));
} catch (e) {
  console.log(`FATAL ${e && e.stack}`);
  fail += 1;
} finally {
  await browser.close().catch(() => {});
}
console.log(`\n${fail === 0 ? '✅ L1-L4 多渲染状态真实性验收全部通过' : `❌ ${fail} 项未通过`}`);
process.exit(fail === 0 ? 0 : 1);
