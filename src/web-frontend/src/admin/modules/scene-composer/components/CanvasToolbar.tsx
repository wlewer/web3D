/**
 * CanvasToolbar —— 编排器工具栏（v1.2 规范：主栏 8 组 + 上下文选项栏 + 设置抽屉）
 *
 * ★ 组件化/插件化（2026-09-16 重构）：本组件只做「主栏组装 + 注册表渲染」，
 *   不含任何具体工具的选项栏逻辑——全部在 `toolbar/toolRegistry` 的 TOOL_DEFINITIONS。
 *   新增工具 = 加一条注册项（见 toolRegistry 头注释），本文件与页面零改动。
 *
 * 工具模型（单一真源）：tool 五选一互斥；选项栏/提示条/交互/快捷键全由 tool 派生。
 *
 * 布局（两行，选项栏行高恒定防画布闪烁）：
 *   主栏：画板标签 ｜ 撤销重做 ｜ 工具五选一 ｜ 机位▾ ｜ 只读meta ｜ 预览/发布 ｜ 选项开关 ｜ 设置
 *   选项栏：按当前工具从注册表渲染对应控件（收起 = 只留恒定行槽、分隔线淡出）
 *
 * @date 2026-09-16
 */
import { useState } from 'react';
import { Button, Segmented, Space, Tooltip, Dropdown, message } from 'antd';
import {
  CameraOutlined,
  VideoCameraOutlined,
  ReloadOutlined,
  ExportOutlined,
  EyeOutlined,
  UndoOutlined,
  RedoOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import { useComposer } from '../store';
import { CanvasTabs } from './CanvasTabs';
import { SettingsDrawer } from './toolbar/SettingsDrawer';
import StagePlannerDrawer, { StageToolbarButton } from './StagePlannerDrawer';
import { TOOL_DEFINITIONS, toolDefinitionOf, type CanvasTool, type TransformMode, type ViewPresetName } from './toolbar/toolRegistry';
import type { Base3DViewerRef } from '@/components/3d/Base3DViewer';
import type { EditorPrefs } from '../editorPrefs';
import { checkSceneHealth, summarizeHealth, type Vec3 } from '../types';
import { tf } from '@/i18n/dict';

export type { ViewPresetName } from './toolbar/toolRegistry';

interface Props {
  tool: CanvasTool;
  onToolChange: (t: CanvasTool) => void;
  viewerRef: React.RefObject<Base3DViewerRef>;
  transformMode: TransformMode;
  onTransformModeChange: (mode: TransformMode) => void;
  onOpenManifest?: () => void;
  onPublish?: () => void;
  publishing?: boolean;
  onPreview?: () => void;
  onCreateCanvas?: () => void;
  /** 数字舞台：从模型库添加演员 */
  onAddStageActor?: () => void;
  /** ★ 俯瞰（顶视）锁定态：提升到页面层，选项栏同步控制（单一真源） */
  topView: boolean;
  onToggleTopView: () => void;
  /** 航点数量（主栏 meta + 轨道选项栏 chip） */
  waypointCount: number;
  /** ★ 当前选中的航点 id（受控，页面层持有）——「删除选中航点」的可用性由它决定 */
  selectedWaypointId: string | null;
  /** ★ 选中航点回写（S1-12：删除后复位选中） */
  onSelectedWaypointIdChange?: (id: string | null) => void;
  /** ★ 编辑器偏好（选项栏控件 + ⚙️ 设置的单一真源） */
  editor: EditorPrefs;
  onEditorChange: (patch: Partial<EditorPrefs>) => void;
  /** ★ 内容渲染方式等场景级设置（落 doc.data.overlay，不落 EditorPrefs） */
  overlayPanelMode?: 'surface' | 'overlay' | 'auto';
  onOverlayPanelModeChange?: (mode: 'surface' | 'overlay' | 'auto') => void;
  overlayDeclutter?: boolean;
  onOverlayDeclutterChange?: (v: boolean) => void;
  /** ★ 选项栏展开/收起（展开默认由注册表 optionsOpenDefault 决定） */
  optionsOpen: boolean;
  /** 保留字段（兼容页面层传参）；2026-09-23 起 UI 不再提供手动收起 */
  onToggleOptions?: () => void;
  /** ★ 视角预设执行点：SceneCanvas 注册的 frameContentView */
  viewPresetRef: React.MutableRefObject<((p: ViewPresetName) => boolean) | null>;
  /** ★ 机位平滑跳转执行点：SceneCanvas 注册的 smoothGotoCameraPose（2026-10-24 修「点击镜头很混乱」） */
  gotoCameraPoseRef?: React.MutableRefObject<
    ((pos: [number, number, number], target: [number, number, number]) => boolean) | null
  >;
  /** ★ 退出飞行执行点：SceneCanvas 注册的 exitFly（外部相机操作前先交还控制权） */
  exitFlyRef?: React.MutableRefObject<(() => void) | null>;
  /** ★ 草稿落点（落点选项栏读数 chip） */
  pendingDropPoint?: Vec3 | null;
  /** ★ 清除草稿落点 */
  onClearPlacement?: () => void;
  /** ★ 截取场景封面（复用截图+压缩+上传管线，落 doc.coverUrl） */
  onCaptureCover?: () => void;
}

export function CanvasToolbar({
  tool,
  onToolChange,
  viewerRef,
  transformMode,
  onTransformModeChange,
  onOpenManifest,
  onPublish,
  publishing,
  onPreview,
  onCreateCanvas,
  onAddStageActor,
  topView,
  onToggleTopView,
  waypointCount,
  selectedWaypointId,
  onSelectedWaypointIdChange,
  editor,
  onEditorChange,
  overlayPanelMode,
  onOverlayPanelModeChange,
  overlayDeclutter,
  onOverlayDeclutterChange,
  optionsOpen,

  viewPresetRef,
  gotoCameraPoseRef,
  exitFlyRef,
  pendingDropPoint,
  onClearPlacement,
  onCaptureCover,
}: Props) {
  const {
    doc, commit, setRoom, updateTransform, selectedId, canUndo, canRedo, undo, redo,
    dirty, saveState, savedAt, libraryModelIds, reload,
  } = useComposer();
  const publishHealth = summarizeHealth(checkSceneHealth(doc, libraryModelIds));
  const saveLabel = saveState === 'conflict'
    ? '版本冲突'
    : saveState === 'saving'
      ? '保存中…'
      : saveState === 'error'
        ? '保存失败'
        : saveState === 'offline'
          ? '本地暂存'
          : dirty
            ? '未保存'
            : '已保存';
  const saveTitle = saveState === 'conflict'
    ? '版本冲突：点击载入服务端最新版本'
    : savedAt && !dirty
      ? `最近保存于 ${savedAt.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}（自动保存）`
      : '编辑后 900ms 自动保存；Ctrl+Z 可撤销';
  const saveTone = saveState === 'conflict' || saveState === 'error' || saveState === 'offline'
    ? 'error'
    : dirty || saveState === 'saving'
      ? 'warn'
      : 'ok';
  const conflict = saveState === 'conflict';
  const room = doc.room;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [stageOpen, setStageOpen] = useState(false);

  /** 机位预设：把当前视角冻结为场景默认机位 */
  const handleSaveCamera = () => {
    const viewer = viewerRef.current;
    if (!viewer || !room) return;
    try {
      const cfg = viewer.saveCameraConfig();
      setRoom({
        ...room,
        defaultCamera: {
          id: 'cam-default',
          label: tf('默认全景机位'),
          position: cfg.position,
          target: cfg.target,
          zoom: cfg.zoom,
        },
      });
      message.success(tf('已记录默认机位'));
    } catch (e: any) {
      message.warning(`机位记录失败：${e?.message || '相机尚未就绪'}`);
    }
  };

  const handleGotoCamera = () => {
    const cam = room?.defaultCamera;
    if (!cam) {
      message.info(tf('先调好视角，再点「记录机位」'));
      return;
    }
    // ★ 优先走画布注册的平滑飞行（内部若正在飞行会先退出飞行，交还相机控制权）；
    //   旧实现 loadCameraConfig 瞬移在大场景跨几百米切画面 = 用户报的「点击镜头很混乱」
    const ok = gotoCameraPoseRef?.current?.(cam.position, cam.target);
    if (ok) return;
    viewerRef.current?.loadCameraConfig({ position: cam.position, target: cam.target, zoom: cam.zoom ?? 1 });
  };

  const cameraMenu = {
    items: [
      { key: 'goto', label: tf('回到机位'), icon: <VideoCameraOutlined />, disabled: !room?.defaultCamera, onClick: handleGotoCamera },
      { key: 'save', label: tf('记录机位'), icon: <CameraOutlined />, onClick: handleSaveCamera },
      { type: 'divider' as const },
      {
        key: 'reset',
        label: tf('重置视角'),
        icon: <ReloadOutlined />,
        // ★ 飞行中先退出再重置：否则自管 rAF 会逐帧覆盖 resetCamera 的结果
        onClick: () => { exitFlyRef?.current?.(); viewerRef.current?.resetCamera(); },
      },
    ],
  };

  /** 主栏只读 meta（信息不占按钮位） */
  const roomName = room?.model?.name ?? '未选择';

  /** 组装当前工具的选项栏渲染上下文（注册表只消费自己需要的字段） */
  const toolCtx = {
    editor,
    onEditorChange,
    transformMode,
    onTransformModeChange,
    selectedId,
    instances: doc.instances,
    commit,
    updateTransform,
    topView,
    onToggleTopView,
    waypointCount,
    selectedWaypointId,
    onSelectedWaypointIdChange,
    viewerRef,
    viewPresetRef,
    pendingDropPoint: pendingDropPoint ?? null,
    onClearPlacement,
  };

  return (
    <div className="sc-toolbar">
      <div className="sc-toolbar__main">
        {/* ── 左：画板标签栏（双击 tab 改名）── */}
        <div className="sc-toolbar__left">
          <CanvasTabs onCreateClick={() => onCreateCanvas?.()} />
        </div>

        {/* ── 撤销/重做 ── */}
        <span className="sc-toolbar__sep" />
        <Space size={2}>
          <Tooltip title={tf('撤销（Ctrl+Z）')}>
            <Button size="small" type="text" icon={<UndoOutlined />} aria-label={tf('撤销')} disabled={!canUndo} onClick={undo} />
          </Tooltip>
          <Tooltip title={tf('重做（Ctrl+Shift+Z）')}>
            <Button size="small" type="text" icon={<RedoOutlined />} aria-label={tf('重做')} disabled={!canRedo} onClick={redo} />
          </Tooltip>
        </Space>

        {/* ── 中：主工具单选组（注册表驱动：纯图标 + tooltip，轨道橙色强调）── */}
        <span className="sc-toolbar__sep" />
        <Segmented
          size="small"
          className="sc-toolbar__tools"
          aria-label={tf('场景编辑工具')}
          value={tool}
          onChange={(v) => onToolChange(v as CanvasTool)}
          options={TOOL_DEFINITIONS.filter((t) => !t.hidden).map((t) => ({
            value: t.id,
            icon: (
              <Tooltip title={`${t.label}（${t.hotkey}）：${t.description}`}>
                <span aria-hidden="true">{t.icon}</span>
              </Tooltip>
            ),
            label: <span className="sc-sr-only">{t.label}</span>,
          }))}
        />

        {/* ── 机位 ▾（三合一：回到已记录 / 记录当前 / 重置视角）── */}
        <span className="sc-toolbar__sep" />
        <Dropdown menu={cameraMenu} trigger={['click']}>
          <Button size="small" icon={<CameraOutlined />} title={tf('机位：回到机位 / 记录机位 / 重置视角')}>
            机位
          </Button>
        </Dropdown>

        <div className="sc-toolbar__spacer" />

        <Tooltip title={saveTitle}>
          {conflict ? (
            <button
              type="button"
              className={`sc-save-state sc-save-state--button is-${saveTone}`}
              aria-label={saveTitle}
              onClick={() => void reload()}
            >
              <span className="sc-save-state__dot" aria-hidden="true" />
              <span className="sc-save-state__label">{saveLabel}</span>
            </button>
          ) : (
            <span
              className={`sc-save-state is-${saveTone}`}
              role="status"
              aria-live="polite"
              aria-label={saveTitle}
            >
              <span className="sc-save-state__dot" aria-hidden="true" />
              <span className="sc-save-state__label">{saveLabel}</span>
            </span>
          )}
        </Tooltip>

        {/* ── 右：预览 / 发布 ── */}
        <Space size={4}>
          <Tooltip title={tf('前台展厅预览')}>
            <Button size="small" icon={<EyeOutlined />} onClick={onPreview}>{tf('预览')}</Button>
          </Tooltip>
          <Tooltip title={`发布场景（${publishHealth.label}：${publishHealth.hint}）`}>
            <Button
              size="small"
              type="primary"
              icon={<ExportOutlined />}
              loading={publishing}
              disabled={publishing}
              aria-label={`发布场景，${publishHealth.label}`}
              onClick={onPublish}
            >
              <span className={`sc-publish-dot is-${publishHealth.tone}`} aria-hidden="true" />
              发布
            </Button>
          </Tooltip>
        </Space>

        {/* ── 数字舞台 ── */}
        <StageToolbarButton onClick={() => setStageOpen(true)} />

        {/* ── 设置 ── */}
        {/* ★ 2026-09-23 用户定稿：删除「选项」收起按钮——选项栏恒定展示（行高恒定已有保障），
            该开关只占空间。optionsOpen 仍由注册表默认值驱动，不再提供手动收起。 */}
        {/* ★ 2026-10-25：随设置抽屉页签化同步文案（场景 / 显示 / 偏好 / 帮助） */}
        <Tooltip title={tf('设置：场景 / 显示 / 偏好 / 帮助')}>
          <Button size="small" icon={<SettingOutlined />} onClick={() => setSettingsOpen(true)}>
            设置
          </Button>
        </Tooltip>
      </div>

      {/* ★ 选项栏：注册表按当前工具渲染（行高恒定——收起/切工具画布不跳动） */}
      <div className={`sc-toolbar__options${optionsOpen ? '' : ' is-collapsed'}`}>
        {optionsOpen ? (toolDefinitionOf(tool)?.renderOptions(toolCtx) ?? null) : null}
      </div>

      {/* ★ ⚙️ 设置抽屉：低频收纳（能力只留一处） */}
      <StagePlannerDrawer open={stageOpen} onClose={() => setStageOpen(false)} onAddActor={onAddStageActor} />

      <SettingsDrawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        editor={editor}
        onEditorChange={onEditorChange}
        overlayPanelMode={overlayPanelMode}
        onOverlayPanelModeChange={onOverlayPanelModeChange}
        overlayDeclutter={overlayDeclutter}
        onOverlayDeclutterChange={onOverlayDeclutterChange}
        roomName={roomName}
        instanceCount={doc.instances.length}
        waypointCount={waypointCount}
        onOpenManifest={() => {
          setSettingsOpen(false);
          onOpenManifest?.();
        }}
        onCaptureCover={() => {
          setSettingsOpen(false);
          onCaptureCover?.();
        }}
      />
    </div>
  );
}
