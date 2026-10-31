/**
 * verify-lod-pattern-closure.mjs —— LOD(octree/WGSL) 图案闭环回归闸门（单次运行）
 * =============================================================================================
 * ★ v2（2026-10-13）：补齐两条此前**完全没覆盖**的判据：
 *     ④ 四层阶段序列 L1 → L2 → L4（此前只验「切换有像素变化」，看不出层次）
 *     ⑤ 多图案**两两**差异（此前只测 random→radial 一对，其余图案不可区分也照样绿）
 *
 * 判据（P0 全绿才算闭环达标）：
 *   1. 注入生效：   iframe 内 __wbOctreeFx.state().patched === true 且 renderers > 0
 *   2. 注入编译通过：verify().compiledWithFx > 0（编译产物里真有 wbFxOn）
 *                   且 compiledWithoutFx === 0（没有「hybrid 模块却缺闸门」的漏注入）
 *   3. 粗层就绪闩锁：coarseReady === true（海报交接的前置）
 *   4. director 钩子已挂
 *   5. ★ 阶段序列：采样到的相位序列必须依次含 L1 → L2 → L4（顺序正确、无回退）
 *   6. ★ 多图案两两差异：random / sequential / radial / block 在**同一钉住水位**下
 *        两两截帧，像素平均绝对差的最小值 ≥ DIFF_THRESHOLD（默认 2%）
 *   7. 无 JS 运行时错误 / 无 shader 编译错误
 *
 * 用法：CARD_KEYWORD=石头 node tests/verify-lod-pattern-closure.mjs
 * 输出：PASS/FAIL 明细 + 退出码（非 0 = 不达标）
 *
 * ★ 注意：headless 为软渲染，**绝对秒数不可当真机结论**，只作结构/相对判据。
 *   SPEED 环境变量用于压缩四层节奏，让演出在验收时限内跑完（默认 6）。
 */
import { chromium } from 'playwright';
import { inflateSync } from 'node:zlib';

const KEYWORD = process.env.CARD_KEYWORD || '石头';
const WAIT_MS = Number(process.env.WAIT_MS || 60000);          // 等粗层闩锁
const PHASE_WAIT_MS = Number(process.env.PHASE_WAIT_MS || 60000); // 等四层跑完
// ★ 2026-10-13：比图案前先等瓦片增长沉降（否则截图差异=加载差异，误判图案相同）
const SETTLE_WAIT_MS = Number(process.env.SETTLE_WAIT_MS || 2500);
const SETTLE_TIMEOUT_MS = Number(process.env.SETTLE_TIMEOUT_MS || 45000);
const PHASE_STEP_MS = Number(process.env.PHASE_STEP_MS || 120);
const FREEZE = Number(process.env.FREEZE || 0.6);    // 图案对比时钉住的整体显形水位
const PATTERN_WAIT_MS = Number(process.env.PATTERN_WAIT_MS || 4500);
const DIFF_THRESHOLD = Number(process.env.DIFF_THRESHOLD || 0.02);   // 2% 像素平均绝对差
const SPEED = Number(process.env.SPEED || 6);                 // 四层节奏压缩（软渲染用）
const PATTERNS = (process.env.PATTERNS || 'random,sequential,radial,block').split(',');

const logs = [];
const errors = [];
let fail = 0;
function check(name, ok, detail) {
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`);
  if (!ok) fail++;
  return ok;
}

// ── PNG 解码（Playwright 输出 8bit RGBA/RGB；够用于像素级 diff）─────────────
function decodePNG(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not png');
  let pos = 8, width = 0, height = 0, bitDepth = 0, colorType = 0;
  const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (bitDepth !== 8) throw new Error('unsupported bitDepth=' + bitDepth);
  const ch = ({ 0: 1, 2: 3, 4: 2, 6: 4 })[colorType];
  if (!ch) throw new Error('unsupported colorType=' + colorType);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * ch;
  const out = Buffer.alloc(height * stride);
  let rp = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[rp++];
    const line = raw.subarray(rp, rp + stride); rp += stride;
    const prev = y > 0 ? out.subarray((y - 1) * stride, y * stride) : null;
    const cur = out.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? cur[x - ch] : 0;
      const b = prev ? prev[x] : 0;
      const c = (prev && x >= ch) ? prev[x - ch] : 0;
      let v = line[x];
      if (filter === 1) v = (v + a) & 255;
      else if (filter === 2) v = (v + b) & 255;
      else if (filter === 3) v = (v + ((a + b) >> 1)) & 255;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v = (v + (pa <= pb && pa <= pc ? a : (pb <= pc ? b : c))) & 255;
      } else if (filter !== 0) throw new Error('bad filter ' + filter);
      cur[x] = v;
    }
  }
  return { width, height, ch, data: out };
}

/** 像素平均绝对差（RGB 三通道，归一化到 0~1） */
function meanAbsDiff(a, b) {
  if (!a || !b) return NaN;
  if (a.width !== b.width || a.height !== b.height) throw new Error('size mismatch');
  const n = a.width * a.height;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const ia = i * a.ch, ib = i * b.ch;
    sum += Math.abs(a.data[ia] - b.data[ib]);
    sum += Math.abs(a.data[ia + 1] - b.data[ib + 1]);
    sum += Math.abs(a.data[ia + 2] - b.data[ib + 2]);
  }
  return sum / (n * 3) / 255;
}

/** 平均亮度（0~1），用于黑屏体检 */
function meanLuma(a) {
  const n = a.width * a.height;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const p = i * a.ch;
    sum += 0.299 * a.data[p] + 0.587 * a.data[p + 1] + 0.114 * a.data[p + 2];
  }
  return sum / n / 255;
}

const b = await chromium.launch({
  headless: true,
  args: ['--enable-unsafe-webgpu', '--use-angle=swiftshader',
         '--enable-features=WebGPUAllowUnsafeAPIs', '--disable-http-cache'],
});
const page = await b.newPage({ viewport: { width: 1100, height: 700 } });
page.on('console', (m) => { logs.push(m.text()); if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(3500);

const card = page.locator('.showcase-card', { hasText: KEYWORD }).first();
if ((await card.count()) === 0) {
  console.log('❌ 未找到卡片（KEYWORD=' + KEYWORD + '）');
  await b.close();
  process.exit(2);
}
await card.scrollIntoViewIfNeeded();
await card.click();
await page.waitForSelector('.sg-modal-iframe', { timeout: 20000 });

// 压缩四层节奏（软渲染下让演出在验收时限内跑完；真机默认 1）
await page.evaluate((sp) => {
  const w = document.querySelector('.sg-modal-iframe')?.contentWindow;
  if (w && w.__wbOctreeFx && typeof w.__wbOctreeFx.setSpeed === 'function') w.__wbOctreeFx.setSpeed(sp);
}, SPEED).catch(() => {});

const fh = await page.$('.sg-modal-iframe');

/** 读 iframe 内 m27 状态（同源直查，权威） */
async function readFx() {
  try {
    return await fh.evaluate((el) => {
      const w = el.contentWindow;
      return (w && w.__wbOctreeFx && w.__wbOctreeFx.state) ? w.__wbOctreeFx.state() : null;
    });
  } catch (e) { return null; }
}
async function readVerify() {
  try {
    return await fh.evaluate((el) => {
      const w = el.contentWindow;
      return (w && w.__wbOctreeFx && w.__wbOctreeFx.verify) ? w.__wbOctreeFx.verify() : null;
    });
  } catch (e) { return null; }
}
async function setPattern(key) {
  await page.evaluate((k) => {
    const w = document.querySelector('.sg-modal-iframe')?.contentWindow;
    if (w && w.__wbOctreeFx) w.__wbOctreeFx.apply(k);
  }, key).catch(() => {});
}
async function freeze(p) {
  await page.evaluate((v) => {
    const w = document.querySelector('.sg-modal-iframe')?.contentWindow;
    if (w && w.__wbOctreeFx) w.__wbOctreeFx.setProgress(v);
  }, p).catch(() => {});
}
async function shotPng() {
  // ★ 2026-10-13：headless 软渲染下主线程常被瓦片解析/排序占满 ⇒ 默认截图会
  //   等待"稳定帧"直到 30s 超时。这里改为 **不等待动画帧**（animations:'allow'）
  //   并放宽 timeout，保证脚本可重复执行（脚本自身不能成为闸门假红）。
  return await page.screenshot({ type: 'png', timeout: 60000, animations: 'allow' });
}

// ── 阶段 1：等粗层闩锁，同时采集相位序列 ────────────────────────────────────
let st = null;
const phaseSeq = [];
const t0 = Date.now();
let coarseAt = null;
while (Date.now() - t0 < WAIT_MS) {
  st = await readFx();
  if (st) {
    const ph = st.phase;
    if (ph && (phaseSeq.length === 0 || phaseSeq[phaseSeq.length - 1] !== ph)) phaseSeq.push(ph);
    if (!coarseAt && st.coarseReady) coarseAt = Date.now() - t0;
  }
  if (st && st.patched && st.coarseReady) break;
  await page.waitForTimeout(400);
}

// ── 阶段 1.5：等“瓦片停止增长”再比图案 ────────────────────────────────────
// ★ 2026-10-13：原实现一进 L4 就立刻连拍 4 张 —— 但此时瓦片仍在持续落盘，
//   每张截图的差异主要来自「新加载的点」，而非图案本身 ⇒ 出现
//   “radial vs block 0.00%” 这种被加载污染的根因性误判。
//   ⇒ 先等 count 稳定 SETTLE_WAIT_MS，再逐图案钉住同一水位截图。
async function waitSettle() {
  const t = Date.now();
  let last = -1, stableSince = Date.now();
  while (Date.now() - t < SETTLE_TIMEOUT_MS) {
    const s = await readFx();
    const c = s ? s.count : -1;
    if (c !== last) { last = c; stableSince = Date.now(); }
    else if (Date.now() - stableSince >= SETTLE_WAIT_MS) break;
    await page.waitForTimeout(400);
  }
  console.log('瓦片增长沉降: count=' + last
    + '（稳定 ' + SETTLE_WAIT_MS + 'ms）');
}
await waitSettle();

// ── 阶段 2：继续采集直到 L4（或超时）──────────────────────────────────────
const t1 = Date.now();
while (Date.now() - t1 < PHASE_WAIT_MS) {
  const s = await readFx();
  if (s) {
    const ph = s.phase;
    if (ph && (phaseSeq.length === 0 || phaseSeq[phaseSeq.length - 1] !== ph)) phaseSeq.push(ph);
    if (ph === 'L4') break;
  }
  await page.waitForTimeout(PHASE_STEP_MS);
}

const verify = await readVerify();
const stAfter = await readFx();

console.log('\n===== LOD 图案闭环验收（v2）=====');
console.log('粗层闩锁时刻:', coarseAt === null ? '未闩锁' : coarseAt + 'ms');
console.log('相位采样序列:', phaseSeq.join(' → ') || '(空)');
console.log('verify():', JSON.stringify(verify));

// 1. 注入生效
check('1. WGSL 注入生效 (patched=true)', !!(stAfter && stAfter.patched),
  stAfter ? 'renderers=' + stAfter.renderers + ' count=' + stAfter.count : 'no state');

// 2. 注入真的编进 GPU（回读校验，验收 C 的硬证据）
const compiledOk = !!(verify && verify.compiledWithFx > 0);
const noSilentLoss = !!(verify && verify.compiledWithoutFx === 0);
check('2a. 编译产物含注入代码 (compiledWithFx>0)', compiledOk,
  verify ? 'withFx=' + verify.compiledWithFx : '-');
check('2b. 无静默漏注入 (compiledWithoutFx=0)', noSilentLoss,
  verify ? 'withoutFx=' + verify.compiledWithoutFx : '-');
check('2c. 无 WGSL 编译错误 / 未回滚', !!(verify && verify.compileErrors === 0 && !verify.reverted),
  verify ? 'errors=' + verify.compileErrors + ' reverted=' + verify.reverted + ' ' + (verify.lastCompileError || '') : '-');

// 3. 粗层闩锁
check('3. 粗层就绪闩锁 (coarseReady=true)', !!(stAfter && stAfter.coarseReady),
  stAfter ? 'center=' + (stAfter.center ? 'ok' : 'null') : '-');

// 4. director 钩子
check('4. director 钩子已挂 (dir=ok)', !!(stAfter && stAfter.directorHooked));

// 5. ★ 四层阶段序列 L1 → L2 → L4
const iL1 = phaseSeq.indexOf('L1');
const iL2 = phaseSeq.indexOf('L2');
const iL4 = phaseSeq.indexOf('L4');
check('5a. 采样到 L1 微尘相位', iL1 !== -1, 'seq=' + phaseSeq.join(','));
check('5b. 采样到 L2 填充相位（且在 L1 之后）', iL2 !== -1 && iL2 > iL1,
  `iL1=${iL1} iL2=${iL2}`);
check('5c. 采样到 L4 终态相位（且在 L2 之后）', iL4 !== -1 && iL4 > iL2,
  `iL2=${iL2} iL4=${iL4}`);
check('5d. 终态水位=1（满量）', !!(stAfter && Math.abs(stAfter.progress - 1) < 1e-6),
  stAfter ? 'progress=' + stAfter.progress : '-');
check('5e. 终态原尺寸/原色 (skelScale=1, tone=1, colorMix=1)',
  !!(stAfter && Math.abs(stAfter.skelScale - 1) < 1e-6
       && Math.abs(stAfter.tone - 1) < 1e-6
       && Math.abs(stAfter.colorMix - 1) < 1e-6),
  stAfter ? `skelScale=${stAfter.skelScale} tone=${stAfter.tone} colorMix=${stAfter.colorMix}` : '-');

// 6. ★ 多图案两两差异（同一钉住水位 ⇒ 只比图案、不比时间）
const shots = {};
for (const p of PATTERNS) {
  await setPattern(p);
  await freeze(FREEZE);
  await page.waitForTimeout(PATTERN_WAIT_MS);
  const buf = await shotPng();
  shots[p] = decodePNG(buf);
  const s = await readFx();
  console.log(`   · 图案 ${p}: mode=${s && s.mode} modeKey=${s && s.modeKey} progress=${s && Number(s.progress).toFixed(3)} luma=${meanLuma(shots[p]).toFixed(4)}`);
}

console.log('\n--- 两两像素差异矩阵（阈值 ' + (DIFF_THRESHOLD * 100).toFixed(0) + '%）---');
let minDiff = Infinity, minPair = '';
for (let i = 0; i < PATTERNS.length; i++) {
  for (let j = i + 1; j < PATTERNS.length; j++) {
    const a = PATTERNS[i], c = PATTERNS[j];
    let d;
    try { d = meanAbsDiff(shots[a], shots[c]); } catch (e) { d = NaN; }
    const pct = Number.isFinite(d) ? (d * 100).toFixed(2) + '%' : 'n/a';
    const ok = Number.isFinite(d) && d > DIFF_THRESHOLD;
    console.log(`   ${ok ? '✅' : '❌'} ${a} vs ${c}: ${pct}`);
    if (Number.isFinite(d) && d < minDiff) { minDiff = d; minPair = a + ' vs ' + c; }
    if (!ok) fail++;
  }
}
check('6. 所有图案两两视觉可区分（最小差异 > 阈值）', minDiff > DIFF_THRESHOLD,
  `min=${(minDiff * 100).toFixed(2)}% (${minPair})`);

// 7. 无错误
check('7. 无 JS/着色器错误', errors.length === 0, errors.slice(0, 3).join(' | '));

console.log(`\n${fail === 0 ? '🎉 闭环达标（PASS）' : `⚠️ 不达标（FAIL ×${fail}）`}`);
await b.close();
process.exit(fail === 0 ? 0 : 1);
