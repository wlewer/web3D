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
import { FileTextOutlined, InfoCircleOutlined, PictureOutlined } from '@ant-design/icons';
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

/** 说明气泡：统一宽度/行高，长文案在气泡内换行，不把设置行撑高 */
const Hint = ({ text }: { text: string }) => (
  <Tooltip placement="top" title={<div style={{ maxWidth: 260, lineHeight: 1.55, fontSize: 12 }}>{text}</div>}>
    <InfoCircleOutlined className="sc-set__hint" />
  </Tooltip>
);

/** 单行开关原语：图标 + 标签 + ⓘ说明 + 控件（控件在最右） */
const row = (label: string, desc: string, node: React.ReactNode, icon?: string) => (
  <div className="sc-set__row">
    <span className="sc-set__icon">{icon}</span>
    <span className="sc-set__lb">
      <span className="sc-set__label">{label}</span>
      <Hint text={desc} />
    </span>
    {node}
  </div>
);

export function SettingsDrawer({
  open, onClose, editor, onEditorChange, roomName, instanceCount, waypointCount, onOpenManifest, onCaptureCover,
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
    <Drawer title="设置" open={open} onClose={onClose} width={320} closable>
      <Tabs
        size="small"
        defaultActiveKey="scene"
        items={[
          {
            key: 'scene',
            label: '场景',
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
            label: '显示',
            children: (
              <>
                <h4 className="sc-set__hd">辅助参考</h4>
                {sw('showGrid', '地面网格', '画布地面显示网格（俯瞰时自动开启）', '▦')}
                {sw('showAxes', '坐标轴', 'X 红 / Y 绿 / Z 蓝，判方位用', '✛')}
                <h4 className="sc-set__hd">内容显示</h4>
                {sw('showNotes', '显示说明标注', '画布上显示说明标注', '🏷')}
                {sw('showTrack', '巡航轨道', '非「轨道」工具下也显示航点轨道（显示 ≠ 可编辑）', '〰️')}
                {sw('roomOccluder', '空间遮挡壳', '按底模包围盒生成隐形深度壳：墙外视角不再看见屋内面板/海报/视频/展签（3DGS 点云不写深度的补偿）。底模外观异常时可关', '🏢')}
              </>
            ),
          },
          {
            key: 'pref',
            label: '偏好',
            children: (
              <>
                {sw('orbitSelected', '环绕选中对象', '选中商品/面板后，左键旋转围绕该对象而不是场景原点；相机与目标一起平移，当前画面不跳', '🎯')}
                <div className="sc-set__row sc-set__row--col">
                <span className="sc-set__lb">
                  <span className="sc-set__label">编辑态相机灵敏度</span>
                  <Hint text="编辑航点时压低灵敏度，避免手抖把镜头甩飞" />
                </span>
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
              </>
            ),
          },
          {
            key: 'help',
            label: '帮助',
            children: (
              <>
                <h4 className="sc-set__hd">发布体检</h4>
                <p className="sc-set__info">
                  发布体检详情在左栏「空间」页签顶部与发布流程中展示（未通过会自动拦截）。
                </p>
                <h4 className="sc-set__hd">快捷键与手势</h4>
                <div className="sc-set__keys">
                  <div><b>V</b> 选择 · <b>I</b> 落点 · <b>H</b> 落热点 · <b>N</b> 落标注 · <b>P</b> 面板 · <b>T</b> 轨道</div>
                  <div><b>1/2/3</b> 或 <b>G/R/S</b> 移动/旋转/缩放 · <b>X</b> 世界/局部 · <b>F</b> 聚焦</div>
                  <div><b>Ctrl+D</b> 副本 · <b>Delete</b> 删除 · <b>Ctrl+Z</b> 撤销 · <b>Ctrl+Shift+Z</b> 重做 · <b>Esc</b> 取消</div>
                  <div><b>右键点表面</b> 记录落点 · <b>双击已选中商品</b> 设原点 · <b>Alt+拖动</b> 直接移动</div>
                  <div><b>飞行：WASD</b> 移动 · <b>右键拖拽</b> 看向 · <b>Shift</b> 加速 · <b>Q/E</b> 升降 · <b>滚轮</b> 调速</div>
                </div>
              </>
            ),
          },
        ]}
      />
    </Drawer>
  );
}
