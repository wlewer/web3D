/**
 * progressiveSplat.ts —— 微尘渐进渲染技术的「稳定插件内核」
 * ============================================================================
 * 设计原则（与 showcase / demo 解耦的三保险）：
 *   1. 单向依赖：本文件只依赖算法真源（pointCloudSkeleton / loadSogs via ModelLoader）
 *      + three + Spark 的运行时类型；绝不 import 任何页面 / React / Base3DViewer。
 *   2. 放置于共享 utils 层（与算法真源同层），远离 pages/Test/ 的实验性代码，
 *      保证「稳定版」不被测试页的版本更迭污染。
 *   3. 稳定契约 + 可熔断：对外只暴露 loadProgressiveGaussian()（统一分发）+ ProgressiveFitPlanner
 *      （取景决策状态机）。调用方（showcase 引擎 / demo）只依赖这层契约；模块内部可演进、
 *      契约不变。任何回归翻开关即可回退原 loadSplatModel。
 *
 * 本模块**只编排、不重写算法**：四阶段（轮廓先行→薄膜闭环→写实填充→交叉淡化）已由
 * loadGaussianProgressive / ModelLoader(loadSogs) 内部实现，此处仅做「按扩展名分发」与
 * 「相机取景决策」两块薄胶水，二者是 demo 与 showcase 真正需共享且仅此一份的逻辑。
 * ============================================================================
 */
import * as THREE from 'three';
import { SplatFileType } from '@sparkjsdev/spark';
import { loadGaussianProgressive, boxesSimilar } from './pointCloudSkeleton';
import { ModelLoader } from '../engines/ModelLoader';

/** 视口快照：薄膜闭环密度定标 / 真实覆盖率门控所需 */
export interface ViewportInfo {
  camera: THREE.Camera;
  width: number;
  height: number;
}

/** 统一加载入参（与 ProgressiveLoadOptions + ModelLoader 选项对齐，调用方只填需要的） */
export interface ProgressiveLoadParams {
  /** 下载进度 0~100（高斯直载路径） */
  onProgress?: (percent: number) => void;
  /** 网格/传统格式回退时的进度回调（ModelLoader.LoadProgress 形态） */
  onLoadProgress?: (p: { progress: number; stage: string }) => void;
  /** 骨架创建（调用方负责 add 到场景并应用 modelTransform）；退场完成回调 null */
  onSkeleton?: (skeleton: import('./pointCloudSkeleton').SkeletonLike | null) => void;
  /** 阶段日志（剪影上屏 / 采样不可用等关键节点） */
  onStage?: (msg: string) => void;
  /** SOG/ZIP 包内 meta 起点取景盒 */
  onMeansBBox?: (mins: number[], maxs: number[]) => void;
  /** 写实填充水位广播（HUD 计数直供，绕过 Spark 排序器回写污染） */
  onWatermark?: (n: number) => void;
  /** 渐进模式：先轮廓骨架 / 直接渐进写实 */
  outlineFirst?: boolean;
  /** Spark fileType（.splat 必传 SPLAT；PLY 可省略） */
  fileType?: unknown;
  /** 视口提供者（薄膜闭环密度定标 / 真实覆盖率门控） */
  getViewport?: () => ViewportInfo | null;
  /** 中止信号（切换模型即 abort 上一轮） */
  signal?: AbortSignal;
  /**
   * ★ iframe 四层预览模式（2026-09-29）：true 时内核跑完前三层后保留粒子骨架、
   * 不建最终 SplatMesh，由 iframe 引擎首帧交叉淡出交棒。详情见 pointCloudSkeleton.previewOnly。
   */
  previewOnly?: boolean;
}

export interface ProgressiveLoadResult {
  /** 加载完成的模型（高斯 SplatMesh 或网格 Object3D） */
  model: THREE.Object3D | unknown;
  /** 本次加载是否走过骨架（用于日志；SOG/gaussian 走骨架为 true，纯网格为 false） */
  skeletonUsed: boolean;
}

/**
 * ★ 统一加载分发（稳定契约）
 * - .ply/.splat/.spz → loadGaussianProgressive（定长字节可边下边解）
 * - 其余（.sog/.rad/.ksplat/glb/obj/stl/meta.json 流式）→ ModelLoader（内部按格式路由，
 *   SOG 走 loadSogs 自解码、网格走原生加载器）
 * 所有回调原样透传，调用方只需一处调用即得与 demo 完全一致的行为。
 */
export async function loadProgressiveGaussian(
  url: string,
  params: ProgressiveLoadParams,
): Promise<ProgressiveLoadResult> {
  const isGaussianFile = /\.(ply|splat|spz)(?:$|\?)/i.test(url);
  // ★ 骨架参与标记：任一路径 onSkeleton 收到非 null 即记为 true（比格式判断更准）
  let skeletonEverFired = false;
  const trackSkeleton = params.onSkeleton
    ? (s: import('./pointCloudSkeleton').SkeletonLike | null) => {
        if (s) skeletonEverFired = true;
        params.onSkeleton!(s);
      }
    : undefined;

  if (isGaussianFile) {
    const r = await loadGaussianProgressive(url, {
      onProgress: params.onProgress,
      onSkeleton: trackSkeleton,
      onStage: params.onStage,
      outlineFirst: params.outlineFirst,
      // ★ fileType 兜底推断（2026-09-29 修复 showcase .splat「Unknown file type」黑屏）：
      //   Spark 建 SplatMesh 时 fileType=undefined 会直接抛 Unknown file type——
      //   而骨架阶段不受影响照常上屏，随后加载 reject、骨架被失败清理 dispose 掉
      //   →「显示一会就黑屏」。路由细节归内核：调用方显式传值优先，否则按扩展名推断。
      fileType: params.fileType ?? (/\.splat$/i.test(url) ? (SplatFileType.SPLAT as never) : undefined),
      getViewport: params.getViewport,
      signal: params.signal,
      previewOnly: params.previewOnly,
    });
    return {
      model: r.model as unknown as THREE.Object3D,
      skeletonUsed: r.skeletonUsed || skeletonEverFired,
    };
  }

  const res = await ModelLoader.load(
    url,
    (p) => params.onLoadProgress?.(p),
    undefined,
    {
      onSkeleton: trackSkeleton,
      outlineFirst: params.outlineFirst,
      getViewport: params.getViewport,
      onStage: params.onStage,
      onMeansBBox: params.onMeansBBox,
      onWatermark: params.onWatermark,
      signal: params.signal,
      // ★ iframe 四层预览（SOG/meta.json 走 ModelLoader 分支）：previewOnly 一路穿透
      previewOnly: params.previewOnly,
    },
  );
  return { model: res.model as unknown as THREE.Object3D, skeletonUsed: skeletonEverFired };
}

/**
 * ★ 取景决策状态机（稳定契约）
 * ----------------------------------------------------------------------------
 * 集中 demo 验证成熟的「防 floater 俯冲取景」逻辑，showcase 引擎复用同一份即可获得
 * 与 demo 完全一致的机位，无需重新实现。调用方负责：
 *   - 提供 applyFit(box, tag)（真正执行 fitCameraToBox，含自身 override/seq 守卫）
 *   - 在每个轮询拍点调用 tick(denseBBox, {...})；起点取景调用 registerMeansBBox(...)
 * 模块只持有取景决策状态（早取景盒 / 是否已密集盒精化），不碰相机、场景、DOM。
 */
export class ProgressiveFitPlanner {
  private earlyFitBox: THREE.Box3 | null = null;
  private denseFitRefined = false;

  /** 回到初始态（每轮加载开始时调用） */
  reset(): void {
    this.earlyFitBox = null;
    this.denseFitRefined = false;
  }

  /** 当前已生效的取景盒（退场校验用：与完整盒相近则不再二次取景） */
  get currentFitBox(): THREE.Box3 | null {
    return this.earlyFitBox;
  }

  /**
   * 起点取景（meta 包围盒 / SOG 包内 meta）：占位早取景位，避免后续轮询二次跳变。
   * cameraOverride 或已占位则跳过（库机位权威不破）。
   */
  registerMeansBBox(
    box: THREE.Box3,
    tag: string,
    opts: { cameraOverride: boolean; applyFit: (box: THREE.Box3, tag: string) => void },
  ): void {
    if (opts.cameraOverride || this.earlyFitBox) return;
    if (box.isEmpty()) return;
    this.earlyFitBox = box.clone();
    opts.applyFit(box, tag);
  }

  /**
   * 轮询拍点决策（2026-09-27 floater 取景修复，r8 定稿）：
   * ① 解析达 30%（或 ≥3 万点）首次取景；
   * ② 剪影上屏后首个非零拍点做一次密集盒精化（剔除离群 floater），
   *    与早取景盒不相似才飞行，避免坐标二次跳变。
   * denseBBox 须已是世界系（骨架已应用 modelTransform）。
   */
  tick(
    denseBBox: THREE.Box3,
    opts: {
      parsedCount: number;
      totalCount: number;
      cameraOverride: boolean;
      applyFit: (box: THREE.Box3, tag: string) => void;
    },
  ): void {
    if (opts.cameraOverride) return; // ★ 库机位权威：不做任何重拟合
    if (denseBBox.isEmpty()) return;
    const need =
      opts.totalCount > 0
        ? Math.max(30000, Math.floor(opts.totalCount * 0.3))
        : 30000;
    if (!this.earlyFitBox && opts.parsedCount >= need) {
      this.earlyFitBox = denseBBox.clone();
      opts.applyFit(denseBBox, '骨架自动取景');
    } else if (this.earlyFitBox && !this.denseFitRefined) {
      this.denseFitRefined = true;
      if (!boxesSimilar(this.earlyFitBox, denseBBox)) {
        this.earlyFitBox = denseBBox.clone();
        opts.applyFit(denseBBox, '剪影密集盒取景（剔除 floater）');
      }
    }
  }
}
