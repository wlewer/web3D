#!/usr/bin/node
/**
 * 「最真实微尘颗粒点云」观感量化验证（2026-09-26）
 *
 * 目的：把「细密、均匀、无色、颗粒感」这类主观观感变成**可回归的客观指标**，
 * 与 verify-four-layer.mjs（结构断言）互补 —— 那个管「四层有没有」，
 * 这个管「第二层的微尘颗粒到底像不像蝴蝶基准」。
 *
 * 指标（全部取自**画布区域**截图，排除 UI 干扰）：
 *   cov        非黑像素占比（亮度>12）——整体铺开程度
 *   innerCov   模型包围盒内覆盖率 —— 微尘是否真把轮廓填满（低=空洞/稀）
 *   uniCV      包围盒 12×12 网格内覆盖率的变异系数 —— **均匀度**（越低越均匀；成团/半边密会显著抬高）
 *   holes      覆盖率低于均值一半的格数 —— 「空洞格」计数（成团扫掠的直接证据）
 *   sat        非黑像素平均色度 (max-min) —— **无色度**（第二层必须接近 0；色彩是第四层的事）
 *   blobRatio  高亮像素(lum>64)中「≥3 个高亮四邻」的占比 —— **颗粒细度**（高=大圆盘马赛克，低=细尘）
 *   meanLum    非黑像素平均亮度
 *
 * 用法：
 *   node scripts/verify-dust-quality.mjs                    # 默认 PLY 场景76M
 *   node scripts/verify-dust-quality.mjs --model="SOG包 西红柿首富"
 * 依赖：pngjs（根 node_modules 已装）+ playwright-core（同 verify-progressive）
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { analyze, METRIC_HEADER, formatMetrics } from './lib/dust-metrics.mjs';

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
// ★ --url=<模型地址>：直填 demo 的 URL 输入框加载（预设之外的模型，如 /models/butterfly.spz）
//   用途：与「用户基准截图」**同模型**同口径对比，排除模型/内容差异
const URL_ARG = (process.argv.find((a) => a.startsWith('--url=')) || '').split('=').slice(1).join('=');
const TIMEOUT_MS = 240_000;

/** 阈值（第二层「无色微尘」规格；L4 只要求色彩确实浮现） */
const TH = {
  l2SatMax: 30,        // 无色度：平均色度上限
  l2ColoredMax: 8,     // 无色度：明显有彩像素（色度>40）占比上限（%）
  // ★ 阈值回标到【用户基准图】（2026-09-26 审计修正）：基准图实测 grain=0.35，
  //   旧阈值 0.45 比基准还严 —— 自家产物永远判不过，且会误导为"渲染坏了"。
  //   取「基准的 90%」作为达标线（0.32）：低于它 = 明显糊于基准；高于它 = 达到观感要求。
  l2GrainMin: 0.32,    // 颗粒纹理度下限（基准图 0.35 的 90%；糊成连续亮面会掉到 0.2 以下）
  l2UniCvMax: 0.55,    // 均匀度：仅计「有微尘格」的覆盖率变异系数上限
  l2HolesMax: 6,       // 真空洞格数上限（被微尘包围却空着 → 成团/扫掠残迹）
  l2InnerCovMin: 0.25, // 微尘填充度下限
  // ★ 亮度窗口（2026-09-27 加闸门）：定稿规格「均亮 50~100」——基准图 63。
  //   用户反馈的"大片白色/太白了"就是均亮飙到 110+ 的表现，此前无闸门所以一路没被发现。
  l2LumMin: 50,
  l2LumMax: 100,
  l4SatMin: 40,        // 第四层色彩浮现下限
};

mkdirSync(OUT_DIR, { recursive: true });

// ★ 纯图片模式（--img=<png|jpg>，可多次）：只算指标、不起浏览器。
//   用途：把「用户给的观感基准图」与「我们产出的帧」放在同一口径下对比标定阈值。
const IMGS = process.argv.filter((a) => a.startsWith('--img=')).map((a) => a.split('=').slice(1).join('='));
/**
 * ★ 2026-10-20 新增：**固定公式全图均亮**（不依赖自适应阈值）。
 * 为什么必须有：`analyze()` 用「直方图众数+28」当背景基线（对常规帧是对的，
 * 见 lib 头部第 1 条），但**点云极暗时会整屏被判成背景** ⇒ 指标只剩 UI
 * （实测输出过 `sat 72.4 / 彩 47.8%` 这种明显不可能的数值，来自橙色按钮与蓝色标题栏）。
 * 因此在每行追加一个与阈值无关的量，并对低信号帧显式标注「指标不可信」——
 * 这是**加严**（不许把无效帧当证据），不是放宽判据。
 */
function rawLuma(file) {
  const { PNG } = require('pngjs');
  const png = PNG.sync.read(readFileSync(file));
  const { width, height, data } = png;
  let sum = 0; let n = 0;
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      const i = (y * width + x) * 4;
      sum += data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
      n += 1;
    }
  }
  return n ? sum / n : 0;
}
if (IMGS.length) {
  console.log(`\n■ 图片指标对比（同比口径）\n  图片${' '.repeat(46)}${METRIC_HEADER}  全图均亮  帧质量`);
  for (const f of IMGS) {
    try {
      const m = analyze(f);
      const rl = rawLuma(f);
      const low = (m.cov ?? 0) < 2 || rl < 12;
      console.log(`  ${f.split(/[\\/]/).pop().slice(0, 46).padEnd(50)}${formatMetrics(m)}  ${rl.toFixed(1).padStart(8)}  ${low ? '⚠ 低信号帧（自适应阈值失效，看全图均亮/裁canvas 同公式）' : 'ok'}`);
    } catch (e) {
      console.log(`  ${f}  ✗ ${String(e).slice(0, 80)}`);
    }
  }
  process.exit(0);
}

// ★ 指标实现单一真源：scripts/lib/dust-metrics.mjs（本脚本不再自带一份，避免双份漂移）
// ★ 反节流三件套（2026-09-26 实测教训）：无头 Chrome 会把「无窗口/被遮挡」的页面判为
//   后台 → rAF 冻结 + 定时器钳制（渐进流水线的时间驱动被掐断，实测截到 k=0.80 就定住、
//   后续帧逐字节相同）。加这三个开关让页面始终按前台节奏跑。
const browser = await pw.chromium.launch({
  channel: 'chrome',
  args: [
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
  ],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errs = [];
// ★ 全量 console 留档（2026-09-27）：[FIT] 取景轨迹 / 阶段日志进诊断——
//   「相机俯冲 / 二次飞行」类问题从轨迹一眼定位，不用再猜。
const pageLogs = [];
page.on('console', (m) => { pageLogs.push(`[${m.type()}] ${m.text()}`); if (m.type() === 'error') errs.push(m.text()); });
page.on('pageerror', (e) => { errs.push(String(e).slice(0, 200)); pageLogs.push(`[pageerror] ${String(e).slice(0, 200)}`); });

/** 取最大画布的 locator（demo 页右侧模型卡也含 canvas，必须挑主画布） */
async function mainCanvas() {
  const n = await page.locator('canvas').count();
  let best = 0; let bestArea = 0;
  for (let i = 0; i < n; i += 1) {
    const b = await page.locator('canvas').nth(i).boundingBox();
    const a = b ? b.width * b.height : 0;
    if (a > bestArea) { bestArea = a; best = i; }
  }
  return page.locator('canvas').nth(best);
}

const frames = {};
let sil = null;
let diag = null;
const shot = async (tag) => {
  const p = resolve(OUT_DIR, `dust-${tag}.png`);
  await (await mainCanvas()).screenshot({ path: p });
  frames[tag] = { path: p, ...analyze(p) };
};

try {
  await page.goto(DEMO, { waitUntil: 'domcontentloaded' });
  // ★ 放慢节奏抓帧：小模型（4MB SPZ）本地秒级加载，L2 微尘独占期可能只有 ~0.3s，
  //   正常速度下截图必然错过。节奏只影响时间轴，不影响观感指标本身。
  await page.evaluate(() => localStorage.setItem('wb:progressive-speed', '0.35'));
  // ★ 点径 sweep（审计用）：外部注入点径，量化『颗粒感 vs 覆盖』取舍曲线
  if (process.env.WB_DOT_JSON) {
    await page.evaluate((v) => localStorage.setItem('wb:skel-dot-tuning', v), process.env.WB_DOT_JSON);
  }
  await page.evaluate(() => new Promise((res) => {
    const r = indexedDB.deleteDatabase('wb-sil-cache');
    r.onsuccess = r.onerror = r.onblocked = () => res(null);
  }));
  await page.reload({ waitUntil: 'domcontentloaded' });
  if (URL_ARG) {
    await page.getByRole('textbox').first().fill(URL_ARG);
    await page.getByText('重新加载').first().click();
  } else {
    await page.getByText(MODEL).first().click();
  }

  const t0 = Date.now();
  let did = { l2: false, l3: false, fillMid: false, filled: false, l4: false, tex: false };
  let firstSilAt = 0;
  while (Date.now() - t0 < TIMEOUT_MS) {
    const s = await page.evaluate(() => ({
      sil: window.__silDebug ?? null, silMs: window.__silMs ?? null,
      ramp: window.__wbRamp ?? null, fill: window.__wbFill ?? null,
      text: document.body.innerText.slice(0, 2000),
    }));
    // L3「纹理浮现」层（PLY 独立阶段）：抓阶段起点（偏粗）与收尾（收细）两帧做对照 ——
    //   只有两帧的 grain 拉开，才能证明这一层「看得见」，而不是只打了一行日志。
    if (!did.tex && /纹理浮现/.test(s.text ?? '')) {
      did.tex = true;
      await shot('L3-tex-0');
      await page.waitForTimeout(450);
      await shot('L3-tex-1');
      await page.waitForTimeout(450);
      await shot('L3-tex-2');
    }
    // L2：剪影已上屏、第四层尚未真正上色（SPZ 秒级加载时独占期极短，故 k<0.2 即算纯净剪影帧）
    if (!did.l2 && s.silMs != null && (!s.ramp || (s.ramp.k ?? 0) < 0.2)
        && (!s.fill || (s.fill.k ?? 0) < 0.15)) {
      did.l2 = true;
      firstSilAt = Date.now();
      // ★ 等取景飞行落定再拍（2026-09-27 r10 教训）：剪影精化有 700ms 相机飞行，
      //   飞行中截薄膜帧 = 机位随机（r9/r10 同模型薄膜指标差一倍全是这个竞态）。
      //   门控 = [FIT] 剪影密集盒取景（SOG 精化）或 骨架自动取景（PLY 30% 早取景）
      //   出现后再等 750ms（飞行 700ms + 落定余量）；诚实文件无精化 → 1.2s 兜底。
      for (let i = 0; i < 12; i += 1) {
        if (pageLogs.some((l) => /剪影密集盒取景|骨架自动取景/.test(l))) break;
        await page.waitForTimeout(100);
      }
      await page.waitForTimeout(750);
      const s2 = await page.evaluate(() => ({ fill: window.__wbFill ?? null, ramp: window.__wbRamp ?? null }));
      if ((s2.fill?.k ?? 0) < 0.15 && (!s2.ramp || (s2.ramp.k ?? 0) < 0.2)) await shot('L2-dust');
      // ★ 再等薄膜稳定测落定帧；填充已启动（fill.k≥0.2）就不再是纯薄膜帧
      //   （小猫等小模型填充紧跟薄膜，曾抓到 彩%=43.6 的"伪薄膜帧"）→ 放弃补拍。
      await page.waitForTimeout(900);
      const s3 = await page.evaluate(() => ({ fill: window.__wbFill ?? null, ramp: window.__wbRamp ?? null }));
      if ((s3.fill?.k ?? 0) < 0.2 && (!s3.ramp || (s3.ramp.k ?? 0) < 0.25)) await shot('L2-settled');
    }
    // L3「彩色颗粒填充」层：填充已完成、真高斯泼溅还很少（ramp.k<0.25）——此时画面主体
    //   就是**彩色颗粒骨架**（L1 白薄膜已被真实色覆盖）。★ 不能用 fill.n/count 判：SOG 的
    //   骨架池上限 150 万 vs 源 597 万，薄膜期就已 reveal 60%+ → 会抓在薄膜尾段（误判）。
    if (!did.l3 && did.l2 && s.ramp && (s.ramp.k ?? 0) < 0.25) { did.l3 = true; await shot('L3-colored'); }
    // ★ L2 填满帧（用户定稿判据）：日志出现「已填满轮廓」即抓帧 —— 验证彩色微尘覆盖率 ≥80%
    if (!did.filled && /已填满轮廓/.test(s.text ?? '')) { did.filled = true; await shot('L2-filled'); }
    // L3「填充进行中」中段帧（水位 25%~80%）：证明填充是"渐进加密"而非一步铺满
    if (!did.fillMid && s.fill && (s.fill.k ?? 0) >= 0.25 && (s.fill.k ?? 0) <= 0.8) {
      did.fillMid = true;
      await shot('L3-fill-mid');
    }
    // L4：色彩高斯填充中段（放宽到 k≥0.3 —— 高倍速下渐现窗口极短，卡 0.5 会漏采）
    if (!did.l4 && s.ramp && (s.ramp.k ?? 0) >= 0.3 && !s.ramp.done) { did.l4 = true; await shot('L4-ramp50'); }
    if (s.ramp?.done) break;
    await page.waitForTimeout(100);
  }
  await shot('final');
  sil = await page.evaluate(() => window.__silDebug ?? null);
  // ★ 诊断留档：探针尾态 + demo 日志全文（加载卡在哪个阶段一眼可见，不必重跑）
  diag = await page.evaluate(() => ({
    silMs: window.__silMs ?? null,
    ramp: window.__wbRamp ?? null,
    fill: window.__wbFill ?? null,
    dot: window.__wbDot ?? null,
    dotFilm: window.__wbDotFilm ?? null,
    // ★ 统一轮廓标准探针（2026-09-27）：骨架完整度 / 像素覆盖（三格式同形，kind 区分）
    cov: window.__wbCov ?? null,
    text: document.body.innerText.slice(-4000),
  }));
  // ★ 真实渲染点径换算：世界点径 ×（截图轮廓像素对角线 ÷ 模型定标对角线）= 每颗尘的屏幕像素直径
  if (diag.dot && diag.dot.world > 0 && diag.dot.diag > 0) {
    const sil = frames['L2-settled'] ?? frames['L2-dust'];
    if (sil?.bbox) {
      const silPx = Math.hypot(sil.bbox[2] - sil.bbox[0], sil.bbox[3] - sil.bbox[1]);
      diag.dotPx = +((diag.dot.world / diag.dot.diag) * silPx).toFixed(3);
      diag.silPxDiag = Math.round(silPx);
    }
  }
  writeFileSync(resolve(OUT_DIR, 'dust-quality.json'), JSON.stringify({
    model: MODEL, url: URL_ARG || null, frames, sil, diag, errs,
    fitLogs: pageLogs.filter((l) => /\[FIT\]|SogsSplat|骨架先行|薄膜闭环|接管|取景/.test(l)),
  }, null, 2));
} catch (e) {
  errs.push(`SCRIPT: ${String(e).slice(0, 200)}`);
} finally {
  await browser.close();
}

// ★ 颗粒感判定帧选择（2026-09-27 定稿）：**纯薄膜帧优先**——settled 常混入填充期
//   colorize 真实色（西红柿实测 彩%=8.7 被标无效），判「无色微尘」必须用未被污染
//   的帧；两帧都纯时取更晚的 settled（取景更落定）。都污染时退回旧序并标无效。
const isPureFilm = (f) => f && f.coloredPct <= TH.l2ColoredMax && f.sat <= TH.l2SatMax;
const l2 = isPureFilm(frames['L2-settled']) ? frames['L2-settled']
  : isPureFilm(frames['L2-dust']) ? frames['L2-dust']
    : (frames['L2-settled'] ?? frames['L2-dust']);
const l4 = frames['L4-ramp50'];
const fin = frames.final;
let failed = 0;
const line = (name, pass, detail) => {
  if (!pass) failed += 1;
  console.log(`  ${pass ? '✓' : '✗'} ${name}${detail ? ` —— ${detail}` : ''}`);
};
// ★ 取景轨迹直出（2026-09-27）：[FIT] 行 = 每次相机取景的盒尺寸/落点，俯冲/二次飞行一眼可见
const fitLines = pageLogs.filter((l) => /\[FIT\]/.test(l));
if (fitLines.length) {
  console.log('\n■ 取景轨迹（console 镜像）');
  for (const l of fitLines) console.log(`  ${l.slice(0, 220)}`);
}
console.log(`\n■ 微尘颗粒观感验证 · ${MODEL}`);
console.log('  帧              cov%  innerCov%  uniCV  holes    sat  grain  彩%   均亮');
for (const [k, v] of Object.entries(frames)) {
  console.log(`    ${k.padEnd(14)}${String(v.cov).padStart(5)} ${String(v.innerCov).padStart(10)} ${String(v.uniCV).padStart(6)} ${String(v.holes).padStart(6)} ${String(v.sat).padStart(6)} ${String(v.grain).padStart(6)} ${String(v.coloredPct).padStart(5)} ${String(v.meanLum).padStart(6)}`);
}
if (l2) {
  line('L2 无色（微尘不抢第四层的色彩语义）', l2.sat <= TH.l2SatMax && l2.coloredPct <= TH.l2ColoredMax, `sat=${l2.sat} ≤ ${TH.l2SatMax} · 彩色像素占比=${l2.coloredPct}% ≤ ${TH.l2ColoredMax}%`);
  // ★ 帧有效性门控（2026-09-27）：小猫等小模型填充紧跟薄膜，曾抓到「彩%=40.9」的伪薄膜帧，
  //   用它判颗粒感会把结论带偏 —— 已上色的帧一律标记为无效，不计入通过/失败。
  const pure = l2.coloredPct <= TH.l2ColoredMax && l2.sat <= TH.l2SatMax;
  const tag = pure ? '' : '【无效帧·已上色，仅供参照】';
  line('L2 颗粒纹理（亮点+暗隙，非糊成连续亮面）', pure && l2.grain >= TH.l2GrainMin, `grain=${l2.grain} ≥ ${TH.l2GrainMin}${tag}`);
  line('L2 空间均匀（无成团/半边密）', pure && l2.uniCV <= TH.l2UniCvMax && l2.holes <= TH.l2HolesMax, `uniCV(仅计有微尘格)=${l2.uniCV} ≤ ${TH.l2UniCvMax} · 真空洞=${l2.holes} ≤ ${TH.l2HolesMax}${tag}`);
  line('L2 微尘填满轮廓', l2.innerCov >= TH.l2InnerCovMin, `innerCov=${l2.innerCov}% ≥ ${TH.l2InnerCovMin}%`);
  line('L2 亮度窗口（暗尘而非白霜）', pure && l2.meanLum >= TH.l2LumMin && l2.meanLum <= TH.l2LumMax,
    `均亮=${l2.meanLum} ∈ [${TH.l2LumMin}, ${TH.l2LumMax}]${tag}`);
  line('L2 密度（剪影点数 vs 轮廓像素）', true, `${sil?.n ?? '-'} 点 / ${((l2.bbox ? (l2.bbox[2] - l2.bbox[0] + 1) * (l2.bbox[3] - l2.bbox[1] + 1) : 0) * l2.innerCov / 100).toFixed(0)} 像素 ≈ ${(sil?.n && l2.bbox ? (sil.n / (((l2.bbox[2] - l2.bbox[0] + 1) * (l2.bbox[3] - l2.bbox[1] + 1)) * l2.innerCov / 100)).toFixed(2) : '-')} 点/像素`);
} else {
  line('L2 帧采集', false, '未捕获到 L2 帧');
}
// ★ L4 判据（避坑：绝对阈值对本身低饱和的模型会误判，如灰调房间）：
//   ① 必判「不得退化」——终态彩色占比与饱和度不低于 L2（颜色确实由第四层带来）；
//   ② 彩色模型的绝对锚定交给 SOG 彩色场景那一次运行（--model="SOG包 西红柿首富"）。
// ★★ 「A 方案」不变量（2026-09-27 用户定稿，比对图后确定）：
//   轮廓一旦完整，**全程不得退化** —— 每层是在完整轮廓上"加色彩/加纹理/加写实"，
//   不是重刷轮廓。此前第三层"骨架点径收细 ×0.75"会侵蚀覆盖（与 A 冲突，已改 TEXTURE_FINE=0）。
// ★★ 统一轮廓标准断言（2026-09-27）：门控结果直接进判据（此前只看日志、JSON 不留档）
if (diag.cov) {
  line('骨架完整度（统一标准 ≥80%）', diag.cov.skelCov >= 0.8,
    `${diag.cov.kind}: skelCov=${(diag.cov.skelCov * 100).toFixed(1)}% · pixCov=${(diag.cov.pixCov * 100).toFixed(1)}% · silPx=${diag.cov.silPx} · dotPx=${diag.cov.dotPx}`);
}
const fillF = frames['L2-filled'] ?? frames['L3-colored'];
if (fillF && fin) {
  line('层间轮廓不退化（A 方案铁律）', fin.innerCov >= fillF.innerCov - 5,
    `填充帧 innerCov=${fillF.innerCov}% → 终态 ${fin.innerCov}%（容差 -5%）`);
}
if (l4 && l2 && fin) {
  line('L4 色彩由第四层带来（终态相对 L2 不退化）', fin.coloredPct >= l2.coloredPct && fin.sat >= l2.sat - 2,
    `彩色像素 ${l2.coloredPct}% → ${fin.coloredPct}% · sat ${l2.sat} → ${fin.sat}`);
} else if (l4) line('L4 色彩浮现（第四层专属语义）', l4.sat >= TH.l4SatMin, `sat=${l4.sat} ≥ ${TH.l4SatMin}`);
else line('L4 帧采集', false, '未捕获到 L4 中段帧');
if (fin) line('终态画面成形', fin.innerCov >= 40, `innerCov=${fin.innerCov}%`);
const fatal = errs.filter((e) => !/favicon|AbortError|加载已中止/.test(e));
line('console 无 error', fatal.length === 0, fatal[0]?.slice(0, 140));

console.log(failed === 0 ? '\n✅ 微尘颗粒观感指标全绿' : `\n❌ ${failed} 项不达标（详见上方，截图在 test-artifacts/dust-*.png）`);
process.exit(failed === 0 ? 0 : 1);
