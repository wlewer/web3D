/**
 * 前台展厅 —— 公开清单数据访问层（E3 纯消费端）
 *
 * 数据源：GET /api/v1/scenes/public/{scene_id}/manifest（匿名可读，仅 published）
 * 结构真源：backend/app/services/scene_manifest.py（build_manifest / build_product）
 *
 * 纪律：
 *   - 本文件是 manifest v3 的**前端只读镜像**，禁止在此发明后端没有的字段。
 *   - 匿名端点用原生 fetch（不走 admin axiosInstance，避免无谓的鉴权头与 401 拦截器）。
 *
 * @date 2026-09-12
 */
import { buildApiUrl } from '@/utils/apiConfig';
import type { ModelTransformParams } from '@/types/render-config';

/** 清单等待上限：超过则中止并提示重试，避免慢网下永久卡在 loading */
const MANIFEST_TIMEOUT_MS = 15000;

/** 模型引用（清单内 URL 已是绝对地址，历史数据兜底再解析一次） */
export interface ManifestModel {
  modelId: string | null;
  name: string | null;
  url: string | null;
  format: string | null;
  streaming: boolean;
  thumbnail?: string | null;
  /**
   * 资产级渲染校正（倒立/侧躺修正）。
   * 类型复用编排器同一真源 `@/types/render-config`，禁止在展厅侧另立形状。
   */
  modelTransform?: ModelTransformParams | null;
}

/** 摆放变换（米 / 欧拉角 XYZ·度 / 统一缩放；rotationY 旧键仅在归一前可能出现） */
export interface ManifestTransform {
  position: [number, number, number];
  rotation: [number, number, number];
  scale: number;
}

/**
 * 子标注（worldAnchor 为服务端派生便捷值）
 * description / imageUrl 为「标注内容卡」预留字段（后台录入后随 manifest 下发；
 * 前台在后台未录入时用演示占位展示效果，便于决策是否上线该字段）。
 */
export interface ManifestNote {
  id: string;
  title: string;
  anchor: [number, number, number];
  worldAnchor: [number, number, number];
  /**
   * ★ 展签形态（2026-09-21 A+B 混合）：auto / pole（立柱）/ leader（引线悬浮）。
   *   历史快照可能带旧值 pin / bubble / label —— 渲染层归一（noteSignLayout），此处不裁。
   */
  style?: string | null;
  /** ★ 展签字号：s / m / l（历史档位，仅旧快照兜底） */
  font?: string | null;
  /** ★ 展签大小 = 徽章直径（米，直接输入；2026-09-21 起新文档用这个，卡片按比例联动） */
  badgeSize?: number | null;
  /**
   * ★ 后端 `build_product` 输出为 `note.get("description") or None`，
   *   即**可能显式为 null**（不是缺字段）。此处必须 `| null`，
   *   否则编排文档派生（`manifestFromDoc`）与清单派生的两份对象类型对不上。
   */
  description?: string | null;
  imageUrl?: string | null;
  /**
   * ★ 语音导览音频（P1）：后端**仅在缓存命中时出键**，未命中（首次发布/合成失败）
   *   ⇒ 键不存在 ⇒ 前台自动降级为「不渲染 🔊」（与「空正文不渲染」同一分支）。
   *   值为**相对路径**（/app/audio-guide/{hash}.mp3），须经 resolveAudioUrl 拼 origin。
   */
  audioUrl?: string | null;
}

/** 编号热点 */
export interface ManifestHotspot {
  seq: number;
  anchor: [number, number, number];
  worldAnchor: [number, number, number];
  offsetAlong: number;
}

/**
 * 商品实例的运营信息（编排器 SceneInfo 的快照，字段可缺省）
 *
 * ★ B3（2026-09-14）：price/dimension 已升级为**结构化对象**；但**历史已发布**场景的
 *   快照里仍是旧 string，且本文件是只读镜像不许改数据 —— 故为联合类型，
 *   展示统一走 `formatPriceDisplay` / `formatDimensionDisplay`（两种都兼容）。
 */
export interface ManifestInfo {
  category?: string;
  tagline?: string;
  price?: { amount?: number; currency?: string; note?: string } | string | null;
  dimension?: { w?: number; h?: number; d?: number; unit?: string } | string | null;
  specs?: Array<[string, string]>;
  summary?: string;
}

/** 尺度校准依据（实高反推） */
export interface ManifestFit {
  realHeightMm?: number;
  modelHeightM?: number;
  modelBottomM?: number;
  autoScaled?: boolean;
  /** ★ 枢轴归一偏移（2026-09-16）：模型几何烘焙偏移校正，挂载链/世界锚点全链对齐用 */
  pivot?: [number, number, number];
  /** 枢轴归一迁移标记：true = 坐标已含烘焙偏移（新建实例/已迁移存量） */
  pivotDone?: boolean;
}

/** 商品条目（productKey = 编排器 instanceId，前台选中态唯一键） */
export interface ManifestProduct {
  productKey: string;
  seq: number;
  alias: string;
  model: ManifestModel;
  transform: ManifestTransform;
  fit: ManifestFit;
  info: ManifestInfo;
  notes: ManifestNote[];
  hotspot: ManifestHotspot | null;
  /**
   * ★ 商品 ↔ 业务实体（S3.5 实体下钻）：随快照固化；面板 entityScope='selected' 时，
   * 展厅把它作为 `entity_id` 透传取数。服务端只认快照内出现过的值（白名单）。
   */
  entityId?: string | null;
  /**
   * ★ 实例动效（2026-09-24）：自转等动态效果，与编排器 SceneInstance.motion 同构。
   *   渲染由 useInstanceMotion 驱动（编辑器/展厅同一 hook）。旧快照无该键 = 无动效。
   */
  motion?: { spin?: { enabled: boolean; speedDegPerSec?: number; axis?: 'x' | 'y' | 'z'; startDelayMs?: number; phaseDeg?: number } };
  /** ★ 语音导览音频（P1，同 note.audioUrl 语义：命中才出键、相对路径） */
  audioUrl?: string | null;
  /** ★ 拍照海报（优先于 model.thumbnail 用于左栏卡片） */
  posterImage?: string | null;
  /** ★ 拍摄时的镜头坐标（点击左栏卡片 → 相机 flyTo 到此位置） */
  shotCamera?: {
    position: [number, number, number];
    target: [number, number, number];
    zoom?: number;
  } | null;
}

/** 空间底模（场景级） */
export interface ManifestRoom {
  model: ManifestModel;
  transform: ManifestTransform;
  defaultCamera: {
    id: string;
    label: string;
    position: [number, number, number];
    target: [number, number, number];
    zoom?: number;
  } | null;
  /** 空间介绍（前台右栏空态展示） */
  description?: string;
  /** ★ 语音导览音频（P1，同 note.audioUrl 语义：命中才出键、相对路径） */
  audioUrl?: string | null;
}

/**
 * 数据面板绑定引用（快照里**只有引用**，没有帧数据；活帧走匿名白名单代理端点：
 * GET /scenes/public/{sceneId}/panel-frame?panel_id=…，永不白屏）
 */
export interface ManifestPanelBinding {
  datasourceId: string;
  /** 显示槽位映射：label 为帧 data 的键，path 为数据源 JSON 路径 */
  fields: Array<{ label: string; path: string; unit?: string }>;
  refreshMs: number;
  resource?: string;
  /** ★ 实体下钻（S3.5）：'selected' = 取数带当选商品的 entity_id（服务端白名单校验后才生效） */
  entityScope?: 'selected' | null;
}

/** 面板点击交互（清单白名单版：后端只放行 http(s) 直链与存在的航点 id） */
export interface ManifestPanelInteraction {
  onClick: 'openUrl' | 'focusWaypoint';
  url?: string;
  waypointId?: string;
  hint?: string;
}

/** 数据面板（3D 空间锚定；worldAnchor 服务端已按「摆放 ∘ 资产基准 ∘ 枢轴」派生） */
export interface ManifestPanel {
  id: string;
  title?: string | null;
  /** ★ 与 types.ts ScenePanelComponent / 渲染器 PanelComponent / 后端白名单四方同步 */
  component: 'kpi' | 'line' | 'table' | 'status' | 'image' | 'video' | 'sign' | 'web';
  /** ★ 展签正文（component='sign' 用；标题复用 title） */
  text?: string | null;
  /** ★ 展签自动讲解（2026-11-09）：true ⇒ 展厅点展签即朗读（标题+正文） */
  autoRead?: boolean | null;
  /** ★ 展签讲解音频（发布时合成命中才有；无则前端用浏览器 TTS 兜底） */
  audioUrl?: string | null;
  /** 正面朝向（度，绕 Y；0=+Z）；null/缺省 = +Z（后端 build_panels 归一后透传） */
  rotationY?: number | null;
  /** ★ 逐面板渲染方式覆盖（缺省 = 跟随 manifest.overlay.panelMode） */
  renderMode?: 'surface' | 'overlay' | 'auto' | null;
  instanceId: string | null;
  anchor: [number, number, number];
  worldAnchor: [number, number, number];
  size: { w: number; h: number };
  /** ★ 视频声音模式（muted/near/always；缺省 near 近场自动）——消费端归一 */
  audioMode?: string | null;
  /** ★ 2026-11-10 自定义版式（后端白名单归一后透传；缺省 = 历史样式） */
  layout?: import('./panelLayout').PanelLayout | null;
  /** ★ 2026-11-12 点击交互（发布快照透传；缺省 = 飞近 + 朗读默认行为） */
  interaction?: ManifestPanelInteraction | null;
  binding: ManifestPanelBinding;
}

/**
 * 轻量卡片（2026-11-07 数字孪生悬浮层）：屏幕空间 DOM 渲染，**不吃 CanvasTexture**，
 * 所以与面板各自有独立护栏（面板 12 = 纹理预算；卡片 240 = DOM 预算）。
 * ★ kind 白名单三方同源：scene-composer/types.ts · overlay/cardRegistry.tsx · 后端 _CARD_KINDS
 */
export interface ManifestCard {
  id: string;
  kind: 'gauge' | 'sop' | 'reminder' | 'alert' | 'text' | 'entity' | 'table' | 'kpi';
  title?: string | null;
  instanceId: string | null;
  /** 锚点（挂实例=实例局部坐标）；★ 真源，worldAnchor 只是便捷值 */
  anchor: [number, number, number];
  worldAnchor: [number, number, number];
  /** 像素尺寸（不随距离缩放）——"字永远清晰"的根 */
  sizePx: { w: number; h: number };
  /** ★ 2026-11-10 自定义版式（白名单归一后透传；缺省 = 历史样式） */
  layout?: import('./panelLayout').PanelLayout | null;
  priority: number;
  placement: 'world' | 'billboard' | 'screen-edge';
  occlusion: 'none' | 'dim' | 'hide';
  offsetPx?: [number, number];
  /** ★ 2026-11-26 世界轴偏移（卡片中心 = worldAnchor + 本向量；存在即优先于 offsetPx） */
  offsetWorld?: [number, number, number];
  /** 距离显隐区间（米），照 Cesium distanceDisplayCondition 语义 */
  distanceDisplay?: [number, number];
  allowOverlap?: boolean;
  ignorePlacement?: boolean;
  paddingPx?: number;
  unit?: string | null;
  text?: string | null;
  content?: {
    columns?: Array<{ key: string; label: string; widthPx?: number }>;
    rows?: Array<{ cells: string[]; state?: 'normal' | 'warn' | 'fault' | 'done' }>;
    tabs?: Array<{ id: string; label: string }>;
    steps?: Array<{ title: string; text?: string; imageUrl?: string }>;
    thresholds?: [number, number];
  } | null;
  binding: ManifestPanelBinding;
}

/** 悬浮层场景级设置（scenes.data.overlay 透传；空则不下发） */
export interface ManifestOverlay {
  panelMode?: 'surface' | 'overlay' | 'auto';
  cardMode?: 'overlay';
  declutter?: boolean;
  maxExpanded?: number;
}

/** 作业空间（scenes.data.twin 透传；无 spaces 则不下发 ⇒ 前台不渲染导航，旧场景零变化） */
export interface ManifestTwin {
  defaultSpaceId?: string;
  spaces: Array<{
    id: string;
    name: string;
    icon?: string;
    note?: string;
    /** CameraPose 原样透传（清单不重塑机位字段；前台按 CameraPose 消费） */
    camera?: unknown;
    walk?: { speedMps?: number; eyeHeightM?: number };
    cruiseOverride?: { mode?: 'orbit' | 'path'; waypointIds?: string[]; loop?: boolean };
    showInstances?: string[];
    showPanels?: string[];
    showCards?: string[];
    rail?: string[];
    pill?: { label?: string; binding?: ManifestPanelBinding };
  }>;
}

/** 电子围栏（M5）：地面轮廓 [x,z] + 高度区间；空则不下发 */
export interface ManifestFence {
  id: string;
  name?: string;
  ring: Array<[number, number]>;
  yRange?: [number, number];
  hysteresisM?: number;
}

/** SceneManifest v3 顶层结构 */
export interface SceneManifest {
  manifestVersion: number;
  sceneId: string;
  name: string;
  generatedAt: string | null;
  coordinateSystem: Record<string, string>;
  room: ManifestRoom | null;
  products: ManifestProduct[];
  /** ★ B2 场景封面（scenes.cover_url）；null = 未设置（前台回退商品海报/底模缩略图） */
  coverUrl?: string | null;
  /** ★ 数据面板（2026-09-18）：仅当场景配置了面板才存在（旧清单零破坏） */
  panels?: ManifestPanel[];
  /** ★ 看板距离剔除阈值（米；0=不剔除；缺省 30）——场景数据透传，消费端钳制 */
  panelCullM?: number | null;
  /** ★ 轻量卡片（2026-11-07）：仅当场景配了卡片才存在（空则不下发 ⇒ 旧清单零破坏） */
  cards?: ManifestCard[];
  /** ★ 悬浮层设置（渲染模式等；缺省 = 历史行为） */
  overlay?: ManifestOverlay | null;
  /** ★ 作业空间编排（缺省 = 前台不渲染顶部导航） */
  twin?: ManifestTwin | null;
  /** ★ 电子围栏（缺省 = 没有围栏，前台零变化） */
  fences?: ManifestFence[] | null;
  /**
   * ★ 语音导览总开关（P1）：后端**仅当作者在场景设置里显式关闭**时才下发 `{enabled:false}`
   *   （scenes.data.audioGuide.enabled，零迁移落点）。**缺省不下发 = 开启**，
   *   保证旧清单零破坏（与 cruise.orbitAfterPath 同款「缺省不下发」约定）。
   */
  audioGuide?: { enabled?: boolean; /** 走近自动讲解触发半径（米，2~60；缺省 5） */ radiusM?: number } | null;
  stats: { productCount: number; hotspotCount: number; noteCount: number; panelCount?: number; cardCount?: number };
  /**
   * 巡航配置。★ B1：order（巡航顺序，instanceId 列表）与 loop（是否循环）为
   * 新扩展字段，旧清单可能没有 —— 消费端缺省按 products 顺序 + 循环。
   * ★ 轨道巡航（2026-09-14）：mode（orbit/path）/ waypoints（航点轨迹）/ speed（米/秒）
   * 为 path 模式扩展；orbit 模式消费方忽略 waypoints。旧清单缺 mode → 按 orbit。
   */
  cruise: {
    enabled: boolean;
    intervalMs: number;
    order?: string[];
    loop?: boolean;
    mode?: 'orbit' | 'path';
    waypoints?: Array<{
      id: string;
      position: number[];
      target: number[];
      fov?: number;
      dwellMs?: number;
      label?: string;
    }>;
    speed?: number;
    /** ★ 商品 360° 环绕半径（米）；缺省/0 = 自动按实高推算（2026-09-17 环绕距离控制） */
    orbitDistance?: number;
    /**
     * ★ path 模式走完一圈后是否继续商品 360° 环绕（2026-09-17）。
     * 缺省/true = 轨道 + 商品环绕（历史行为）；**显式 false = 纯轨道漫游**（循环重走）。
     * 只作用于 path 模式。
     */
    orbitAfterPath?: boolean;
  };
}

/**
 * 拉取公开清单。404 = 未发布或不存在（草稿永不可匿名读）。
 *
 * ★ 中断纪律（项目 P0）：外部 signal（组件卸载/切场景）与本函数自带的**超时**任一触发即中止请求，
 *   避免「组件已卸载请求还在跑」与慢网下永久挂起（loading 永远为 true）。
 *   中止/超时抛 AbortError / TimeoutError，调用方据此静默或提示重试。
 */
export async function fetchPublicManifest(sceneId: string, signal?: AbortSignal): Promise<SceneManifest> {
  const ctrl = new AbortController();
  const forward = () => ctrl.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) ctrl.abort(signal.reason);
    else signal.addEventListener('abort', forward, { once: true });
  }
  const timer = setTimeout(() => ctrl.abort(new DOMException('清单加载超时', 'TimeoutError')), MANIFEST_TIMEOUT_MS);

  try {
    const resp = await fetch(buildApiUrl(`/api/v1/scenes/public/${encodeURIComponent(sceneId)}/manifest`), {
      signal: ctrl.signal,
    });
    if (resp.status === 404) {
      throw new Error('场景未发布或不存在');
    }
    if (!resp.ok) {
      throw new Error(`清单加载失败（HTTP ${resp.status}）`);
    }
    // 实测响应为包装结构：{success, sceneId, name, status, publishedAt, version, data: <SceneManifest>}
    // 兼容裸 manifest（直接含 products）的形态，防止后端响应包装层变化时前台崩掉。
    const payload = (await resp.json()) as Record<string, unknown>;
    const wrapped = payload.data as SceneManifest | undefined;
    const candidate = (wrapped && Array.isArray(wrapped.products) ? wrapped : payload) as SceneManifest;
    if (!candidate || !Array.isArray(candidate.products)) {
      throw new Error('清单格式异常');
    }
    return candidate;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forward);
  }
}

/** 从当前 URL 取场景 id（/showroom?scene=<id>） */
export function sceneIdFromUrl(): string | null {
  const q = new URLSearchParams(window.location.search);
  return q.get('scene') || null;
}
