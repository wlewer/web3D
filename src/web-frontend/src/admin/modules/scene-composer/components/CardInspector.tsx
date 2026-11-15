/**
 * CardInspector —— 轻量卡片的属性检查器（M2，2026-11-07）
 * ============================================================================
 * 定位：与 `PanelInspector` 平级但**刻意分开**——面板是"一块屏"（米制尺寸、纹理、
 * 取数绑定），卡片是"一个浮标"（像素尺寸、恒定清晰、可交互）。把两者塞进一个
 * 检查器，迟早会出现"给圆牌填了 0.66 米宽"这种量纲错乱的输入。
 *
 * 编辑范围（v1 务实取舍）：
 *   · 身份：kind / title / 正文
 *   · 版式：像素宽高 / 优先级 / 九点之外的定位与遮挡
 *   · 读数：单位 + gauge 阈值带
 *   · 表格：用「每行一格、竖线分隔」的文本框编辑，能用且不挡住真正要做的
 *     可视化行编辑器（后者要拖拽排序 + 列宽，留到 M6 的 UI 收口）
 *
 * 不做的：绑定数据源（沿用既有 datasource 选择器，M3 接）、SOP 步骤图上传（走既有 note-image）。
 *
 * @date 2026-11-07
 */
import { Button, Input, InputNumber, Segmented, Select, Tooltip } from 'antd';
import { DeleteOutlined, HolderOutlined } from '@ant-design/icons';
import type { SceneCard, SceneCardKind, OverlayOcclusion, OverlayPlacement, SceneInstance } from '../types';
import { cardWorldAnchor, MAX_CARDS_PER_INSTANCE, worldToInstanceAnchor } from '../types';
import { tf } from '@/i18n/dict';

/** ★ 2026-11-10 导出：空间编辑器的右栏卡片检查器（shell/SpatialCardInspector）共用同一份叫法，避免两处各写一套 */
export const KIND_LABEL: Record<SceneCardKind, string> = {
  gauge: '圆牌读数',
  kpi: '指标卡',
  table: '项次表',
  entity: '设备属性',
  sop: '维修 SOP',
  reminder: '知识提醒',
  alert: '警示',
  text: tf('文字'),
};

const KIND_OPTIONS = (Object.keys(KIND_LABEL) as SceneCardKind[]).map((k) => ({ value: k, label: KIND_LABEL[k] }));

interface Props {
  card: SceneCard;
  /** 同场景卡片总数（上限提示用） */
  total: number;
  /** 场景内实例（挂载下拉用；缺省则只显示场景级） */
  instances?: SceneInstance[];
  onPatch: (patch: Partial<SceneCard>) => void;
  onDelete: () => void;
  onLocate?: () => void;
}

export function CardInspector({ card, total, instances = [], onPatch, onDelete, onLocate }: Props) {
  const mountOptions = [
    { value: '__scene__', label: tf('场景级（固定在世界坐标）') },
    ...instances.map((it) => ({ value: it.instanceId, label: `${it.alias || '未命名设备'}（跟随设备）` })),
  ];
  /**
   * 挂载切换：**先取当前世界坐标，再换算成新口径**——视觉不动。
   * 这是「挂到设备」唯一的正确语义：用户点一下不是让卡飞走，而是让它从此跟着设备。
   */
  const changeMount = (value: string) => {
    const world = cardWorldAnchor(card, instances);
    const inst = value === '__scene__' ? null : instances.find((it) => it.instanceId === value) ?? null;
    onPatch({ instanceId: inst ? inst.instanceId : null, anchor: worldToInstanceAnchor(world, inst) });
  };
  const rowsText = (card.content?.rows ?? []).map((r) => r.cells.join(' | ')).join('\n');
  const supportsText = card.kind === 'text' || card.kind === 'reminder' || card.kind === 'alert';
  const isGauge = card.kind === 'gauge';
  const isTableish = card.kind === 'table' || card.kind === 'entity';

  return (
    <div className="sc-panel">
      <div className="sc-panel__hd">
        <span className="sc-panel__title">
          <HolderOutlined /> {KIND_LABEL[card.kind]} · 卡片属性
        </span>
        <span className="sc-panel__hd-actions">
          {onLocate && <Button size="small" onClick={onLocate}>{tf('定位')}</Button>}
          <Button size="small" danger icon={<DeleteOutlined />} onClick={onDelete} />
        </span>
      </div>

      <div className="sc-panel__section">
        <div className="sc-field">
          <label className="sc-field__label">{tf('类型')}</label>
          <Select
            size="small"
            value={card.kind}
            options={KIND_OPTIONS}
            style={{ width: '100%' }}
            onChange={(kind) => onPatch({ kind })}
          />
        </div>
        <div className="sc-field">
          <label className="sc-field__label">{tf('标题')}</label>
          <Input
            size="small"
            value={card.title ?? ''}
            placeholder={tf('留空则不显示标题条')}
            maxLength={32}
            onChange={(e) => onPatch({ title: e.target.value })}
          />
        </div>
        {supportsText && (
          <div className="sc-field">
            <label className="sc-field__label">{tf('正文')}</label>
            <Input.TextArea
              size="small"
              autoSize={{ minRows: 2, maxRows: 5 }}
              value={card.text ?? ''}
              placeholder={tf('卡片正文')}
              onChange={(e) => onPatch({ text: e.target.value })}
            />
          </div>
        )}
      </div>

      <div className="sc-panel__section">
        <div className="sc-panel__title">{tf('位置（世界坐标 / 米）')}</div>
        {/* ★ 挂载（2026-11-08）：此前卡片**只能**是场景级，无法挂到设备上 ⇒ 挪动设备卡片不跟、
            用户以为"标注丢了"。这里补上唯一正确的入口：切换口径时保持世界坐标不变。 */}
        <div className="sc-field">
          <label className="sc-field__label">{tf('挂载')}</label>
          <Select
            size="small"
            value={card.instanceId ?? '__scene__'}
            options={mountOptions}
            style={{ width: '100%' }}
            onChange={changeMount}
          />
        </div>
        {/* ★ 没有这一块，卡片建完就只能待在"相机前方 5m"，永远挪不动 —— 编排等于残废。
            这里三个数值框直接写 anchor；挂实例的卡写的是**实例局部坐标**（与面板同口径）。 */}
        <div className="sc-field-row">
          {(['X', 'Y', 'Z'] as const).map((axis, i) => (
            <InputNumber
              key={axis}
              size="small"
              step={0.1}
              value={Number(card.anchor[i].toFixed(3))}
              addonBefore={axis}
              onChange={(v) => {
                if (v == null) return;
                const next = [...card.anchor] as [number, number, number];
                next[i] = Number(v);
                onPatch({ anchor: next });
              }}
              style={{ width: 104 }}
            />
          ))}
        </div>
        {card.instanceId && (
          <p className="sc-hint">{tf('该卡挂在实例上：坐标是**实例局部坐标**，移动设备时它会跟着走。')}</p>
        )}
      </div>

      <div className="sc-panel__section">
        <div className="sc-panel__title">{tf('版式')}</div>
        <div className="sc-field-row">
          <Tooltip title="恒定像素：不随距离缩放，这是'字永远清晰'的根">
            <label className="sc-field__label">尺寸(px)</label>
          </Tooltip>
          <InputNumber
            size="small" min={24} max={1200} step={8} value={card.sizePx.w}
            onChange={(v) => v != null && onPatch({ sizePx: { ...card.sizePx, w: Math.round(v) } })}
            addonAfter="宽"
            style={{ width: 120 }}
          />
          <InputNumber
            size="small" min={24} max={1200} step={8} value={card.sizePx.h}
            onChange={(v) => v != null && onPatch({ sizePx: { ...card.sizePx, h: Math.round(v) } })}
            addonAfter="高"
            style={{ width: 120 }}
          />
        </div>
        <div className="sc-field-row">
          <Tooltip title={tf('拥挤时谁先占位（越大越优先）')}>
            <label className="sc-field__label">{tf('优先级')}</label>
          </Tooltip>
          <InputNumber
            size="small" min={0} max={100} step={5} value={card.priority}
            onChange={(v) => v != null && onPatch({ priority: Math.round(v) })}
            style={{ width: 96 }}
          />
        </div>
        <div className="sc-field">
          <label className="sc-field__label">{tf('定位')}</label>
          <Segmented
            size="small"
            value={card.placement}
            options={[
              // ★ 2026-11-10（用户：挂模型的卡要贴墙固定，别跟镜头摇摆）：默认固定
              { value: 'world', label: tf('固定（贴墙）') },
              { value: 'billboard', label: tf('跟随镜头') },
              { value: 'screen-edge', label: tf('屏幕边缘') },
            ]}
            onChange={(v) => onPatch({ placement: v as OverlayPlacement })}
          />
        </div>
        <div className="sc-field">
          <label className="sc-field__label">{tf('被挡时')}</label>
          <Segmented
            size="small"
            value={card.occlusion}
            options={[
              { value: 'dim', label: tf('淡显') },
              { value: 'hide', label: tf('收起') },
              { value: 'none', label: tf('不动') },
            ]}
            onChange={(v) => onPatch({ occlusion: v as OverlayOcclusion })}
          />
        </div>
        <p className="sc-hint">
          遮挡只对真实网格/墙体/设备包围盒生效；纯点云不写深度，挡不住卡片（物理边界）。
        </p>
      </div>

      {isGauge && (
        <div className="sc-panel__section">
          <div className="sc-panel__title">{tf('读数')}</div>
          <div className="sc-field-row">
            <label className="sc-field__label">{tf('单位')}</label>
            <Input
              size="small" value={card.unit ?? ''} placeholder="℃ / % / t" maxLength={8}
              onChange={(e) => onPatch({ unit: e.target.value })}
              style={{ width: 120 }}
            />
          </div>
          <div className="sc-field-row">
            <Tooltip title={tf('达到注意值变琥珀、达到异常值变红')}>
              <label className="sc-field__label">{tf('阈值')}</label>
            </Tooltip>
            <InputNumber
              size="small" value={card.content?.thresholds?.[0]}
              placeholder={tf('注意')}
              onChange={(v) => v != null && onPatch({
                content: { ...(card.content ?? {}), thresholds: [v, card.content?.thresholds?.[1] ?? v] },
              })}
              style={{ width: 92 }}
            />
            <InputNumber
              size="small" value={card.content?.thresholds?.[1]}
              placeholder={tf('异常')}
              onChange={(v) => v != null && onPatch({
                content: { ...(card.content ?? {}), thresholds: [card.content?.thresholds?.[0] ?? v, v] },
              })}
              style={{ width: 92 }}
            />
          </div>
        </div>
      )}

      {isTableish && (
        <div className="sc-panel__section">
          <div className="sc-panel__title">{tf('内容行')}</div>
          <Input.TextArea
            size="small"
            autoSize={{ minRows: 4, maxRows: 12 }}
            value={rowsText}
            placeholder={'序号 | 点检标准名称 | 设备名称 | 状态\n1 | 辊道电机异音检查 | R2后侧导辊 | 正常'}
            onChange={(e) => {
              const rows = e.target.value
                .split('\n')
                .map((line) => line.split('|').map((cell) => cell.trim()))
                .filter((cells) => cells.some((c) => c))
                .map((cells) => ({ cells }));
              onPatch({ content: { ...(card.content ?? {}), rows } });
            }}
          />
          <p className="sc-hint">{tf('每行一条，列用竖线 | 分隔。状态列写「正常 / 注意 / 异常」会自动上四色胶囊。')}</p>
        </div>
      )}

      <p className="sc-hint">
        当前场景共 {total} 张卡（上限 240，单实例 ≤ {MAX_CARDS_PER_INSTANCE}）。
        {!card.text && !card.content && ' ⚠ 这张卡还没有内容/绑定：编辑器里可见，但发布时会被剔除（不进清单）。'}
      </p>
    </div>
  );
}
