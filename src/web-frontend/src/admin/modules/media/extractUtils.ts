/** 视频抽帧模块 - 纯工具函数
 * 不依赖 React 状态，便于单测与复用。
 */

/** 等待指定毫秒 */
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 时间字符串（m:ss 或纯秒）解析为秒数；非法返回 -1 */
export function parseTimeToSec(str: string): number {
  if (!str) return -1;
  const parts = str.trim().split(':');
  if (parts.length === 2) {
    const min = parseFloat(parts[0]) || 0;
    const sec = parseFloat(parts[1]) || 0;
    return min * 60 + sec;
  }
  const parsed = parseFloat(str);
  return isNaN(parsed) ? -1 : parsed;
}

/** ── 采样帧数唯一真源（前端唯一实现，与后端 media.py:_extract_core 同公式）──
 *
 *  N = ceil((endSec - startSec) / intervalSec - 1e-9)
 *  等价语义：「满足 t_i = startSec + i*intervalSec < endSec 的采样点个数」，
 *  即末帧 t 正好等于时长时不采样（读帧会越界），首帧 t=startSec 计入。
 *
 *  ★ 为什么不是 floor(range*fps) 也不是 floor(range/interval)+1：
 *    - floor(range*fps)      → 整数倍时长少 1 帧（30s@4fps 给 119）
 *    - floor(range/interval)+1 → 整数倍时长多 1 帧（30s@4fps 给 121，实际 120）
 *  实测 8/8 组（含 30s/4fps、28.5667s/4fps、6s/2.5fps、12s/7fps）与本机 OpenCV 实抽
 *  帧数完全一致，见 tests/data/_probe_fps_formula.json。
 *
 *  ● 起点/终点无效（空串解析得 -1、NaN、Infinity）时按 0 / 终点兜底，不再让 -1 参与运算
 *    （历史 bug：parseTimeToSec('') = -1 → range 凭空多 1 秒 → 4fps 多算 4 帧）。
 */
export function estimateSampleCount(startSec: number, endSec: number, intervalSec: number): number {
  const s = !isFinite(startSec) || startSec < 0 ? 0 : startSec;
  const e = !isFinite(endSec) ? s : endSec;
  const iv = isFinite(intervalSec) && intervalSec > 0 ? intervalSec : 1;
  const n = Math.ceil((e - s) / iv - 1e-9);
  return Math.max(1, isFinite(n) ? n : 1);
}

/** 把 parseTimeToSec 可能返回的 -1 哨兵归一化为「起点 0」（仅用于计算，不改 parseTimeToSec 语义） */
export function safeStartSec(v: number): number {
  return !isFinite(v) || v < 0 ? 0 : v;
}

/** 视频时长输入的结构化视图（用结构化类型而非 import 页面类型，避免 utils ⇄ page 循环依赖） */
export type DurationSource = { duration: string; durationSec: number } | null | undefined;

/** 视频时长（秒）—— 唯一口径：优先元数据浮点原值，其次格式化文本，最后兜底。
 *  ● 为什么不能只用 duration 文本：`formatDuration` 只保留 2 位小数且**向下取整**，
 *    28.5667s → "00:28.56"，在高帧率（25/30fps）下会正好跨过整数边界少算 1 帧。
 *  ● 为什么不能写 `parseTimeToSec(x) || fallback`：解析失败返回 -1，而 -1 是 truthy ⇒ 兜底失效。
 */
export function resolveVideoDurationSec(info: DurationSource, fallback = 55.98): number {
  if (info && isFinite(info.durationSec) && info.durationSec > 0) return info.durationSec;
  const byText = parseTimeToSec(info?.duration || '');
  return byText >= 0 ? byText : fallback;
}

/** 采样终点（秒）—— 唯一口径，与后端 `media.py:_extract_core` 的
 *  `end_sec = time_end if time_end > start_sec else video_duration` 同语义：
 *  · 终点无效（空串/NaN）或 <= 起点 ⇒ 回退整段视频时长（后端也是回退全片，不是只抽 1 帧）
 *  · 不做 min(终点, 时长) 钳制：钳制会引入「浏览器时长 vs 解码器时长」的第二处偏差，
 *    后端本来就会自己钳到解码器时长，前端再钳一次只会让两个数更容易错开。
 */
export function resolveSampleEndSec(
  info: DurationSource,
  timeEnd: string,
  startSec: number,
  fallback = 55.98,
): number {
  const e = parseTimeToSec(timeEnd);
  if (e >= 0 && e > startSec) return e;
  return resolveVideoDurationSec(info, fallback);
}

/** 秒数格式化为 m:ss 文本 */
export function formatDuration(totalSeconds: number): string {
  if (!isFinite(totalSeconds) || totalSeconds < 0) totalSeconds = 0;
  const m = Math.floor(totalSeconds / 60);
  const s = Math.round(totalSeconds % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

/** 生成会话唯一 ID（基于时间戳 + 随机串） */
export function generateSessionId(): string {
  return `sess_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

/** 将后端返回的相对/绝对 URL 归一化为完整访问地址
 * - 已以 /api/ 或 http(s):// 开头的直接使用
 * - 否则拼 base（base 一般已含 /api/v1）
 */
export function normalizeUrl(raw: string, base: string): string {
  if (!raw) return '';
  return raw.startsWith('/api/') || raw.startsWith('http') ? raw : `${base}${raw}`;
}

/** 从 task / list API 的单条帧数据映射为前端帧结构 */
export function mapFrameItem(f: any, base: string) {
  const url = normalizeUrl(f.url || '', base);
  const rawMatted = f.matted_url || '';
  const matted_url = rawMatted ? normalizeUrl(rawMatted, base) : undefined;
  return {
    name: f.name,
    url,
    sharpest: !!f.sharpest,
    angle_deg: f.angle_deg,
    sharpness: f.sharpness,
    dropped: !!f.dropped,
    matted_url,
  };
}

/** 拼接最终 zip 下载地址（修复可能的 /api/v1 重复前缀） */
export function buildZipUrl(rawZip: string, base: string): string | null {
  if (!rawZip) return null;
  return rawZip.startsWith('/api/')
    ? `${base.split('/api/v1')[0] || ''}${rawZip}`
    : `${base}${rawZip}`;
}
