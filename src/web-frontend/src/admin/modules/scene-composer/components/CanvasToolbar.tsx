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
  DownOutlined,
} from '@ant-design/icons';
import { useComposer } from '../store';
import { CanvasTabs } from './CanvasTabs';
import { SettingsDrawer } from './toolbar/SettingsDrawer';
import { TOOL_DEFINITIONS, toolDefinitionOf, type CanvasTool, type TransformMode, type ViewPresetName } from './toolbar/toolRegistry';
import type { Base3DViewerRef } from '@/components/3d/Base3DViewer';
import type { EditorPrefs } from '../editorPrefs';
import type { Vec3 } from '../types';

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
  /** ★ 俯瞰（顶视）锁定态：提升到页面层，选项栏同步控制（单一真源） */
  topView: boolean;
  onToggleTopView: () => void;
  /** 航点数量（主栏 meta + 轨道选项栏 chip） */
  waypointCount: number;
  /** ★ 当前选中的航点 id（受控，页面层持有）——「删除选中航点」的可用性由它决定 */
  selectedWaypointId: string | null;
  /** ★ 编辑器偏好（选项栏控件 + ⚙️ 设置的单一真源） */
  editor: EditorPrefs;
  onEditorChange: (patch: Partial<EditorPrefs>) => void;
  /** ★ 选项栏展开/收起（展开默认由注册表 optionsOpenDefault 决定） */
  optionsOpen: boolean;
  onToggleOptions: () => void;
  /** ★ 视角预设执行点：SceneCanvas 注册的 frameContentView */
  viewPresetRef: React.MutableRefObject<((p: ViewPresetName) => boolean) | null>;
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
  topView,
  onToggleTopView,
  waypointCount,
  selectedWaypointId,
  editor,
  onEditorChange,
  optionsOpen,
  onToggleOptions,
  viewPresetRef,
  pendingDropPoint,
  onClearPlacement,
  onCaptureCover,
}: Props) {
  const { doc, commit, setRoom, updateTransform, selectedId, canUndo, canRedo, undo, redo } = useComposer();
  const room = doc.room;
  const [settingsOpen, setSettingsOpen] = useState(false);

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
          label: '默认全景机位',
          position: cfg.position,
          target: cfg.target,
          zoom: cfg.zoom,
        },
      });
      message.success('已记录默认机位');
    } catch (e: any) {
      message.warning(`机位记录失败：${e?.message || '相机尚未就绪'}`);
    }
  };

  const handleGotoCamera = () => {
    const cam = room?.defaultCamera;
    if (!cam) {
      message.info('先调好视角，再点「记录机位」');
      return;
    }
    viewerRef.current?.loadCameraConfig({ position: cam.position, target: cam.target, zoom: cam.zoom ?? 1 });
  };

  const cameraMenu = {
    items: [
      { key: 'goto', label: '回到默认机位', icon: <VideoCameraOutlined />, disabled: !room?.defaultCamera, onClick: handleGotoCamera },
      { key: 'save', label: '记录当前机位', icon: <CameraOutlined />, onClick: handleSaveCamera },
      { type: 'divider' as const },
      { key: 'reset', label: '重置视角', icon: <ReloadOutlined />, onClick: () => viewerRef.current?.resetCamera() },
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
          <Tooltip title="撤销（Ctrl+Z）">
            <Button size="small" type="text" icon={<UndoOutlined />} disabled={!canUndo} onClick={undo} />
          </Tooltip>
          <Tooltip title="重做（Ctrl+Shift+Z）">
            <Button size="small" type="text" icon={<RedoOutlined />} disabled={!canRedo} onClick={redo} />
          </Tooltip>
        </Space>

        {/* ── 中：主工具单选组（注册表驱动：纯图标 + tooltip，轨道橙色强调）── */}
        <span className="sc-toolbar__sep" />
        <Segmented
          size="small"
          className="sc-toolbar__tools"
          value={tool}
          onChange={(v) => onToolChange(v as CanvasTool)}
          options={TOOL_DEFINITIONS.map((t) => ({
            value: t.id,
            icon: <Tooltip title={`${t.label}（${t.hotkey}）：${t.description}`}>{t.icon}</Tooltip>,
          }))}
        />

        {/* ── 机位 ▾（三合一：回到已记录 / 记录当前 / 重置视角）── */}
        <span className="sc-toolbar__sep" />
        <Dropdown menu={cameraMenu} trigger={['click']}>
          <Button size="small" icon={<CameraOutlined />} title="机位：回到已记录机位 / 记录当前机位 / 重置视角">
            机位
          </Button>
        </Dropdown>

        <div className="sc-toolbar__spacer" />

        {/* ── 主栏只读 meta：底模 · 商品 · 航点（信息不占按钮位） ── */}
        <span className="sc-toolbar__meta">
          底模 <b>{roomName}</b> · 商品 <b>{doc.instances.length}</b> · 航点 <b>{waypointCount}</b>
        </span>

        <div className="sc-toolbar__spacer" />

        {/* ── 右：预览 / 发布 ── */}
        <Space size={4}>
          <Tooltip title="前台展厅预览">
            <Button size="small" icon={<EyeOutlined />} onClick={onPreview}>预览</Button>
          </Tooltip>
          <Tooltip title="发布场景（生成前台快照）">
            <Button size="small" type="primary" icon={<ExportOutlined />} loading={publishing} disabled={publishing} onClick={onPublish}>
              发布
            </Button>
          </Tooltip>
        </Space>

        {/* ── 选项开关：收起后只留恒定行槽；有被收起的选项时橙色描边提示 ── */}
        <span className="sc-toolbar__sep" />
        <Tooltip title={optionsOpen ? '收起当前工具的选项栏' : '展开当前工具的选项栏'}>
          <Button
            size="small"
            type="text"
            className={`sc-toolbar__optbtn${!optionsOpen ? ' has-hidden' : ''}`}
            icon={<DownOutlined rotate={optionsOpen ? 0 : -90} />}
            onClick={onToggleOptions}
          >
            选项
          </Button>
        </Tooltip>

        {/* ── 设置 ── */}
        <Tooltip title="设置：场景 / 显示与网格 / 偏好 / 质量与帮助">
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
      <SettingsDrawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        editor={editor}
        onEditorChange={onEditorChange}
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
