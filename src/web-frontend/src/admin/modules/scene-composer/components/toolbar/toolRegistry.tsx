/**
 * toolRegistry —— 工具注册表（工具栏「插件化」的单一真源）
 * ================================================================
 *
 * ★ 一个工具 = 一条注册项。新增工具的完整步骤：
 *   1. 在 TOOL_IDS 加 id、在 TOOL_DEFINITIONS 加一条 ToolDefinition
 *      （icon / tooltip / 选项栏默认展开 / renderOptions）；
 *   2. 在 SceneCanvas 的 handleStageClick 加对应画布交互分支 + 快捷键；
 *   3. 完成——工具栏主栏 Segmented、选项栏渲染、画布提示条、默认展开态
 *      全部由注册表派生，CanvasToolbar / SceneComposerPage **零改动**。
 *
 * 单一真源派生关系（v1.2 规范 ③b）：
 *   tool → ① 主栏工具组（本注册表）② 选项栏（renderOptions）③ 选项栏默认展开（TOOL_DEFAULTS）
 *   ④ 画布提示条/交互/快捷键（SceneCanvas 按 id 分支）——不存在第二层覆盖。
 *
 * 依赖约束：本文件**禁止** import store / SceneCanvas（保持纯 UI 注册表，
 * 场景数据一律经 ToolOptionsContext 注入）——这是插件化不倒挂的关键。
 *
 * @date 2026-09-16
 */
import type { ReactNode, RefObject, MutableRefObject } from 'react';
import { useEffect, useState } from 'react';
import { Button, Segmented, Select, Space, Tooltip, Modal, message } from 'antd';
import { UnitNumber } from '../UnitNumber';
import {
  AimOutlined,
  DashboardOutlined,
  DragOutlined,
  TagOutlined,
  EnvironmentOutlined,
  NodeIndexOutlined,
  ReloadOutlined,
  ClearOutlined,
  PlusOutlined,
  DeleteOutlined,
  ProfileOutlined,
} from '@ant-design/icons';
import { createWaypointFromCamera, ROOM_SELECTION_ID } from '../../types';
import type { InstanceTransform, SceneDocument, SceneInstance, Vec3 } from '../../types';
import { BADGE_D_MAX_M, BADGE_D_MIN_M } from '@/showroom/noteSignLayout';
import type { Base3DViewerRef } from '@/components/3d/Base3DViewer';
import type { EditorPrefs } from '../../editorPrefs';
import { OptChip, OptDivider, OptHint, OptSeg, OptToggle } from './optControls';
import { tf } from '@/i18n/dict';

/* ══ 工具模型类型 ══ */

/**
 * ★ 编辑器构建戳（S3.18）：显示在「移动」工具选项栏末尾。
 * 排查「改了但没生效」类问题的闭环工具——用户截图里能看到当前实际运行的版本，
 * 避免把「旧页面 + 新代码」误判为「修复无效」（本次 S3.14~S3.16 连续踩过）。
 */
export const COMPOSER_BUILD = 'v3.39';

/* ══ S3.26b 面板子工具（落数据面板的「类型入口」单一真源）══
 * ★ 2026-09-21 用户定稿四选一：**看板 / 展签 / 海报 / 视频**（大屏模板走「模板库」，不占子工具位）。
 * 选中类型决定**下一块**面板的组件；状态走模块级微型 pub/sub：选项栏选择器订阅刷新，
 * SceneCanvas 落点动作读取当前值。 */
export type PanelSubTool = 'dashboard' | 'sign' | 'image' | 'video' | 'bigscreen';
let panelSubTool: PanelSubTool = 'dashboard';
const subToolListeners = new Set<() => void>();
export const getPanelSubTool = (): PanelSubTool => panelSubTool;
// ★ 2026-10-02：导出 setter —— 此前只有 getter 导出，外部（画板切换/场景重建/重置）
//   无法把子工具复位，模块级单例一旦被改只能靠选项栏 UI 改回，切画板会串味。
export const setPanelSubTool = (t: PanelSubTool) => {
  panelSubTool = t;
  subToolListeners.forEach((fn) => fn());
};
const onPanelSubToolChange = (fn: () => void) => {
  subToolListeners.add(fn);
  return () => {
    subToolListeners.delete(fn);
  };
};

/* ── 卡片子工具（落卡片：8 种 kind 里选一种）────────────────────────────
   ★ 逐字照抄面板子工具的模块级单例 + 订阅范式：2026-09-21「子工具没有呢」与
   2026-10-02「选项永久不可达」两个 bug 都是偏离该范式造成的。 */
export type CardSubTool = 'gauge' | 'kpi' | 'table' | 'entity' | 'sop' | 'reminder' | 'alert' | 'text';
let cardSubTool: CardSubTool = 'gauge';
const cardSubListeners = new Set<() => void>();
export const getCardSubTool = (): CardSubTool => cardSubTool;
export const setCardSubTool = (t: CardSubTool) => {
  cardSubTool = t;
  cardSubListeners.forEach((fn) => fn());
};

function CardSubToolPicker() {
  const [v, setV] = useState<CardSubTool>(getCardSubTool());
  useEffect(() => {
    const fn = () => setV(getCardSubTool());
    cardSubListeners.add(fn);
    return () => { cardSubListeners.delete(fn); };
  }, []);
  return (
    <Select<CardSubTool>
      size="small"
      value={v}
      style={{ width: 132 }}
      aria-label={tf('卡片类型')}
      options={[
        { value: 'gauge', label: tf('圆牌读数') },
        { value: 'kpi', label: tf('指标卡') },
        { value: 'table', label: tf('项次表') },
        { value: 'entity', label: tf('设备属性') },
        { value: 'sop', label: tf('维修 SOP') },
        { value: 'reminder', label: tf('知识提醒') },
        { value: 'alert', label: tf('警示') },
        { value: 'text', label: tf('文字') },
      ]}
      onChange={(t) => setCardSubTool(t)}
    />
  );
}

const renderDropCardOptions = () => <CardSubToolPicker />;

/** 面板子工具选择器（落数据面板选项栏的可见入口） */
function PanelSubToolPicker() {
  const [v, setV] = useState<PanelSubTool>(getPanelSubTool());
  useEffect(() => onPanelSubToolChange(() => setV(getPanelSubTool())), []);
  return (
    <Segmented
      size="small"
      value={v}
      onChange={(val) => setPanelSubTool(val as PanelSubTool)}
      options={[
        { label: tf('看板'), value: 'dashboard' },
        { label: tf('展签'), value: 'sign' },
        { label: tf('海报'), value: 'image' },
        { label: tf('视频'), value: 'video' },
      ]}
    />
  );
}

/** 画布工具 id：六选一互斥单选（新增工具在此追加字面量） */
export const TOOL_IDS = ['select', 'drop-instance', 'drop-hotspot', 'drop-note', 'drop-panel', 'drop-card', 'track'] as const;
export type CanvasTool = (typeof TOOL_IDS)[number];

/** TransformControls 模式（对标 SuperSplat：移动 / 旋转 / 缩放） */
export type TransformMode = 'translate' | 'rotate' | 'scale';

/** 视角预设名（与 SceneCanvas.frameContentView 对齐） */
export type ViewPresetName = 'top' | 'front' | 'left' | 'right';

/* ══ 选项栏渲染上下文（CanvasToolbar 组装后注入；工具只消费自己需要的字段） ══ */

export interface ToolOptionsContext {
  /** 编辑器偏好（读写经 onEditorChange，页面层持有） */
  editor: EditorPrefs;
  onEditorChange: (patch: Partial<EditorPrefs>) => void;
  /** 变换模式（select 工具） */
  transformMode: TransformMode;
  onTransformModeChange: (m: TransformMode) => void;
  /** 当前选中实例（null = 未选） */
  selectedId: string | null;
  /** 场景实例快照（清除类动作判断用） */
  instances: SceneInstance[];
  /** 文档提交（进撤销栈） */
  commit: (updater: (doc: SceneDocument) => SceneDocument) => void;
  updateTransform: (instanceId: string, patch: Partial<InstanceTransform>) => void;
  /** 俯瞰锁定态（track 工具） */
  topView: boolean;
  onToggleTopView: () => void;
  /** 航点数量与选中航点（track 工具） */
  waypointCount: number;
  selectedWaypointId: string | null;
  /** ★ 选中航点回写（S1-12：删除后复位选中，防「删了还选中」的幽灵态——按钮仍可点、再点静默空删） */
  onSelectedWaypointIdChange?: (id: string | null) => void;
  /** 相机访问（轨道「添加当前视角」）与视角预设执行点 */
  viewerRef: RefObject<Base3DViewerRef>;
  viewPresetRef: MutableRefObject<((p: ViewPresetName) => boolean) | null>;
  /** 草稿落点（drop-instance 工具） */
  pendingDropPoint: Vec3 | null;
  onClearPlacement?: () => void;
}

/* ══ 工具注册项 ══ */

export interface ToolDefinition {
  id: CanvasTool;
  /** tooltip 标题（= 主栏原名，选项栏绝不复述——规范 ⑧） */
  label: string;
  /** 快捷键（tooltip 与设置抽屉「快捷键一览」共用） */
  hotkey: string;
  /** tooltip 一句话说明 */
  description: string;
  icon: ReactNode;
  /** 选项栏默认展开（v1.2 子栏矩阵：高频展开 / 低频收起） */
  optionsOpenDefault: boolean;
  /** 选项栏内容；返回 null = 该工具无选项（选项栏仅留恒定行槽） */
  renderOptions: (ctx: ToolOptionsContext) => ReactNode;
  /** ★ 2026-10-27：从顶部主工具组隐藏（功能仍在，由右键快捷 / 右栏按钮 / 快捷键驱动） */
  hidden?: boolean;
}

/** ★ 俯瞰图标（自上方俯视平面 + 向下箭头） */
const OverlookIcon = () => (
  <svg
    width="14" height="14" viewBox="0 0 16 16" fill="none"
    stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
  >
    <rect x="2.2" y="6.4" width="11.6" height="7.4" rx="1.2" />
    <path d="M8 1.4v3.4M6.3 3.1 8 4.8l1.7-1.7" />
  </svg>
);

/* ══ 各工具选项栏（从 CanvasToolbar 迁入，行为逐字保留） ══ */

function renderSelectOptions(ctx: ToolOptionsContext): ReactNode {
  const { editor, onEditorChange, transformMode, onTransformModeChange, selectedId, updateTransform } = ctx;
  // ★ 底模锁定为世界基准（2026-10-25）：选中底模时「重置该变换」也必须拦下，否则它是绕过锁的写入口
  const roomLocked = selectedId === ROOM_SELECTION_ID && !!editor.roomAsWorldAnchor;
  const handleTfReset = () => {
    if (!selectedId) {
      message.info(tf('先在画布选中一个商品'));
      return;
    }
    if (roomLocked) {
      message.info(tf('底模已锁定为世界基准——可在 ⚙️ 设置 → 场景 中关闭「底模锁定为世界坐标系」后再改'));
      return;
    }
    if (transformMode === 'translate') updateTransform(selectedId, { position: [0, 0, 0] });
    else if (transformMode === 'rotate') updateTransform(selectedId, { rotation: [0, 0, 0] });
    else updateTransform(selectedId, { scale: 1 });
    message.success(tf('已重置该变换'));
  };
  return (
    <>
      <OptSeg
        label={tf('变换')}
        value={transformMode}
        options={[
          { label: tf('移动'), value: 'translate' as const },
          { label: tf('旋转'), value: 'rotate' as const },
          { label: tf('缩放'), value: 'scale' as const },
        ]}
        onChange={(v) => onTransformModeChange(v)}
      />
      <OptDivider />
      <OptSeg
        label={tf('Gizmo 坐标系')}
        value={editor.coordSpace}
        tip="控制 TransformControls 的轴空间：世界 = 场景全局轴；局部 = 物体自身轴。环绕/飞行是相机模式，和这个坐标系无关。"
        options={[
          { label: tf('世界'), value: 'world' as const },
          { label: tf('局部'), value: 'local' as const },
        ]}
        onChange={(v) => onEditorChange({ coordSpace: v })}
      />
      <OptToggle
        label={tf('吸附')}
        checked={editor.snapEnabled}
        onChange={(v) => onEditorChange({ snapEnabled: v })}
        tip="拖动时按步进/角度对齐（网格与角度吸附）"
      />
      <OptSeg
        label={tf('角度')}
        value={editor.snapAngle}
        options={[
          { label: '15°', value: '15' as const },
          { label: '45°', value: '45' as const },
          { label: tf('关'), value: 'off' as const },
        ]}
        onChange={(v) => onEditorChange({ snapAngle: v })}
      />
      <OptDivider />
      <OptSeg
        label={tf('步进')}
        value={editor.step}
        options={[
          { label: '0.1', value: '0.1' as const },
          { label: '0.5', value: '0.5' as const },
          { label: '1m', value: '1' as const },
          { label: '5m', value: '5' as const },
        ]}
        onChange={(v) => onEditorChange({ step: v })}
      />
      <Tooltip title={roomLocked
        ? '底模已锁定为世界基准，不可重置（在 ⚙️ 设置 → 场景 中关闭「底模锁定为世界坐标系」后可改）'
        : tf('按当前模式归位：位置归零 / 旋转清零 / 缩放归 1（= 模型资产原位；可 Ctrl+Z 撤销）')}>
        <Button size="small" icon={<ReloadOutlined />} disabled={!selectedId || roomLocked} onClick={handleTfReset}>
          重置该变换
        </Button>
      </Tooltip>
      <OptHint text={selectedId ? '拖 Gizmo 手柄即可变换' : '点画布选中商品后拖动手柄'} />
      <Tooltip title={tf('编辑器构建版本——反馈问题时请带上它，用于确认运行的是最新修复')}>
        <span className="sc-toolbar__selhint" style={{ cursor: 'default', opacity: 0.65 }}>{COMPOSER_BUILD}</span>
      </Tooltip>
    </>
  );
}

function renderDropInstanceOptions(ctx: ToolOptionsContext): ReactNode {
  const { editor, onEditorChange, pendingDropPoint, onClearPlacement } = ctx;
  return (
    <>
      <OptChip tone={pendingDropPoint ? 'ok' : 'warn'}>
        {pendingDropPoint
          ? `落点 (${pendingDropPoint[0].toFixed(2)}, ${pendingDropPoint[2].toFixed(2)})`
          : '未选落点'}
      </OptChip>
      <Button size="small" icon={<ClearOutlined />} disabled={!pendingDropPoint} onClick={() => onClearPlacement?.()}>
        清除落点
      </Button>
      <OptDivider />
      <OptSeg
        label={tf('落到')}
        value={editor.landingMode}
        options={[
          { label: tf('表面'), value: 'surface' as const },
          { label: tf('地面'), value: 'ground' as const },
        ]}
        onChange={(v) => onEditorChange({ landingMode: v })}
      />
      <OptToggle
        label={tf('落完回到选择')}
        checked={editor.returnAfterDrop}
        onChange={(v) => onEditorChange({ returnAfterDrop: v })}
        tip="落完自动切回「选择」工具，避免连续误落"
      />
      <OptHint text="左键 / 右键点画布确定落点 → 左栏「添加商品」（右键亦可，省去切换往返）" />
    </>
  );
}

function renderDropHotspotOptions(ctx: ToolOptionsContext): ReactNode {
  // 仅需 instances / commit：编号恒为左栏顺序，「起始编号 / 自动递增」两个死控件已移除
  const { instances, commit } = ctx;
  const handleHsClear = () => {
    if (!instances.some((it) => it.hotspot)) {
      message.info(tf('还没有热点可清除'));
      return;
    }
    Modal.confirm({
      title: tf('清除全部编号热点？'),
      content: tf('将移除所有商品的编号热点（可用 Ctrl+Z 撤销）。'),
      okText: tf('清除'),
      okButtonProps: { danger: true },
      cancelText: tf('取消'),
      onOk: () => {
        commit((d) => ({ ...d, instances: d.instances.map((it) => ({ ...it, hotspot: null })) }));
        message.success(tf('已清除全部热点'));
      },
    });
  };
  return (
    <>
      {/* ★ 2026-10-25 移除「起始编号 / 自动递增」两个死控件：
          resequence（store.tsx:160-168）在**每次 commit** 无条件把 seq 重写为列表序 i+1，
          即编号 ≡ 左栏顺序。这两个选项设了也会在下一次任何编辑时被覆盖回 1..N，纯属误导。
          （继 2026-09-23 删除「两位」死档后的同一类清理。）
          改号请直接用左栏实例的「上移 / 下移」——拖到第几位就是几号。 */}
      <Button size="small" danger icon={<DeleteOutlined />} onClick={handleHsClear}>
        清除全部热点
      </Button>
      <OptHint text="编号已自动跟随左栏顺序（上下移即改号）；此工具仅用于把编号气泡锚定到商品上的合适位置——左键/右键点商品即可重落" />
    </>
  );
}

function renderDropNoteOptions(ctx: ToolOptionsContext): ReactNode {
  const { editor, onEditorChange, instances, selectedId, commit } = ctx;
  const handleNoteClear = () => {
    if (!selectedId) {
      message.info(tf('先在画布选中一个商品'));
      return;
    }
    const inst = instances.find((it) => it.instanceId === selectedId);
    if (!inst || inst.notes.length === 0) {
      message.info(tf('选中的商品还没有标注'));
      return;
    }
    commit((d) => ({
      ...d,
      instances: d.instances.map((it) => (it.instanceId === selectedId ? { ...it, notes: [] } : it)),
    }));
    message.success(`已清除「${inst.alias}」的 ${inst.notes.length} 条标注`);
  };
  return (
    <>
      <OptSeg
        label={tf('样式')}
        value={editor.noteStyle}
        // ★ 2026-09-21 展签形态（A+B 混合）：auto=按摆放自动选立柱/引线；显式立柱 / 引线可覆盖
        options={[
          { label: tf('自动'), value: 'auto' as const },
          { label: tf('立柱'), value: 'pole' as const },
          { label: tf('引线'), value: 'leader' as const },
        ]}
        onChange={(v) => onEditorChange({ noteStyle: v })}
      />
      {/* ★ 大小 = 徽章直径（米）直接输入（2026-09-21 用户反馈：小/中/大档位没意义）；
          卡片宽按设计比例联动（0.12↔0.40）。 */}
      <div className="sc-opt-size">
        <span className="sc-opt-size__label">{tf('大小')}</span>
        <UnitNumber
          unit="m"
          size="small"
          min={BADGE_D_MIN_M}
          max={BADGE_D_MAX_M}
          step={0.005}
          value={editor.noteSize}
          controls={false}
          style={{ width: 96 }}
          onChange={(v) => {
            if (typeof v === 'number' && Number.isFinite(v)) onEditorChange({ noteSize: v });
          }}
        />
      </div>
      <OptToggle
        label={tf('连续落点')}
        checked={editor.noteChain}
        onChange={(v) => onEditorChange({ noteChain: v })}
        tip="落完不退出，可连续添加多个标注"
      />
      <Button size="small" danger icon={<ClearOutlined />} disabled={!selectedId} onClick={handleNoteClear}>
        清除本商品标注
      </Button>
      <OptHint text="点画布上的商品添加说明标注" />
    </>
  );
}

function renderTrackOptions(ctx: ToolOptionsContext): ReactNode {
  const { topView, onToggleTopView, waypointCount, selectedWaypointId, onSelectedWaypointIdChange, viewerRef, viewPresetRef, commit } = ctx;
  const handleWpAdd = () => {
    const viewer = viewerRef.current;
    if (!viewer) {
      message.warning(tf('3D 视图尚未就绪'));
      return;
    }
    try {
      const cfg = viewer.saveCameraConfig();
      // getCamera 返回基类 THREE.Camera → 取 fov 需按透视相机收窄
      const cam = viewer.getCamera?.() as { fov?: number } | undefined;
      const next = waypointCount + 1;
      const wp = createWaypointFromCamera(cfg, cam?.fov, `航点 ${next}`);
      // ★ 闭环（与左栏同语义）：加航点自动启用巡航并切 path，防「标完忘启用」断链
      commit((d) => ({ ...d, cruise: { ...d.cruise, mode: 'path', enabled: true, waypoints: [...(d.cruise.waypoints ?? []), wp] } }));
      message.success(`已添加「${wp.label ?? '航点'}」（共 ${next} 个航点），巡航已自动启用`);
    } catch (e: any) {
      message.warning(`添加航点失败：${e?.message || '相机尚未就绪'}`);
    }
  };
  const handleWpDel = () => {
    if (!selectedWaypointId) {
      message.info(tf('先在画布点选一个航点'));
      return;
    }
    commit((d) => ({ ...d, cruise: { ...d.cruise, waypoints: (d.cruise.waypoints ?? []).filter((w) => w.id !== selectedWaypointId) } }));
    // ★ S1-12：删完复位选中——旧实现留着已删 id：按钮仍可点、tooltip「移除高亮的航点」失真、
    //   再点一次走 filter 空删却又弹「已删除」（二次谎报）。与 RoomPanel.removeWaypointAt 的复位同口径。
    onSelectedWaypointIdChange?.(null);
    message.success(tf('已删除选中航点'));
  };
  return (
    <>
      <Tooltip title={topView ? '退出俯瞰：恢复进入前的机位' : '俯瞰全景：从上方看整条轨道并固定底模，网格与坐标轴自动开启'}>
        <Button size="small" type={topView ? 'primary' : 'default'} icon={<OverlookIcon />} onClick={onToggleTopView}>
          {topView ? '退出俯瞰' : '俯瞰'}
        </Button>
      </Tooltip>
      {/* ★ 视角预设（顶/前/左/右）：动作型按钮组（非状态切换，不做激活高亮） */}
      <span className="sc-toolbar__optgroup">
        <span className="sc-toolbar__optlabel">{tf('视角')}</span>
        <Space size={2}>
          {(['top', 'front', 'left', 'right'] as ViewPresetName[]).map((p) => (
            <Button
              key={p}
              size="small"
              onClick={() => {
                const ok = viewPresetRef.current?.(p);
                if (ok === false) message.info(tf('当前没有可取景的内容（先添加航点或选择底模）'));
              }}
            >
              {p === 'top' ? '顶' : p === 'front' ? '前' : p === 'left' ? '左' : '右'}
            </Button>
          ))}
        </Space>
      </span>
      <OptDivider />
      <OptChip tone="ok">航点 {waypointCount}</OptChip>
      <Tooltip title={tf('把当前机位记录为新航点')}>
        <Button size="small" icon={<PlusOutlined />} onClick={handleWpAdd}>
          添加当前视角
        </Button>
      </Tooltip>
      <Tooltip title={selectedWaypointId ? '移除高亮的航点' : '先在画布点选一个航点'}>
        <Button size="small" danger icon={<DeleteOutlined />} disabled={!selectedWaypointId} onClick={handleWpDel}>
          删除选中航点
        </Button>
      </Tooltip>
      <OptHint text="拖编号标记调水平 · Shift+拖调高度 · 单击选中" />
    </>
  );
}

/**
 * 落数据面板（S2）：选项栏只放提示——数据源绑定统一在右栏检查器完成
 * （双入口会带来「选项栏改了但选中面板没跟上」的状态同步负担，此处刻意不做）。
 */
function renderDropPanelOptions() {
  return (
    <>
      <OptHint text="类型" />
      <PanelSubToolPicker />
      <OptDivider />
      <OptHint text="点击场景放置（无数据源 = 展厅显示演示帧，永不白屏）；放置后自动选中，右栏配置" />
    </>
  );
}

/* ══ 注册表（唯一需要改动的数组） ══ */

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    id: 'select',
    label: tf('选择'),
    hotkey: 'V',
    description: tf('点选商品；变换方式在下方选项栏'),
    icon: <DragOutlined />,
    optionsOpenDefault: true,
    renderOptions: renderSelectOptions,
  },
  {
    id: 'drop-instance',
    label: tf('落点'),
    hotkey: 'I',
    description: tf('点画布指定新商品落点（左键/右键均可，点桌面就站桌面）'),
    icon: <EnvironmentOutlined />,
    optionsOpenDefault: true,
    renderOptions: renderDropInstanceOptions,
    // ★ 2026-10-27：主工具组隐藏——落点已由「右键点底模」快捷代替（详见 SceneCanvas onPointerDown），
    //   无需再占用顶部图标；功能（pendingDrop → 添加商品消费）完全保留。
    hidden: true,
  },
  {
    id: 'drop-hotspot',
    label: tf('落编号热点'),
    hotkey: 'H',
    description: tf('编号已自动跟随左栏顺序；点商品可微调编号气泡的 3D 锚点位置'),
    icon: <AimOutlined />,
    // ★ 2026-10-02 修复「选项永久不可达」P0：选项栏的收起/展开按钮已按 09-23 定稿删除，
    //   optionsOpen 只由本默认值驱动；false 会让该工具的选项（起始编号/自动递增/清除热点）
    //   渲染不出来、且无手动入口 → 功能等于消失。与 drop-panel 同款坑，统一恒 true。
    optionsOpenDefault: true,
    renderOptions: renderDropHotspotOptions,
    // ★ 2026-10-27：主工具组隐藏——编号已自动跟随左栏顺序，锚点微调走右栏「重新落点」按钮
    //   （InspectorPanel.tsx:770，仍可切到本工具）；不占用顶部图标。
    hidden: true,
  },
  {
    id: 'drop-note',
    label: tf('落子标注'),
    hotkey: 'N',
    description: tf('给商品添加说明标注，可连落多个'),
    icon: <TagOutlined />,
    // ★ 同上（2026-10-02）：收起按钮已删，false 会让标注样式/大小/连续落点等选项永久打不开。
    optionsOpenDefault: true,
    renderOptions: renderDropNoteOptions,
  },
  {
    id: 'drop-panel',
    label: tf('落内容面板'),
    hotkey: 'P',
    description: tf('点场景放置内容面板：看板 / 展签 / 海报 / 视频（真 3D 贴片，≤12 块）'),
    icon: <DashboardOutlined />,
    // ★ 2026-09-21 用户反馈「子工具没有呢」：默认收起让四个子工具隐形 → 激活即展开选项栏
    optionsOpenDefault: true,
    renderOptions: renderDropPanelOptions,
  },
  {
    id: 'drop-card',
    label: tf('落卡片'),
    hotkey: 'C',
    description: tf('点场景放置屏幕空间卡片（恒定像素、字永远清晰；≤240 张）'),
    icon: <ProfileOutlined />,
    // 同 drop-panel：子工具是 8 种卡，收起就"看不见入口"，必须默认展开
    optionsOpenDefault: true,
    renderOptions: renderDropCardOptions,
  },
  {
    // ★ 轨道：编辑对象是「镜头轨迹」而非场景内容 → 强调色区分（CSS .ant-segmented-item:last-child），
    //   但仍是同组互斥的第 5 个工具，不是模式开关
    id: 'track',
    label: tf('轨道'),
    hotkey: 'T',
    description: tf('编辑巡航相机轨迹——拖编号航点改线、Shift+拖调高度、单击选中；与上面 4 个工具互斥'),
    icon: <NodeIndexOutlined />,
    optionsOpenDefault: true,
    renderOptions: renderTrackOptions,
  },
];

/** 选项栏默认展开态（页面切换工具时套用；由注册表派生，勿在页面再手写一份） */
export const TOOL_DEFAULTS: Record<CanvasTool, boolean> = Object.fromEntries(
  TOOL_DEFINITIONS.map((t) => [t.id, t.optionsOpenDefault]),
) as Record<CanvasTool, boolean>;

/** 按 id 取注册项 */
export function toolDefinitionOf(id: CanvasTool): ToolDefinition | undefined {
  return TOOL_DEFINITIONS.find((t) => t.id === id);
}
