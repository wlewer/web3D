/**
 * VRLab · 生产链路的运行期开关（P1 接线的唯一闸门）
 * ---------------------------------------------------------------------------
 * 设计原则：**默认关闭，一行 URL 才开，随时一行 URL 关**。
 *   开启：?vr=1        关闭（显式优先）：?vr=0
 *   控制台亦可：window.__wbVr = 1 / 0（当页生效，便于真机排查）
 *
 * 为什么不在代码里默认开：
 *   预算/节流会改变**画质与排序时序**，属于"体验级变更"。按方案 §12 的门禁纪律，
 *   必须先有 VRLab 的三表证据 + 画质 A/B，才能按资产灰度上生产；在此之前
 *   产品链路的默认行为必须与改动前**逐像素一致**。
 */

import { parseVrLabConfig, type VrBudget } from './deviceBudget';

export interface VrRuntime {
  budget: VrBudget;
  /** 是否在加载期构建 LoD 树（决定预算是否真的生效） */
  enableLod: boolean;
  /** 来源，便于日志与 HUD 回显 */
  source: 'url' | 'window';
}

/**
 * 解析生产链路是否启用可视范围参数。
 * @returns null = 不启用（保持原行为），否则返回要套用的预算
 */
export function resolveVrRuntime(search?: string): VrRuntime | null {
  if (typeof window === 'undefined') return null;
  const qs = search ?? window.location.search;
  const q = new URLSearchParams(qs);

  // ① URL 显式开关优先（?vr=0 永远压过 window 全局）
  const urlFlag = q.get('vr');
  if (urlFlag === '0' || urlFlag === 'false') return null;
  if (urlFlag === '1' || urlFlag === 'true') {
    const cfg = parseVrLabConfig(qs);
    return { budget: cfg.budget, enableLod: cfg.enableLod, source: 'url' };
  }

  // ② 控制台全局开关（真机排查用）
  const g = (window as unknown as Record<string, unknown>).__wbVr;
  if (g === 1 || g === true) {
    const cfg = parseVrLabConfig(qs);
    return { budget: cfg.budget, enableLod: cfg.enableLod, source: 'window' };
  }

  // ③ 默认：不启用
  return null;
}

// ★ 预算 → SparkRenderer 参数的映射**只有一处**（deviceBudget.sparkVrOptions）。
//   这里只是转发，保证调用方仍可从闸门模块一次 import 完（历史调用点兼容）。
export { sparkVrOptions, budgetForTier, type VrBudget } from './deviceBudget';
