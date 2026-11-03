/**
 * VRLab · 闭环调度器（Stage 3 核心，纯逻辑可单测）
 * ---------------------------------------------------------------------------
 * 设计依据（方案 §3.7）：**只调一个旋钮、一次只动一级、带滞回与冻结窗**。
 *   - 降档：帧时间 p90 超过目标 1.15 倍 → 升一级（更省）
 *   - 恢复：p90 低于目标 0.8 倍并**持续 1.5s** → 降一级（更清晰）
 *   - 冻结：任意切换后 300ms 内不再切（防抖）
 *   - 熔断：p90 超过目标 3 倍 → 直接跳最低档并记 emergency
 *
 * 旋钮选择（诚实）：不开 LoD 时 `lodRenderScale`/预算对画面几乎无效（Spark 的 LoD 是跳层），
 * 真正能立即见效的是 **渲染分辨率 pixelRatio** 与 **排序节流 sortMs**；开了 LoD 再叠加预算旋钮。
 */

export interface GovLevel {
  name: string;
  /** 渲染分辨率倍率（相对 DPR，1 = 不降） */
  pixelRatioScale: number;
  /** 排序节流（ms） */
  sortMs: number;
  /** 预算倍率（仅在 enableLod 时有意义） */
  lodSplatScale: number;
  /**
   * ★ 每块金字塔的**档位上限**（100/50/25）：降档时把"允许的最高清晰度"压下来。
   *   为什么这是主杠杆：2026-11-01 实测（city-4x4 全量 2.68M 高斯、CPU 6× 限速）
   *   只降 pixelRatio（L3=0.6）+ 排序节流，帧时间 24.9ms **反而比 L0 的 23.3ms 更差** ——
   *   3DGS 的开销随**高斯数**走，不随**像素数**走；降分辨率救不了它，降高斯数才行。
   */
  tileLevelCap: number;
  /** 驻留预算倍率（同时缩放块数与 MB 预算） */
  residentScale: number;
}

export const GOV_LEVELS: GovLevel[] = [
  { name: 'L0 全画质', pixelRatioScale: 1.0, sortMs: 0, lodSplatScale: 1.0, tileLevelCap: 100, residentScale: 1 },
  // L1/L2 先砍"看得见多少高斯"（远端块降到 50/25 档），分辨率只轻降
  { name: 'L1 轻降', pixelRatioScale: 0.9, sortMs: 33, lodSplatScale: 0.8, tileLevelCap: 50, residentScale: 0.75 },
  { name: 'L2 中降', pixelRatioScale: 0.8, sortMs: 50, lodSplatScale: 0.65, tileLevelCap: 25, residentScale: 0.5 },
  // L3 才动分辨率 + 最强节流
  { name: 'L3 保帧率', pixelRatioScale: 0.65, sortMs: 66, lodSplatScale: 0.5, tileLevelCap: 25, residentScale: 0.35 },
];

export interface GovConfig {
  /** 目标帧时间（ms）：60fps → 16.7；30fps → 33.3 */
  targetFrameMs: number;
  /** 降档阈值倍数 */
  degradeRatio: number;
  /** 恢复阈值倍数 */
  recoverRatio: number;
  /** 切换冻结窗（ms） */
  freezeMs: number;
  /** 恢复需持续的时长（ms） */
  recoverHoldMs: number;
  /** 熔断倍数 */
  emergencyRatio: number;
}

export const DEFAULT_GOV_CONFIG: GovConfig = {
  targetFrameMs: 16.7,
  degradeRatio: 1.15,
  recoverRatio: 0.8,
  freezeMs: 300,
  recoverHoldMs: 1500,
  emergencyRatio: 3,
};

export interface GovState {
  level: number;
  switches: number;
  lastChangeAt: number;
  /** 满足恢复条件的起始时刻（null = 当前不满足） */
  recoverSince: number | null;
  emergencies: number;
  lastAction: 'none' | 'down' | 'up' | 'emergency';
  /** 最近一次动作的时刻（HUD 显示用） */
  lastActionAt: number;
}

export interface GovSample {
  /** 最近窗口的 p90 帧时间（ms） */
  p90Ms: number;
}

export const initialGovState = (): GovState => ({
  level: 0,
  switches: 0,
  lastChangeAt: -Infinity,
  recoverSince: null,
  emergencies: 0,
  lastAction: 'none',
  lastActionAt: 0,
});

/** 单步决策（纯函数：给定状态+采样+时刻 → 新状态与动作） */
export function stepGovernor(
  state: GovState,
  cfg: GovConfig,
  sample: GovSample,
  now: number,
): { state: GovState; action: GovState['lastAction'] } {
  const maxLevel = GOV_LEVELS.length - 1;
  if (!Number.isFinite(sample.p90Ms) || sample.p90Ms <= 0) return { state, action: 'none' };

  const frozen = now - state.lastChangeAt < cfg.freezeMs;
  const target = cfg.targetFrameMs;

  // ① 熔断：远超目标（3×）直接跳最低档；也要受冻结窗约束，避免每帧刷 emergency
  if (sample.p90Ms > target * cfg.emergencyRatio && state.level < maxLevel && !frozen) {
    return {
      state: {
        ...state,
        level: maxLevel,
        switches: state.switches + 1,
        lastChangeAt: now,
        lastAction: 'emergency',
        lastActionAt: now,
        recoverSince: null,
        emergencies: state.emergencies + 1,
      },
      action: 'emergency',
    };
  }

  // ② 降档：超目标 × degradeRatio
  if (sample.p90Ms > target * cfg.degradeRatio && state.level < maxLevel && !frozen) {
    return {
      state: {
        ...state,
        level: state.level + 1,
        switches: state.switches + 1,
        lastChangeAt: now,
        lastAction: 'down',
        lastActionAt: now,
        recoverSince: null,
      },
      action: 'down',
    };
  }

  // ③ 恢复：低于目标 × recoverRatio 且持续 recoverHoldMs
  if (sample.p90Ms < target * cfg.recoverRatio && state.level > 0) {
    const since = state.recoverSince ?? now;
    if (now - since >= cfg.recoverHoldMs && !frozen) {
      return {
        state: {
          ...state,
          level: state.level - 1,
          switches: state.switches + 1,
          lastChangeAt: now,
          lastAction: 'up',
          lastActionAt: now,
          recoverSince: null,
        },
        action: 'up',
      };
    }
    return { state: { ...state, recoverSince: since }, action: 'none' };
  }

  // ④ 其它：清空恢复计时
  return { state: { ...state, recoverSince: null }, action: 'none' };
}

/** 解析 governor 目标帧时间：`?target=33.3`（ms）或 `?fps=30` */
export function parseTargetFrameMs(search: string, fallback = DEFAULT_GOV_CONFIG.targetFrameMs): number {
  const q = new URLSearchParams(search);
  const fps = Number(q.get('fps'));
  if (Number.isFinite(fps) && fps >= 1 && fps <= 240) return Math.round((1000 / fps) * 100) / 100;
  const t = Number(q.get('target'));
  if (Number.isFinite(t) && t >= 1 && t <= 1000) return t;
  return fallback;
}
