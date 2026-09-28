/**
 * 设备档位探测（手机端适配 · 2026-09-28）
 *
 * ★ 定位：**可插拔适配层**，不是核心引擎 —— 只读设备特征、给出建议参数，
 *   不改 loadSogs / pointCloudSkeleton 任何逻辑。核心管线对它零依赖。
 *
 * 为什么需要：四层管线的性能三变量在手机端与桌面差一个量级——
 *   ① DPR：手机 2.6~3 ⇒ 后备缓冲像素是桌面的 6~9 倍（GPU 填充率瓶颈）；
 *   ② 抗锯齿：MSAA×4 在手机 GPU 上成本远高于桌面；
 *   ③ 点数预算：填充吞吐受 GPU 限制，同点数手机耗时更长。
 * 对策（与 Base3DViewer 既有约定一致，「demo 与前台同内核同传参」）：
 *   coarse pointer ⇒ DPR 封顶 1.5 / 关 MSAA / low-power 供电偏好。
 *
 * 用法：
 *   const profile = detectDeviceProfile();
 *   renderer.setPixelRatio(Math.min(dpr, profile.maxDpr));
 */

/** 设备档位（探测结果，只读） */
export interface DeviceProfile {
  /** 触屏小屏设备（coarse pointer）——手机/平板 */
  readonly isCoarse: boolean;
  /** 窄视口（<760px CSS 宽）——手机竖屏 */
  readonly isNarrow: boolean;
  /** 渲染器 DPR 封顶：coarse=1.5（手机），桌面=2.5（与 Base3DViewer 一致） */
  readonly maxDpr: number;
  /** 建议抗锯齿：手机关（MSAA 在手机 GPU 成本高） */
  readonly antialias: boolean;
  /** WebGL 供电偏好：手机 low-power，桌面 high-performance */
  readonly powerPreference: 'high-performance' | 'low-power' | 'default';
}

/** 窄视口阈值：低于此宽按手机竖屏布局（折叠两侧面板） */
export const NARROW_VIEWPORT_PX = 760;

/** 探测当前设备档位（纯函数，可在渲染器创建前调用） */
export function detectDeviceProfile(): DeviceProfile {
  const isCoarse = typeof window !== 'undefined'
    && !!window.matchMedia
    && window.matchMedia('(hover: none) and (pointer: coarse)').matches;
  const isNarrow = typeof window !== 'undefined' && window.innerWidth < NARROW_VIEWPORT_PX;
  return {
    isCoarse,
    isNarrow,
    maxDpr: isCoarse ? 1.5 : 2.5,
    antialias: !isCoarse,
    powerPreference: isCoarse ? 'low-power' : 'high-performance',
  };
}
