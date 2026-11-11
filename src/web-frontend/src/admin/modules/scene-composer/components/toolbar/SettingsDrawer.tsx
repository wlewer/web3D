/**
 * SettingsDrawer —— 工具栏 ⚙️ 设置抽屉
 *
 * ★ 2026-10-25 重构为「真页签」（antd Tabs 四组）：场景 / 显示 / 偏好 / 帮助。
 *   原实现是「一屏滚动的文字分节」，用户反馈"没有好好设计页签"。改为页签后：
 *   - 每组一个页签，互不干扰，窄抽屉（320px）不再一屏堆满；
 *   - 所有开关统一走 `row(图标, 标签, ⓘ, 控件)` 原语——**行标签 + ⓘ 悬停气泡**，
 *     说明不进正文、不占地方；
 *   - 「显示」内再分「辅助参考 / 内容显示」两个小节，「帮助」分「发布体检 / 快捷键」。
 *
 * @date 2026-09-16 / 2026-10-25 页签化
 */
import { Button, Drawer, Segmented, Switch, Tabs, Tooltip } from 'antd';
import {
  AppstoreOutlined, BankOutlined, BlockOutlined, BorderOutlined, CompassOutlined,
  FileTextOutlined, InfoCircleOutlined, NodeIndexOutlined, PictureOutlined, TagOutlined,
} from '@ant-design/icons';
import type { EditorPrefs } from '../../editorPrefs';
import { tf } from '@/i18n/dict';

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
  /**
   * ★ 内容渲染方式（场景数据 `doc.data.overlay`，**不是** EditorPrefs）。
   *   偏好不改变渲染输出是铁律；而渲染方式就是输出本身 —— 放错地方会变成
   *   "这台机器上看着是浮层、换台机器又变回贴片"，且永远进不了发布清单。
   */
  overlayPanelMode?: 'surface' | 'overlay' | 'auto';
  onOverlayPanelModeChange?: (mode: 'surface' | 'overlay' | 'auto') => void;
  overlayDeclutter?: boolean;
  onOverlayDeclutterChange?: (v: boolean) => void;
}

/** 说明气泡：统一宽度/行高，长文案在气泡内换行，不把设置行撑高 */
const Hint = ({ text }: { text: string }) => (
  <Tooltip placement="top" title={<div style={{ maxWidth: 260, lineHeight: 1.55, fontSize: 12 }}>{text}</div>}>
    <InfoCircleOutlined className="sc-set__hint" />
  </Tooltip>
);

/**
 * 图标映射：早期用 emoji 当图标，效果不稳定 —— 各平台字形粗细/尺寸不一，
 * 和 @ant-design/icons 混排时基线也对不齐（这是"看着不专业"的典型来源）。
 * 现在统一映射到 AntD 图标；调用点仍传原 emoji 作 key，避免大范围改签名。
 */
const ICON_MAP: Record<string, React.ReactNode> = {
  '▦': <BorderOutlined />,
  '✛': <CompassOutlined />,
  '〰️': <NodeIndexOutlined />,
  '🏷': <TagOutlined />,
  '🏢': <BankOutlined />,
  '🪟': <AppstoreOutlined />,
  '🧩': <BlockOutlined />,
};

/** 单行开关原语：图标 + 标签 + ⓘ说明 + 控件（控件在最右） */
const row = (label: string, desc: string, node: React.ReactNode, icon?: string) => (
  <div className="sc-set__row">
    <span className="sc-set__icon" aria-hidden="true">{icon ? (ICON_MAP[icon] ?? null) : null}</span>
    <span className="sc-set__lb">
      <span className="sc-set__label">{label}</span>
      <Hint text={desc} />
    </span>
    {node}
  </div>
);

export function SettingsDrawer({
  open, onClose, editor, onEditorChange, roomName, instanceCount, waypointCount, onOpenManifest, onCaptureCover,
  overlayPanelMode = 'surface', onOverlayPanelModeChange, overlayDeclutter = true, onOverlayDeclutterChange,
}: Props) {
  /** 布尔开关快捷构造：key 必须 EditorPrefs 的 boolean 字段 */
  const sw = (key: 'roomAsWorldAnchor' | 'clickToOrient' | 'orbitSelected' | 'showGrid' | 'showAxes' | 'showNotes' | 'showTrack' | 'roomOccluder', label: string, desc: string, icon: string) =>
    row(label, desc, (
      <Switch
        size="small"
        checked={editor[key]}
        aria-label={label}
        onChange={(v) => onEditorChange({ [key]: v } as Partial<EditorPrefs>)}
      />
    ), icon);

  return (
    <Drawer title={tf('设置')} open={open} onClose={onClose} width={320} closable>
      <Tabs
        size="small"
        defaultActiveKey="scene"
        items={[
          {
            key: 'scene',
            label: tf('场景'),
            children: (
              <>
                {sw('roomAsWorldAnchor', '底模锁定为世界坐标系', '开启后底模作为稳定世界基准：不可拖动/旋转/缩放，商品在其上摆放（防误拖导致整个参照系漂移）；关闭可自由调整底模摆放', '🔒')}
                {sw('clickToOrient', '单击改镜头方位', '单击底模/空白时镜头朝向点击处（SuperSplat 同款）；关闭则单击只选中、不改镜头', '🎥')}
                <Button block icon={<FileTextOutlined />} onClick={onOpenManifest} style={{ marginTop: 12 }}>
                  场景清单（SceneManifest JSON）
                </Button>
                <Button block icon={<PictureOutlined />} style={{ marginTop: 8 }} onClick={onCaptureCover}>
                  截取场景封面
                </Button>
                <p className="sc-set__info" style={{ marginTop: 12 }}>
                  底模 {roomName} · 商品 {instanceCount} · 航点 {waypointCount}
                </p>
              </>
            ),
          },
          {
            key: 'display',
            label: tf('显示'),
            children: (
              <>
                <h4 className="sc-set__hd">{tf('辅助参考')}</h4>
                {sw('showGrid', '地面网格', '画布地面显示网格（俯瞰时自动开启）', '▦')}
                {sw('showAxes', '坐标轴', 'X 红 / Y 绿 / Z 蓝，判方位用', '✛')}
                <h4 className="sc-set__hd">{tf('内容显示')}</h4>
                {sw('showNotes', '显示说明标注', '画布上显示说明标注', '🏷')}
                {sw('showTrack', '巡航轨道', '非「轨道」工具下也显示航点轨道（显示 ≠ 可编辑）', '〰️')}
                {row('看板渲染方式', '3D 贴片：可被几何遮挡、能进截图，但字随距离变小、不可交互；屏幕浮层：恒定像素、字永远清晰、页签/翻页可点，但不进截图；自动：交互型浮动、媒体留贴片', (
                  <Segmented
                    size="small"
                    value={overlayPanelMode}
                    options={[
                      { value: 'surface', label: tf('贴片') },
                      { value: 'overlay', label: tf('浮层') },
                      { value: 'auto', label: tf('自动') },
                    ]}
                    onChange={(v) => onOverlayPanelModeChange?.(v as 'surface' | 'overlay' | 'auto')}
                  />
                ), '🪟')}
                {row('卡片避让', '密集时按优先级折叠/淡出，避免叠成一团；关掉则全部硬叠（圆牌类可能互压）', (
                  <Switch
                    size="small"
                    checked={overlayDeclutter}
                    aria-label={tf('卡片避让')}
                    onChange={(v) => onOverlayDeclutterChange?.(v)}
                  />
                ), '🧩')}
                {sw('roomOccluder', '空间遮挡壳', '按底模包围盒生成隐形深度壳：墙外视角不再看见屋内面板/海报/视频/展签（3DGS 点云不写深度的补偿）。底模外观异常时可关', '🏢')}
              </>
            ),
          },
          {
            key: 'pref',
            label: tf('偏好'),
            children: (
              <>
                {sw('orbitSelected', '环绕选中对象', '选中商品/面板后，左键旋转围绕该对象而不是场景原点；相机与目标一起平移，当前画面不跳', '🎯')}
                <div className="sc-set__row sc-set__row--col">
                <span className="sc-set__lb">
                  <span className="sc-set__label">{tf('编辑态相机灵敏度')}</span>
                  <Hint text="编辑航点时压低灵敏度，避免手抖把镜头甩飞" />
                </span>
                <Segmented
                  size="small"
                  value={editor.sensLevel}
                  onChange={(v) => onEditorChange({ sensLevel: v as EditorPrefs['sensLevel'] })}
                  options={[
                    { label: tf('慢'), value: 'low' },
                    { label: tf('中'), value: 'mid' },
                    { label: tf('快'), value: 'high' },
                  ]}
                  style={{ marginTop: 6 }}
                />
                </div>
              </>
            ),
          },
          {
            key: 'help',
            label: tf('帮助'),
            children: (
              <>
                <h4 className="sc-set__hd">{tf('发布体检')}</h4>
                <p className="sc-set__info">
                  发布体检详情在左栏「空间」页签顶部与发布流程中展示（未通过会自动拦截）。
                </p>
                <h4 className="sc-set__hd">{tf('快捷键与手势')}</h4>
                <div className="sc-set__keys">
                  <div><b>V</b> {tf('选择 ·')} <b>I</b> {tf('落点 ·')} <b>H</b> {tf('落热点 ·')} <b>N</b> {tf('落标注 ·')} <b>P</b> {tf('面板 ·')} <b>T</b> {tf('轨道')}</div>
                  <div><b>1/2/3</b> {tf('或')} <b>G/R/S</b> {tf('移动/旋转/缩放 ·')} <b>X</b> {tf('世界/局部 ·')} <b>F</b> {tf('聚焦')}</div>
                  <div><b>Ctrl+D</b> {tf('副本 ·')} <b>Delete</b> {tf('删除 ·')} <b>Ctrl+Z</b> {tf('撤销 ·')} <b>Ctrl+Shift+Z</b> {tf('重做 ·')} <b>Esc</b> {tf('取消')}</div>
                  <div><b>{tf('右键点表面')}</b> {tf('记录落点 ·')} <b>{tf('双击已选中商品')}</b> {tf('设原点 ·')} <b>Alt+拖动</b> {tf('直接移动')}</div>
                  <div><b>{tf('飞行：WASD')}</b> {tf('移动 ·')} <b>{tf('右键拖拽')}</b> {tf('看向 ·')} <b>Shift</b> {tf('加速 ·')} <b>Q/E</b> {tf('升降 ·')} <b>{tf('滚轮')}</b> {tf('调速')}</div>
                </div>
              </>
            ),
          },
        ]}
      />
    </Drawer>
  );
}
