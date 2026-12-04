/**
 * 展厅场景编排 —— 数据模型（SceneManifest v3 的前端镜像）
 *
 * 设计依据：docs/02-设计文档/3DGS空间展厅-场景编排与标注编辑器规格-v1.0.md
 *   §5 SceneManifest v3（3D 锚定版）
 *   §6.1 三层坐标链：场景世界坐标 → 实例局部坐标 → 模型局部坐标
 *
 * 命名纪律（规格 §6.5）：场景 scene / 实例 instance / 热点 hotspot / 子标注 note / 机位 camera preset。
 * 坐标单位统一为「米」（meters），朝向用欧拉角（度·XYZ 序）表达，写库时转四元数。
 *
 * @date 2026-09-11
 */
import type { ModelTransformParams } from '@/types/render-config';
import { parseCameraConfig } from '@/utils/cameraParams';
import { anchorLocalOfWorld, anchorWorldOf } from './transformMath';

/**
 * ★ 展签形态 / 字号类型真源 = 渲染内核 `@/showroom/noteSignLayout`（归一逻辑也在那边），
 *   此处 import + re-export 供文档模型与 UI 复用 —— 禁止在本文件另写一份联合类型（同物异名铁律）。
 *   为什么真源在 showroom：卡片世界尺寸/排布数学与形态判定同源，编辑器与展厅共用同一内核。
 */
import type { NoteSignStyle, NoteSignFont, LegacyNoteSignStyle } from '@/showroom/noteSignLayout';
import { sanitizePanelLayout } from '@/showroom/panelLayout';
export type { NoteSignStyle, NoteSignFont, LegacyNoteSignStyle };

/** 重新导出供 store / 组件引用 */
export type { ModelTransformParams };

/** 三元组 */
export type Vec3 = [number, number, number];

/**
 * 商品自动贴地缩放的目标展示高度（米）。
 * 加载后若尚未手动标定（fit.autoScaled=false），按此反推 scale 并令模型底部贴地，
 * 这样「加商品」所见即所得——落进空间、尺寸合理、站在地面，而非叠在世界原点看不见。
 */
export const TARGET_DISPLAY_HEIGHT_M = 1.4;

/** 模型库引用（空间底模 / 商品源模型） */
export interface ModelRef {
  /** 模型库主键 */
  modelId: string;
  /** 运营显示名（快照自模型库，允许场景内别名覆盖） */
  name: string;
  /** 可加载 URL（已解析为绝对地址） */
  url: string;
  /** 格式，如 spz / splat / ply / glb */
  format: string;
  /** 是否流式（3DGS PCSOGS） */
  streaming?: boolean;
  /** 缩略图 */
  thumbnail?: string;
  /**
   * 资产级渲染校正（快照自模型库 `metadata_json.renderConfig.modelTransform`）。
   * 典型用途：修正数据源坐标系导致的**倒立/侧躺**（rotation: [π,0,0]）。
   * 这是模型库的单一真源，编排器与前台展厅照搬消费，禁止在此二次发明约定。
   */
  modelTransform?: ModelTransformParams;
  /**
   * ★ 模型库分类（character/scene/architecture/nature/prop/food/other…）。
   * 用于「空间底模」候选判定（建筑/场景/自然类优先）。
   */
  category?: string;
  /**
   * ★ 源文件大小（字节）。用于「空间底模」候选判定与展示：
   * 空间级扫描（能走进去的大场景）通常 ≥ 100MB，而小物件只有几 MB。
   */
  fileSize?: number;
  /**
   * ★ 模型库自带的镜头参数（原始 JSON 字符串，快照自 `models_3d.camera_params`）。
   *
   * 为什么要在引用里带上它：模型作者在模型库里保存过「最佳机位」，选中底模时把它
   * 采纳为**场景默认机位**（`room.defaultCamera`）即可开箱得到正确取景；
   * 否则引擎自动取景会把镜头怼进点云内部，中栏糊成一团（用户实测：郴州别墅）。
   *
   * 解析一律走 `@/utils/cameraParams` 的 `parseCameraConfig`（该列混着 4 种形状，
   * 单一真源），禁止在组件里自行 JSON.parse。
   */
  cameraParams?: string;
}

/**
 * 由模型自带镜头派生场景机位（`CameraPose`）。
 *
 * 用途：选中空间底模时采纳模型作者的机位，避免自动取景糊成一团。
 * 无有效镜头（未保存 / 形状不认识）时返回 `null`，由调用方回退自动取景。
 */
export function cameraPoseFromModel(model: Pick<ModelRef, 'cameraParams'>): CameraPose | null {
  const cfg = parseCameraConfig(model.cameraParams);
  if (!cfg) return null;
  return {
    id: 'model-default',
    label: '模型自带机位',
    position: cfg.position,
    target: cfg.target,
    zoom: cfg.zoom ?? 1,
    ...(typeof (cfg as { fov?: number }).fov === 'number' ? { fov: (cfg as { fov?: number }).fov } : {}),
  };
}

/**
 * 商品实例的摆放变换
 *
 * ★ v2（2026-09-12）：rotationY（绕 Y 单轴·度）升级为 rotation（完整欧拉角·度·THREE 默认 XYZ 序），
 *   支撑 TransformControls 三轴旋转拖拽。rotationY 契约已废弃，仅归一化时兼容读取。
 */
export interface InstanceTransform {
  /** 场景世界坐标（米） */
  position: Vec3;
  /** 欧拉旋转（度，THREE 默认 XYZ 序） */
  rotation: Vec3;
  /** 统一缩放系数（1 = 模型原始尺寸） */
  scale: number;
}

/**
 * 旧数据归一：rotation 缺失时从废弃键 rotationY（或兜底 0）派生 [0, ry, 0]。
 * 服务端 to_document 已做同样归一，这里是本地草稿/旧缓存的最后防线。
 */
export function normalizeTransform(raw: unknown): InstanceTransform {
  const t = (raw ?? {}) as Record<string, unknown>;
  const pos = Array.isArray(t.position) && t.position.length >= 3 ? t.position : [0, 0, 0];
  const rot = Array.isArray(t.rotation) && t.rotation.length >= 3 ? t.rotation : [0, Number(t.rotationY) || 0, 0];
  return {
    position: [Number(pos[0]) || 0, Number(pos[1]) || 0, Number(pos[2]) || 0],
    rotation: [Number(rot[0]) || 0, Number(rot[1]) || 0, Number(rot[2]) || 0],
    scale: Number(t.scale) > 0 ? Number(t.scale) : 1,
  };
}

/** 数字舞台演员元数据归一：只保留合法来源/动作/可见性 */
export function sanitizeStageActor(raw: unknown): StageActorMeta | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as Record<string, unknown>;
  const source = o.source === 'ai_generated' || o.source === 'video_avatar' || o.source === 'url_import'
    ? o.source : 'model_library';
  const motionRaw = o.motion && typeof o.motion === 'object' ? o.motion as Record<string, unknown> : null;
  const kind = motionRaw?.kind === 'clip' || motionRaw?.kind === 'procedural' || motionRaw?.kind === 'none' ? motionRaw.kind : undefined;
  return {
    source,
    visible: o.visible !== false,
    ...(kind ? {
      motion: {
        kind,
        ...(typeof motionRaw?.clip === 'string' ? { clip: motionRaw.clip } : {}),
        ...(typeof motionRaw?.spin === 'number' && Number.isFinite(motionRaw.spin) ? { spin: motionRaw.spin } : {}),
        ...(typeof motionRaw?.startSec === 'number' && Number.isFinite(motionRaw.startSec) && motionRaw.startSec >= 0
          ? { startSec: motionRaw.startSec } : {}),
        ...(typeof motionRaw?.speed === 'number' && Number.isFinite(motionRaw.speed) && motionRaw.speed > 0
          ? { speed: motionRaw.speed } : {}),
      },
    } : {}),
  };
}

/** 数字舞台配置归一：非法/缺省值回退，旧场景不会因此被改写 */
export function sanitizeStageConfig(raw: unknown): StageConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as Record<string, unknown>;
  const env = o.environment && typeof o.environment === 'object' ? o.environment as Record<string, unknown> : {};
  const tl = o.timeline && typeof o.timeline === 'object' ? o.timeline as Record<string, unknown> : {};
  const floor = env.floor === 'none' || env.floor === 'studio' || env.floor === 'stage' || env.floor === 'outdoor' ? env.floor : 'studio';
  const lighting = env.lightingPreset === 'showcase' || env.lightingPreset === 'dramatic' ? env.lightingPreset : 'training';
  const takes = Array.isArray(tl.takes) ? tl.takes.map((t) => {
    if (!t || typeof t !== 'object') return null;
    const r = t as Record<string, unknown>;
    if (typeof r.instanceId !== 'string' || !r.instanceId) return null;
    return {
      id: typeof r.id === 'string' && r.id ? r.id : `take-${r.instanceId}`,
      instanceId: r.instanceId,
      startSec: Number.isFinite(Number(r.startSec)) ? Math.max(0, Number(r.startSec)) : 0,
      durationSec: Number.isFinite(Number(r.durationSec)) ? Math.max(0, Number(r.durationSec)) : 0,
      ...(r.motion && typeof r.motion === 'object' ? { motion: sanitizeStageActor({ ...r, source: 'model_library' })?.motion } : {}),
    } as StageTake;
  }).filter((x): x is StageTake => !!x) : [];
  const cameraPresets = Array.isArray(o.cameraPresets) ? o.cameraPresets.filter((c): c is StageCameraPreset => {
    if (!c || typeof c !== 'object') return false;
    const r = c as Record<string, unknown>;
    return typeof r.id === 'string' && !!r.id && !!r.pose && typeof r.pose === 'object';
  }).map((c) => ({ ...c, name: typeof c.name === 'string' && c.name ? c.name : c.id })) : [];
  return {
    version: 1,
    environment: {
      presetId: typeof env.presetId === 'string' && env.presetId ? env.presetId : 'studio',
      floor,
      background: typeof env.background === 'string' && env.background ? env.background : '#000000',
      lightingPreset: lighting,
    },
    timeline: {
      durationSec: Number.isFinite(Number(tl.durationSec)) && Number(tl.durationSec) > 0 ? Number(tl.durationSec) : 2,
      fps: Number.isFinite(Number(tl.fps)) && Number(tl.fps) > 0 ? Number(tl.fps) : 10,
      takes,
    },
    cameraPresets,
  };
}

/**
 * 文档级归一：hydrate 前把所有实例与空间底模的 transform 统一成 v2 形状；
 * 实例 info 做价格/尺寸结构化归一（旧 string → ScenePrice/SceneDimension，
 * specs 里的「价格/尺寸」行搬入结构化字段，消除双真相）。
 */
export function normalizeSceneDocument<
  T extends {
    room: { transform: InstanceTransform } | null;
    instances: Array<{ transform: InstanceTransform; info?: unknown }>;
  },
>(doc: T): T {
  return {
    ...doc,
    room: doc.room ? { ...doc.room, transform: normalizeTransform(doc.room.transform) } : doc.room,
    // ★ 巡航归一：旧场景缺 mode/waypoints/speed 时补齐（消费方零歧义）
    cruise: normalizeCruise((doc as { cruise?: CruiseConfig }).cruise),
    // ★ 数据面板归一：旧文档缺 panels → []；脏项剔除（与后端 build_panels 同口径）
    panels: sanitizePanels((doc as { panels?: unknown }).panels),
    // ★ 场景扩展数据归一（2026-11-07）：卡片清洗 + 剔除阈值顶层/真源单向对齐。
    //   没有这一行，`doc.data.cards` 在 hydrate 后仍是 unknown，消费端要么各写一份兜底、
    //   要么在运行时炸——两种都是本仓反复出现过的"编辑了展厅没有"变体。
    data: normalizeSceneData((doc as { data?: unknown }).data, (doc as { panelCullM?: unknown }).panelCullM),
    instances: doc.instances.map((it) => {
      // ★ 子标注新字段补默认（旧数据无 description/imageUrl；一处兜住全部消费点）
      //   用 Array.isArray 自然收窄 unknown，避免 `as` 硬转（TS 会判定两侧类型不可重叠）
      const rawNotes = (it as { notes?: unknown }).notes;
      return {
        ...it,
        transform: normalizeTransform(it.transform),
        // ★ 动效归一（2026-09-24）：非法/越域参数回退缺省；无配置时**不下发键**（旧文档零负担）
        motion: sanitizeMotion((it as { motion?: unknown }).motion),
        // ★ 数字舞台演员：旧文档缺省；非法元数据丢弃，不影响普通展厅实例
        stageActor: sanitizeStageActor((it as { stageActor?: unknown }).stageActor),
        // ★ B3：价格/尺寸结构化归一（旧数据 price:'¥4,680' → 对象；specs 价格/尺寸行上收）
        info: normalizeInfo(it.info),
        notes: Array.isArray(rawNotes)
          ? rawNotes.map((n) => ({ description: '', imageUrl: null, ...(n as Record<string, unknown>) }))
          : [],
      };
    }),
  };
}

/** 尺度校准依据（规格 §6.2 方案 A：实高反推） */
export interface InstanceFit {
  /** 实体真实高度（毫米），运营录入 */
  realHeightMm?: number;
  /** 模型加载后的原始高度（米），由渲染器回填 */
  modelHeightM?: number;
  /**
   * 模型局部包围盒底部 y（米），由渲染器回填。
   * ★ 贴地吸附靠它而非「原点在几何中心」的假设：不同 splat 导出工具的原点约定不同，
   *   用实际的 box.min.y 才能算对：世界 y = position.y + scale × modelBottomM，令其为 0
   *   ⇒ position.y = −scale × modelBottomM。
   */
  modelBottomM?: number;
  /** 是否已按实高自动反推过 */
  autoScaled?: boolean;
  /**
   * ★ 接触面高度（米）——「落在什么面上」的单一真源。
   *
   * 背景（2026-09-16 用户实测）：此前新商品一律按 `position.y = −bottom × scale` 贴到
   * **世界地面 y=0**，于是「点在茶桌上 → 添加商品」的模型会从桌面掉到地板下——
   * 用户看到的正是「坐标乱跑」。落点交互记录点击处的**表面高度**后，贴面改为
   * `position.y = groundY − bottom × scale`：点桌面就站桌面、点地面才站地面。
   *
  * 缺省 0 = 世界地面（旧数据/旧流程行为完全不变，零破坏）。
  */
  groundY?: number;
  /**
   * ★ 枢轴归一偏移（模型局部、含资产基准校正后的空间，米）——「点位工具准确」的单一真源。
   *
   * 背景（2026-09-16 用户实测）：部分模型几何自带**烘焙偏移**（顶点不在原点，原点≠视觉中心），
   * 导致 Gizmo/文档坐标在根节点原点、视觉模型却在别处（"XYZ 世界坐标与实际模型不在一个点位"）。
   * 修法：挂载时把内容平移 −pivot（包围盒底面中心）挂进包裹组 → 摆放位置 = 视觉底面中心。
   *
   * 存量实例迁移约定：挂载时若无 pivotDone，自动把 doc 位置补偿 R·s·pivot（视觉保持不动）
   * 并写入本字段；新建实例 createInstance 直接置 pivotDone=true（落点即视觉，无需补偿）。
   */
  pivot?: Vec3;
  /** 枢轴归一迁移是否已完成（新建实例默认 true；存量实例首次挂载时补齐） */
  pivotDone?: boolean;
}

/**
 * ★ 贴面吸附目标 y（米）——「落到接触面」的**单一真源**（2026-09-16）。
 *
 * 世界 y_bottom = position.y + scale × modelBottomM；令其落到接触面高度 groundY：
 *   ⇒ position.y = groundY − scale × modelBottomM
 * groundY 缺省 0 = 世界地面（旧数据/旧流程零破坏）。
 *
 * ★ 消费方必须走本函数，禁止各自手写公式（防「同物异名」双实现漂移）：
 *   · SceneCanvas.handleModelMetrics（模型加载后自动贴面）
 *   · SceneCanvas.snapSelectedToGround（HUD 一键贴地）
 *   · InspectorPanel.snapToGround（右栏一键贴地）
 *
 * @param bottomM 模型局部包围盒底部（米，已含资产基准校正）
 * @param scale   实例统一缩放
 * @param groundY 接触面世界高度（米）；缺省 0
 * @returns 吸附后的 position.y（米，4 位小数）
 */
export function groundSnapY(bottomM: number, scale: number, groundY = 0): number {
  return Number((groundY - bottomM * scale).toFixed(4));
}

/**
 * 子标注（界面上的「N 处标注」→ 前台右栏「场景标注 N 处」内容卡）。
 * ★ 3D 呈现 = **展签**（2026-09-21 A+B 混合）：徽章常显、点击展开立柱/引线卡片。
 */
export interface SceneNote {
  id: string;
  /** 名称，如「整体比例」（前台胶囊/内容卡标题；展签卡头也印它） */
  title: string;
  /** 实例局部坐标 */
  anchor: Vec3;
  /** ★ 标注正文（细节讲解，纯文本支持换行；空串=未录入，按空态引导展示） */
  description: string;
  /** ★ 标注配图 URL（上传管线产物，同域 /app/scene-notes/…；null=未配图） */
  imageUrl: string | null;
  /**
   * ★ 展签形态（工具栏「落子标注 · 选项栏」设定）：
   *   auto=按摆放自动选（离地 ≤1.8m 立柱 / 更高走引线）/ pole=立柱展签 / leader=引线悬浮。
   *   历史值 pin / bubble / label 仍可能出现（旧草稿与已发布快照）——渲染层归一，勿在此裁剪。
   */
  style?: NoteSignStyle | LegacyNoteSignStyle;
  /**
   * ★ 展签大小 = **徽章直径（米）**，直接输入（2026-09-21 用户反馈：小/中/大档位没意义）；
   *   卡片宽按设计比例联动（0.12↔0.40）。域 [0.06, 0.30]，非法/越域回退 font 档兜底。
   *   `font` 仅服务历史文档（s/m/l），新文档不再写入。
   */
  badgeSize?: number;
  /** ★ 历史字号档（小 / 中 / 大）：仅旧数据兜底，新文档不再写入 */
  font?: NoteSignFont;
}

/** 编号热点（3D 锚定，规格 §6.4：编号即唯一交互入口） */
export interface SceneHotspot {
  /** 左栏顺序即序号（01…N），此处冗余存储便于展示 */
  seq: number;
  /** 实例局部坐标 → 跟随实例变换 */
  anchor: Vec3;
  /** 沿法线外移，防止陷面 */
  offsetAlong?: number;
}

/** 机位预设（含场景级全景机位与商品级 4 视角） */
export interface CameraPose {
  id: string;
  label: string;
  /** 相机世界坐标 */
  position: Vec3;
  /** 注视点世界坐标 */
  target: Vec3;
  /** 缩放级别（对齐 Base3DViewer 的 CameraConfig，便于直接 loadCameraConfig） */
  zoom?: number;
  /** 垂直视角（度）。模型库快照里的 fov=75 必须带上，否则默认 50 会像"怼近看"（2026-11-09 实测） */
  fov?: number;
  /**
   * ★ 机位快照（2026-10-28 编辑器闭环实测新增）：记录机位时同帧截取的缩略图（dataURL，~320px/jpeg0.6）。
   *   仅用于编辑器右栏「这个机位拍的是哪一眼」的可视化回看，前台播放不消费此字段；
   *   缺省（老数据 / 截图失败）时右栏回落到占位提示，不影响任何既有流程。
   */
  snapshot?: string;
}

/** 商品实例 */
/**
 * ★ 实例动效（2026-09-24 用户定稿「商品可以以自己为中心 360° 旋转，相当于动态效果」）
 *
 * 命名空间设计：`spin`（turntable 自转）先落地，后续「颗粒化分解→整合」特效
 * （`particles`）复用同一容器，避免以后再加一堆并列字段。
 *
 * 渲染契约（双端一致）：
 *   · **动画是偏移，不写文档**——每帧由 `useInstanceMotion` 计算
 *     `rotation[axis] = 文档基准角 + 累计角度`，文档/检查器/Gizmo 始终是唯一真源；
 *   · 与 `transform.rotation`（度·XYZ）同轴叠加，因此拖动 Gizmo 改角度不会打架；
 *   · 轴旋转中心 = 实例 wrapper 原点 = **视觉底面中心**（枢轴归一，2026-09-16）：
 *     y 轴即"绕自身中轴转"；x/z 轴会绕底面中心翻滚（如需绕几何中心翻滚需另加枢轴偏移）。
 */
export interface InstanceSpin {
  enabled: boolean;
  /** 角速度（度/秒）：正=俯视逆时针；域 [-360, 360]，缺省 30 */
  speedDegPerSec?: number;
  /** 旋转轴，缺省 'y' */
  axis?: 'x' | 'y' | 'z';
  /** 启动延迟（毫秒）：进场 0~60s 后开始转，缺省 0 */
  startDelayMs?: number;
  /** 相位偏移（度）：多实例错开起始角度，缺省 0 */
  phaseDeg?: number;
  /**
   * 触发方式（2026-09-24 用户定稿「默认关闭，点开哪个就触发播放」）：
   *   'always'（缺省）= 进入即持续自转（展台常转）；
   *   'click' = 默认**静止**，点击该商品（左栏卡片 / 画布商品 / 热点）才开始播放。
   */
  trigger?: 'always' | 'click';
  /** 仅 click 有效：true = 触发后持续循环；false（缺省）= 播完 durationMs 后停住（终态回到初始朝向） */
  loop?: boolean;
  /** 仅 click + !loop 有效：单次播放时长（毫秒）；0/缺省 = **恰好一整圈**（360° ÷ 速度） */
  durationMs?: number;
}

/**
 * ★ 颗粒化特效（2026-09-24 P2a）：模型「分解 → 整合」点云特效，完成后可接力自转。
 *
 * 视觉契约：progress = sin(π·u)（u∈[0,1] 为单次周期）→ 0(实体)→1(全散)→0(归位)，
 * 整合末段与原模型交叉接管（粒子归位后原模型重新可见），全程无黑帧无跳变。
 *
 * 格式支持：mesh 族（glb/gltf/stl/obj，以及以 THREE.Points 兜底加载的点云）；
 * 高斯族（sog/spz/splat/ply-splat）走 P2b 的 SplatMesh.objectModifier 路线（另行实现）。
 */
export interface InstanceParticles {
  enabled: boolean;
  /**
   * 触发方式：
   *   'load'（缺省）= 进入场景自动播放一次；
   *   'click' = 默认静止，点击该商品才开始播放（与自转共用同一触发令牌）；
   *   'loop' = 循环播放（分解↔整合往返）。
   */
  trigger?: 'load' | 'click' | 'loop';
  /** 单次周期时长（毫秒）：分解+整合往返总时长；域 [800, 20000]，缺省 2400 */
  durationMs?: number;
  /** 粒子数量：域 [1000, 60000]，缺省 12000（移动端自动减半） */
  particleCount?: number;
  /** 散开距离系数（× 模型高度）：域 [0.2, 4]，缺省 1.2 */
  scatterScale?: number;
}

export interface InstanceMotion {
  spin?: InstanceSpin;
  particles?: InstanceParticles;
}

/** 自转参数归一（消费端兜底）：非法/越域值一律回退安全缺省，绝不产出 NaN */
export function sanitizeSpin(raw: unknown): InstanceSpin | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const enabled = r.enabled === true;
  const num = (v: unknown, dflt: number, lo: number, hi: number): number => {
    const n = Number(v);
    if (!Number.isFinite(n)) return dflt;
    return Math.min(hi, Math.max(lo, n));
  };
  const axis = r.axis === 'x' || r.axis === 'z' || r.axis === 'y' ? r.axis : 'y';
  const spin: InstanceSpin = {
    enabled,
    speedDegPerSec: num(r.speedDegPerSec, 30, -360, 360),
    axis,
    startDelayMs: num(r.startDelayMs, 0, 0, 60000),
    phaseDeg: num(r.phaseDeg, 0, -360, 360),
    // ★ 触发方式（2026-09-24）：只认白名单值，其余一律回退 'always'（旧数据 = 常转，行为不变）
    trigger: r.trigger === 'click' ? 'click' : 'always',
    loop: r.loop === true,
    durationMs: num(r.durationMs, 0, 0, 60000),
  };
  return spin;
}

/**
 * 单次播放时长（毫秒）：
 *   显式 durationMs > 0 用它；否则缺省 = **恰好一整圈**（|360 / 速度|），
 *   这样「播完停住」的终态与初始朝向**视觉一致**（整圈 ≡ 0°），不会停在一个奇怪的角度。
 *   速度为 0 时兜底 4000ms（避免除零 → Infinity）。
 */
export function spinDurationMs(spin?: InstanceSpin): number {
  const explicit = spin?.durationMs ?? 0;
  if (explicit > 0) return explicit;
  const speed = Math.abs(spin?.speedDegPerSec ?? 30);
  if (!Number.isFinite(speed) || speed < 1e-3) return 4000;
  return (360 / speed) * 1000;
}

/** 颗粒特效归一（消费端兜底）：非对象 → undefined；越域值钳制；非法枚举回退缺省 */
export function sanitizeParticles(raw: unknown): InstanceParticles | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const num = (v: unknown, dflt: number, lo: number, hi: number): number => {
    const n = Number(v);
    if (!Number.isFinite(n)) return dflt;
    return Math.min(hi, Math.max(lo, n));
  };
  const trigger = r.trigger === 'click' || r.trigger === 'loop' ? r.trigger : 'load';
  const particles: InstanceParticles = {
    enabled: r.enabled === true,
    trigger,
    durationMs: num(r.durationMs, 2400, 800, 20000),
    particleCount: Math.round(num(r.particleCount, 12000, 1000, 60000)),
    scatterScale: num(r.scatterScale, 1.2, 0.2, 4),
  };
  return particles;
}

/**
 * 颗粒特效周期进度 → 视觉 progress（0=实体，1=全散）。
 * 纯函数，三段非对称（2026-09-24 用户反馈「分解与整合不够自然」后重做）：
 *   0 → 0.42 分解（ease-out：起手快，粒子"炸开"感）
 *   0.42 → 0.52 悬停（全散停留一拍，读得清"分解完成"）
 *   0.52 → 1 整合（ease-in-out：先慢后快再收，"聚拢归位"感）
 * 对照旧实现 `sin(πu)`：对称、无悬停、起收速度一样 —— 观感机械。
 */
export function particleProgressAt(u: number): number {
  const c = Math.min(1, Math.max(0, Number.isFinite(u) ? u : 0));
  const DISSOLVE_END = 0.42;
  const HOLD_END = 0.52;
  if (c <= DISSOLVE_END) {
    const t = c / DISSOLVE_END;
    // ease-in-out：分解也要"看得见过程"——ease-out 压进 42% 区间会变成 0.2 秒瞬散（实测教训）
    const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    return eased;
  }
  if (c <= HOLD_END) return 1;                // 全散悬停
  const t = (c - HOLD_END) / (1 - HOLD_END);
  const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; // ease-in-out
  return 1 - eased;                           // 归位
}

/** 实例动效归一：无配置返回 undefined（旧文档零负担，不产生空对象） */
export function sanitizeMotion(raw: unknown): InstanceMotion | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const spin = sanitizeSpin((raw as Record<string, unknown>).spin);
  const particles = sanitizeParticles((raw as Record<string, unknown>).particles);
  if (!spin && !particles) return undefined;
  return { ...(spin ? { spin } : {}), ...(particles ? { particles } : {}) };
}

/**
 * 自转累计角度（度）——纯函数，便于单测与双端复用。
 * 语义：未开启/未到启动延迟 → 0（保持文档基准角）；否则 `相位 + 速度 × (已过时间 − 延迟)`。
 * 注意返回值不取模——由渲染层加到基准角后交给 Euler（自然支持连续增长/负速度反转）。
 */
export function spinAngleDeg(spin: InstanceSpin | undefined, elapsedMs: number): number {
  if (!spin || !spin.enabled) return 0;
  const delay = spin.startDelayMs ?? 0;
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0 || elapsedMs < delay) return 0;
  const speed = spin.speedDegPerSec ?? 30;
  const phase = spin.phaseDeg ?? 0;
  let active = elapsedMs - delay;
  // ★ 点击播放 + 不循环：播到「时长（缺省整圈）」即定格 —— 终态 = 相位（整圈等价），
  //   不会停在半圈这类奇怪角度；循环模式（loop=true）与常转（always）不钳制。
  if ((spin.trigger ?? 'always') === 'click' && spin.loop !== true) {
    const cap = spinDurationMs(spin);
    if (active > cap) active = cap;
  }
  return phase + (speed * active) / 1000;
}

/** 数字舞台演员元数据：演员仍是 SceneInstance，舞台语义只挂这个可选字段 */
export interface StageActorMeta {
  source: 'model_library' | 'ai_generated' | 'video_avatar' | 'url_import';
  /** 采集时动态来源；不要和 SceneInstance.motion（展示自转）混用 */
  motion?: {
    kind: 'clip' | 'procedural' | 'none';
    clip?: string;
    spin?: number;
    /** 动作起始秒（P1b 多演员） */
    startSec?: number;
    /** 动作播放倍速（P1b 多演员），1 = 原速 */
    speed?: number;
  };
  visible: boolean;
}

export interface SceneInstance {
  /** 场景内唯一 id */
  instanceId: string;
  /** 源模型 */
  model: ModelRef;
  /** 本场景内的别名（左栏标题） */
  alias: string;
  transform: InstanceTransform;
  /**
   * ★ 实例动效（2026-09-24）：自转等动态效果。可选——旧文档缺该键 = 无动效（零破坏）。
   * 编辑与展示都不修改 transform，动效由渲染层逐帧叠加（详见 InstanceMotion 注释）。
   */
  motion?: InstanceMotion;
  fit: InstanceFit;
  /** 热点（3D 锚定）；未落点时为 null */
  hotspot: SceneHotspot | null;
  /** 子标注 */
  notes: SceneNote[];
  /** 运营信息 */
  info: SceneInfo;
  /**
   * ★ 拍照海报（base64 data URL：data:image/png;base64,…）。
   * 后台编辑器中点击「拍照」截取当前画布生成；前台左栏卡片优先使用此图（比 model.thumbnail 更有空间感）。
   * 未拍照时为 null，前台回退到 model.thumbnail。
   */
  posterImage: string | null;
  /**
   * 数字舞台演员元数据；旧文档缺省 = 普通展厅实例。
   * 后端随整条 SceneInstance JSON 落 scene_instances.data，不需要新列。
   */
  stageActor?: StageActorMeta;
  /**
   * ★ 拍照时的镜头坐标（用于预览：点击左栏海报卡片 → 相机 flyTo 到此位置）。
   * 与 posterImage 配对生成，每次拍照同时更新。
   */
  shotCamera: CameraPose | null;
}

/**
 * 结构化价格（T-06/S-04，2026-09-14）
 *
 * 为什么不用 string：`price: '¥4,680'` 让前台无法排序/筛价/换币种，
 * 运营想改个数字还得连符号逗号一起重打。金额归金额、币种归币种、
 * 说不清的（面议/区间/含安装）落 note —— 各归其位，互不污染。
 */
export interface ScenePrice {
  /** 金额（数值）。缺省 = 仅备注（如「面议」） */
  amount?: number;
  /** 币种（ISO 4217）。缺省场景一律 CNY */
  currency: string;
  /** 备注（如「含安装」），或无法数值化时的原文兜底 */
  note?: string;
}

/** 结构化尺寸（长×宽×高 + 单位） */
export interface SceneDimension {
  /** 长 */
  w?: number;
  /** 高 */
  h?: number;
  /** 宽 */
  d?: number;
  unit: 'mm' | 'cm' | 'm';
}

/** 币种 → 显示符号（未收录币种原样显示代码） */
const CURRENCY_SYMBOLS: Record<string, string> = { CNY: '¥', RMB: '¥', USD: '$', EUR: '€' };

/**
 * 旧 string 价格解析（`'¥4,680'` / `'$1,299'` / `'¥1.2万'` / `'面议'`）。
 * 解析不出金额时整体落 note —— **绝不丢数据**（规格 §15 防偏离纪律）。
 */
export function parseLegacyPrice(raw: string): ScenePrice | null {
  const s = raw.trim();
  if (!s) return null;
  let currency = 'CNY';
  if (/usd|\$/i.test(s)) currency = 'USD';
  else if (/eur|€/i.test(s)) currency = 'EUR';
  // 区间价（¥299-899 / 299~899）不是单一金额，整体落 note（排序语义会被一个假金额污染）
  if (/\d[\d,]*(?:\.\d+)?\s*[-–—~－]\s*[\d,]/.test(s)) return { currency, note: s };
  const m = s.match(/[\d][\d,]*(?:\.\d+)?\s*万?/);
  if (!m) return { currency, note: s };
  let amount = Number(m[0].replace(/[,\s]/g, '').replace(/万$/, ''));
  if (/万\s*$/.test(m[0])) amount *= 10000;
  const rest = s.replace(m[0], '').replace(/^[¥￥$€\s]+/, '').replace(/[元\s]+$/, '').trim();
  return { amount, currency, note: rest || undefined };
}

/** 旧 string 尺寸解析（`'2100×950×820mm'` / `'2.1×0.95×0.82m'`）；单数字有歧义不猜 */
export function parseLegacyDimension(raw: string): SceneDimension | null {
  const s = raw.trim();
  if (!s) return null;
  const unit = ((s.match(/(mm|cm|m)\s*$/i)?.[1] ?? 'mm').toLowerCase()) as SceneDimension['unit'];
  const nums = [...s.matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
  if (nums.length >= 3) return { w: nums[0], d: nums[1], h: nums[2], unit };
  if (nums.length === 2) return { w: nums[0], h: nums[1], unit };
  return null;
}

/**
 * unknown → ScenePrice（object 清洗 / string 兜底解析 / 其余 null）。
 * ★ 导出供前台 `manifestClient` 的联合类型（旧 string | 新对象）归一消费。
 */
export function sanitizePrice(raw: unknown): ScenePrice | null {
  if (raw == null || raw === '') return null;
  if (typeof raw === 'string') return parseLegacyPrice(raw);
  if (typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const amount = typeof o.amount === 'number' && Number.isFinite(o.amount) ? o.amount : undefined;
  const note = typeof o.note === 'string' && o.note.trim() ? o.note.trim() : undefined;
  if (amount == null && !note) return null;
  return { amount, currency: typeof o.currency === 'string' && o.currency ? o.currency : 'CNY', note };
}

/**
 * unknown → SceneDimension（object 清洗 / string 兜底解析 / 其余 null）。导出理由同上。
 */
export function sanitizeDimension(raw: unknown): SceneDimension | null {
  if (raw == null || raw === '') return null;
  if (typeof raw === 'string') return parseLegacyDimension(raw);
  if (typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  const w = num(o.w), h = num(o.h), d = num(o.d);
  if (w == null && h == null && d == null) return null;
  const unit = o.unit === 'cm' || o.unit === 'm' ? o.unit : 'mm';
  return { w, h, d, unit };
}

/** 价格展示格式化（兼容新对象与历史已发布清单里的旧 string） */
export function formatPriceDisplay(raw: unknown): string {
  const p = sanitizePrice(raw);
  if (!p) return '';
  const sym = CURRENCY_SYMBOLS[p.currency] ?? p.currency;
  const amt =
    typeof p.amount === 'number' && Number.isFinite(p.amount)
      ? `${sym}${p.amount.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`
      : '';
  return [amt, p.note ?? ''].filter(Boolean).join(' ');
}

/** 尺寸展示格式化（兼容新对象与旧 string；旧 string 解析失败时原样透传不丢内容） */
export function formatDimensionDisplay(raw: unknown): string {
  const d = sanitizeDimension(raw);
  if (!d) return typeof raw === 'string' ? raw.trim() : '';
  const parts = [d.w, d.d, d.h].map((n) => (typeof n === 'number' && Number.isFinite(n) ? String(n) : '?'));
  return `${parts.join('×')}${d.unit}`;
}

/** 规格 k/v 里会被搬入结构化字段的旧键（消除双真相） */
const SPEC_PRICE_KEYS = new Set(['价格', '售价']);
const SPEC_DIM_KEYS = new Set(['尺寸', '规格尺寸']);

/** 运营信息归一：旧 string 价格 → 结构化；specs 里的「价格/尺寸」行搬入结构化字段 */
function normalizeInfo(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const info: Record<string, unknown> = { ...(raw as Record<string, unknown>) };

  let price = sanitizePrice(info.price);
  let dimension = sanitizeDimension(info.dimension);

  if (Array.isArray(info.specs)) {
    const kept: unknown[] = [];
    for (const row of info.specs as unknown[]) {
      if (!Array.isArray(row) || row.length < 2) {
        kept.push(row);
        continue;
      }
      const key = String(row[0] ?? '').trim();
      const val = String(row[1] ?? '').trim();
      if (!val) {
        kept.push(row);
        continue;
      }
      if (SPEC_PRICE_KEYS.has(key)) {
        // 已有结构化价格则不覆盖（结构化字段优先）；解析不出也要删行——值并入 note 不丢数据
        if (!price) price = parseLegacyPrice(val) ?? { currency: 'CNY', note: val };
        continue;
      }
      if (SPEC_DIM_KEYS.has(key)) {
        if (!dimension) dimension = parseLegacyDimension(val);
        if (dimension) continue; // 解析成功才删行，解析不出原样保留
      }
      kept.push(row);
    }
    info.specs = kept;
  }

  info.price = price;
  info.dimension = dimension;
  // ★ 实体 ID（S3.5）：只保留合法字符的值（与后端 is_safe_entity_id 同规则）。
  //   否则会出现「编辑器里看着填了、发布快照里没有」的静默不一致（最难排查的一类）。
  const rawEntity = String((info as { entityId?: unknown }).entityId ?? '').trim();
  info.entityId = rawEntity && isSafeEntityId(rawEntity) ? rawEntity : undefined;
  return info;
}

/** 左栏卡片 + 右栏信息页所需的运营字段（规格 §3 追踪表） */
export interface SceneInfo {
  /** 分类（顶栏筛选 + 卡片胶囊） */
  category: string;
  /** 副标题：简称 · 位置 · 材质 */
  tagline: string;
  /** 结构化价格；null=未定价。历史 string 由 normalizeSceneDocument 归一 */
  price: ScenePrice | null;
  /** 结构化尺寸（长×宽×高）；null=未录入 */
  dimension: SceneDimension | null;
  /** 规格 k/v（完全自定义，不确定项数；前台右栏 2 列网格，空标题行自动过滤） */
  specs: Array<[string, string]>;
  /** 简介正文 */
  summary: string;
  /**
   * ★ 商品 ↔ 业务实体 ID（2026-09-19 S3.5 实体下钻）：设备编号 / 测点编码等。
   * 数据面板声明「跟随所选商品」（entityScope='selected'）时，展厅把它作为 `entity_id`
   * 透传给数据源取数（数据源 endpoint/params 需含 `{entity_id}` 占位才生效）。
   * 字符白名单与后端取数同源（isSafeEntityId）；未填 = 该商品不参与下钻（零影响）。
   */
  entityId?: string;
}

/**
 * 空间底模（场景级）
 *
 * 命名说明：承载商品实例的是**空间**（展厅 / 房间 / 户外场景皆可），
 * 故 UI 一律称「空间底模」。字段名沿用 `room` —— 后端契约 `scenes.room`
 * 与 `scene_instances` 已按此落地，改字段名属破坏性变更，不做。
 */
export interface RoomRef {
  model: ModelRef;
  /** 空间自身校正变换（单位/朝向标定） */
  transform: InstanceTransform;
  /** 默认全景机位 */
  defaultCamera: CameraPose | null;
  /**
   * ★ 场景级模型朝向覆盖（不修改原模型数据）。
   * 当底模倒立时（如 Spark Y 轴朝下的 sog/splat），在此处设置
   * rotation: [π,0,0] 即可纠正，仅存于当前场景文档。
   * 优先级高于 model.modelTransform（数据库全局值）。
   */
  overrideTransform?: ModelTransformParams;
  /** 空间介绍（前台右栏空态展示 + SEO 描述） */
  description: string;
}

/** 巡航模式 */
export type CruiseMode = 'orbit' | 'path';

/**
 * 巡航航点（轨道模式 path 的基本单元）
 *
 * ★ 设计依据（开源调研，2026-09-14）：Three.js CatmullRomCurve3 / Varjo Teleport /
 *   3DGS Viewers / Gaussian Splatting Lightning 等**全部采用「离散航点 + 样条曲线插值」**，
 *   没有一个产品用「手画 3D 线条」——3D 空间里划线精度极差，放航点再自动拟合才是正解。
 *
 * 每个航点记录**完整相机态**（在哪 + 看哪），回放时沿样条曲线连续移动相机，
 * 并**看向前方切线**（lookAhead），像人走路一样自然；比「绕底模中心转圈」更贴合室内导览。
 */
export interface CruiseWaypoint {
  /** 唯一键（wp-xxx）；用于右栏列表排序/选中/删除的定位 */
  id: string;
  /** 相机世界坐标（米） */
  position: Vec3;
  /** 注视点世界坐标（米）——相机朝向，比只记 position 信息量大得多 */
  target: Vec3;
  /** 视野角度（度）；可选，缺省继承巡航开始时相机的 fov */
  fov?: number;
  /** 该航点停留毫秒数；可选，缺省继承全局 intervalMs */
  dwellMs?: number;
  /** 可读标签（如「入口」「主厅」「展台A」）；前台调试/右栏展示用 */
  label?: string;
}

/**
 * 巡航（中场漫游）配置
 *
 * ★ B1（2026-09-14）扩展：order / loop。此前 cruise 只有 enabled/intervalMs 两个字段
 *   却**没有任何编辑器**（台账 T-04/S-06）——前台 360° 环绕已实现，运营却配不了。
 *   - order：巡航顺序（instanceId 列表），缺省 = 左栏顺序
 *   - loop：播完是否循环，缺省 true
 *
 * ★ 轨道巡航（2026-09-14，本批次 C1/C2/C3）：
 *   - mode：'orbit'（商品环绕，旧行为，缺省）| 'path'（自定义航点轨迹）
 *   - waypoints：航点列表（path 模式消费；orbit 模式忽略）
 *   - speed：path 漫游速度（米/秒，缺省 1.5）
 *   旧场景缺 mode 时按 'orbit' 消费，**零破坏兼容**。
 */
export interface CruiseConfig {
  enabled: boolean;
  /** 每件停留间隔（毫秒）：飞达商品后的停顿，随后开始 360° 环绕 */
  intervalMs: number;
  /** 巡航顺序（instanceId 列表）；未配置时按左栏序号 */
  order?: string[];
  /** 播完一遍是否循环；false = 播完自动停在选择最后一件 */
  loop?: boolean;
  /** ★ 巡航模式：orbit（商品环绕）/ path（自定义航点轨迹） */
  mode?: CruiseMode;
  /** ★ 航点列表（path 模式）；orbit 模式忽略 */
  waypoints?: CruiseWaypoint[];
  /** ★ path 漫游速度（米/秒）；缺省见 DEFAULT_CRUISE_SPEED */
  speed?: number;
  /**
   * ★ 商品 360° 环绕半径（米）——「环绕距离」控制（2026-09-17）。
   *
   * 背景（用户实测）：环绕半径此前**不可配**，只能按商品实高推算（1.8 倍、下限 1.2m）——
   * 商品贴着墙面时，环绕到背面镜头就被墙挡住（汉堡包实测）。
   *
   * 语义：> 0 = 用该半径环绕（含飞达距离，避免飞进来再跳一下）；0/缺省 = 自动（现状行为，零破坏）。
   * 环绕段在两种模式下都会执行（path 走完轨道路后进环绕），故这里是**模式无关**参数。
   * 解析统一走 `resolveOrbitDistance`（单一真源，编辑器/前台共用）。
   */
  orbitDistance?: number;
  /**
   * ★ 轨道模式走完一圈后，是否继续进入「商品 360° 环绕」序列（2026-09-17 用户实测诉求）。
   *
   * 背景：此前 path 模式**恒为**「走完轨道一圈 → 每件商品各绕一圈」。用户实测反馈
   * 「自巡航没有按轨道线走，而是以模型为中心环绕，绕到场景外看到重建噪点」——
   * 因为播放时长里真正占大头的其实是后半段的商品环绕，轨道只是一段过场。
   *
   * 语义：`false` = **纯轨道漫游**（走完一圈若 loop 则无缝重走，不再切商品环绕）；
   *       `true` / **缺省** = 轨道 + 商品环绕（**历史行为，保持零破坏**）。
   * 只作用于 path 模式；orbit 模式恒为商品环绕。
   */
  orbitAfterPath?: boolean;
}

/** 自动环绕距离的下限（米）——商品无实高时的兜底，也是历史默认行为 */
export const DEFAULT_ORBIT_DISTANCE = 1.6;

/**
 * ★ 商品环绕半径解析（**单一真源**，前台环绕 / 飞达预览共用）：
 *   显式配置优先 → 否则按商品实高推算（1.8 倍，下限 1.2m）→ 再兜底 1.6m。
 * 与历史行为完全一致（未配置时不改变任何现有场景的观感）。
 */
export function resolveOrbitDistance(orbitDistance?: number, realHeightMm?: number): number {
  if (typeof orbitDistance === 'number' && orbitDistance > 0) return orbitDistance;
  const realH = realHeightMm ? realHeightMm / 1000 : 0;
  return realH > 0 ? Math.max(realH * 1.8, 1.2) : DEFAULT_ORBIT_DISTANCE;
}

/** path 模式默认漫游速度（米/秒）——步行级，约 1.5m/s 观感自然 */
export const DEFAULT_CRUISE_SPEED = 1.5;

/** path 模式最少航点数（<2 视为未配置，回退 orbit 或停巡） */
export const MIN_PATH_WAYPOINTS = 2;

/**
 * 航点 id 生成（wp- + 时间36进制 + 随机，碰撞概率可忽略）
 */
export function createWaypointId(): string {
  return `wp-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`;
}

// ── 数据面板（ScenePanel：3D 空间锚定的活数据看板，2026-09-18）──────────────
// ★ 铁律（docs/03-技术文档/场景标注与数据内容融合技术方案-v1.0.md §3）：
//   场景文档/发布清单**只存绑定引用**（datasourceId + 取数字段映射），绝不存帧数据 ——
//   前台按面板 id 走匿名白名单代理端点取活帧（GET /scenes/public/{id}/panel-frame）。

/** 同场景面板上限（性能护栏；后端 MAX_PANELS 同值，双端各自收敛） */
export const MAX_SCENE_PANELS = 12;
/** 轮询下限（ms）：低于 2s 的刷新既打厽数据源也无观感收益 */
export const MIN_PANEL_REFRESH_MS = 2000;

/**
 * 面板组件类型。
 * ★ 三方同名单（新增类型必须**三处同步**）：本文件 / 渲染器 `PanelComponent` /
 *   后端 `scene_manifest._PANEL_COMPONENTS` —— 任一处漏改，症状是
 *   「编辑器选了表格，展厅出指标卡」（静默降级，最难查的一类不一致）。
 * ★ 2026-09-21 +video：视频屏（挂墙视频，静音循环、无边框全出血）
 * ★ 2026-09-21 +sign：展签（空间独立内容牌，标题+正文，鎏金标牌视觉，不取数）
 */
export type ScenePanelComponent = 'kpi' | 'line' | 'table' | 'status' | 'image' | 'video' | 'sign' | 'web';

/** 组件白名单（sanitize 判定用；与上面的类型同源，勿另写一份字面量） */
const SCENE_PANEL_COMPONENTS: readonly ScenePanelComponent[] = ['kpi', 'line', 'table', 'status', 'image', 'video', 'sign', 'web'];

/** 面板取数绑定（引用型载荷；fields 即「显示槽位 → 数据 JSON 路径」映射） */
export interface ScenePanelBinding {
  datasourceId: string;
  fields: Array<{ label: string; path: string; unit?: string }>;
  refreshMs: number;
  /**
   * 媒体地址（component='image' 用；图片面板不取数）。
   * 站内相对路径或 https 直链；后端 build_panels 把它作为「有绑定」的放行依据之一
   * （有数据源**或**有资源 → 进快照），前端 ManifestPanelBinding 同名字段消费。
   */
  resource?: string;
  /**
   * ★ 实体下钻（2026-09-19 S3.5）：'selected' = 展厅取数时跟随**当前所选商品**的
   * `info.entityId` 透传 `entity_id`。缺省 = 不做实体作用域（请求不带 entity_id，历史行为零变化）。
   * ★ 服务端只对该模式的面板放行 entity_id，且必须命中**快照商品 entityId 白名单**（防越权探测）。
   */
  entityScope?: 'selected';
}

/**
 * 实体 ID 字符白名单（与后端 `dashboard_frame_service.is_safe_entity_id` **同规则**）：
 * 1–64 位字母数字与 `_ . : -`。前端用于录入校验与「可下钻」判定，
 * 避免把服务端会拒绝的值发出去（否则表现为「下钻静默无效」，最难排查）。
 */
export function isSafeEntityId(v: unknown): boolean {
  return /^[A-Za-z0-9_.:-]{1,64}$/.test(String(v ?? '').trim());
}

export interface ScenePanel {
  id: string;
  title?: string;
  /** 挂载实例；null = 场景级（anchor 即世界坐标，挂底模） */
  instanceId: string | null;
  /** 锚点：挂实例时为**实例局部坐标**（随摆放矩阵变换，与 note/hotspot 同口径） */
  anchor: Vec3;
  /** 面板世界尺寸（米） */
  size: { w: number; h: number };
  /**
   * 正面朝向（绕 Y 轴角度，度；0 = 面向 +Z）。
   * ★ 为什么必须有：渲染层 side=FrontSide（背面剔除，等同真实海报）——
   *   贴在侧墙上的面板若朝向不对会被整块剔掉，用户以为是「没放上去」。
   *   缺省 undefined = +Z；放置工具会自动设为面向当前视角。
   */
  rotationY?: number;
  component: ScenePanelComponent;
  /**
   * ★ 逐面板渲染方式覆盖（2026-11-07 M3）：'auto' = 按 kind 规则（缺省）；
   *   'surface' = 强制 3D 贴片（要遮挡/要进截图）；'overlay' = 强制屏幕浮层（要清晰/要交互）。
   *   为什么需要它：同一场景里常常"海报要贴墙、看板要浮起来"，
   *   只有全局开关时作者只能二选一，等于逼他放弃其中一半效果。
   */
  renderMode?: 'surface' | 'overlay' | 'auto';
  /** ★ 展签正文（component='sign' 用；标题复用 title。不取数，随快照固化） */
  text?: string;
  /**
   * ★ 展签自动讲解（2026-11-09，模板「默认开启解读播放」落位时写入）：
   *   展厅里**点开展签即朗读**（点击本身就是手势，符合浏览器自动播放策略），
   *   朗读内容 = 标题 + 正文，优先播发布时合成的文件、无文件用浏览器 TTS。
   *   仅 component='sign' 消费；缺省不出键（旧场景零变化）。
   */
  autoRead?: boolean;
  /**
   * ★ 视频声音模式（2026-09-22 用户定稿「默认声音关闭，靠近小声播放」+ 要有控制项）：
   *   near=近场自动（缺省）：默认静音合规自动播放，观众走近（≤6m）小声出声、走远（>9m）关声；
   *   muted=始终静音；always=始终出声（音量 0.8；浏览器要求观众先点过页面）。
   *   仅 component='video' 消费，其余组件忽略。
   */
  audioMode?: PanelAudioMode;
  /** ★ 点击交互（2026-11-08）：'在空间里操控浏览器'——点大屏开监控、点展签飞故障点 */
  interaction?: PanelInteraction;
  /**
   * ★ 2026-11-10 自定义版式（展签/卡片）：配色、圆角、对齐、显示项。
   *   由模板库 extra.layout 落位时写入；缺省 = 历史样式（旧场景零变化）。
   *   渲染层（编辑器贴片 + 展厅）与模板预览共用同一份令牌，所见即所得。
   */
  layout?: import('@/showroom/panelLayout').PanelLayout;
  binding: ScenePanelBinding;
}

/** 视频声音模式（随快照固化；非法值 sanitize 归一为 near） */
export type PanelAudioMode = 'muted' | 'near' | 'always';

/**
 * ★ 面板点击交互（2026-11-08「在空间里操控浏览器」的最小闭包）
 *
 * 为什么需要它：数字孪生真正要的不是"一块贴图"，而是**空间里的可操作对象**——
 * 点监控大屏打开实时画面、点展签把镜头带到故障点、点看板进业务后台。
 *
 * 取值刻意保守（三个），因为每个都要在**前台展厅**同样可执行：
 *   none        默认：点击只选中，不触发动作；
 *   openUrl     新窗口打开 http(s) 直链（监控平台 / 报表 / 工单页）；
 *   focusWaypoint  镜头飞到巡航航点（与巡航时间轴同一份 waypoints，不新建坐标系）。
 *
 * ★ 只允许 http(s) url：javascript:/data: 会变成 XSS 入口。
 */
export type PanelClickAction = 'none' | 'openUrl' | 'focusWaypoint';

export interface PanelInteraction {
  onClick?: PanelClickAction;
  /** openUrl 目标（必须 http(s)://） */
  url?: string;
  /** focusWaypoint 目标（doc.cruise.waypoints[].id） */
  waypointId?: string;
  /** 悬停提示（可选，前台可显示"点击查看实时画面"这类引导） */
  hint?: string;
}

/**
 * 同毫秒内自增序号（36^3 循环）。
 * ★ 为什么需要它：原实现只用 `Date.now() + 1e4 随机`，同毫秒只有 1 万种取值 ——
 *   同一批生成 50 个 id 就有 ~11% 概率撞号（单测"靠运气过"，2026-09-19 实测复现）。
 *   序号保证**会话内确定性唯一**，随机尾再兜住跨会话同毫秒的极小概率。
 */
let panelIdSeq = 0;

export function createPanelId(): string {
  panelIdSeq = (panelIdSeq + 1) % 46656;   // 36^3
  const rand = Math.floor(Math.random() * 46656).toString(36).padStart(3, '0');
  return `pnl-${Date.now().toString(36)}-${panelIdSeq.toString(36).padStart(3, '0')}${rand}`;
}

/** 朝向角归一化到 [0, 360)（度）——编辑器输入 / hydrate / 后端 build_panels 三处同语义 */
export function normalizePanelYaw(deg: number): number {
  const n = deg % 360;
  return n < 0 ? n + 360 : n;
}

/**
 * 面板锚点 → 世界坐标（单一真源，S3.4 提取）：
 *   场景级（instanceId=null）→ anchor 即世界坐标；
 *   挂实例 → 走 `anchorWorldOf` 全链（摆放 ∘ 资产基准 ∘ 枢轴），与发布口径 / 服务端 local_to_world 同构。
 * @date 2026-09-19
 */
export function panelWorldAnchor(panel: ScenePanel, instances: SceneInstance[]): [number, number, number] {
  const a = panel.anchor as [number, number, number];
  if (!panel.instanceId) return [a[0], a[1], a[2]];
  const inst = instances.find((it) => it.instanceId === panel.instanceId);
  if (!inst) return [a[0], a[1], a[2]];
  const t = normalizeTransform(inst.transform);
  return anchorWorldOf(
    { position: t.position, rotation: t.rotation, scale: t.scale },
    a,
    inst.model.modelTransform ?? null,
    inst.fit.pivot ?? null,
  );
}

/**
 * 朝向角 → 世界法向（面板正面朝向的单位向量；y 恒 0 = 面板保持竖直）。
 * 渲染层 surface 模式据此 lookAt 摆正——side=FrontSide，法向即「看得见的那一面」。
 */
export function panelNormalOfYaw(deg: number): [number, number, number] {
  const r = (deg * Math.PI) / 180;
  // ★ 定点化并把 `-0` 归一为 `0`：cos/sin 在 90° 整数倍处留下 ±1e-16 级尾数，
  //   toFixed 后会得到 `-0`（Object.is(-0,0)=false），让下游严格比较/快照 diff 出现假不等。
  const fix = (n: number): number => {
    const v = Number(n.toFixed(6));
    return v === 0 ? 0 : v;
  };
  return [fix(Math.sin(r)), 0, fix(Math.cos(r))];
}

/**
 * 媒体面板是否缺素材（体检与左栏对象清单共用，禁止两处分别写条件）。
 * 只对 image/video 生效；sign/kpi/line/table/status 不要求 resource。
 */
export function panelHasMissingMedia(
  panel: Pick<ScenePanel, 'component' | 'binding'>,
): boolean {
  return (panel.component === 'image' || panel.component === 'video') && !panel.binding?.resource?.trim();
}

/** `panelNormalOfYaw` 的逆变换：世界法向（取水平分量）→ 朝向角（度，[0,360)）。 */
export function panelYawOfNormal(n: Vec3): number {
  return normalizePanelYaw((Math.atan2(n[0], n[2]) * 180) / Math.PI);
}

/** 面板放置结论（S3.6 贴面融入）：anchor=面板中心世界坐标；rotationY=正面朝向（度） */
export interface PanelPlacement {
  anchor: Vec3;
  rotationY: number;
  /** 命中类型：wall=贴墙（法线对齐）/ floor=地面/顶面（竖直摆放）/ camera=无表面信息（朝向相机） */
  snapped: 'wall' | 'floor' | 'camera';
}

/**
 * 拾取命中点 → 面板放置（2026-09-19 S3.6「贴墙融入」）。
 *
 * 背景（用户实测）：此前面板朝向一律「面向放置时的相机」——贴侧墙就变成**垂直于墙面悬浮**，
 * 视角一动就像跟着底模一起摆，毫无融入感。现在：
 *   · 命中面法线近水平（|ny|<0.6，墙面）→ 面板法线**对齐墙面** + 沿法线外移 2cm（防嵌面闪面）；
 *   · 命中地面/顶面（|ny|≥0.6）→ 保持竖直、面向相机，并抬升/下垂 半高+1cm（避免半埋进表面）；
 *   · 无表面信息（深度邻域不可信/点中空气）→ 维持旧「面向相机」行为（零回归）。
 *
 * ★ 纯函数：拾取器只负责给 position/normal，本函数不碰 THREE —— 与渲染层 panelNormalOfYaw 互逆可单测。
 */
export function panelPlacementFromHit(
  hit: { position: Vec3; normal?: Vec3 | null },
  camPos: Vec3,
  panelH = 0.4,
  wallOffset = 0.02,
): PanelPlacement {
  const [x, y, z] = hit.position;
  const n = hit.normal ?? null;
  const yawToCam = (): number => {
    const dx = camPos[0] - x;
    const dz = camPos[2] - z;
    return Math.hypot(dx, dz) > 1e-3 ? normalizePanelYaw((Math.atan2(dx, dz) * 180) / Math.PI) : 0;
  };
  if (n && Math.abs(n[1]) < 0.6) {
    // 墙面：面板正面朝墙外 + 沿法线外移 —— 贴在墙上而非悬浮
    return {
      anchor: [x + n[0] * wallOffset, y + n[1] * wallOffset, z + n[2] * wallOffset],
      rotationY: Number(panelYawOfNormal(n).toFixed(1)),
      snapped: 'wall',
    };
  }
  if (n) {
    // 地面（ny>0）：立在表面上方；顶面（ny<0）：吊在表面下方 —— 都避免半埋
    const lift = Math.sign(n[1]) * (panelH / 2 + 0.01);
    return { anchor: [x, y + lift, z], rotationY: Number(yawToCam().toFixed(1)), snapped: 'floor' };
  }
  return { anchor: [x, y, z], rotationY: Number(yawToCam().toFixed(1)), snapped: 'camera' };
}

const _num3 = (v: unknown, fallback: number): number => {
  const n = typeof v === 'string' ? Number.parseFloat(v) : (v as number);
  return typeof n === 'number' && Number.isFinite(n) ? n : fallback;
};

/**
 * 绑定引用归一（面板与卡片**共用一把尺子**，2026-11-07 抽取）。
 * ★ 为什么必须共用：面板与卡片的取数走同一个白名单代理端点，
 *   两端各写一份归一时，症状是「面板能取数、卡片永远演示帧」，且没有任何一处会报错。
 *   与后端 `scene_manifest._binding_out` 同口径（fields≤6、refreshMs 下限 2s、
 *   resource/entityScope 仅非空才落键）。
 */
export function sanitizePanelBinding(raw: unknown): ScenePanelBinding {
  const b = (raw ?? null) as Record<string, unknown> | null;
  const datasourceId = typeof b?.datasourceId === 'string' ? b.datasourceId.trim() : '';
  const rawFields = Array.isArray(b?.fields) ? b!.fields : [];
  const fields = rawFields
    .slice(0, 6)
    .map((f) => {
      const it = (f ?? {}) as Record<string, unknown>;
      const label = typeof it.label === 'string' && it.label.trim() ? it.label.trim() : '指标';
      const path = typeof it.path === 'string' ? it.path.trim() : '';
      if (!path) return null;
      const unit = typeof it.unit === 'string' && it.unit.trim() ? it.unit.trim() : undefined;
      return unit ? { label, path, unit } : { label, path };
    })
    .filter((f): f is ScenePanelBinding['fields'][number] => f !== null);
  const refreshMsRaw = _num3(b?.refreshMs, 5000);
  // 媒体地址（图片面板/静态资源卡）：trim 后为空 → 不落键（便于消费端判别「未配置」）
  const resourceRaw = typeof b?.resource === 'string' ? b.resource.trim() : '';
  return {
    datasourceId,
    fields,
    refreshMs: Math.max(MIN_PANEL_REFRESH_MS, Math.round(refreshMsRaw)),
    ...(resourceRaw ? { resource: resourceRaw } : {}),
    // 实体下钻：只认白名单取值 'selected'（脏值不落键）
    ...(b?.entityScope === 'selected' ? { entityScope: 'selected' as const } : {}),
  };
}

/**
 * 面板归一/清洗：hydrate（旧文档无 panels）与保存前都走这里，消费方零判脏。
 * 非法项（缺 id / 组件不支持）直接剔除；**空数据源保留**（S2 草稿态：编辑器刚放置尚未绑定，
 * 若剔除会静默丢面板）——展厅取帧对空/无效数据源一律回退演示帧（永不白屏），发布前由检查器提示补绑。
 */
export function sanitizePanels(raw: unknown): ScenePanel[] {
  if (!Array.isArray(raw)) return [];
  const out: ScenePanel[] = [];
  for (const item of raw.slice(0, MAX_SCENE_PANELS)) {
    if (!item || typeof item !== 'object') continue;
    const p = item as Record<string, unknown>;
    const id = typeof p.id === 'string' ? p.id.trim() : '';
    if (!id) continue;
    const binding = sanitizePanelBinding(p.binding);
    const size = (p.size ?? {}) as Record<string, unknown>;
    const yawRaw = _num3(p.rotationY, Number.NaN);
    out.push({
      id,
      title: typeof p.title === 'string' && p.title.trim() ? p.title.trim() : undefined,
      instanceId: typeof p.instanceId === 'string' && p.instanceId ? p.instanceId : null,
      anchor: [
        _num3((p.anchor as unknown[] | undefined)?.[0], 0),
        _num3((p.anchor as unknown[] | undefined)?.[1], 1),
        _num3((p.anchor as unknown[] | undefined)?.[2], 0),
      ],
      size: {
        // ★ 尺寸域 [0.05,1000]（2026-09-22 用户定稿「宽度无限制——大外景需要大屏」）：
        //   上限只防手滑（1000m 足够任何外景巨幕）；茶馆微缩下限 0.05 保留
        w: Math.max(0.05, Math.min(1000, _num3(size.w, 0.6))),
        h: Math.max(0.02, Math.min(600, _num3(size.h, 0.4))),
      },
      // 朝向（度）：归一 [0,360)；非法/缺失 → undefined（渲染层按 +Z 处理）
      rotationY: Number.isFinite(yawRaw) ? Number(normalizePanelYaw(yawRaw).toFixed(2)) : undefined,
      // ★ 视频声音模式：白名单归一（非法/缺省 → near 近场自动），随快照固化
      audioMode: (['muted', 'near', 'always'] as const).includes(p.audioMode as PanelAudioMode)
        ? (p.audioMode as PanelAudioMode)
        : 'near',
      // 组件白名单与后端 / 渲染器三方同步；未识别一律降级 kpi（清单不背垃圾）
      component: SCENE_PANEL_COMPONENTS.includes(p.component as ScenePanelComponent)
        ? (p.component as ScenePanelComponent)
        : 'kpi',
      // 渲染方式覆盖：只认白名单三值，脏值不落键（缺省 = auto 语义）
      ...((['surface', 'overlay', 'auto'] as const).includes(p.renderMode as never)
        ? { renderMode: p.renderMode as 'surface' | 'overlay' | 'auto' }
        : {}),
      // 展签正文（component='sign'）：trim 后为空 → undefined（与 title 同口径）
      ...(typeof p.text === 'string' && p.text.trim() ? { text: p.text.trim() } : {}),
      // 展签自动讲解：只认 true（缺省不落键 ⇒ 旧文档零变化）
      ...(p.autoRead === true ? { autoRead: true } : {}),
      // ★ 点击交互：动作白名单 + 只放行 http(s) 链接；none 不落键（文档保持干净）
      ...(() => {
        const raw = (p.interaction ?? null) as Record<string, unknown> | null;
        const act = raw && ['none', 'openUrl', 'focusWaypoint'].includes(String(raw.onClick))
          ? (raw.onClick as PanelClickAction)
          : 'none';
        if (act === 'none') return {};
        const url = typeof raw?.url === 'string' && /^https?:\/\//i.test(raw.url) ? raw.url.trim() : undefined;
        const waypointId = typeof raw?.waypointId === 'string' && raw.waypointId ? raw.waypointId : undefined;
        if (act === 'openUrl' && !url) return {};
        if (act === 'focusWaypoint' && !waypointId) return {};
        return {
          interaction: {
            onClick: act,
            ...(url ? { url } : {}),
            ...(waypointId ? { waypointId } : {}),
            ...(typeof raw?.hint === 'string' && raw.hint.trim() ? { hint: raw.hint.trim().slice(0, 40) } : {}),
          },
        };
      })(),
      // 绑定引用：归一逻辑与卡片共用同一个 sanitizePanelBinding（一把尺子）
      binding,
    });
  }
  return out;
}

// ==========================================================================
// 轻量卡片（SceneCard）——数字孪生屏幕空间悬浮层的载荷（2026-11-07 M0）
// ==========================================================================
//   ★ 为什么不复用 ScenePanel：面板是「一块屏」——每个面板一张 CanvasTexture + 一个 mesh
//     + 一个轮询，上限 12 是**纹理预算**护栏（放宽它会连带顶穿取数白名单与 WS 订阅上限）。
//     卡片只走屏幕空间 DOM（恒定像素、可交互），不吃纹理，所以护栏独立、上限大得多。
//   ★ 落库位置 `scenes.data.cards`（既有预留 JSON 列，零迁移）；发布走 manifest.cards，
//     **空则不下发键**（与 orbitAfterPath / audioGuide 同款约定）⇒ 已发布场景零视觉变化。
//   ★ kind 刻意**不**进 ScenePanelComponent：那会逼 CanvasTexture 侧为每个新 kind 配画师，
//     并重新打开「编辑器选了表格、展厅出指标卡」这类静默降级面。

/** 同场景卡片上限（与后端 `scene_manifest.MAX_CARDS` 同值） */
export const MAX_SCENE_CARDS = 240;
/** 单实例挂卡上限（防"给一台设备配 200 个牌"） */
export const MAX_CARDS_PER_INSTANCE = 24;
export const MAX_CARD_ROWS = 200;
export const MAX_CARD_TABS = 4;
export const MAX_CARD_STEPS = 12;
export const MAX_CARD_COLUMNS = 8;
const CARD_CELL_CHARS = 120;

/**
 * 卡片类型白名单。★ 三方同源：本文件 / `overlay/cardRegistry.tsx`（.tsx：渲染外壳要 JSX） /
 *   后端 `scene_manifest._CARD_KINDS`。任一处漏改的症状是"编辑器能选、展厅不显示"。
 */
export type SceneCardKind = 'gauge' | 'sop' | 'reminder' | 'alert' | 'text' | 'entity' | 'table' | 'kpi';
const SCENE_CARD_KINDS: readonly SceneCardKind[] = ['gauge', 'sop', 'reminder', 'alert', 'text', 'entity', 'table', 'kpi'];

/** 定位模式：world=世界朝向；billboard=每帧面向相机；screen-edge=出屏贴边（参考帧的跟随式 KPI 卡） */
export type OverlayPlacement = 'world' | 'billboard' | 'screen-edge';
/** 遮挡策略（照 @react-three/drei `<Html occlude>` 三档语义）：被真实网格/盒挡住时怎么处理 */
export type OverlayOcclusion = 'none' | 'dim' | 'hide';
/** 行状态四色（异常取值分级思路参照 ISO 14224） */
export type SceneCardRowState = 'normal' | 'warn' | 'fault' | 'done';
const CARD_ROW_STATES: readonly SceneCardRowState[] = ['normal', 'warn', 'fault', 'done'];

export interface SceneCardRow {
  cells: string[];
  state?: SceneCardRowState;
}
/**
 * 卡片静态内容（页签/列/行/步骤/阈值）。
 * ★ 列名与状态语义按 **GB/T 37693-2019《基于感知设备的工业设备点检管理系统总体架构》**
 *   的术语编排（点检部位 / 点检时间戳 / 部位状态序列）。本期不建业务表，但**命名先对齐标准**——
 *   将来接点检工单是补实现，不是把已发布场景的字段全改一遍。
 */
export interface SceneCardContent {
  columns?: Array<{ key: string; label: string; widthPx?: number }>;
  rows?: SceneCardRow[];
  tabs?: Array<{ id: string; label: string }>;
  steps?: Array<{ title: string; text?: string; imageUrl?: string }>;
  /** gauge 阈值带 [注意, 异常]：值 ≥ warnAt 变色、≥ faultAt 变红 */
  thresholds?: [number, number];
}

export interface SceneCard {
  id: string;
  kind: SceneCardKind;
  title?: string;
  /** 挂载实例；null = 场景级（anchor 即世界坐标，与面板同口径） */
  instanceId: string | null;
  /** 锚点：挂实例时为**实例局部坐标**（随摆放矩阵变换，与 panel/note/hotspot 同口径） */
  anchor: Vec3;
  /** ★ 像素尺寸（不随距离缩放）——这是"字永远清晰"的根，别和面板的米制尺寸混用 */
  sizePx: { w: number; h: number };
  /** 避让优先级（照 Mapbox `symbol-sort-key` / OpenLayers `priority` 语义，越大越先占位） */
  priority: number;
  placement: OverlayPlacement;
  occlusion: OverlayOcclusion;
  /** 屏幕空间偏移（引线末端） */
  offsetPx?: [number, number];
  /**
   * ★ 2026-11-26 世界偏移（米·世界轴）：卡片中心 = 锚点 + 本向量。
   *   为什么要有它：`offsetPx` 是**屏幕轴**偏移（右/下），镜头一转偏移方向跟着镜头转，
   *   卡片就像绕着圆点摆（用户实测"固定贴墙怎么镜头转它也跟着转"）。
   *   本字段一旦存在即优先于 offsetPx；新卡落位/拖动/贴墙都写它，老卡首次拖动时迁移。
   */
  offsetWorld?: Vec3;
  /** 距离显隐区间（米），照 Cesium `distanceDisplayCondition` 语义 */
  distanceDisplay?: [number, number];
  /** 允许与已占位卡片重叠（照 Mapbox `*-allow-overlap`） */
  allowOverlap?: boolean;
  /** 不占位、不挡别人（照 Mapbox `*-ignore-placement`） */
  ignorePlacement?: boolean;
  /** 盒外扩间距（照 Mapbox `*-padding`） */
  paddingPx?: number;
  /** 单位后缀（gauge 圆牌用） */
  unit?: string;
  /** 正文（text / reminder / alert 卡的内容载体；sop 步骤正文在 content.steps） */
  text?: string;
  content?: SceneCardContent;
  /** ★ 2026-11-10 自定义版式（配色/圆角/对齐/显示项）；缺省 = 历史蓝底卡 */
  layout?: import('@/showroom/panelLayout').PanelLayout;
  /** 取数绑定（引用型载荷，与面板共用同一归一与语义） */
  binding: ScenePanelBinding;
}

let cardIdSeq = 0;
export function createCardId(): string {
  // 同 panelId：序号保证会话内确定性唯一，随机尾兜住跨会话同毫秒撞号
  cardIdSeq = (cardIdSeq + 1) % 46656;
  const rand = Math.floor(Math.random() * 46656).toString(36).padStart(3, '0');
  return `crd-${Date.now().toString(36)}-${cardIdSeq.toString(36).padStart(3, '0')}${rand}`;
}

const clampCardNum = (v: unknown, lo: number, hi: number, dft: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : dft;

const cardCellText = (v: unknown): string => String(v ?? '').trim().slice(0, CARD_CELL_CHARS);

function sanitizeCardContent(raw: unknown): SceneCardContent | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const src = raw as Record<string, unknown>;
  const out: SceneCardContent = {};

  if (Array.isArray(src.columns)) {
    const columns = src.columns.slice(0, MAX_CARD_COLUMNS).flatMap((c) => {
      const it = (c ?? {}) as Record<string, unknown>;
      const key = cardCellText(it.key);
      if (!key) return [];
      return [{
        key,
        label: cardCellText(it.label) || key,
        ...(typeof it.widthPx === 'number' ? { widthPx: clampCardNum(it.widthPx, 24, 600, 120) } : {}),
      }];
    });
    if (columns.length) out.columns = columns;
  }

  if (Array.isArray(src.rows)) {
    const rows = src.rows.slice(0, MAX_CARD_ROWS).flatMap((r) => {
      const it = (r ?? {}) as Record<string, unknown>;
      const cells = Array.isArray(it.cells)
        ? (it.cells as unknown[]).slice(0, MAX_CARD_COLUMNS).map(cardCellText)
        : [];
      if (!cells.some((c) => c)) return [];
      const state = CARD_ROW_STATES.includes(it.state as SceneCardRowState) ? (it.state as SceneCardRowState) : undefined;
      return [state ? { cells, state } : { cells }];
    });
    if (rows.length) out.rows = rows;
  }

  if (Array.isArray(src.tabs)) {
    const tabs = src.tabs.slice(0, MAX_CARD_TABS).flatMap((t) => {
      const it = (t ?? {}) as Record<string, unknown>;
      const id = cardCellText(it.id);
      if (!id) return [];
      return [{ id, label: cardCellText(it.label) || id }];
    });
    if (tabs.length) out.tabs = tabs;
  }

  if (Array.isArray(src.steps)) {
    const steps = src.steps.slice(0, MAX_CARD_STEPS).flatMap((s) => {
      const it = (s ?? {}) as Record<string, unknown>;
      const title = cardCellText(it.title);
      if (!title) return [];
      const text = cardCellText(it.text);
      const imageUrl = cardCellText(it.imageUrl);
      return [{ title, ...(text ? { text } : {}), ...(imageUrl ? { imageUrl } : {}) }];
    });
    if (steps.length) out.steps = steps;
  }

  if (Array.isArray(src.thresholds) && src.thresholds.length >= 2) {
    const a = clampCardNum(src.thresholds[0], -1e6, 1e6, 0);
    const b = clampCardNum(src.thresholds[1], -1e6, 1e6, 0);
    out.thresholds = a <= b ? [a, b] : [b, a];
  }

  return Object.keys(out).length ? out : undefined;
}

/**
 * 卡片归一/清洗（hydrate 与保存前都走这里，消费方零判脏）。
 * ★ 与后端 `scene_manifest.build_cards` 同域同上限：两端不一致时的症状是
 *   "编辑器配了 12 页、清单里只剩 4 页"，且全链路零报错——panelCullM 案的同族病。
 */
export function sanitizeCards(raw: unknown): SceneCard[] {
  if (!Array.isArray(raw)) return [];
  const out: SceneCard[] = [];
  const perInstance = new Map<string, number>();
  for (const item of raw.slice(0, MAX_SCENE_CARDS)) {
    if (!item || typeof item !== 'object') continue;
    const c = item as Record<string, unknown>;
    const id = typeof c.id === 'string' ? c.id.trim() : '';
    if (!id) continue;
    if (!SCENE_CARD_KINDS.includes(c.kind as SceneCardKind)) continue;
    const binding = sanitizePanelBinding(c.binding);
    const text = cardCellText(c.text);
    const content = sanitizeCardContent(c.content);
    /**
     * ★ 草稿卡必须保留（2026-11-07 实测教训）。
     *   原来这里是"有源/有资源/有内容/有正文才留"，结果**新建的空卡当场消失** ——
     *   用户点「添加卡片」后左栏还是 0 条，看着像按钮坏了。
     *   与面板同口径：编辑器保留空壳（草稿态），**发布侧**（后端 build_cards）才剔除空卡。
     *   两边各管一段，才不会出现"要么丢了用户的东西、要么脏卡进了快照"。
     */

    const instanceId = typeof c.instanceId === 'string' && c.instanceId ? c.instanceId : null;
    if (instanceId) {
      const n = (perInstance.get(instanceId) ?? 0) + 1;
      if (n > MAX_CARDS_PER_INSTANCE) continue;
      perInstance.set(instanceId, n);
    }

    const sizePx = (c.sizePx ?? {}) as Record<string, unknown>;
    const off = c.offsetPx;
    const dd = c.distanceDisplay;
    const near = Array.isArray(dd) ? clampCardNum(dd[0], 0, 5000, Number.NaN) : Number.NaN;
    const far = Array.isArray(dd) ? clampCardNum(dd[1], 0, 5000, 30) : Number.NaN;
    const offW = Array.isArray(c.offsetWorld) && c.offsetWorld.length >= 3
      && c.offsetWorld.every((v) => typeof v === 'number' && Number.isFinite(v))
      ? (c.offsetWorld as [number, number, number]).map((v) => clampCardNum(v, -40, 40, 0)) as Vec3
      : null;
    out.push({
      id,
      kind: c.kind as SceneCardKind,
      ...(cardCellText(c.title) ? { title: cardCellText(c.title) } : {}),
      instanceId,
      anchor: [
        _num3((c.anchor as unknown[] | undefined)?.[0], 0),
        _num3((c.anchor as unknown[] | undefined)?.[1], 1.5),
        _num3((c.anchor as unknown[] | undefined)?.[2], 0),
      ],
      sizePx: {
        w: Math.round(clampCardNum(sizePx.w, 24, 1200, 220)),
        h: Math.round(clampCardNum(sizePx.h, 24, 1200, 120)),
      },
      priority: Math.round(clampCardNum(c.priority, 0, 100, 50)),
      placement: (['world', 'billboard', 'screen-edge'] as const).includes(c.placement as OverlayPlacement)
        ? (c.placement as OverlayPlacement)
        : 'world',
      occlusion: (['none', 'dim', 'hide'] as const).includes(c.occlusion as OverlayOcclusion)
        ? (c.occlusion as OverlayOcclusion)
        : 'dim',
      binding,
      ...(text ? { text } : {}),
      ...(content ? { content } : {}),
      ...(cardCellText(c.unit) ? { unit: cardCellText(c.unit).slice(0, 16) } : {}),
      ...(Array.isArray(off) && off.length >= 2
        ? { offsetPx: [clampCardNum(off[0], -2000, 2000, 0), clampCardNum(off[1], -2000, 2000, 0)] as [number, number] }
        : {}),
      ...(offW ? { offsetWorld: offW } : {}),
      ...(Number.isFinite(near) && Number.isFinite(far)
        ? { distanceDisplay: [near, far > near ? far : 5000] as [number, number] }
        : {}),
      ...(c.allowOverlap === true ? { allowOverlap: true } : {}),
      ...(c.ignorePlacement === true ? { ignorePlacement: true } : {}),
      ...(typeof c.paddingPx === 'number' ? { paddingPx: Math.round(clampCardNum(c.paddingPx, 0, 200, 8)) } : {}),
      ...(sanitizePanelLayout(c.layout) ? { layout: sanitizePanelLayout(c.layout) } : {}),
    });
  }
  return out;
}

/** 卡片锚点 → 世界坐标：与 `panelWorldAnchor` 同一条链（摆放 ∘ 资产基准 ∘ 枢轴），不另写一份 */
export function cardWorldAnchor(card: SceneCard, instances: SceneInstance[]): [number, number, number] {
  const a = card.anchor as [number, number, number];
  if (!card.instanceId) return [a[0], a[1], a[2]];
  const inst = instances.find((it) => it.instanceId === card.instanceId);
  if (!inst) return [a[0], a[1], a[2]];
  const t = normalizeTransform(inst.transform);
  return anchorWorldOf(
    { position: t.position, rotation: t.rotation, scale: t.scale },
    a,
    inst.model.modelTransform ?? null,
    inst.fit.pivot ?? null,
  );
}

/**
 * 世界坐标 → 实例局部锚点（`cardWorldAnchor` 的逆）。卡片「挂到设备 / 改挂 / 解绑」时用，
 * 保证换口径那一刻**视觉完全不动**（否则点一下卡片就飞走 = 惩罚正确操作）。
 * 实例不存在时按场景级（世界坐标）原样返回，与 cardWorldAnchor 的缺省口径一致。
 */
export function worldToInstanceAnchor(world: [number, number, number], inst: SceneInstance | null | undefined): [number, number, number] {
  const a: [number, number, number] = [world[0], world[1], world[2]];
  if (!inst) return a;
  const t = normalizeTransform(inst.transform);
  return anchorLocalOfWorld(
    { position: t.position, rotation: t.rotation, scale: t.scale },
    a,
    inst.model?.modelTransform ?? null,
    inst.fit?.pivot ?? null,
  );
}

/**
 * 展签锚点 → 世界坐标（与 `panelWorldAnchor` / `cardWorldAnchor` 同一条链）。
 * ★ 为什么现在才补：面板与卡片都有这个助手，唯独展签没有 ——
 *   `useNoteSigns` 内部自己手写了一份 `anchorWorldOf`，于是"展签在 3D 里对、
 *   切到屏幕空间 2D 就错位"是必然。缺一个真源助手，就会多一份私有实现。
 * @param note 子标注（anchor 为**实例局部坐标**）
 * @param instance 宿主实例（不是实例数组 —— 展签天生只挂在实例上）
 */
export function noteWorldAnchor(
  note: Pick<SceneNote, 'anchor'>,
  instance: SceneInstance | undefined | null,
): [number, number, number] {
  const a = note.anchor as [number, number, number];
  if (!instance) return [a[0], a[1], a[2]];
  const t = normalizeTransform(instance.transform);
  return anchorWorldOf(
    { position: t.position, rotation: t.rotation, scale: t.scale },
    a,
    instance.model?.modelTransform ?? null,
    instance.fit?.pivot ?? null,
  );
}

/** 悬浮层场景级设置（落 `scenes.data.overlay`；渲染模式会改变输出 ⇒ 属场景数据，不属 EditorPrefs） */
export interface OverlaySettings {
  /** 重型面板渲染模式：surface=3D 贴片（可遮挡/可截图）；overlay=屏幕空间 DOM；auto=按 kind 自动 */
  panelMode?: 'surface' | 'overlay' | 'auto';
  /** 卡片渲染模式：卡片只有 overlay 一条路（不吃纹理） */
  cardMode?: 'overlay';
  /** 关闭避让（全部按优先级硬叠） */
  declutter?: boolean;
  /** 同屏最多展开几张卡（其余折叠/淡出） */
  maxExpanded?: number;
}

/** 作业空间（落 `scenes.data.twin.spaces`）：可见性过滤器 + 机位预设 + 导航模式，不是新场景 */
export interface TwinSpace {
  id: string;
  name: string;
  icon?: string;
  note?: string;
  camera?: CameraPose;
  /** 有 = 第一人称行走；无 = 轨道观察 */
  walk?: { speedMps?: number; eyeHeightM?: number };
  cruiseOverride?: { mode?: CruiseMode; waypointIds?: string[]; loop?: boolean };
  showInstances?: string[];
  showPanels?: string[];
  showCards?: string[];
  rail?: string[];
  /** 顶部进度胶囊（本期=又一个绑定字段，真实按人统计需项次表，见计划"推迟"§2） */
  pill?: { label?: string; binding?: ScenePanelBinding };
}

/**
 * 电子围栏（M5）：地面轮廓 + 生效高度区间。
 * ★ 与 `overlay/fenceVolume.ts` 的 FenceVolume 同形 —— 判定/渲染共用一份数据，
 *   不各写一套（两套的典型事故：画的和判的是两个圈，人站在"看得见的围栏外"却报警）。
 */
export interface SceneFence {
  id: string;
  name?: string;
  /** 地面轮廓（世界坐标 [x,z] 序列，≥3 点） */
  ring: Array<[number, number]>;
  /** 生效高度区间（米，世界 Y）；缺省不限高 */
  yRange?: [number, number];
  /** 滞回边距（米）：防站在边界线上时告警来回闪 */
  hysteresisM?: number;
}

export interface TwinSettings {
  defaultSpaceId?: string;
  spaces?: TwinSpace[];
}

/** `scenes.data` 的形状（既有「预留扩展」JSON 列；新增键一律可选 ⇒ 旧数据零迁移） */
/**
 * ★ 环绕范围（2026-11-09）：编辑器里"镜头不许出圈"的唯一真源。
 * 背景：室内扫描模型一旦环绕到屋外，画面就是散点轮廓（用户："一操控就出现外面那团轮廓"）。
 * 语义：相机 position 与 orbit target 的 XZ 都被夹在以 center 为心、radius 为半径的圆内；
 *      相机 Y 夹在 [floorY+0.4, maxY]；缺省不出键（旧场景零变化）。
 */
export interface OrbitBound {
  /** 圆心（世界 XZ，米） */
  center: [number, number];
  /** 半径（米；0.5~500）。圆模式下生效；多边形模式下作为兜底/摘要值 */
  radius: number;
  /**
   * ★ 多边形边界（世界 XZ，按描点顺序；≥3 点即启用，**优先于圆**）。
   *   用途：长条画廊/走廊用圆要么圈到墙外、要么切掉半条走廊 —— 这类场景必须能"划线"。
   */
  ring?: Array<[number, number]>;
  /** 地板高度（相机最低 = floorY + 0.4） */
  floorY?: number;
  /** 高度上限（相机最高；缺省不限） */
  maxY?: number;
  /** 画不画范围线（缺省画） */
  show?: boolean;
}

/** 数字舞台环境预设（P1 最小 studio；不改变展厅默认行为） */
export interface StageEnvironment {
  presetId: string;
  floor: 'none' | 'studio' | 'stage' | 'outdoor';
  background: string;
  lightingPreset: 'training' | 'showcase' | 'dramatic';
}

/** 数字舞台时间线片段：引用 SceneInstance.instanceId，不复制演员 */
export interface StageTake {
  id: string;
  instanceId: string;
  motion?: StageActorMeta['motion'];
  startSec: number;
  durationSec: number;
}

/** 数字舞台机位预设（P1 先 1 个，P1b/P2 再扩展） */
export interface StageCameraPreset {
  id: string;
  name: string;
  pose: CameraPose;
}

/** 数字舞台配置：存 SceneDocument.data.stage，零迁移 */
export interface StageConfig {
  version: 1;
  environment: StageEnvironment;
  timeline: {
    durationSec: number;
    fps: number;
    takes: StageTake[];
  };
  cameraPresets: StageCameraPreset[];
}

export interface SceneDataShape {
  /**
   * ★ 语音导览总开关（P1，2026-10-17）：语义与后端 `audio_guide.audio_guide_enabled` 严格同口径 ——
   *   **缺省 / undefined / 非法 = 开启**；作者显式关闭后，前台不渲染任何语音按钮
   *   （含 P0 实时朗读通道），且发布快照下发 `audioGuide.enabled=false`。
   */
  audioGuide?: { enabled?: boolean };
  /** ★ panelCullM 的真源落点（2026-11-07 修案）：SceneDocument.panelCullM 是它的顶层投影 */
  panel?: { cullM?: number };
  cards?: SceneCard[];
  overlay?: OverlaySettings;
  twin?: TwinSettings;
  /** 电子围栏（M5）：空数组/缺省 = 没有围栏，前台零变化 */
  fences?: SceneFence[];
  /** ★ 环绕范围：缺省 = 不限制（旧场景零变化） */
  orbitBound?: OrbitBound;
  /** ★ 数字舞台：缺省 = 普通展厅，旧场景零变化 */
  stage?: StageConfig;
}

/** 剔除阈值 → 真源写入（换新引用：JSON 列原地改键不会被脏标记捕获，症状是"保存 200 但库里没变"） */
export function withPanelCullM(data: SceneDataShape | null | undefined, cullM: number): SceneDataShape {
  const base = (data ?? {}) as SceneDataShape;
  return { ...base, panel: { ...(base.panel ?? {}), cullM } };
}

/**
 * 围栏归一：轮廓必须 ≥3 个不重复顶点（不足即丢弃 —— 一个 2 点"围栏"永远触发不了，
 * 留在数据里只会让作者以为配好了）。
 */
export function sanitizeFences(raw: unknown): SceneFence[] {
  if (!Array.isArray(raw)) return [];
  const out: SceneFence[] = [];
  for (const item of raw.slice(0, 32)) {
    if (!item || typeof item !== 'object') continue;
    const f = item as Record<string, unknown>;
    const id = typeof f.id === 'string' ? f.id.trim() : '';
    if (!id) continue;
    const rawRing = Array.isArray(f.ring) ? f.ring : [];
    const ring: Array<[number, number]> = [];
    const seen = new Set<string>();
    for (const p of rawRing) {
      if (!Array.isArray(p) || p.length < 2) continue;
      const x = _num3(p[0], Number.NaN);
      const z = _num3(p[1], Number.NaN);
      if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
      const key = `${x.toFixed(3)},${z.toFixed(3)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      ring.push([x, z]);
    }
    if (ring.length < 3) continue;
    const yr = f.yRange;
    const fence: SceneFence = {
      id,
      ...(typeof f.name === 'string' && f.name.trim() ? { name: f.name.trim().slice(0, 32) } : {}),
      ring,
      ...(Array.isArray(yr) && yr.length >= 2
        ? { yRange: [Math.min(_num3(yr[0], 0), _num3(yr[1], 6)), Math.max(_num3(yr[0], 0), _num3(yr[1], 6))] as [number, number] }
        : {}),
      ...(typeof f.hysteresisM === 'number' && Number.isFinite(f.hysteresisM)
        ? { hysteresisM: Math.max(0, Math.min(10, f.hysteresisM)) }
        : {}),
    };
    out.push(fence);
  }
  return out;
}

/** 围栏读取入口（hydrate/消费方统一走这里） */
export function fencesOf(data: unknown): SceneFence[] {
  return sanitizeFences((data as SceneDataShape | null | undefined)?.fences);
}

/** 卡片读取入口（hydrate/消费方统一走这里，避免各处 `doc.data?.cards ?? []` 各写一份） */
export function cardsOf(data: unknown): SceneCard[] {
  return sanitizeCards((data as SceneDataShape | null | undefined)?.cards);
}

/**
 * 场景扩展数据归一（hydrate 与保存前共用；消费方零判脏）。
 * ★ 剔除阈值在这里**单向对齐**：以 `data.panel.cullM` 为准，缺省时才回读顶层
 *   `panelCullM`（历史离线草稿里只有顶层那份）。归一后两者必然一致，
 *   于是"顶层有值但落库位为空"这类漂移在入口就被抹掉，而不是等到展厅才发现。
 */
export function normalizeSceneData(raw: unknown, legacyCullM?: unknown): SceneDataShape {
  const src = (raw && typeof raw === 'object' ? raw : {}) as SceneDataShape;
  const out: SceneDataShape = { ...src, cards: sanitizeCards(src.cards) };
  if (src.audioGuide && typeof src.audioGuide === 'object') out.audioGuide = { enabled: src.audioGuide.enabled };
  else delete out.audioGuide;
  if (src.overlay && typeof src.overlay === 'object') out.overlay = src.overlay;
  else delete out.overlay;
  if (src.twin && typeof src.twin === 'object' && Array.isArray(src.twin.spaces)) out.twin = src.twin;
  else delete out.twin;
  const fences = sanitizeFences(src.fences);
  if (fences.length) out.fences = fences;
  else delete out.fences;
  out.panel = { ...(src.panel ?? {}), cullM: sanitizePanelCullM(src.panel?.cullM ?? legacyCullM) };
  const ob = sanitizeOrbitBound(src.orbitBound);
  if (ob) out.orbitBound = ob; else delete out.orbitBound;
  const stage = sanitizeStageConfig(src.stage);
  if (stage) out.stage = stage; else delete out.stage;
  return out;
}


/** 环绕范围归一：非法/缺圆心/半径≤0 ⇒ null（不落键） */
export function sanitizeOrbitBound(raw: unknown): OrbitBound | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const c = Array.isArray(o.center) ? o.center : null;
  if (!c || c.length < 2) return null;
  const x = _num3(c[0], Number.NaN);
  const z = _num3(c[1], Number.NaN);
  const radius = _num3(o.radius, Number.NaN);
  if (!Number.isFinite(x) || !Number.isFinite(z) || !(radius > 0)) return null;
  const floorY = _num3(o.floorY, Number.NaN);
  const maxY = _num3(o.maxY, Number.NaN);
  // ★ 多边形边界：≥3 个有限点才收；去掉相邻重复点，最多 64 点（防脏数据把渲染拖死）
  const ring: Array<[number, number]> = [];
  if (Array.isArray(o.ring)) {
    for (const pt of o.ring.slice(0, 64)) {
      if (!Array.isArray(pt) || pt.length < 2) continue;
      const px = _num3(pt[0], Number.NaN);
      const pz = _num3(pt[1], Number.NaN);
      if (!Number.isFinite(px) || !Number.isFinite(pz)) continue;
      const last = ring[ring.length - 1];
      if (last && Math.abs(last[0] - px) < 1e-3 && Math.abs(last[1] - pz) < 1e-3) continue;
      ring.push([px, pz]);
    }
  }
  const hasRing = ring.length >= 3;
  return {
    center: [x, z],
    radius: Math.min(500, Math.max(0.5, radius)),
    ...(hasRing ? { ring } : {}),
    ...(Number.isFinite(floorY) ? { floorY } : {}),
    ...(Number.isFinite(maxY) ? { maxY } : {}),
    ...(o.show === false ? { show: false as const } : {}),
  };
}

/** 从 scene.data 取环绕范围（消费端唯一入口，避免各自读脏 JSON） */
export function orbitBoundOf(data: unknown): OrbitBound | null {
  return sanitizeOrbitBound((data as { orbitBound?: unknown } | null | undefined)?.orbitBound);
}

/**
 * ★ 由当前相机位姿生成航点。编辑器「添加当前视角」调用：
 * 把 Base3DViewer 的 saveCameraConfig（position/target/zoom）与实时 fov 收拢成一个 CruiseWaypoint。
 * fov 取相机当前 PerspectiveCamera.fov（CameraConfig 不含 fov，需单独读）。
 */
export function createWaypointFromCamera(
  cam: { position: Vec3; target: Vec3 },
  fov: number | undefined,
  label?: string,
): CruiseWaypoint {
  return {
    id: createWaypointId(),
    position: [Number(cam.position[0].toFixed(4)), Number(cam.position[1].toFixed(4)), Number(cam.position[2].toFixed(4))],
    target: [Number(cam.target[0].toFixed(4)), Number(cam.target[1].toFixed(4)), Number(cam.target[2].toFixed(4))],
    fov: typeof fov === 'number' && Number.isFinite(fov) ? Math.round(fov) : undefined,
    label: label?.trim() || undefined,
  };
}

/**
 * ★ 巡航模式归一：旧场景缺 mode → 'orbit'；waypoints 非数组 → []
 * （前端/后端/清单三处消费统一走这里，避免各写 `?? 'orbit'`）
 */
export function normalizeCruise(cruise: CruiseConfig | undefined | null): CruiseConfig {
  if (!cruise) return { enabled: false, intervalMs: 4000, loop: true, mode: 'orbit', waypoints: [], speed: DEFAULT_CRUISE_SPEED };
  const mode: CruiseMode = cruise.mode === 'path' ? 'path' : 'orbit';
  const waypoints = Array.isArray(cruise.waypoints) ? cruise.waypoints : [];
  const speed = typeof cruise.speed === 'number' && cruise.speed > 0 ? cruise.speed : DEFAULT_CRUISE_SPEED;
  const orbitDistance =
    typeof cruise.orbitDistance === 'number' && cruise.orbitDistance > 0 ? cruise.orbitDistance : undefined;
  return {
    enabled: !!cruise.enabled,
    intervalMs: typeof cruise.intervalMs === 'number' && cruise.intervalMs > 0 ? cruise.intervalMs : 4000,
    order: Array.isArray(cruise.order) ? cruise.order : undefined,
    loop: cruise.loop ?? true,
    mode,
    waypoints,
    speed,
    orbitDistance,
    // ★ 缺省 = true（走完轨道续接商品环绕）——历史行为，零破坏。
    //   仅当作者显式关闭（false）才走「纯轨道漫游」。
    orbitAfterPath: cruise.orbitAfterPath !== false,
  };
}

/** 场景清单（SceneManifest 的编排侧等价物） */
export interface SceneDocument {
  id: string;
  name: string;
  /** 草稿 / 已发布 */
  status: 'draft' | 'published';
  /** 清单版本（乐观锁用，规格 §5 version） */
  version: number;
  updatedAt: string;
  room: RoomRef | null;
  instances: SceneInstance[];
  /** 巡航（中场漫游）配置 */
  cruise: CruiseConfig;
  /**
   * ★ B2 场景封面 URL（场景列表卡片 / 分享卡）。
   * 上传管线产物（/app/scene-notes 同源目录），**不是 base64** —— 海报 base64 直存的
   * 快照膨胀教训不重犯。后端 scenes.cover_url 列 + save/publish 链路早已就位，
   * 此前缺的只是前端字段与写入路径（台账 T-03）。
   */
  coverUrl?: string | null;
  /**
   * ★ 数据面板（2026-09-18）：3D 空间锚定的活数据看板。
   * 只存绑定引用不存帧数据；展示走匿名白名单代理端点取活帧。
   */
  panels: ScenePanel[];
  /**
   * ★ 看板距离剔除阈值（米，2026-09-22 用户定稿「可设参数随意改动」）：
   *   相机距看板超过该值隐藏看板（性能护栏）；0 = 不剔除；缺省 30。
   *   只作用于看板族（海报/视频是物理内容永不剔除）。进场景数据 → 编辑器与发布展厅同源。
   *   ★ 真源在 `data.panel.cullM`（可落库）；本字段是它的顶层投影，两者由
   *     `normalizeSceneData` 单向对齐。历史案：本字段曾既不在保存载荷里、
   *     后端又去读一个不存在的列，于是"设了值但前台恒 30m"且零报错。
   */
  panelCullM?: number;
  /**
   * ★ 场景扩展数据（`scenes.data` JSON 列，零迁移）：
   *   语音导览开关 / 看板剔除阈值真源 / 轻量卡片 / 悬浮层设置 / 作业空间。
   *   新增键一律可选 ⇒ 旧场景数据零迁移、清单空则不下发。
   */
  data?: SceneDataShape | null;
}

/** 新建空白场景 */
export function createEmptyScene(name = '未命名展厅'): SceneDocument {
  return {
    id: `scene-${Date.now().toString(36)}`,
    name,
    status: 'draft',
    version: 3,
    updatedAt: new Date().toISOString(),
    room: null,
    instances: [],
    panels: [],
    panelCullM: 30,
    cruise: { enabled: false, intervalMs: 4000, loop: true, mode: 'orbit', waypoints: [], speed: DEFAULT_CRUISE_SPEED },
  };
}

/**
 * 语音导览总开关归一（消费端兜底，与后端 audio_guide.audio_guide_enabled 同口径）：
 * 缺省 / undefined / 非布尔 ⇒ **true（开启）**。
 */
export function audioGuideEnabledOf(raw: unknown): boolean {
  const flag = (raw as { audioGuide?: { enabled?: unknown } } | null | undefined)?.audioGuide?.enabled;
  return typeof flag === 'boolean' ? flag : true;
}

/** 看板剔除阈值归一（消费端兜底）：非法/缺省 → 30；0 = 不剔除；域 [0, 500] */
export function sanitizePanelCullM(raw: unknown): number {
  const v = Number(raw);
  if (!Number.isFinite(v) || v < 0) return 30;
  return Math.min(500, v);
}

/** 新建实例（可指定初始摆放；不传则落在世界原点，由编排器落点交互调整） */
export function createInstance(
  model: ModelRef,
  alias: string,
  transform?: InstanceTransform,
  /** ★ 落点交互回填：如 groundY（点击处表面高度），使模型站在所点面上而非世界地面 */
  fit?: Partial<InstanceFit>,
): SceneInstance {
  return {
    instanceId: `inst-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`,
    model,
    alias,
    transform: transform ?? { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
    // ★ 新建实例默认「已完成枢轴归一」：落点即视觉底面中心，挂载时无需存量补偿迁移
    fit: { pivotDone: true, ...fit },
    hotspot: null,
    notes: [],
    info: {
      category: '未分类',
      tagline: '',
      /**
       * ★ S-02/T-06（2026-09-14）：规格默认**空**、价格/尺寸走结构化字段（均 null）。
       *   旧行为预塞 6 行空模板（含「扫描年份/价格/尺寸」）让新建即脏、体检报噪音；
       *   现在：价格/尺寸是结构化字段（下方 price/dimension），技术元数据由模型库带出，
       *   规格行只放真正「每件不同」的属性（材质/坐感/续航…），按需添加。
       */
      specs: [],
      price: null,
      dimension: null,
      summary: '',
    },
    posterImage: null,
    shotCamera: null,
  };
}

/**
 * ★ 编号自动落（编号逻辑闭环，2026-10-23）：新建实例挂默认热点，消除「未落热点」发布阻断弹框。
 *
 * - 已带 `hotspot` 的实例**原样返回**（测试构造 / 将来手动指定场景），不覆盖；
 * - 否则补 `{ seq: 0, anchor: [0, 0, 0], offsetAlong: 0.03 }`：
 *     · `seq:0` 为占位，最终由 store 的 `commit → resequence` 重写为列表序 i+1（与手动落点同源单一真源）；
 *     · `anchor:[0,0,0]` = 实例局部原点 = 枢轴 = 视觉底面中心，是确定且合理的起始锚（作者可继续用「落编号热点」工具微调）；
 *     · `offsetAlong:0.03` 沿用手动落点默认值，防陷面。
 *
 * 单测锁死：无 hotspot → 产出非 null；已有 hotspot → 字段完全不变（手动落点覆盖写兼容）。
 */
export function attachDefaultHotspot(inst: SceneInstance): SceneInstance {
  if (inst.hotspot) return inst;
  return {
    ...inst,
    hotspot: { seq: 0, anchor: [0, 0, 0], offsetAlong: 0.03 },
  };
}

let copySeq = 0;

/**
 * 复制商品实例（Ctrl+D / 左栏「创建副本」单一实现）。
 *
 * 语义：
 * - 新 instanceId、新 note id，绝不与源对象共用可变引用；
 * - 位置轻移 0.35m，避免与原件完全重叠；旋转/缩放/运营信息/贴地数据全部继承；
 * - hotspot 继承锚点但 seq 归 0，交给 store 的 resequence 按列表序重排；
 * - 面板不复制（面板可能绑定数据源/实例，复制会产生隐式双份取数），需要时由用户显式添加。
 */
export function copySceneInstance(
  inst: SceneInstance,
  offset: Vec3 = [0.35, 0, 0.35],
): SceneInstance {
  copySeq = (copySeq + 1) % 46656;
  const stamp = `${Date.now().toString(36)}-${copySeq.toString(36)}`;
  const next: SceneInstance = {
    ...inst,
    instanceId: `inst-${stamp}-${Math.floor(Math.random() * 1e4).toString(36)}`,
    alias: `${inst.alias} 副本`,
    transform: {
      ...inst.transform,
      position: [
        inst.transform.position[0] + offset[0],
        inst.transform.position[1] + offset[1],
        inst.transform.position[2] + offset[2],
      ],
    },
    hotspot: inst.hotspot ? { ...inst.hotspot, seq: 0 } : null,
    notes: (inst.notes ?? []).map((n, i) => ({
      ...n,
      id: `note-${stamp}-${i}-${Math.floor(Math.random() * 1e4).toString(36)}`,
    })),
    fit: { ...(inst.fit ?? {}) },
    info: {
      ...(inst.info ?? {}),
      specs: (inst.info?.specs ?? []).map(([k, v]) => [k, v]),
    },
  };
  if (inst.motion) {
    next.motion = JSON.parse(JSON.stringify(inst.motion)) as SceneInstance['motion'];
  } else {
    delete next.motion;
  }
  return next;
}

/** 体检清单（规格 §4 M6）——返回阻断级问题列表，空数组=可发布 */
export interface HealthIssue {
  level: 'error' | 'warn';
  /** 商品实例级问题：用于「去修复」直达实例 */
  instanceId?: string;
  /** 内容面板级问题：用于「定位面板」直达面板检查器 */
  panelId?: string;
  message: string;
  /**
   * ★ 与服务端 `validate_for_publish` 的**阻断级判据同口径**（S2.7）。
   *
   * 为什么需要单独标记：服务端发布校验只拦 4 类（缺房间 / 无商品 / 未落热点 / 编号重复），
   * 而体检清单里另有「引用已删模型」这类**前端独有**的 error（服务端不拦）。
   * 发布前预检若把两者一视同仁，就会拦下服务端本可发布的场景（前端比后端严 = 行为回归）。
   * 因此：`publishBlocking: true` → 预检直接拦下；前端独有 error → 仅风险确认（用户可继续）。
   */
  publishBlocking?: boolean;
}

/**
 * 「空间底模」的伪选中 ID。
 * ★ 为什么需要它：进入编排器/取消选中实例时，右栏应默认展示**底模信息**，
 *   而不是一屏"规格为空/未录实高"这类非阻断提示（用户实测反馈：无意义、挡视线）。
 */
export const ROOM_SELECTION_ID = '__room__';

/**
 * 体检清单（规格 §4 M6）——返回阻断级问题列表，空数组=可发布
 *
 * ★ T-16（2026-09-14）：新增「引用已删模型」检测。
 *   场景对模型库是**软引用**（只存 id，无外键），模型被删后引用会变哑——
 *   表现为前台「模型不见了」却毫无线索。此处用模型库已知 id 集合识别。
 *
 * @param knownModelIds 模型库已知 id（来自 store.libraryModelIds）。
 *   **传 undefined / null 时跳过该项检测** —— 尚未对账时不能误报"模型已删"。
 */
export function checkSceneHealth(
  doc: SceneDocument,
  knownModelIds?: ReadonlySet<string> | null,
): HealthIssue[] {
  const issues: HealthIssue[] = [];

  /** 该 modelId 是否已不在模型库（仅在拿到清单时才判定） */
  const isMissing = (modelId?: string): boolean =>
    !!knownModelIds && !!modelId && modelId !== 'room-test' && !knownModelIds.has(modelId);

  if (!doc.room) {
    issues.push({ level: 'error', message: '未选择空间底模，中栏无法渲染空间', publishBlocking: true });
  } else {
    if (isMissing(doc.room.model.modelId)) {
      issues.push({
        level: 'error',
        message: `空间底模「${doc.room.model.name}」引用的模型已不在模型库，前台会加载失败——请重新选择底模`,
      });
    }
    if (!doc.room.defaultCamera) {
      issues.push({ level: 'warn', message: '未记录默认机位，前台初始视角只能用引擎自动取景（可能不理想）' });
    }
  }
  if (doc.instances.length === 0) {
    // ★ 口径对齐（S2.7）：服务端 validate_for_publish 对「无商品」是**阻断**，
    //   前端原先标 warn（右栏还显示"阻断项检查通过，可发布"）→ 点发布必吃 400「场景内没有商品实例」。
    issues.push({
      level: 'error',
      message: '场景内还没有商品实例——请先从左栏添加商品',
      publishBlocking: true,
    });
  }
  const seqSet = new Set<number>();
  doc.instances.forEach((inst, i) => {
    if (isMissing(inst.model.modelId)) {
      issues.push({
        level: 'error',
        instanceId: inst.instanceId,
        message: `「${inst.alias}」引用的模型已不在模型库，前台会静默缺件——请删除或换模型`,
      });
    }
    if (!inst.hotspot) {
      issues.push({ level: 'error', instanceId: inst.instanceId, message: `「${inst.alias}」未落热点，前台中栏不会出现编号 ${i + 1}`, publishBlocking: true });
    } else {
      if (seqSet.has(inst.hotspot.seq)) {
        // ★ 口径对齐（S2.7）：服务端对编号重复同样是**阻断**（「编号 N 重复占用」）
        issues.push({
          level: 'error',
          instanceId: inst.instanceId,
          message: `编号 ${inst.hotspot.seq} 重复占用——同一编号在前台只能对应一个商品`,
          publishBlocking: true,
        });
      }
      seqSet.add(inst.hotspot.seq);
      // ★ S2-3 口径对齐：此前 checkSceneHealth 完全不查热点锚点，而后端旧实现裸 float()
      //   ⇒「体检全绿但保存 500」。后端已容错（非法回退世界原点）后，保存/发布链路都能通，
      //   故 error 不阻断（风险确认制）——前台编号会落到空间原点，作者必须知情。
      const hAnchor = inst.hotspot.anchor;
      if (!Array.isArray(hAnchor) || hAnchor.length !== 3 || hAnchor.some((v) => typeof v !== 'number' || !Number.isFinite(v))) {
        issues.push({
          level: 'error',
          instanceId: inst.instanceId,
          message: `「${inst.alias}」热点锚点非法（需三个有限数），前台编号 ${inst.hotspot.seq} 会落到空间原点`,
        });
      }
    }
    if (!inst.fit?.realHeightMm) {
      issues.push({ level: 'warn', instanceId: inst.instanceId, message: `「${inst.alias}」未录入实体真实高度，尺度只能靠目测` });
    }
    if (!inst.info?.tagline) {
      issues.push({ level: 'warn', instanceId: inst.instanceId, message: `「${inst.alias}」缺左栏副标题（简称 · 位置 · 材质）` });
    }
    if (!inst.info?.summary) {
      issues.push({ level: 'warn', instanceId: inst.instanceId, message: `「${inst.alias}」缺商品介绍正文` });
    }
    if (!Array.isArray(inst.info?.specs) || inst.info.specs.length === 0 || inst.info.specs.every(([, v]) => !v)) {
      issues.push({ level: 'warn', instanceId: inst.instanceId, message: `「${inst.alias}」规格未填写，右栏信息网格会空着` });
    }
    // ★ 标注体检（2026-10-02 补齐）：此前 checkSceneHealth 完全不查 notes，
    //   空标题/空正文/非法锚点在前台表现为「徽章点了没内容 / 卡片空白 / 标注飞出商品」
    //   却无任何提示，作者只能靠肉眼发现。空间类问题（重叠/锚点飘出包围盒）依赖 3D
    //   包围盒，静态体检无法判定，故只做确定性校验。
    (inst.notes ?? []).forEach((n, ni) => {
      const nLabel = `标注 ${ni + 1}`;
      if (!n.title?.trim() && !n.description?.trim()) {
        issues.push({
          level: 'warn',
          instanceId: inst.instanceId,
          message: `「${inst.alias}」的${nLabel}标题与正文都为空，前台点开徽章没有内容`,
        });
      }
      const a = n.anchor;
      if (!Array.isArray(a) || a.length !== 3 || a.some((v) => typeof v !== 'number' || !Number.isFinite(v))) {
        // ★ S2-3 口径对齐：后端已容错（非法锚点派生索引回退原点，保存/发布均能通），
        //   故去掉 publishBlocking 改风险确认——此前前端硬拦而后端不拦，两侧口径不一致；
        //   前台标注飞出商品的问题仍在，作者必须知情后自行决定。
        issues.push({
          level: 'error',
          instanceId: inst.instanceId,
          message: `「${inst.alias}」的${nLabel}锚点非法（需三个有限数），前台标注会飞出商品`,
        });
      }
    });
    if ((inst.notes ?? []).length > 9) {
      issues.push({
        level: 'warn',
        instanceId: inst.instanceId,
        message: `「${inst.alias}」标注 ${(inst.notes ?? []).length} 条，过多会互相遮挡、前台读不清`,
      });
    }
  });

  // ── 内容面板体检（2026-09-24）：面板是编排器标注体系的一等公民，
  //    这两类问题前台表现为「白块 / 面板漂移消失」且无任何提示，必须发布前拦住。 ──
  const panelIds = new Set(doc.instances.map((it) => it.instanceId));
  (doc.panels ?? []).forEach((p, i) => {
    const label = p.title?.trim() || `面板 ${i + 1}（${p.component}）`;
    // ① 悬空挂载：面板指向已删除/不存在的实例 → 锚定失败，前台漂移或消失
    if (p.instanceId && !panelIds.has(p.instanceId)) {
      issues.push({
        level: 'error',
        panelId: p.id,
        message: `内容面板「${label}」挂载的商品已不存在，前台会漂移或消失——请选中该面板重新指定位置或删除`,
      });
    }
    // ② 媒体面板缺素材：海报/视频没有 resource → 前台显示空白块
    if (panelHasMissingMedia(p)) {
      issues.push({
        level: 'error',
        panelId: p.id,
        message: `${p.component === 'image' ? '海报' : '视频'}面板「${label}」还没上传素材，前台会显示空白块——请选中面板后补传资源`,
      });
    }
  });

  issues.push(...checkCruiseTrackHealth(doc));
  return issues;
}

/** 发布前闸门结论：blocking=必须修（服务端同口径）；risks=前端独有风险（确认后可继续） */
export interface PublishGate {
  blocking: string[];
  risks: string[];
}

/**
 * ★ 发布前闸门（S2.7）：把服务端 `validate_for_publish` 的判据**前移**到编辑器。
 *
 * 背景（用户实测数据）：画板 5 / 郴州别墅的实例数为 0，点发布直接吃 400「场景内没有商品实例」，
 * 而当时右栏体检还写着"阻断项检查通过，可发布到前台"——**前后端口径不一致**造成的体验裂缝。
 *
 * 判据来源：`checkSceneHealth` 的 error 项，按 `publishBlocking` 分流（见 HealthIssue 注释）。
 * - blocking 非空 → 不调发布接口，就地引导修复（省一次必然失败的请求 + 说清缺什么）
 * - 只有 risks → 二次确认（保留用户决策权：模型已删这类问题服务端不拦）
 *
 * ★ 单一真源：本函数不重复实现任何矩阵/字段判据，只做分流——口径永远由 checkSceneHealth 决定。
 */
export function publishGate(issues: HealthIssue[]): PublishGate {
  const errors = issues.filter((it) => it.level === 'error');
  return {
    blocking: errors.filter((it) => it.publishBlocking).map((it) => it.message),
    risks: errors.filter((it) => !it.publishBlocking).map((it) => it.message),
  };
}

export type HealthTone = 'blocked' | 'risk' | 'todo' | 'ok';

export interface HealthSummary {
  tone: HealthTone;
  count: number;
  label: string;
  hint: string;
}

/**
 * 发布状态标签的唯一派生逻辑：**必须复用 publishGate**，禁止 UI 再按
 * `errors.length` 自行解释“需处理/可发布”两种口径。
 *
 * - blocked：服务端同口径阻断，不能发布
 * - risk：前端独有错误，可发布但建议先处理
 * - todo：内容缺口（warn），不阻断发布
 * - ok：全部通过
 */
export function summarizeHealth(issues: HealthIssue[]): HealthSummary {
  const gate = publishGate(issues);
  if (gate.blocking.length > 0) {
    return {
      tone: 'blocked',
      count: gate.blocking.length,
      label: `${gate.blocking.length} 项阻断`,
      hint: '必须处理后才能发布',
    };
  }
  if (gate.risks.length > 0) {
    return {
      tone: 'risk',
      count: gate.risks.length,
      label: `${gate.risks.length} 项风险`,
      hint: '可以发布，但建议先处理',
    };
  }
  const warns = issues.filter((it) => it.level === 'warn').length;
  if (warns > 0) {
    return {
      tone: 'todo',
      count: warns,
      label: `${warns} 项可补`,
      hint: '不阻断发布，补全后前台更完整',
    };
  }
  return {
    tone: 'ok',
    count: 0,
    label: '可以发布',
    hint: '阻断项与风险项均已通过',
  };
}

/** 站姿眼高参考（米）：轨道水平跨度低于它，基本等于"原地打转" */
const CRUISE_MIN_SPAN_M = 2;
/** 相邻航点的最小合理间距（米）：低于此值巡航时镜头几乎不动 */
const CRUISE_MIN_SEG_M = 0.3;
/** 航点高差低于此值 = 几乎同一水平面（漫游缺起伏，且贴低视角易看到重建模糊） */
const CRUISE_MIN_HEIGHT_SPAN_M = 0.3;

/**
 * ★ 巡航轨道体检（2026-09-17 用户实测新增）。
 *
 * 背景：用户报「自动巡航没按轨道线走，还是以模型为中心环绕，把外面噪点都弄出来了」。
 * 实测其场景数据：12 个航点水平跨度仅 1.1×1.2 米、高差 0.15 米 —— 也就是**围着某件商品
 * 摆了极小一圈**。轨迹本身没错（相机确实沿这条环走），但呈现在屏幕上就是"绕着模型转圈"，
 * 且站位贴近物体时 3DGS 近景会糊成高斯团。
 *
 * 结论：这类「几何上说得通、观感上不像漫游」的轨道，**必须在编辑器里被指出来**，
 * 否则作者只能靠反复预览去猜。以下三条是纯几何判据，与场景尺度无关。
 */
export function checkCruiseTrackHealth(doc: SceneDocument): HealthIssue[] {
  const out: HealthIssue[] = [];
  if (doc.cruise.mode !== 'path') return out;
  const wps = (doc.cruise.waypoints ?? []).filter(
    (w) => Array.isArray(w.position) && w.position.length === 3,
  );
  if (wps.length < MIN_PATH_WAYPOINTS) return out;

  const xs = wps.map((w) => w.position[0]);
  const ys = wps.map((w) => w.position[1]);
  const zs = wps.map((w) => w.position[2]);
  const spanX = Math.max(...xs) - Math.min(...xs);
  const spanY = Math.max(...ys) - Math.min(...ys);
  const spanZ = Math.max(...zs) - Math.min(...zs);
  const spanH = Math.max(spanX, spanZ);

  if (spanH < CRUISE_MIN_SPAN_M) {
    out.push({
      level: 'warn',
      message: `巡航轨道水平跨度仅 ${spanX.toFixed(1)}×${spanZ.toFixed(1)} 米、共 ${wps.length} 个航点，镜头基本在原地打转——想让前台像"逛空间"，请沿地面动线把航点拉开（跨度建议 4 米以上）`,
    });
  }

  // 闭环比较（loop 默认 true）：末点→首点也算一段
  const closed = doc.cruise.loop ?? true;
  let minSeg = Infinity;
  let minIdx = 0;
  for (let i = 0; i < wps.length; i++) {
    const j = i + 1;
    if (j >= wps.length && !closed) break;
    const a = wps[i].position;
    const b = wps[j % wps.length].position;
    const d = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    if (d < minSeg) {
      minSeg = d;
      minIdx = j % wps.length;
    }
  }
  if (minSeg < CRUISE_MIN_SEG_M) {
    out.push({
      level: 'warn',
      message: `第 ${minIdx + 1} 个航点与相邻航点仅相距 ${minSeg.toFixed(2)} 米，巡航经过时镜头几乎不动——可合并或拉开间距`,
    });
  }

  if (spanY < CRUISE_MIN_HEIGHT_SPAN_M) {
    out.push({
      level: 'warn',
      message: `巡航航点几乎在同一水平面（高差仅 ${(spanY * 100).toFixed(0)} 厘米），漫游缺少起伏；站位贴近物体时 3DGS 近景容易出现模糊噪点`,
    });
  }

  return out;
}
