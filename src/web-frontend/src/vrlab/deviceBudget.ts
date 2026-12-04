/**
 * VRLab · 设备预算单一真源（Stage 1 参数唯一出处）
 * ---------------------------------------------------------------------------
 * 方案真源：docs/03-技术文档/3DGS按需可视范围渲染-技术方案-v1.0.md §3.2 / §P1
 *
 * ★ 铁律：预算/阈值参数只允许出现在本文件。散落到组件 = 违反规范（方案 §12.1）。
 * ★ 本模块**不 import 任何业务代码**，只做纯函数解析，可在浏览器/Node 双端复用。
 */

export type BudgetMode = 'target' | 'limit';

// ★ Governor 目标帧时间解析复用同一实现（避免"两套 fps→ms 换算"）
import { parseTargetFrameMs } from './governor';

export interface VrBudget {
  /** 预设名（desktop / mobileHigh / mobileMid / mobileLow） */
  profile: string;
  /** 目标基元数（Spark: lodSplatCount） */
  lodSplatCount: number;
  /** 预算倍率（Spark: lodSplatScale，最好用的连续旋钮） */
  lodSplatScale: number;
  /** 最小屏幕像素尺寸（Spark: lodRenderScale，画质↔帧率旋钮） */
  lodRenderScale: number;
  /** 分页显存上限（Spark: maxPagedSplats） */
  maxPagedSplats: number;
  /** 排序节流（Spark: minSortIntervalMs） */
  minSortIntervalMs: number;
  /** 径向排序（Spark: sortRadial） */
  sortRadial: boolean;
  /** 注视点锥：0 = 关闭该级 foveation */
  coneFov0: number;
  coneFov: number;
  coneFoveate: number;
  behindFoveate: number;
  /** 顶点阶段视锥外剔除倍率（Spark: clipXY） */
  clipXY: number;
  /**
   * 预算模式（借用 PlayCanvas splatBudgetMode 的二分法，方案 R1）：
   *  - target：把预算填满（远景也会被拉近细化）→ 画质一致、费带宽
   *  - limit ：距离/LOD 决定细节，预算只封顶 → 省带宽、远景偏软
   * ⚠️ Spark 2.2 无同名 API：本字段在本实验台里**只记录口径**，
   *    通过 lodSplatScale 的取值差异体现（limit 档用更小的 scale）。
   */
  budgetMode: BudgetMode;
}

/** 预设表（方案 §3.2；括号注释为 PlayCanvas 生产值，作外部同口径校验） */
export const BUDGET_PRESETS: Record<string, VrBudget> = {
  desktop: {
    profile: 'desktop',
    /**
     * 瓦片路径的**全局 N 预算**（2026-11-28 实测校准）。
     * 2.5M（Spark 桌面默认）对瓦片偏紧：千年处州默认视角中心 SSIM 只有 0.9659（目标 0.98）。
     * 3.5M ⇒ 中心 0.9821 / 整体 0.9934 / 带宽 13%（与未加预算时一致），且近景有裁决兜底不会爆。
     */
    lodSplatCount: 3_500_000, // 瓦片路径按 3.5M 校准；Spark paged 路径不受影响（不同入口）

    lodSplatScale: 1.0,
    lodRenderScale: 1.0,
    maxPagedSplats: 16_777_216,
    minSortIntervalMs: 0,
    sortRadial: true,
    coneFov0: 90,
    coneFov: 120,
    coneFoveate: 0.4,
    behindFoveate: 0.2,
    clipXY: 1.4,
    budgetMode: 'target',
  },
  mobileHigh: {
    profile: 'mobileHigh',
    lodSplatCount: 1_200_000,
    lodSplatScale: 0.8,
    lodRenderScale: 1.0,
    maxPagedSplats: 8_388_608,
    minSortIntervalMs: 33,
    sortRadial: true,
    coneFov0: 80,
    coneFov: 100,
    coneFoveate: 0.5,
    behindFoveate: 0.25,
    clipXY: 1.25,
    budgetMode: 'target',
  },
  mobileMid: {
    profile: 'mobileMid',
    lodSplatCount: 800_000, // PlayCanvas 移动 1M(性能模式)
    lodSplatScale: 0.6,
    lodRenderScale: 1.2,
    maxPagedSplats: 6_291_456,
    minSortIntervalMs: 33,
    sortRadial: true,
    coneFov0: 80,
    coneFov: 100,
    coneFoveate: 0.5,
    behindFoveate: 0.25,
    clipXY: 1.2,
    budgetMode: 'limit',
  },
  mobileLow: {
    profile: 'mobileLow',
    lodSplatCount: 500_000, // Spark 移动默认 500K
    lodSplatScale: 0.5,
    lodRenderScale: 1.5,
    maxPagedSplats: 6_291_456,
    minSortIntervalMs: 50,
    sortRadial: true,
    coneFov0: 80,
    coneFov: 100,
    coneFoveate: 0.5,
    behindFoveate: 0.25,
    clipXY: 1.15,
    budgetMode: 'limit',
  },
};

/** 基线档（?vr=0）：一切优化关掉，用于阴性对照 */
export const BASELINE_BUDGET: VrBudget = {
  profile: 'baseline',
  lodSplatCount: 0, // 0 = 不设预算（Spark 走默认平台值，但 enableLod=false 时无效）
  lodSplatScale: 1,
  lodRenderScale: 1,
  maxPagedSplats: 16_777_216,
  minSortIntervalMs: 0,
  sortRadial: true,
  coneFov0: 0, // 0 = 关闭注视点加权
  coneFov: 0,
  coneFoveate: 1,
  behindFoveate: 1,
  clipXY: 1.4,
  budgetMode: 'target',
};

export interface VrLabConfig {
  /** false = 基线（全部优化关闭，阴性对照） */
  vr: boolean;
  /** 模型 URL（相对 /models/* 走 vite 代理） */
  model: string;
  /** 真瓦片清单 URL（Stage 2）：给了就按块加载，忽略 model */
  tiles: string | null;
  /** 实例格阵边长（1 = 单模型；>1 用于实例级剔除压力测试） */
  grid: number;
  /** 是否在加载期构建 LoD 树（SplatMesh lod:true） */
  enableLod: boolean;
  /**
   * LoD 构建算法：false=Tiny（快，合并激进）/ true=quality（Bhatt，画质更好但慢）
   * 实测（2026-10-30）：Tiny 在 48% 预算下 SSIM 仅 0.63，且对 budget/renderScale 不敏感 ⇒ 先比 quality。
   */
  lodQuality: boolean;
  /** 是否启用实例级视锥剔除 */
  culling: boolean;
  /**
   * 覆盖 Spark fileType（仅诊断用）：`none` = 不传（让 Spark 自己嗅探）；
   * 其它值原样透传（如 pcsogs / pcsogszip / spz）。
   * 背景：meta.json（PcSogs 目录）在不同 Spark 版本下对 fileType 的要求不同，
   * 需要一个不重新打包就能对照的口子（2026-10-30 e2e 排障用）。
   */
  fileTypeOverride: string | null;
  /** 自动环绕（可复现的运动负载） */
  autoOrbit: boolean;
  /** 探针开关（关掉可测量探针自身开销） */
  probe: boolean;
  /** 自动降档（Stage 3 Governor）：按帧时间反馈调 pixelRatio / sortMs */
  auto: boolean;
  /** Governor 目标帧时间（ms）；60fps=16.7、30fps=33.3 */
  targetFrameMs: number;
  /** 固定机位（画质门禁用；存在时强制关闭自动环绕） */
  pose: VrPose | null;
  /** 相机垂直 fov（度）；null = 用页面默认 50°（模型库 camera_params 里常带 75° 等） */
  fov: number | null;
  /** 模型朝向变换 `?tf=rx,ry,rz,px,py,pz,s`（库记录里的 renderConfig.modelTransform） */
  tf: string | null;
  /** 是否在无自带变换时套"高斯默认翻转"（Z 轴 180°，与生产一致）；`?flip=0` 关掉 */
  flip: boolean;
  /** 同屏 A/B 对比（`?ab=1`）：左右双画布，同一相机，实时 SSIM */
  ab: boolean;
  /** A/B 的 B 侧资产（默认与 A 相同；`?abModel=` 可指向另一档位） */
  abModel: string | null;
  /** A/B 的 B 侧是否套优化参数（`?abVr=1`）；默认 false = 基线 */
  abVr: boolean;
  /** 底部复现信息条是否显示（`?footer=0` 完全隐藏；默认细条、不拦鼠标） */
  footer: boolean;
  /** 瓦片流式按需加载（`?stream=1` 开、`?stream=0` 关）：初始只载少量块，其余按视锥补 */
  stream: boolean;
  /** 流式初始块数（`?streamInit=8`） */
  streamInit: number;
  /**
   * 距离分档的清晰度档 URL（近→远，`?tiers=a.spz,b.spz,c.spz`）。
   * 这是"地图 z/x/y / 变焦对焦"模型的雏形：同机位按距离自动换清晰度档。
   */
  tiers: string[];
  /** 距离分档阈值（世界单位，默认 1.5 与 4）：≤b0 用最近档，≤b1 用中档，其余最远档 */
  tierBands: number[];
  /** ?tier=auto：按设备能力只加载合适的一档（不是三档全载） */
  tierAuto: boolean;
  /** 相机模式（?cam=orbit|walk|fly）：环绕 / 行走（定高）/ 飞行 */
  cam: 'orbit' | 'walk' | 'fly';
  /** 遮挡判定方式：hiz（GPU 深度金字塔，默认）/ay（v1 盒子射线） */
  occMode: 'hiz' | 'ray';
  /** `?gpu=1`：在本实验台内切到 WebGPU 渲染路径（实验，需浏览器支持） */
  gpu: boolean;
  /** 预算 */
  budget: VrBudget;
  /** 原始 query（回显到 HUD，便于复现） */
  query: string;
}

const num = (v: string | null, d: number): number => {
  if (v == null || v === '') return d;
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};
const bool = (v: string | null, d: boolean): boolean => {
  if (v == null || v === '') return d;
  return v !== '0' && v !== 'false';
};

/** 设备档粗判（仅用于选默认预设；真机参数仍以实测回写为准） */
export function detectProfile(): string {
  if (typeof navigator === 'undefined') return 'desktop';
  const ua = navigator.userAgent || '';
  const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
  if (!mobile) return 'desktop';
  const cores = (navigator as Navigator & { hardwareConcurrency?: number }).hardwareConcurrency ?? 4;
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4;
  if (cores >= 8 && mem >= 6) return 'mobileHigh';
  if (cores >= 6) return 'mobileMid';
  return 'mobileLow';
}

/**
 * 解析实验台配置。所有 URL 参数都在这里落地，页面组件不再解释 query。
 * 约定：`vr=0` 是**唯一**的全局熔断开关（与方案 §P1 的 ?vr=0 一致）。
 *
 * 优先级（高 → 低）：**URL 参数 > 后台菜单 config > 设备自动预设**
 *   - URL 参数：临时对照实验（人手动改）
 *   - 后台 config：运营/研发在 /admin → 导航菜单 里配的常态参数（不用改代码）
 *   - 预设：按 UA 选 desktop / mobileHigh / mobileMid / mobileLow
 *
 * 后台 config 支持的键（snake_case，与 DB JSON 一致）：
 *   enabled(bool) model(str) preset(str) grid(num) lod(bool) cull(bool)
 *   orbit(bool) probe(bool) budget_m(num 百万) splat_scale(num) render_scale(num)
 *   sort_ms(num) clip_xy(num) cone0(num) cone1(num) cone_f(num) behind_f(num)
 */
export function parseVrLabConfig(search: string, serverConfig?: Record<string, unknown>): VrLabConfig {
  const q = new URLSearchParams(search || '');
  const s = serverConfig ?? {};
  const sNum = (k: string, d: number): number => {
    const v = s[k];
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? n : d;
  };
  const sBool = (k: string, d: boolean): boolean => {
    const v = s[k];
    if (typeof v === 'boolean') return v;
    if (typeof v === 'string' && v !== '') return v !== '0' && v !== 'false';
    return d;
  };
  const sStr = (k: string, d: string): string => {
    const v = s[k];
    return typeof v === 'string' && v.trim() !== '' ? v : d;
  };
  /** 后台可能是数组也可能是逗号串（运营手填 JSON 两种都见过）⇒ 两种都吃 */
  const sList = (k: string): string[] => {
    const v = s[k];
    if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
    if (typeof v === 'string') return v.split(',').map((x) => x.trim()).filter(Boolean);
    return [];
  };
  /** 枚举取值：URL 优先，其次后台，非法值回落默认 */
  const pickEnum = <T extends string>(urlKey: string, serverKey: string, allowed: readonly T[], d: T): T => {
    const u = q.get(urlKey);
    if (u && (allowed as readonly string[]).includes(u)) return u as T;
    const sv = s[serverKey];
    if (typeof sv === 'string' && (allowed as readonly string[]).includes(sv)) return sv as T;
    return d;
  };

  const vr = q.has('vr') ? bool(q.get('vr'), true) : sBool('enabled', true);
  const presetName = q.get('preset') || sStr('preset', detectProfile());
  const preset = BUDGET_PRESETS[presetName] ?? BUDGET_PRESETS.desktop;

  const base: VrBudget = vr ? { ...preset } : { ...BASELINE_BUDGET };

  /** 预算（百万）→ 绝对数，钳制 0.05M–8M，防后台手滑填 0 或 1e9 */
  const clampBudget = (millions: number): number => {
    const m = Math.min(8, Math.max(0.05, millions));
    return Math.round(m * 1_000_000);
  };

  // 逐项覆盖（仅 vr=1 时有意义；vr=0 时强制回基线，避免"半开"造成不可解释数据）
  const budget: VrBudget = vr
    ? {
        ...base,
        lodSplatCount: clampBudget(
          num(q.get('budget'), sNum('budget_m', base.lodSplatCount / 1_000_000)),
        ),
        lodSplatScale: num(q.get('scale'), sNum('splat_scale', base.lodSplatScale)),
        lodRenderScale: num(q.get('renderScale'), sNum('render_scale', base.lodRenderScale)),
        minSortIntervalMs: num(q.get('sortMs'), sNum('sort_ms', base.minSortIntervalMs)),
        clipXY: num(q.get('clipXY'), sNum('clip_xy', base.clipXY)),
        coneFov0: num(q.get('cone0'), sNum('cone0', base.coneFov0)),
        coneFov: num(q.get('cone1'), sNum('cone1', base.coneFov)),
        coneFoveate: num(q.get('coneF'), sNum('cone_f', base.coneFoveate)),
        behindFoveate: num(q.get('behindF'), sNum('behind_f', base.behindFoveate)),
        sortRadial: bool(q.get('radial'), base.sortRadial),
      }
    : { ...BASELINE_BUDGET };

  // 机位/视场角：URL 优先，其次后台（演示入口常把"最佳机位"写进后台，用户点进去就是对的视角）
  const pose = parsePose(q.get('pose')) ?? parsePose(sStr('pose', '') || null);
  const fovFromServer = sNum('fov', NaN);
  const fovRaw = Number(q.get('fov') ?? (Number.isFinite(fovFromServer) ? fovFromServer : NaN));
  const fov = Number.isFinite(fovRaw) && fovRaw >= 10 && fovRaw <= 140 ? fovRaw : null;
  // ★ 默认**不建 LoD 树**（2026-10-30 实测：Spark runtime LoD 在本资产上把 SSIM 从 0.987 拉到 0.64，
  //   且对 budget/renderScale/构建算法都不敏感 ⇒ 是"合并层"的结构性变糊，不是可调的画质旋钮）。
  //   需要用 ?lod=1 显式开启，并按资产验证通过后才上。
  const enableLod = vr && bool(q.get('lod'), sBool('lod', false));
  // 瓦片 + 流式：闭环调度默认开启（需要这两项都成立才有"预算"可调）
  const tilesParam = q.get('tiles') || sStr('tiles', '') || null;
  const streamFlag = vr && bool(q.get('stream'), sBool('stream', false));

  return {
    vr,
    model: q.get('model') || sStr('model', '/models/butterfly-ai.spz'),
    tiles: tilesParam,
    grid: Math.max(1, Math.min(5, Math.round(num(q.get('grid'), sNum('grid', 1))))),
    // ★ 默认**不建 LoD 树**（见上方 enableLod 的说明）：?lod=1 才建
    enableLod,
    // LoD 构建算法只在真正建树时才有意义（否则 lodq=1 只是空开关，易造成"配了以为生效"）
    lodQuality: enableLod && bool(q.get('lodq'), sBool('lod_quality', false)),
    culling: vr && bool(q.get('cull'), sBool('cull', true)),
    fileTypeOverride: q.get('ft') ?? null,
    // ★ 固定机位时强制关自动环绕：否则两档渲染的不是同一帧，画质门禁无意义
    autoOrbit: pose ? false : bool(q.get('orbit'), sBool('orbit', true)),
    probe: bool(q.get('probe'), sBool('probe', true)),
    /**
   * ★ 2026-11-28：瓦片+流式模式**默认开启**闭环调度（帧时间驱动，可 ?auto=0 关闭）。
   *   原因：瓦片路径此前没有全局预算，近景会掉到 14fps；接入预算后仍需"按设备自动松紧"，
   *   否则每台机器都要手调 budget。
   */
    auto: vr && bool(q.get('auto'), sBool('auto', Boolean(tilesParam && streamFlag))),
    targetFrameMs: parseTargetFrameMs(search || ''),
    pose,
    fov,
    tf: q.get('tf') || null,
    flip: bool(q.get('flip'), sBool('flip', true)),
    // A/B 同屏：默认关（多一套 renderer 有成本，只在对比时开）
    ab: vr && bool(q.get('ab'), sBool('ab', false)),
    abModel: q.get('abModel') || null,
    abVr: bool(q.get('abVr'), sBool('abVr', false)),
    /** 底部复现信息条：默认只显示细条（不拦鼠标）；`?footer=0` 完全隐藏 */
    footer: bool(q.get('footer'), sBool('footer', true)),
    // 距离分档（?tiers=urlNear,urlMid,urlFar）：按相机距离自动切换清晰度档（地图/变焦模型的雏形）
    // ★ 以下四项此前**只能从 URL 配**（后台 nav_menu.config 写了也不生效）——2026-11-01 补齐
    tiers: q.get('tiers')
      ? (q.get('tiers') as string).split(',').map((x) => x.trim()).filter(Boolean)
      : sList('tiers'),
    tierBands: (q.get('tierBands') || (sList('tier_bands').join(',') || '1.5,4'))
      .split(',')
      .map((x) => Number(x.trim()))
      .filter((n) => Number.isFinite(n) && n > 0),
    tierAuto: q.has('tier') ? q.get('tier') === 'auto' : sBool('tier_auto', false),
    cam: pickEnum('cam', 'cam_mode', ['orbit', 'walk', 'fly'] as const, 'orbit'),
    occMode: pickEnum('occm', 'occlusion_mode', ['hiz', 'ray'] as const, 'hiz'),
    gpu: q.has('gpu') ? bool(q.get('gpu'), false) : sBool('gpu', false),
    // 流式按需加载（默认开）：瓦片模式下"初始只载 N 块，其余按视锥补"
    stream: bool(q.get('stream'), sBool('stream', true)),
    streamInit: Math.min(256, Math.max(1, Math.round(Number(q.get('streamInit') ?? sNum('stream_init', 8))))),
    budget,
    query: search || '',
  };
}

/** 生成"同一配置的对照 URL"（HUD 一键切基线/优化） */
export function toVrLabUrl(cfg: { model: string; grid: number }, vr: boolean): string {
  const q = new URLSearchParams();
  q.set('vr', vr ? '1' : '0');
  q.set('model', cfg.model);
  if (cfg.grid > 1) q.set('grid', String(cfg.grid));
  return `/vr-lab?${q.toString()}`;
}

// ===========================================================================
// 下方两块是"预算 → 消费方"的唯一映射。任何页面/适配器都**必须**走这里，
// 不许各自把 budget 字段抄一遍（方案 §12.1 单一真源；Red Flag：参数出现第三处即违规）。
// ===========================================================================

/**
 * 预算 → SparkRenderer 构造参数。
 * 只在启用时返回（避免把 undefined 塞进构造器，导致默认值被意外覆盖）。
 * @param vr null = 未启用 ⇒ 返回 {}，调用方展开后与改造前逐字段一致
 */
export function sparkVrOptions(vr: { budget: VrBudget; enableLod: boolean } | null): Record<string, unknown> {
  if (!vr) return {};
  const b = vr.budget;
  return {
    enableLod: vr.enableLod,
    ...(vr.enableLod
      ? {
          lodSplatCount: b.lodSplatCount,
          lodSplatScale: b.lodSplatScale,
          lodRenderScale: b.lodRenderScale,
          maxPagedSplats: b.maxPagedSplats,
        }
      : {}),
    minSortIntervalMs: b.minSortIntervalMs,
    sortRadial: b.sortRadial,
    clipXY: b.clipXY,
    coneFov0: b.coneFov0,
    coneFov: b.coneFov,
    coneFoveate: b.coneFoveate,
    behindFoveate: b.behindFoveate,
  };
}

/**
 * 画质参数（与生产 `SparkEngineAdapter` 的定稿值同源）。
 * ★ 2026-10-30 审查：此前 VrLabPage 里又写了一遍 `maxStdDev √5 / minAlpha 0.008 / blurAmount 0.12`
 *   —— 属于"同一组参数两处出现"的 §12.1 违规苗头，统一收到这里，页面/适配器都从这里取。
 * 注意：这几个是**画质**参数（不是预算），改动会直接改画风，必须与生产同步评审。
 */
export const SPARK_QUALITY = {
  maxStdDev: Math.sqrt(5),
  minAlpha: 0.008,
  blurAmount: 0.12,
} as const;

/**
 * 实例剔除外扩（世界单位）的唯一算法：取 `max(2% 包围盒对角线, 1mm)`。
 * ★ 2026-10-30 审查：此前 culler 全局 pad=0.08 **再叠加** 逐 mesh pad=2% 对角线 ⇒ 双重外扩，
 *   小模型上把"可剔"的实例又留了回来（剔除率虚低）。现规定：**culler 全局 pad 恒为 0**，
 *   外扩只由调用方按本函数算一次后并入包围盒。
 */
export function cullPadFor(diagonal: number): number {
  return Math.max(diagonal * 0.02, 0.001);
}

/**
 * Governor 档位与"用户显式 sortMs"的合并规则：**用户给的值是下限**。
 * ★ 2026-10-30 审查：此前 governor 的 L0 直接写 `sortMs=0`，会把 `?sortMs=33` 这类显式实验参数抹掉（双真源）。
 */
export function mergeSortMs(explicitMs: number, levelMs: number): number {
  return Math.max(explicitMs, levelMs);
}

/** 设备档 → 预设名（引擎层 setPerformanceTier 与实验台共用同一张表） */
export const TIER_TO_PROFILE: Record<'high' | 'medium' | 'low', string> = {
  high: 'desktop',
  medium: 'mobileHigh',
  low: 'mobileMid',
};

/**
 * 按设备档取预算（取代适配器里那张独立的 LOD_BUDGETS 表——
 * 旧表 6M/3M/1M 与 deviceBudget 的 2.5M/1.2M/0.8M 是**两套真源**，已按 §12.1 合并）。
 */
export function budgetForTier(tier: 'high' | 'medium' | 'low'): VrBudget {
  return { ...(BUDGET_PRESETS[TIER_TO_PROFILE[tier]] ?? BUDGET_PRESETS.desktop) };
}

// ===========================================================================
// 固定机位（画质门禁用）：让基线档与优化档渲染**完全相同的一帧**，
// 否则 SSIM/像素差比较毫无意义（相机不同 → 差值是机位差不是画质差）。
// ===========================================================================

export interface VrPose {
  /** 相机位置 */
  position: [number, number, number];
  /** 注视点 */
  target: [number, number, number];
}

/** `?pose=x,y,z,tx,ty,tz`（世界坐标，逗号分隔）；非法/缺省返回 null */
export function parsePose(raw: string | null): VrPose | null {
  if (!raw) return null;
  const parts = raw.split(',').map((s) => Number(s.trim()));
  if (parts.length !== 6 || parts.some((n) => !Number.isFinite(n))) return null;
  return {
    position: [parts[0], parts[1], parts[2]],
    target: [parts[3], parts[4], parts[5]],
  };
}
