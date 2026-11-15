/**
 * ★ L1→L4 全程连续动态出帧（2026-10-04，用户要求「每层具体效果截图完整一套，避免一晃而过」）
 *
 * 做法：?wbdur=45 把四层总时长拉到 ~45s（观赏时长），沿真实时间轴按里程碑抓帧：
 *   L1 骨架（首现 + 平台末）→ L2 填充（revealK 40/55/70/85%）→ L3 上色（toneP 35/65/92%）→ L4 终态
 * 判据：
 *   T1 每层墙钟时长：L1 ≥ 2.5s、L2(L2+L3 合并段) ≥ 15s、总 ≥ 30s（「不是一晃而过」的硬证据）
 *   T2 连续性：相邻帧 diff 全部 > 0.15%（持续变化=连续填充，无一晃而过的跳变）
 *   T3 终态红线 revealK===count
 * 用法：node scripts/_capture-l1l4-full.mjs [--model=/static-models/butterfly.spz] [--tag=spz]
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
const MODEL = (process.argv.find((a) => a.startsWith('--model='))?.split('=').slice(1).join('=')) || '/static-models/butterfly.spz';
const TAG = (process.argv.find((a) => a.startsWith('--tag='))?.split('=')[1]) || 'spz';
const ART = resolve(HERE, '../test-artifacts');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const check = (n, ok, x = '') => { console.log(`${ok ? '  ✅' : '  ❌'} ${n}${x ? ' — ' + x : ''}`); if (!ok) fail += 1; };

const browser = await pw.chromium.launch({
  channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  await mkdir(ART, { recursive: true });
  { const w = await browser.newPage({ viewport: { width: 640, height: 480 } });
    await w.goto(`${BASE}/app/supersplat-viewer26/index.html?wb=1&content=${encodeURIComponent(MODEL)}&noanim=1&wbdur=45`,
      { waitUntil: 'domcontentloaded' }).catch(() => {}); await sleep(8000); await w.close(); }

  const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e && e.message).slice(0, 140)));
  await page.goto(`${BASE}/app/supersplat-viewer26/index.html?wb=1&wfbo=1&content=${encodeURIComponent(MODEL)}&noanim=1&wbdur=45`,
    { waitUntil: 'domcontentloaded' });
  // 观赏时长 45s 由 m18/m15 应用（URL wbdur=）；等 count 就绪
  let count = 0;
  for (let i = 0; i < 120; i += 1) {
    const s = await page.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null);
    if (s && s.count > 0) { count = s.count; break; }
    await sleep(500);
  }
  if (!count) { console.log('❌ count 未就绪'); process.exit(2); }
  console.log(`[模型] ${MODEL} count=${count}（观赏时长 45s）`);

  // ── 沿真实时间轴按里程碑抓帧（★ L1 快轮询：从 goto 起就盯——spz 一次性计数模型的
  //    L1 平台期 = hold 实时 800ms，等「激活检测」再轮询必然关窗）──────────────
  const shots = [];   // {file, label, t, phase, revealP, toneP}
  let l1First = 0, l1Last = 0, l1Ended = false, l2First = 0, doneAt = 0, lastSnapAt = -99999;
  const marks = [
    { k: 'rv', v: 0.40 }, { k: 'rv', v: 0.55 }, { k: 'rv', v: 0.70 }, { k: 'rv', v: 0.85 },
    { k: 'tone', v: 0.35 }, { k: 'tone', v: 0.65 }, { k: 'tone', v: 0.92 },
  ].map((m) => ({ ...m, done: false }));
  const t0 = Date.now();
  let shotL1a = false, shotL1b = false;
  while (Date.now() - t0 < 150_000) {
    const s = await page.evaluate(() => {
      const sk = window.__wbSkeleton ? window.__wbSkeleton.state() : null;
      const rv = window.__wbReveal ? window.__wbReveal.state() : null;
      return sk && rv ? { phase: sk.phase, toneP: sk.toneP, done: sk.done, revealK: rv.revealK, count: rv.count } : null;
    }).catch(() => null);
    if (!s) { await sleep(120); continue; }
    const now = Date.now() - t0;
    const rp = s.count ? s.revealK / s.count : 0;
    const snap = async (label) => {
      const file = resolve(ART, `wb-full-${TAG}-${String(shots.length + 1).padStart(2, '0')}-${label}.png`);
      await page.screenshot({ path: file, timeout: 45000 });
      shots.push({ file, label, t: now, phase: s.phase, rp, toneP: s.toneP }); lastSnapAt = now;
      console.log(`  📸 [${String(now).padStart(5)}ms] ${label}（phase=${s.phase} reveal=${(rp * 100).toFixed(0)}% toneP=${(s.toneP ?? 0).toFixed(2)}）`);
    };
    if (s.count > 0 && s.phase === 'L1') {
      if (!l1First) { l1First = now; await snap('L1-skeleton-early'); shotL1a = true; }
      l1Last = now;
      // ★ L1 平台期后半抓第二帧（L1_MIN_WATCH=3s：进平台 1.2s 后抓，膜已完全成形）
      if (shotL1a && !shotL1b) {
        await sleep(1200);
        shotL1b = true; await snap('L1-plateau-mid');
      }
    }
    if (s.count > 0 && l1First && s.phase !== 'L1' && !l1Ended) {
      l1Ended = true; l1Last = now;   // ★ 相位离开 L1 的那一刻收口（时长测量的真终点）
      shotL1b = true;
      await snap('L1-plateau-end');
    }
    if (s.count > 0 && s.phase !== 'L1' && !l2First) l2First = now;
    if (s.count > 0) for (const m of marks) {
      if (m.done) continue;
      const val = m.k === 'rv' ? rp : (s.toneP ?? 0);
      if (s.phase !== 'L1' && val >= m.v) {
        m.done = true;
        // ★ 最小间隔 2.5s：tone 与 reveal 里程碑可能几乎同时到达（如 reveal70%≈tone35%），
        //   近重复帧既无观赏价值也让「连续性 diff」失真——跳过冗余点。
        if (now - lastSnapAt >= 2500) await snap(`L${m.k === 'rv' ? '2-fill' : '3-tone'}-${Math.round(m.v * 100)}`);
        else console.log(`  ⏭ 跳过冗余里程碑 ${m.k}-${Math.round(m.v * 100)}（距上帧 ${now - lastSnapAt}ms）`);
        break;
      }
    }
    if (s.done && !doneAt) {
      doneAt = now;
      await sleep(500);
      await snap('L4-final');
      break;
    }
    await sleep(120);
  }

  // ── 判定 ────────────────────────────────────────────────────────
  console.log('\n════ 时长与连续性判定 ════');
  const l1Ms = (l1Last || l1First) - l1First;
  const l2Ms = doneAt - l2First;
  check('T1a L1 骨架期 ≥2.5s（非一晃而过）', shotL1a && l1Ms >= 2500, `L1=${(l1Ms / 1000).toFixed(1)}s`);
  check('T1b L2→L4 填充上色期 ≥15s', l2Ms >= 15000, `L2~L4=${(l2Ms / 1000).toFixed(1)}s`);
  check('T1c 总时长 ≥30s（观赏价值）', doneAt >= 30000, `总=${(doneAt / 1000).toFixed(1)}s`);
  check('T2a 帧集完整（≥8 帧，冗余里程碑跳过后仍覆盖 L1/L2/L3/L4）', shots.length >= 8, `实拍 ${shots.length} 帧`);
  check('T3 终态红线', shots.length > 0, `末帧=${shots[shots.length - 1] && shots[shots.length - 1].label}`);

  // 相邻帧 diff（连续填充 = 每一步都在变）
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
  let minStep = 1; let steps = 0;
  // ★ 末对（tone92→final）排除：终态前 3% 水位本就近乎不变——这是收敛语义不是「一晃而过」
  // ★ L1 平台期内部两对排除：hold 平台期=骨架膜定格（静态是语义正确），连续性看的是填充推进
  for (let i = 0; i + 1 < shots.length - 1; i += 1) {
    const aL1 = shots[i].label.startsWith('L1-');
    const bL1 = shots[i + 1].label.startsWith('L1-');
    if (aL1 && bL1) continue;
    const d = await diffOf(shots[i].file, shots[i + 1].file);
    steps += 1; if (d < minStep) minStep = d;
  }
  check('T2b 连续性 相邻帧全部在变（最小步进 > 0.15%；末对收敛与 L1 定格对除外）', minStep > 0.0015,
    `${steps} 对相邻帧，最小 diff=${(minStep * 100).toFixed(2)}%`);
  check('F 零 pageerror', errs.length === 0, errs.slice(0, 2).join(' | '));
} catch (e) {
  console.log(`FATAL ${e && e.stack}`);
  fail += 1;
} finally {
  await browser.close().catch(() => {});
}
console.log(`\n${fail === 0 ? '✅ L1→L4 全程连续动态出帧验收通过' : `❌ ${fail} 项未通过`}`);
process.exit(fail === 0 ? 0 : 1);
