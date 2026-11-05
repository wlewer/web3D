/**
 * 测试稳定性助手（解决"打开晃一下就退出""面板挡住画面""帧率没稳定就取数"三个问题）
 * ---------------------------------------------------------------------------
 * 1. openMaximized()  ：用**最大化窗口 + 视口=窗口**，不再用固定小视口（否则画面被裁/四周留黑）
 * 2. hudOff / quiet   ：默认给页面加 ?hud=0，把指标/参数面板全部隐藏，画面不被遮挡
 * 3. waitStableFps()  ：等帧率**真正稳定**（连续 3 个窗口波动 ≤10%）才采样，返回中位数与样本
 * 4. dwell()          ：采样后仍停留一段时间（默认 3s），避免"打开即关"导致数据偏乐观
 */

/** 最大化打开一个页面（视口 = 窗口尺寸；不再固定 1000×640） */
export async function openMaximized(browser, { url, width, height, extraParams = '' }) {
  const page = await browser.newPage({ viewport: null });
  const u = new URL(url);
  // 隐藏 HUD/面板，避免遮挡画面
  if (!u.searchParams.has('hud')) u.searchParams.set('hud', '0');
  if (extraParams) {
    const ex = new URLSearchParams(extraParams);
    for (const [k, v] of ex) u.searchParams.set(k, v);
  }
  await page.goto(u.toString(), { waitUntil: 'domcontentloaded', timeout: 180_000 });
  if (width && height) await page.setViewportSize({ width, height }).catch(() => {});
  return page;
}

/** 等帧率稳定：连续 3 个窗口（每个 winMs）波动 ≤ tol，返回 {fpsMedian, fpsBest, samples, waitedMs} */
export async function waitStableFps(page, { winMs = 900, tol = 0.1, maxWaitMs = 40_000, keep = 5 } = {}) {
  const t0 = Date.now();
  const samples = [];
  let stableRun = 0;
  while (Date.now() - t0 < maxWaitMs) {
    const v = await page.evaluate(async (ms) => {
      const d = window.__splatDemo;
      if (!d) return null;
      const f1 = d.frames;
      const t1 = performance.now();
      await new Promise((r) => setTimeout(r, ms));
      return (d.frames - f1) / ((performance.now() - t1) / 1000);
    }, winMs);
    if (v == null) break;
    samples.push(+v.toFixed(1));
    if (samples.length >= 2) {
      const a = samples[samples.length - 1];
      const b = samples[samples.length - 2];
      const rel = Math.abs(a - b) / Math.max(1e-6, Math.max(a, b));
      stableRun = rel <= tol ? stableRun + 1 : 0;
    }
    if (stableRun >= 2) break; // 连续 3 个窗口相对波动 ≤10%
  }
  const tail = samples.slice(-keep).sort((a, b) => a - b);
  return {
    samples,
    waitedMs: Date.now() - t0,
    fpsMedian: tail.length ? tail[Math.floor(tail.length / 2)] : 0,
    fpsBest: tail.length ? tail[tail.length - 1] : 0,
    stable: samples.length >= 3,
  };
}

/** 采样后额外停留（默认 3s），让读数更能代表稳态 */
export const dwell = (ms = 3000) => new Promise((r) => setTimeout(r, ms));
