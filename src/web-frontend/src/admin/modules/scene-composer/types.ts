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
  const t = (raw ?? {}) as Record<string, any>;
  const pos = Array.isArray(t.position) && t.position.length >= 3 ? t.position : [0, 0, 0];
  const rot = Array.isArray(t.rotation) && t.rotation.length >= 3 ? t.rotation : [0, Number(t.rotationY) || 0, 0];
  return {
    position: [Number(pos[0]) || 0, Number(pos[1]) || 0, Number(pos[2]) || 0],
    rotation: [Number(rot[0]) || 0, Number(rot[1]) || 0, Number(rot[2]) || 0],
    scale: Number(t.scale) > 0 ? Number(t.scale) : 1,
  };
}

/** 文档级归一：hydrate 前把所有实例与空间底模的 transform 统一成 v2 形状 */
export function normalizeSceneDocument<T extends { room: { transform: InstanceTransform } | null; instances: Array<{ transform: InstanceTransform }> }>(doc: T): T {
  return {
    ...doc,
    room: doc.room ? { ...doc.room, transform: normalizeTransform(doc.room.transform) } : doc.room,
    instances: doc.instances.map((it) => ({ ...it, transform: normalizeTransform(it.transform) })),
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
}

/** 子标注（界面上的「N 处标注」） */
export interface SceneNote {
  id: string;
  /** 名称，如「整体比例」 */
  title: string;
  /** 实例局部坐标 */
  anchor: Vec3;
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
}

/** 商品实例 */
export interface SceneInstance {
  /** 场景内唯一 id */
  instanceId: string;
  /** 源模型 */
  model: ModelRef;
  /** 本场景内的别名（左栏标题） */
  alias: string;
  transform: InstanceTransform;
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
   * ★ 拍照时的镜头坐标（用于预览：点击左栏海报卡片 → 相机 flyTo 到此位置）。
   * 与 posterImage 配对生成，每次拍照同时更新。
   */
  shotCamera: CameraPose | null;
}

/** 左栏卡片 + 右栏信息页所需的运营字段（规格 §3 追踪表） */
export interface SceneInfo {
  /** 分类（顶栏筛选 + 卡片胶囊） */
  category: string;
  /** 副标题：简称 · 位置 · 材质 */
  tagline: string;
  /** 价格 */
  price: string;
  /** 规格 k/v（右栏 2×3 网格） */
  specs: Array<[string, string]>;
  /** 简介正文 */
  summary: string;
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
  cruise: { enabled: boolean; intervalMs: number };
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
    cruise: { enabled: false, intervalMs: 4000 },
  };
}

/** 新建实例（可指定初始摆放；不传则落在世界原点，由编排器落点交互调整） */
export function createInstance(model: ModelRef, alias: string, transform?: InstanceTransform): SceneInstance {
  return {
    instanceId: `inst-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`,
    model,
    alias,
    transform: transform ?? { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
    fit: {},
    hotspot: null,
    notes: [],
    info: {
      category: '未分类',
      tagline: '',
      price: '',
      specs: [
        ['扫描年份', ''],
        ['模型格式', ''],
        ['高斯点数', ''],
        ['尺寸', ''],
        ['材质/坐感', ''],
        ['价格', ''],
      ],
      summary: '',
    },
    posterImage: null,
    shotCamera: null,
  };
}

/** 体检清单（规格 §4 M6）——返回阻断级问题列表，空数组=可发布 */
export interface HealthIssue {
  level: 'error' | 'warn';
  instanceId?: string;
  message: string;
}

/**
 * 「空间底模」的伪选中 ID。
 * ★ 为什么需要它：进入编排器/取消选中实例时，右栏应默认展示**底模信息**，
 *   而不是一屏"规格为空/未录实高"这类非阻断提示（用户实测反馈：无意义、挡视线）。
 */
export const ROOM_SELECTION_ID = '__room__';

export function checkSceneHealth(doc: SceneDocument): HealthIssue[] {
  const issues: HealthIssue[] = [];
  if (!doc.room) {
    issues.push({ level: 'error', message: '未选择空间底模，中栏无法渲染空间' });
  } else if (!doc.room.defaultCamera) {
    issues.push({ level: 'warn', message: '未记录默认机位，前台初始视角只能用引擎自动取景（可能不理想）' });
  }
  if (doc.instances.length === 0) {
    issues.push({ level: 'warn', message: '场景内还没有商品实例' });
  }
  const seqSet = new Set<number>();
  doc.instances.forEach((inst, i) => {
    if (!inst.hotspot) {
      issues.push({ level: 'error', instanceId: inst.instanceId, message: `「${inst.alias}」未落热点，前台中栏不会出现编号 ${i + 1}` });
    } else {
      if (seqSet.has(inst.hotspot.seq)) {
        issues.push({ level: 'warn', instanceId: inst.instanceId, message: `编号 ${inst.hotspot.seq} 重复` });
      }
      seqSet.add(inst.hotspot.seq);
    }
    if (!inst.fit.realHeightMm) {
      issues.push({ level: 'warn', instanceId: inst.instanceId, message: `「${inst.alias}」未录入实体真实高度，尺度只能靠目测` });
    }
    if (!inst.info.tagline) {
      issues.push({ level: 'warn', instanceId: inst.instanceId, message: `「${inst.alias}」缺左栏副标题（简称 · 位置 · 材质）` });
    }
    if (!inst.info.summary) {
      issues.push({ level: 'warn', instanceId: inst.instanceId, message: `「${inst.alias}」缺商品介绍正文` });
    }
    if (inst.info.specs.every(([, v]) => !v)) {
      issues.push({ level: 'warn', instanceId: inst.instanceId, message: `「${inst.alias}」规格 6 项为空，右栏信息网格会空着` });
    }
  });
  return issues;
}
