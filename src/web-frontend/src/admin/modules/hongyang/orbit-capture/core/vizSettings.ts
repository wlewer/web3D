// ───────────────────────── 画布可视化设置（HONGYANG）─────────────────────────
//
// 用户定调：球体环绕的每圈机位标记太小——看不出轮廓、红外点击不知道点哪。
// 这里把「可视化物理参数」统一成一个设置对象，显示面板可调、localStorage 持久化：
//   · markerScale   机位标记整体缩放（× 模型半径自动尺寸）
//   · pointSize     3D 轨迹采样点直径（世界单位）
//   · lineWidth     环绕线/层圈线粗细（屏幕像素；>1.3 走 Line2 真粗线，否则 1px LineBasic）
//   · blinkOn       录制呼吸闪烁（动作开关）
//   · colorIdle     待拍机位 / 轨迹与圈线颜色（琥珀）
//   · colorDone     已执行 / 采集相机颜色（蓝）
//   · colorIr       红外感应高亮颜色（橙）
// 尾灯红色（录制语义）不开放改色：红=录制中是安全语义，调乱会破坏「黄蓝红」语义系统。

import { ocSoft } from './diagnostics';
import { userScopedKey } from './userScope';

export interface OcVizSettings {
  /** 机位标记整体缩放倍率（0.5~6，默认 2——用户反馈默认太小看不出轮廓） */
  markerScale: number;
  /** 3D 轨迹采样点直径（世界单位，默认 0.12——旧 0.06 在大场景里就是一个像素点） */
  pointSize: number;
  /** 环绕线/俯仰带圈线/4D 分层圈线的粗细（屏幕像素，默认 2——WebGL 的 LineBasic 恒 1px，粗线走 Line2） */
  lineWidth: number;
  /** 录制呼吸闪烁开关（false = 尾灯常亮不呼吸） */
  blinkOn: boolean;
  /** 待拍机位 / 轨迹与圈线颜色（hex 字符串） */
  colorIdle: string;
  /** 已执行 / 采集相机颜色 */
  colorDone: string;
  /** 红外感应高亮颜色 */
  colorIr: string;
}

export const DEFAULT_VIZ_SETTINGS: OcVizSettings = {
  markerScale: 2,
  pointSize: 0.12,
  lineWidth: 2,
  blinkOn: true,
  colorIdle: '#ffb547',
  colorDone: '#2f81f7',
  colorIr: '#ff8c1a',
};

const KEY = 'oc.viz.v1';

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const HEX_RE = /^#[0-9a-f]{6}$/i;

function normalize(raw: unknown): OcVizSettings {
  const r = (raw ?? {}) as Partial<OcVizSettings>;
  const num = (v: unknown, def: number, lo: number, hi: number) =>
    typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : def;
  const col = (v: unknown, def: string) => (typeof v === 'string' && HEX_RE.test(v) ? v : def);
  return {
    markerScale: num(r.markerScale, DEFAULT_VIZ_SETTINGS.markerScale, 0.5, 6),
    pointSize: num(r.pointSize, DEFAULT_VIZ_SETTINGS.pointSize, 0.02, 0.4),
    lineWidth: num(r.lineWidth, DEFAULT_VIZ_SETTINGS.lineWidth, 0.5, 8),
    blinkOn: typeof r.blinkOn === 'boolean' ? r.blinkOn : DEFAULT_VIZ_SETTINGS.blinkOn,
    colorIdle: col(r.colorIdle, DEFAULT_VIZ_SETTINGS.colorIdle),
    colorDone: col(r.colorDone, DEFAULT_VIZ_SETTINGS.colorDone),
    colorIr: col(r.colorIr, DEFAULT_VIZ_SETTINGS.colorIr),
  };
}

/** 供远端状态恢复使用：外部 JSON 先归一化再应用 */
export function normalizeVizSettings(raw: unknown): OcVizSettings {
  return normalize(raw);
}

export function loadVizSettings(): OcVizSettings {
  try {
    const raw = localStorage.getItem(userScopedKey(KEY));
    if (!raw) return { ...DEFAULT_VIZ_SETTINGS };
    return normalize(JSON.parse(raw));
  } catch (e) {
    ocSoft('viewport', 'loadVizSettings(JSON解析)', e);
    return { ...DEFAULT_VIZ_SETTINGS };
  }
}

export function saveVizSettings(s: OcVizSettings): void {
  try {
    localStorage.setItem(userScopedKey(KEY), JSON.stringify(normalize(s)));
  } catch (e) {
    ocSoft('viewport', 'saveVizSettings(localStorage)', e); /* 容量满 / 隐私模式：降级 */
  }
}
