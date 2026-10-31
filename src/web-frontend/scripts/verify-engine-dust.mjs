#!/usr/bin/node
/**
 * 引擎（PlayCanvas viewer26）四层渐进 · 微尘相同模型同口径出帧
 *
 * 目的：加载与 demo 基准**同模型同字节**的 butterfly.spz，在四层动画各相位截图，
 * 供 verify-dust-quality.mjs --img= 用 dust-metrics 同公式算指标，
 * 与 demo 基准（dust-L2-dust.png 膜区中位 120 / grain 0.545 / cov 36）对比。
 *
 * ★ 抓帧铁律（2026-09-30 定稿，踩坑三次的教训）：
 *   1. 必须走 compositor 的 page.screenshot——页面内 rAF+drawImage 在
 *      preserveDrawingBuffer=false 下读到未合成黑帧（动画中必黑）。
 *   2. L1 仅 ~1.3s，而 page.screenshot 从「检测到相位」到「实际成像」有 1~2s
 *      合成器延迟 ⇒ 直接抓永远落在 L2（前几轮「纯灰白帧」实为暗色填充帧）。
 *      ⇒ 激活后立刻 setSpeed(0.1) 把 L1 拉长到 ~13s，延迟被时间轴吸收；
 *        膜帧抓完 setSpeed(2) 快进，L2/L4 按真实节奏走完。
 *   3. 抓帧时机用 el ≥ 0.75×l1Ms 门控（L1 前段显形未完 = 假稀疏）。
 *
 * 用法：
 *   node src/web-frontend/scripts/verify-engine-dust.mjs
 *   node src/web-frontend/scripts/verify-engine-dust.mjs --model=/app/models/butterfly.spz
 */
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8000';
const MODEL = (process.argv.find((a) => a.startsWith('--model='))?.split('=').slice(1).join('='))
  || '/app/models/butterfly.spz';
const PAGE_URL = `${BASE}/app/supersplat-viewer26/index.html`
  + `?content=${encodeURIComponent(MODEL)}&noui=1&aa=0&wb=1`;
const OUT_DIR = resolve('test-artifacts');
mkdirSync(OUT_DIR, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 抓主 canvas → PNG（走 compositor 的 page.screenshot，避开 WebGL preserveDrawingBuffer
 *  竞态：动画进行中 rAF 内 drawImage 读到的 drawing buffer 尚未合成 ⇒ 全黑；
 *  page.screenshot 读已合成画面，对动画中任意帧可靠。swiftshader 软件渲染下不超时。 */
async function grabPNG(page, path) {
  try {
    await page.screenshot({ path, type: 'png', timeout: 60000 });
    return true;
  } catch (e) {
    console.log(`  grab 失败: ${String(e).slice(0, 100)}`);
    return false;
  }
}

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});

try {
  // ── 0. 预热页（消耗「首个页面全黑」假象）──
  {
    const pw = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await pw.goto(PAGE_URL, { waitUntil: 'domcontentloaded' });
    await sleep(9000);
    await pw.close();
    console.log('[warmup] 已丢弃（消耗首页面全黑假象）');
  }

  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errs = [];
  page.on('console', (m) => {
    const t = m.text();
    if (m.type() === 'error') errs.push(t);
    if (t.includes('[wb:')) console.log(`  引擎 : ${t}`);
  });
  page.on('pageerror', (e) => errs.push(String(e)));

  await page.goto(PAGE_URL, { waitUntil: 'domcontentloaded' });

  // ── 1.0 放慢必须赶在 count 标定**之前**（2026-10-04 修「L1 膜帧永远抓不到」）：
  //   L1 只有 1.33s（speed=1）且从 count 标定即开跑；等「count 就绪」再放慢时 L1 早演完了。
  //   m15 在标定前就存在 ⇒ 此刻预设 durationLocked + speed=0.1，标定后时间轴即按 0.1× 走。
  await page.evaluate(() => {
    const trySlow = () => {
      const sk = window.__wbSkeleton;
      if (!sk || typeof sk.setSpeed !== 'function') { setTimeout(trySlow, 100); return; }
      sk.setDuration?.(120);   // 上用户锁（durationLocked ⇒ m18 压缩让位）
      sk.setSpeed(0.1);
    };
    trySlow();
  });

  // ── 1. 四层 + 模型激活（★ 轮询 150ms；L1 平台期是实时 800ms，粗轮询必然错过膜帧窗）──
  console.log('\n── 1. 四层激活 + 模型加载 ──');
  let ok = false;
  let l1FirstAt = 0;
  let shotFilm = false;
  for (let i = 0; i < 400; i += 1) {
    const s = await page.evaluate(() => (window.__wbSkeleton ? window.__wbSkeleton.state() : null)).catch(() => null);
    const rv = await page.evaluate(() => (window.__wbReveal ? window.__wbReveal.state() : null)).catch(() => null);
    if (s && s.installed && rv && rv.count > 0) ok = true;
    // ★ 膜帧抓在 hold 平台期（m15 语义：count 到齐即释放且 t0 回卷，'L1+el≥0.75×l1Ms' 状态
    //   不存在；L1 观感 = 进入 L1 相位后的灰色微尘生长段，窗口≈800ms 实时 ⇒ 150ms 轮询 + 350ms 抓）
    if (s && s.phase === 'L1') {
      if (!l1FirstAt) l1FirstAt = Date.now();
      if (ok && !shotFilm && Date.now() - l1FirstAt > 350) {
        shotFilm = true;
        const okG = await grabPNG(page, resolve(OUT_DIR, 'dust-engine-film.png'));
        console.log(`  ✅ L1 纯灰白微尘帧 captured=${okG}（hold 平台期 skelK=${s.skelK}）`);
        await page.evaluate(() => window.__wbSkeleton?.setSpeed?.(2));   // 提速快进 L2/L4
        console.log('  ✅ 时间轴已提速 ×2（L2/L4 快进）');
      }
    }
    if (ok && (shotFilm || (s && s.phase !== 'L1'))) break;   // 膜帧到手或已过 L1 ⇒ 放行
    await sleep(150);
  }
  if (!ok) {
    console.log('  ❌ 四层未激活或模型未加载（__wbSkeleton.installed / __wbReveal.count 未就绪）');
    const dbg = await page.evaluate(() => ({
      skel: window.__wbSkeleton ? window.__wbSkeleton.state() : 'none',
      reveal: window.__wbReveal ? window.__wbReveal.state() : 'none',
    })).catch(() => null);
    console.log('  debug:', JSON.stringify(dbg));
    errs.slice(0, 6).forEach((e) => console.log(`  err: ${e.slice(0, 160)}`));
    await browser.close();
    process.exit(2);
  }
  console.log('  ✅ 四层已激活，count 就绪');

  // ── 1.5 放慢时间轴（抓帧铁律 ②）：激活即刻 ×0.1，el=(now-t0)×speed 时间轴回卷进 L1，
  //      L1 从 1.3s 拉长到 ~13s，检测→成像延迟被吸收。膜帧到手后 ×2 快进跑完 L2/L4。
  // ★ 2026-10-04 补 durationLocked：m18 的「数据到齐压缩」（下限已抬到 12s）会在 ~3-4s 后
  //   setSpeed 覆盖这里的 0.1 ⇒ L1 被压回亚秒级、膜帧永远抓不到（连续两轮复现）。
  //   先 setDuration 上用户锁（durationLocked ⇒ m18 让位），再放慢，顺序不能反。
  await page.evaluate(() => {
    window.__wbSkeleton?.setDuration?.(120);   // 上锁（值无谓，只为 durationLocked=true）
    window.__wbSkeleton?.setSpeed?.(0.1);
  });
  console.log('  ✅ 时间轴已放慢 ×0.1 + m18 已锁（L1 ≈13s，供膜帧可靠成像）');

  // ── 2. 追踪四层相位出帧 ──
  //    L1 膜帧：el ≥ 0.75×l1Ms 时抓（前段显形未完 = 假稀疏）；
  //    L3 写实帧：tone ≥ 0.95（填充近满）；终态：done 后等 400ms（防 React/HUD 竞态）。
  console.log('\n── 2. 追踪四层相位出帧 ──');
  let shotL3 = false, shotFinal = false;
  const diag = [];
  const t0 = Date.now();
  while (Date.now() - t0 < 180_000) {
    const s = await page.evaluate(() => (window.__wbSkeleton ? window.__wbSkeleton.state() : null)).catch(() => null);
    if (!s) { await sleep(80); continue; }
    diag.push({ t: Date.now() - t0, phase: s.phase, tone: s.tone, colorMixToneP: s.toneP, el: s.el, skelK: s.skelK, done: s.done });

    // ★ L3 写实帧：必须在 L2 相位内等 toneP（色调进度）≥0.85。
    //   ⚠ 旧闸门 `(s.tone ?? 0) >= 0.95` 是 bug：L1 期 tone 恒 1.0（骨架原色）⇒
    //     L3 帧永远被抓在 L1 早段（实测 16:20 轮 L3 帧 cov=1.7，实为稀疏尘埃帧）。
    if (!shotL3 && s.phase === 'L2' && (s.toneP ?? 0) >= 0.85) {
      shotL3 = true;
      await grabPNG(page, resolve(OUT_DIR, 'dust-engine-L3.png'));
      console.log(`  ✅ L3 写实帧 captured (toneP=${s.toneP?.toFixed(2)})`);
    }
    if (s.done && !shotFinal) {
      shotFinal = true;
      await sleep(400);
      await grabPNG(page, resolve(OUT_DIR, 'dust-engine-final.png'));
      console.log('  ✅ 终态满模帧 captured');
      break;
    }
    await sleep(80);
  }
  if (!shotFilm) console.log('  ⚠️ 未捕获到 L1 膜帧（动画过快或相位未经过 L1）');
  if (!shotFinal) console.log('  ⚠️ 未捕获到终态帧（180s 超时）');

  writeFileSync(resolve(OUT_DIR, 'dust-engine.json'),
    JSON.stringify({ model: MODEL, pageUrl: PAGE_URL, errs, diag: diag.slice(-40) }, null, 2));
  const fatal = errs.filter((e) => !/favicon|AbortError|加载已中止/.test(e));
  console.log(fatal.length === 0 ? '\n✅ 引擎出帧完成（无 console error）' : `\n⚠️ ${fatal.length} 条 console error`);
  await browser.close();
  process.exit(shotFilm ? 0 : 3);
} catch (e) {
  console.error('FATAL', e);
  await browser.close();
  process.exit(9);
}
