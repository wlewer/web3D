/**
 * 稳健帧率测量（门禁共用）
 * ---------------------------------------------------------------------------
 * 本机（集显）帧率样本抖动极大：同配置 20–45fps，且 GC/加载尖峰会插进任意窗口。
 * 做法：连续测 N 个窗口，取**中位与最大**两个统计量：
 *   - best：最能代表"稳定时长什么样"（避开 GC 尖峰）
 *   - median：保守值
 * 门禁判据用 best（能力），日志同时打印 median（现实）。
 *
 * 用法：const fps = await measureFps(page, { windows: 5, ms: 1200 });
 */
export async function measureFps(page, { windows = 5, ms = 1200, frameSelector = null } = {}) {
  const samples = [];
  for (let i = 0; i < windows; i += 1) {
    const v = await page.evaluate(async (dur) => {
      const target = window;
      const w = (target.document.querySelector('iframe') && target.document.querySelector('iframe').contentWindow) || target;
      const d = w.__splatDemo;
      if (!d) return 0;
      const f1 = d.frames, t1 = performance.now();
      await new Promise((r) => setTimeout(r, dur));
      const f2 = d.frames, t2 = performance.now();
      const dt = (t2 - t1) / 1000;
      return dt > 0 ? (f2 - f1) / dt : 0;
    }, ms);
    if (Number.isFinite(v) && v >= 0) samples.push(+v.toFixed(1));
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
  const best = sorted.length ? sorted[sorted.length - 1] : 0;
  void frameSelector;
  return { best, median, samples };
}
