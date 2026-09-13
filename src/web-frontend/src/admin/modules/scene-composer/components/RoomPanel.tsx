/**
 * RoomPanel —— 右栏「空间底模」面板（精简版）
 *
 * 设计原则（2026-09-13 用户反馈：「左右重复」「体检是干嘛的」）：
 *   ① 底模卡片/更换/编辑/删除**全部在左栏**，右栏不再重复
 *   ② 右栏只承载**左栏放不下**的东西：默认机位 + 发布就绪态
 *   ③ 场景体检从「7 条列表」压缩为**一行状态标签**，不干扰主流程
 *
 * @date 2026-09-13
 */
import { useState } from 'react';
import { Button, Input, Tag, Tooltip, message } from 'antd';
import {
  QuestionCircleOutlined,
  VideoCameraAddOutlined,
  VideoCameraOutlined,
} from '@ant-design/icons';
import type { Base3DViewerRef } from '@/components/3d/Base3DViewer';
import { useComposer } from '../store';
import { checkSceneHealth } from '../types';

interface Props {
  viewerRef: React.RefObject<Base3DViewerRef>;
  onOpenRoomPicker: () => void;
}

export function RoomPanel({ viewerRef, onOpenRoomPicker }: Props) {
  const { doc, commit } = useComposer();
  const [recording, setRecording] = useState(false);
  const room = doc.room;

  if (!room) {
    return (
      <div className="sc-panel">
        <div className="sc-panel__section">
          <div className="sc-panel__title">空间底模</div>
          <Button type="primary" block onClick={onOpenRoomPicker}>
            从模型库选择空间底模
          </Button>
        </div>
      </div>
    );
  }

  const issues = checkSceneHealth(doc);
  const errors = issues.filter((it) => it.level === 'error');
  const warns = issues.filter((it) => it.level !== 'error');

  /** 记录当前视角为默认机位 */
  const recordCamera = () => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    try {
      const cfg = viewer.saveCameraConfig();
      commit((d) =>
        d.room
          ? {
              ...d,
              room: {
                ...d.room,
                defaultCamera: {
                  id: 'cam-default',
                  label: '默认全景机位',
                  position: cfg.position,
                  target: cfg.target,
                  zoom: cfg.zoom,
                },
              },
            }
          : d,
      );
      message.success('已记录默认机位（前台将按此视角打开）');
    } catch (e) {
      message.error('记录失败：无法读取当前视角');
      console.warn('[RoomPanel] 记录机位失败', e);
    }
  };

  /** 回到已记录的默认机位 */
  const gotoCamera = () => {
    const c = room.defaultCamera;
    if (!c) return;
    viewerRef.current?.loadCameraConfig({ position: c.position, target: c.target, zoom: c.zoom ?? 1 });
  };

  /** 发布就绪态——一行标签，不展开列表 */
  const renderStatus = () => {
    if (errors.length > 0) {
      return (
        <Tooltip title={`以下 ${errors.length} 项必须处理后才能发布：${errors.map(e => e.message).join('；')}`}>
          <Tag color="red" style={{ fontSize: 12, cursor: 'help' }}>
            {errors.length} 项需处理
          </Tag>
        </Tooltip>
      );
    }
    if (warns.length > 0) {
      return (
        <Tooltip title={`可发布，但 ${warns.length} 项内容未填写（选中左栏商品后右侧会提示「去填写」）`}>
          <Tag color="orange" style={{ fontSize: 12, cursor: 'help' }}>
            {warns.length} 项可补
          </Tag>
        </Tooltip>
      );
    }
    return (
      <Tag color="green" style={{ fontSize: 12 }}>可以发布</Tag>
    );
  };

  return (
    <div className="sc-panel">
      {/* ★ 唯一内容：默认机位 + 发布状态（底模信息/更换/编辑/删除全在左栏，不重复） */}
      <div className="sc-panel__section">
        <div className="sc-panel__title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span>默认机位</span>
          {room.defaultCamera ? <Tag color="green">已记录</Tag> : <Tag>未记录</Tag>}
        </div>

        {/* 发布就绪态——紧跟标题，一眼看到 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
          <span style={{ fontSize: 12, color: '#8c8c8c' }}>发布</span>
          {renderStatus()}
          <Tooltip title="红色=必须处理后才能发布；橙色=不填也能发布，但前台显示会空一些">
            <QuestionCircleOutlined style={{ color: '#8c8c8c', fontSize: 12 }} />
          </Tooltip>
        </div>

        {room.defaultCamera ? (
          <div className="sc-campose">
            <div className="sc-campose__row">
              <span className="sc-campose__label">位置</span>
              <span className="sc-campose__val">
                {room.defaultCamera.position.map((n) => n.toFixed(2)).join(', ')}
              </span>
            </div>
          </div>
        ) : (
          <p className="sc-hint">尚未记录：前台打开时会用引擎自动取景。</p>
        )}
        <div className="sc-campose__ops">
          <Button size="small" type="primary" icon={<VideoCameraAddOutlined />} loading={recording} onClick={() => { setRecording(true); recordCamera(); setRecording(false); }}>
            记录当前视角
          </Button>
          <Tooltip title={room.defaultCamera ? '把相机拉回已记录的机位' : '尚未记录'}>
            <Button size="small" icon={<VideoCameraOutlined />} disabled={!room.defaultCamera} onClick={gotoCamera}>
              回到机位
            </Button>
          </Tooltip>
        </div>
      </div>

      {/* ★ 空间介绍（前台右栏空态展示 + SEO 描述） */}
      <div className="sc-panel__section sc-panel__section--grow">
        <div className="sc-panel__title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span>空间介绍</span>
          <Tooltip title="前台展厅右栏未选中商品时，会显示这段介绍文字（避免右侧空荡荡）">
            <QuestionCircleOutlined style={{ color: '#8c8c8c', fontSize: 12 }} />
          </Tooltip>
        </div>
        <Input.TextArea
          value={room.description ?? ''}
          onChange={(e) => {
            commit((d) =>
              d.room
                ? { ...d, room: { ...d.room, description: e.target.value } }
                : d,
            );
          }}
          placeholder="描述这个空间：比如「大佛寺千年古塔 3D 数字化展厅，还原唐代建筑风貌…」&#10;前台右栏未选中商品时会展示这段文字"
          autoSize={{ minRows: 3, maxRows: 6 }}
          count={{ show: true, max: 500 }}
          style={{ fontSize: 13 }}
        />
      </div>
    </div>
  );
}
