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
  /** 编号热点显示 */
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
  /** 编辑态（轨道）相机灵敏度：慢/中/快 */
  sensLevel: 'low' | 'mid' | 'high';
}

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
  showHotspots: true,
  showNotes: true,
  showTrack: false,
  roomOccluder: true,
  sensLevel: 'low',
};
