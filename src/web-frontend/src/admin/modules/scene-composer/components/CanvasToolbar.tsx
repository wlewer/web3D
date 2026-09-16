/**
 * CanvasToolbar —— 编排器工具栏（单行紧凑设计）
 *
 * v2（2026-09-12 压缩版）：
 *   - 合并原「顶栏」+「画布工具条」为**一行**，释放中间画布空间
 *   - 左侧：场景名 + 实例数  |  中间：主工具(选择/落点) + 变换模式(移动/旋转)  |  右侧：机位 + 发布/预览
 *   - 视觉层级：主工具 = 实心 Segmented（主操作）| 变换模式 = 文字按钮组（次级，仅选择时显示）
 *
 * @date 2026-09-12
 */
import { Button, Segmented, Space, Tooltip, message } from 'antd';
import {
  AimOutlined,
  CameraOutlined,
  DragOutlined,
  TagOutlined,
  EnvironmentOutlined,
  VideoCameraOutlined,
  RotateLeftOutlined,
  ExpandOutlined,
  ReloadOutlined,
  ExportOutlined,
  EyeOutlined,
  FileTextOutlined,
  UndoOutlined,
  RedoOutlined,
  NodeIndexOutlined,
} from '@ant-design/icons';
import { useComposer } from '../store';
import { CanvasTabs } from './CanvasTabs';
import type { Base3DViewerRef } from '@/components/3d/Base3DViewer';
import type { CanvasTool, TransformMode } from './SceneCanvas';

interface Props {
  tool: CanvasTool;
  onToolChange: (t: CanvasTool) => void;
  viewerRef: React.RefObject<Base3DViewerRef>;
  /** @deprecated 画板名改由 CanvasTabs/改名输入框实时读取 doc.name */
  sceneName?: string;
  transformMode?: TransformMode;
  onTransformModeChange?: (mode: TransformMode) => void;
  onOpenManifest?: () => void;
  onPublish?: () => void;
  /** 发布进行中：按钮进 pending，防重复提交（规范 §3.2） */
  publishing?: boolean;
  onPreview?: () => void;
  /** ★ 打开「新建画板」弹层（画板标签栏的 ＋） */
  onCreateCanvas?: () => void;
  /** ★ 轨道巡航编辑模式（开启后画布显示航点轨迹，可点选航点） */
  pathEditMode?: boolean;
  onPathEditModeChange?: (v: boolean) => void;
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
  pathEditMode,
  onPathEditModeChange,
}: Props) {
  const { doc, setRoom, canUndo, canRedo, undo, redo } = useComposer();
  const room = doc.room;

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

  return (
    <div className="sc-toolbar">
      {/* ── 左：画板标签栏（双击 tab 改名）── */}
      <div className="sc-toolbar__left">
        <CanvasTabs onCreateClick={() => onCreateCanvas?.()} />
      </div>

      {/* ── 中：主工具 + 变换模式 ── */}
      <div className="sc-toolbar__center">
        <Segmented
          size="small"
          value={tool}
          onChange={(v) => onToolChange(v as CanvasTool)}
          options={[
            { label: '选择', value: 'select', icon: <DragOutlined /> },
            { label: '落点', value: 'drop-instance', icon: <EnvironmentOutlined /> },
            { label: '落热点', value: 'drop-hotspot', icon: <AimOutlined /> },
            { label: '落标注', value: 'drop-note', icon: <TagOutlined /> },
          ]}
        />

        {/* ★ 选择模式下才显示变换模式（次级控件，视觉弱于主工具） */}
        {tool === 'select' && (
          <>
            <span className="sc-toolbar__sep" />
            <div className="sc-toolbar__transform">
              <button
                type="button"
                className={`sc-toolbar__tbtn${transformMode === 'translate' ? ' is-active' : ''}`}
                onClick={() => onTransformModeChange?.('translate')}
                title="平移模式（XYZ 轴拖拽 · 快捷键 1）"
              >
                <DragOutlined /> 移动
              </button>
              <button
                type="button"
                className={`sc-toolbar__tbtn${transformMode === 'rotate' ? ' is-active' : ''}`}
                onClick={() => onTransformModeChange?.('rotate')}
                title="旋转模式（XYZ 三轴拖拽 · 快捷键 2）"
              >
                <RotateLeftOutlined /> 旋转
              </button>
              <button
                type="button"
                className={`sc-toolbar__tbtn${transformMode === 'scale' ? ' is-active' : ''}`}
                onClick={() => onTransformModeChange?.('scale')}
                title="缩放模式（拖拽立方体手柄 · 快捷键 3）"
              >
                <ExpandOutlined /> 缩放
              </button>
            </div>
          </>
        )}
      </div>

      {/* ── 右：操作按钮 ── */}
      <div className="sc-toolbar__right">
        <Space size={4}>
          {/* ★ T-19：撤销/重做。原先这两个能力只在 store 里、**无任何 UI 入口与快捷键**
              （原按钮随 ComposerToolbar 一并删除后成了孤儿）。此处补回按钮，
              与 SceneCanvas 的 Ctrl+Z / Ctrl+Shift+Z 键位一一对应。 */}
          <Tooltip title="撤销（Ctrl+Z）">
            <Button size="small" icon={<UndoOutlined />} disabled={!canUndo} onClick={undo} />
          </Tooltip>
          <Tooltip title="重做（Ctrl+Shift+Z）">
            <Button size="small" icon={<RedoOutlined />} disabled={!canRedo} onClick={redo} />
          </Tooltip>
          <Tooltip title={pathEditMode ? '退出轨道编辑（隐藏航点轨迹）' : '轨道编辑：标记航点、沿轨迹巡航；开启后可直接拖动编号标记调整航点位置'}>
            <Button
              size="small"
              type={pathEditMode ? 'primary' : 'default'}
              icon={<NodeIndexOutlined />}
              onClick={() => onPathEditModeChange?.(!pathEditMode)}
            >
              轨道编辑
            </Button>
          </Tooltip>
          <Tooltip title="重置视角（相机拉回初始位置，钻进模型里时用）。提示：双击画布任意位置，镜头会飞过去对准并拉近">
            <Button size="small" icon={<ReloadOutlined />} onClick={() => viewerRef.current?.resetCamera()} />
          </Tooltip>
          <Tooltip title={room?.defaultCamera ? '回到默认机位' : '尚未记录'}>
            <Button size="small" icon={<VideoCameraOutlined />} disabled={!room?.defaultCamera} onClick={handleGotoCamera} />
          </Tooltip>
          <Tooltip title="记录当前视角为默认机位">
            <Button size="small" icon={<CameraOutlined />} onClick={handleSaveCamera}>机位</Button>
          </Tooltip>
          <Tooltip title="查看服务端 SceneManifest">
            <Button size="small" icon={<FileTextOutlined />} onClick={onOpenManifest}>清单</Button>
          </Tooltip>
          <Tooltip title="前台展厅预览">
            <Button size="small" icon={<EyeOutlined />} onClick={onPreview}>预览</Button>
          </Tooltip>
          <Tooltip title="发布场景（生成前台快照）">
            <Button size="small" type="primary" icon={<ExportOutlined />} loading={publishing} disabled={publishing} onClick={onPublish}>发布</Button>
          </Tooltip>
        </Space>
      </div>
    </div>
  );
}
