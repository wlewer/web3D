/**
 * SettingsDrawer —— 工具栏 ⚙️ 设置抽屉（v1.2 四组：场景 / 显示与网格 / 偏好 / 质量与帮助）
 *
 * 低频收纳（能力只留一处）：清单/封面/显示开关/灵敏度只在这里；机位族只在「机位▾」。
 * 显示开关经 EditorPrefs → SceneCanvas 引擎生效；清单/封面回调由页面注入（复用既有管线）。
 *
 * @date 2026-09-16
 */
import { Button, Drawer, Segmented, Switch } from 'antd';
import { FileTextOutlined, PictureOutlined } from '@ant-design/icons';
import type { EditorPrefs } from '../../editorPrefs';

interface Props {
  open: boolean;
  onClose: () => void;
  editor: EditorPrefs;
  onEditorChange: (patch: Partial<EditorPrefs>) => void;
  roomName: string;
  instanceCount: number;
  waypointCount: number;
  onOpenManifest: () => void;
  onCaptureCover: () => void;
}

export function SettingsDrawer({
  open, onClose, editor, onEditorChange, roomName, instanceCount, waypointCount, onOpenManifest, onCaptureCover,
}: Props) {
  const row = (label: string, desc: string, node: React.ReactNode, icon?: string) => (
    <div className="sc-set__row">
      <span className="sc-set__icon">{icon}</span>
      <span className="sc-set__lb">
        {label}
        <small>{desc}</small>
      </span>
      {node}
    </div>
  );

  return (
    <Drawer title="设置" open={open} onClose={onClose} width={320} closable>
      <h4 className="sc-set__hd">场景</h4>
      <Button block icon={<FileTextOutlined />} onClick={onOpenManifest}>
        场景清单（SceneManifest JSON）
      </Button>
      <Button block icon={<PictureOutlined />} style={{ marginTop: 8 }} onClick={onCaptureCover}>
        截取场景封面
      </Button>
      <p className="sc-set__info">
        底模 {roomName} · 商品 {instanceCount} · 航点 {waypointCount}
      </p>

      <h4 className="sc-set__hd">显示与网格</h4>
      {row('地面网格', '画布地面显示网格（俯瞰时自动开启）', (
        <Switch size="small" checked={editor.showGrid} onChange={(v) => onEditorChange({ showGrid: v })} />
      ), '▦')}
      {row('坐标轴', 'X 红 / Y 绿 / Z 蓝，判方位用', (
        <Switch size="small" checked={editor.showAxes} onChange={(v) => onEditorChange({ showAxes: v })} />
      ), '✛')}
      {row('显示编号热点', '画布上显示商品编号热点标记', (
        <Switch size="small" checked={editor.showHotspots} onChange={(v) => onEditorChange({ showHotspots: v })} />
      ), '◎')}
      {row('显示说明标注', '画布上显示说明标注', (
        <Switch size="small" checked={editor.showNotes} onChange={(v) => onEditorChange({ showNotes: v })} />
      ), '🏷')}
      {row('巡航轨道', '非「轨道」工具下也显示航点轨道（显示 ≠ 可编辑）', (
        <Switch size="small" checked={editor.showTrack} onChange={(v) => onEditorChange({ showTrack: v })} />
      ), '〰️')}
      {row('空间遮挡壳', '按底模包围盒生成隐形深度壳：墙外视角不再看见屋内面板/海报/视频/展签（3DGS 点云不写深度的补偿）。底模外观异常时可关', (
        <Switch size="small" checked={editor.roomOccluder} onChange={(v) => onEditorChange({ roomOccluder: v })} />
      ), '🏢')}

      <h4 className="sc-set__hd">偏好</h4>
      <div className="sc-set__row sc-set__row--col">
        <span className="sc-set__lb">编辑态相机灵敏度<small>编辑航点时压低灵敏度，避免手抖把镜头甩飞</small></span>
        <Segmented
          size="small"
          value={editor.sensLevel}
          onChange={(v) => onEditorChange({ sensLevel: v as EditorPrefs['sensLevel'] })}
          options={[
            { label: '慢', value: 'low' },
            { label: '中', value: 'mid' },
            { label: '快', value: 'high' },
          ]}
          style={{ marginTop: 6 }}
        />
      </div>

      <h4 className="sc-set__hd">质量与帮助</h4>
      <p className="sc-set__info">
        发布体检详情在左栏「空间」页签顶部与发布流程中展示（未通过会自动拦截）。
      </p>
      <div className="sc-set__keys">
        <div><b>V</b> 选择 · <b>I</b> 落点 · <b>H</b> 落热点 · <b>N</b> 落标注 · <b>T</b> 轨道</div>
        <div><b>1/2/3</b> 移动/旋转/缩放 · <b>Ctrl+Z</b> 撤销 · <b>Ctrl+Shift+Z</b> 重做 · <b>Esc</b> 取消</div>
      </div>
    </Drawer>
  );
}
