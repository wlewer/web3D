/**
 * EditorPrefs —— 编辑器偏好单一真源（工具栏选项栏 + ⚙️ 设置）
 *
 * 这些都属于"编辑器交互偏好"，**不进场景文档**（与 v1.2 原型一致，原型把它们放在临时态 S 里）。
 * 由页面层持有 `editor` 状态，传给工具栏（控件）与画布（引擎生效）两处消费：
 *   · CanvasToolbar / toolbar/toolRegistry —— 控件读写
 *   · SceneCanvas —— coordSpace/snap → Gizmo，show* → 渲染开关，sensLevel → 相机灵敏度
 *
 * ★ 从 SceneCanvas 迁出（2026-09-16 组件化）：偏好是横切概念，画布只是消费方之一，
 *   定义在画布里会让工具栏反向依赖画布（循环风险的坏味道）。
 *
 * @date 2026-09-16
 */
import { BADGE_D_DEFAULT_M } from '@/showroom/noteSignLayout';
import type { NoteSignStyle } from './types';

export interface EditorPrefs {
  /** 变换坐标系：世界 / 局部（驱动 TransformControls.space） */
  coordSpace: 'world' | 'local';
  /** 吸附开关（平移/旋转/缩放按步进与角度对齐） */
  snapEnabled: boolean;
  /** 角度吸附：15° / 45° / 关 */
  snapAngle: '15' | '45' | 'off';
  /** 平移步进：0.1 / 0.5 / 1 / 5 m */
  step: '0.1' | '0.5' | '1' | '5';
  /** 落点的落面：表面（点击处表面）/ 地面（世界地面 y=0） */
  landingMode: 'surface' | 'ground';
  /** 落完是否回到「选择」工具（false = 留在落点模式可连续落） */
  returnAfterDrop: boolean;
  /** 热点起始编号：固定1 / 续号（最大+1）/ 两位补零 */
  hsStart: '1' | 'auto' | 'pad';
  /** 自动递增：每落一个热点编号 +1 */
  hsAuto: boolean;
  /**
   * 展签形态（2026-09-21 A+B 混合）：
   *   auto=按摆放自动（离地 ≤1.8m 立柱展签 / 更高引线悬浮）/ pole=立柱展签 / leader=引线悬浮
   */
  noteStyle: NoteSignStyle;
  /** ★ 展签大小 = 徽章直径（米），直接输入（小/中/大档位已废）；卡片按设计比例联动 */
  noteSize: number;
  /** 连续落点：落完不退出可连续添加 */
  noteChain: boolean;
  /** 地面网格显示 */
  showGrid: boolean;
  /** 坐标轴显示（X红/Y绿/Z蓝） */
  showAxes: boolean;
  /** 兼容旧偏好字段；编辑器画布编号已永久关闭，前台编号不受影响 */
  showHotspots: boolean;
  /** 说明标注显示 */
  showNotes: boolean;
  /** 巡航轨道显示（非「轨道」工具下也可见） */
  showTrack: boolean;
  /**
   * ★ 空间遮挡壳（2026-09-21）：按底模包围盒生成隐形深度壳——3DGS 点云不写深度，
   *   墙外看面板/海报/视频/展签会"穿帮"；开启后墙外视角被墙挡住。底模外观异常时可关。
   */
  roomOccluder: boolean;
  /**
   * ★ 底模锁定为「世界坐标系」（2026-10-25 用户定稿，可开关便于扩展）：
   *   true  = 底模作为**稳定世界基准**——不挂 Gizmo、HUD 数值只读，不可拖动/旋转/缩放
   *           （防误拖导致整个参照系漂移、商品集体脱锚的「飘逸」根因）；
   *   false = 底模是普通可摆放对象（旧行为，可自由调位）。
   * 纯编辑器交互语义，**不进场景文档**：渲染结果始终由 doc.room.transform 决定，编辑/前台一致。
   * 扩展位：将来若需场景级语义（如前台也禁止改），再迁到 doc.room 字段，此处保持默认值即可。
   */
  roomAsWorldAnchor: boolean;
  /**
   * ★ 跟随选中商品（2026-10-25 用户诉求）：编辑某商品位置时，镜头与轨道目标同步平移，
   *   使商品始终留在原视野位置（解决「移动商品后跑出视野、镜头仍停在底模空旷处」）。
   *   拖拽过程中刻意不跟随（避免与 TransformControls / Alt 直拖的相机射线求交互相反馈），
   *   松手 commit 后一次性补齐位移。
   */
  followSelected: boolean;
  /**
   * ★ 单击改镜头方位（2026-10-25）：true = 单击底模/空白时镜头朝向点击处（SuperSplat 同款）；
   *   false = 单击只选中、不移动镜头（避免"想取消选中却被镜头带走"）。默认 true。
   */
  clickToOrient: boolean;
  /**
   * ★ 环绕选中对象（2026-10-28）：选中商品/面板后，OrbitControls 的旋转中心自动贴到
   * 该对象的世界中心（相机与目标同量平移，不改变当前画面）。解决小模型远离场景原点时
   * “一动鼠标就绕着大厅转、模型从眼前甩走”的问题。
   */
  orbitSelected: boolean;
  /** 编辑态（轨道）相机灵敏度：慢/中/快 */
  sensLevel: 'low' | 'mid' | 'high';
  /**
   * ★ 左栏宽度（px，2026-10-28 实测新增）：面板内容多时 250px 挤成一行半、
   *   内容少时又大片留白，固定宽度两头不讨好 ⇒ 改为可拖拽调宽 + 持久化。
   */
  leftWidth: number;
  /** ★ 右栏宽度（px）：同上，默认 280（机位页实测填充率仅 41%，放宽后可容纳两列控件） */
  rightWidth: number;
  /** ★ 左栏折叠态记忆：刷新后不再被强制展开 */
  leftCollapsed: boolean;
  /** ★ 右栏折叠态记忆 */
  rightCollapsed: boolean;
  /**
   * ★ 渲染档位（2026-11-10）：performance=按需渲染（静止不重画）/ quality=每帧出图。
   *   纯本机偏好，**不进场景文档、不影响保存与发布**。
   */
  renderQuality: 'performance' | 'quality';
  /**
   * ★ 3D 画质细节（2026-11-10）：full=与展厅同一套高斯参数（不降画质，默认）/
   *   fast=编辑器省电档（仅超大模型掉帧时手切）。同样只影响本机预览。
   */
  detailQuality: 'full' | 'fast';
  /**
   * ★ 画布背景色（2026-11-10 用户诉求）：存的是**后台配色盘的 id**，不是色值本身。
   *   色值以后台 `/settings/editor-appearance` 为准（后台改色，所有端立即跟着变）；
   *   空串 = 用后台默认色。纯本机喜好，不进场景文档、不影响发布。
   */
  viewportBgId: string;
}

/** 面板宽度拖拽范围（px）：下限保证控件不换行崩坏，上限防止把画布挤没 */
export const PANEL_W_MIN = { left: 180, right: 220 };
export const PANEL_W_MAX = { left: 460, right: 560 };

/** 编辑器偏好默认值（与 v1.2 原型 S 初始态一致） */
export const DEFAULT_EDITOR_PREFS: EditorPrefs = {
  coordSpace: 'world',
  snapEnabled: false,
  snapAngle: '15',
  step: '0.5',
  landingMode: 'surface',
  returnAfterDrop: true,
  hsStart: '1',
  hsAuto: true,
  noteStyle: 'auto',
  noteSize: BADGE_D_DEFAULT_M,
  noteChain: false,
  showGrid: false,
  showAxes: false,
  showHotspots: false,
  showNotes: true,
  showTrack: false,
  roomOccluder: true,
  renderQuality: 'performance',
  detailQuality: 'full',
  roomAsWorldAnchor: true,
  /**
   * ★ 2026-10-25 默认值 true → false（用户实测「拖 XYZ 镜头跟着跑 / 一拽就托很远」）：
   *   旧语义是「对象动多少，相机+轨道目标就同量平移多少」⇒ 对象在屏幕上**纹丝不动**，
   *   反倒是相机被拖着跑，多次拖拽后镜头累积漂到荒地（实测出现俯视水面的怪视角）。
   *   编辑器的正确反馈是「看得见对象在动、相机不动」。故默认关闭；
   *   开启时语义也已改为「**只在对象跑出视野时才带回**」（见 SceneCanvas 跟随 effect），不再刚性平移。
   */
  followSelected: false,
  clickToOrient: true,
  orbitSelected: true,
  sensLevel: 'mid',
  leftWidth: 250,
  rightWidth: 320,
  leftCollapsed: false,
  rightCollapsed: false,
  viewportBgId: '',
};

// ── 持久化（2026-10-25）：编辑器偏好落 localStorage，刷新不再全丢（含「底模锁定 / 跟随商品」等开关）──
//   键带版本 v1：将来字段增删时改 vN，旧键自然失效并回落默认值，避免脏结构。
const EDITOR_PREFS_KEY = 'web3d:scene-composer:editorPrefs:v1';

/** 读取持久化偏好：与默认值**浅合并**（缺键 / 旧版本 / 损坏 JSON 一律回落默认，绝不因脏数据崩） */
export function loadEditorPrefs(): EditorPrefs {
  try {
    const raw = localStorage.getItem(EDITOR_PREFS_KEY);
    if (!raw) return DEFAULT_EDITOR_PREFS;
    const parsed = JSON.parse(raw) as Partial<EditorPrefs> | null;
    const merged = parsed && typeof parsed === 'object'
      ? { ...DEFAULT_EDITOR_PREFS, ...parsed }
      : DEFAULT_EDITOR_PREFS;
    // ★ 2026-10-27 彻底下线「跟随选中商品」：该功能导致拖 XYZ 镜头被拖着跑（漂移），
    //   经用户定稿「全站都不要、彻底像商品模型那样只动对象不动相机」。无论历史持久化值如何，
    //   强制作废，避免旧浏览器残留的 true 复活漂移。对应开关 UI 已从设置抽屉移除（见 SettingsDrawer）。
    // ★ 面板宽度一律钳进合法区间：脏数据/手改 localStorage 出现 0 或 9999 会把画布挤没或面板不可读。
    const clampW = (v: unknown, min: number, max: number, dflt: number) =>
      typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : dflt;
    return {
      ...merged,
      followSelected: false,
      leftWidth: clampW(merged.leftWidth, PANEL_W_MIN.left, PANEL_W_MAX.left, DEFAULT_EDITOR_PREFS.leftWidth),
      rightWidth: clampW(merged.rightWidth, PANEL_W_MIN.right, PANEL_W_MAX.right, DEFAULT_EDITOR_PREFS.rightWidth),
      leftCollapsed: !!merged.leftCollapsed,
      rightCollapsed: !!merged.rightCollapsed,
      // 白名单收敛：脏值一律回默认（detailQuality 默认 full = 与展厅一致）
      renderQuality: merged.renderQuality === 'quality' ? 'quality' : 'performance',
      detailQuality: merged.detailQuality === 'fast' ? 'fast' : 'full',
      // 背景色 id：只接受短 slug（脏值回空 = 用后台默认），避免把任意串写进 CSS/接口
      viewportBgId: typeof merged.viewportBgId === 'string' && /^[a-zA-Z0-9_-]{1,32}$/.test(merged.viewportBgId)
        ? merged.viewportBgId
        : '',
    };
  } catch {
    return DEFAULT_EDITOR_PREFS;
  }
}

/** 写入偏好（隐私模式 / 配额满等异常静默忽略，不影响编辑） */
export function saveEditorPrefs(prefs: EditorPrefs): void {
  try {
    localStorage.setItem(EDITOR_PREFS_KEY, JSON.stringify(prefs));
  } catch { /* localStorage 不可用 → 仅本会话生效 */ }
}
