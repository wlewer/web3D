/**
 * InstanceList —— 左栏：空间底模 + 商品实例清单
 *
 * 命名纪律（2026-09-11 纠正）：承载实例的是**空间**（展厅/房间/户外场景皆可），
 * 故一律称「空间底模」；数据字段名沿用 `room`（后端契约 `scenes.room` 已定，不改）。
 *
 * 对应前台左栏卡片的数据来源（规格 §3 追踪表）：
 *   卡片主图 ← model.thumbnail / 别名 ← alias / 「N 处标注」← notes.length
 *   序号 ← hotspot.seq（本组件顺序即序号，改动后自动重排）
 *
 * 删除策略（2026-10-25 用户定稿）：条目级删除（商品实例）**直接删**、撤销栈兜底，不再弹确认框
 * （「可通过撤销恢复」→ 弹框没意义）；结构性删除（移除空间底模）保留二次确认（L0 防误删）。
 *
 * @date 2026-09-11
 */
import { Button, Dropdown, Empty, Popconfirm, Tag, Tooltip } from 'antd';
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  CopyOutlined,
  DeleteOutlined,
  HomeOutlined,
  LockOutlined,
  MoreOutlined,
  PictureOutlined,
  PlusOutlined,
  SwapOutlined,
  ToolOutlined,
  UnlockOutlined,
} from '@ant-design/icons';
import { useComposer } from '../store';
import { formatBadgeOf } from '../format';
import { ROOM_SELECTION_ID, type SceneCard, type SceneCardKind } from '../types';
import { SceneObjectList } from './SceneObjectList';
import { tf } from '@/i18n/dict';

interface Props {
  onOpenRoomPicker: () => void;
  onOpenModelPicker: () => void;
  /**
   * ★ 已用「落点」工具在画布点选了落点（草稿）：在「添加商品」旁给出确认提示，
   *   让用户知道下一个商品会落到那个点，而不是又"随便乱跑"。
   */
  hasPendingDrop?: boolean;
  /** 底模是否锁定为世界基准；左栏常驻锁/解锁入口，避免只能进 HUD 才发现 */
  roomLocked?: boolean;
  onToggleRoomLock?: () => void;
  selectedPanelId?: string | null;
  onSelectPanel?: (panelId: string) => void;
  /** 内容卡片（M2）——与面板并列的一等对象，直通大纲 */
  cards?: SceneCard[];
  selectedCardId?: string | null;
  onSelectCard?: (cardId: string) => void;
  onAddCard?: (kind: SceneCardKind) => void;
  onDeleteCard?: (cardId: string) => void;
  onLocatePanel?: (panelId: string) => void;
  onDeletePanel?: (panelId: string) => void;
  selectedWaypointId?: string | null;
  onSelectWaypoint?: (waypointId: string) => void;
}

export function InstanceList({
  onOpenRoomPicker,
  onOpenModelPicker,
  hasPendingDrop = false,
  roomLocked = true,
  onToggleRoomLock,
  selectedPanelId = null,
  onSelectPanel,
  onLocatePanel,
  onDeletePanel,
  cards = [],
  selectedCardId = null,
  onSelectCard,
  onAddCard,
  onDeleteCard,
  selectedWaypointId = null,
  onSelectWaypoint,
}: Props) {
  const {
    doc,
    selectedId,
    select,
    setRoom,
    setRoomOverrideTransform,
    removeInstance,
    duplicateInstance,
    removePanel,
    removeCard,
    reorderInstance,
  } = useComposer();

  return (
    <div className="sc-panel">
      {/* ── 空间底模（v2 简化：名字 + 3DGS 标识 + 两个图标操作，去掉拥挤的按钮/标签行）── */}
      <div className="sc-panel__section">
        <div className="sc-panel__title">
          空间底模
          <Tooltip title={doc.room ? '更换空间底模' : '从模型库选择空间底模'}>
            <Button
              type="text"
              size="small"
              icon={<SwapOutlined />}
              aria-label={doc.room ? '更换空间底模' : '选择空间底模'}
              onClick={onOpenRoomPicker}
            />
          </Tooltip>
        </div>
        {doc.room ? (
          <div
            className={`sc-roomcard${selectedId === ROOM_SELECTION_ID ? ' is-active' : ''}`}
          >
            <button
              type="button"
              className="sc-roomcard__main"
              onClick={() => select(ROOM_SELECTION_ID, 'list')}
              aria-current={selectedId === ROOM_SELECTION_ID ? 'true' : undefined}
              aria-label={`选择空间底模 ${doc.room.model.name}`}
            >
              <span className="sc-roomcard__thumb">
                {doc.room.model.thumbnail ? (
                  <img src={doc.room.model.thumbnail} alt="" />
                ) : (
                  <HomeOutlined aria-hidden="true" />
                )}
              </span>
              <span className="sc-roomcard__meta">
                <span className="sc-roomcard__name" title={doc.room.model.name}>
                  {doc.room.model.name}
                </span>
                <span className="sc-roomcard__badge">{formatBadgeOf(doc.room.model)}</span>
              </span>
            </button>
            <div className="sc-roomcard__ops">
              {onToggleRoomLock && (
                <Tooltip title={roomLocked ? '底模已锁定为世界基准（点击解锁调整）' : '底模已解锁（点击重新锁定）'}>
                  <Button
                    type="text"
                    size="small"
                    className={roomLocked ? 'sc-btn--room-locked' : 'sc-btn--room-unlocked'}
                    icon={roomLocked ? <LockOutlined /> : <UnlockOutlined />}
                    aria-label={roomLocked ? '解锁底模调整' : '锁定底模为世界基准'}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleRoomLock();
                    }}
                  />
                </Tooltip>
              )}
              {(() => {
                const r = doc.room;
                if (!r) return null;
                return (
                  <Tooltip title={r.overrideTransform ? '已纠正朝向（点击撤销）' : '模型倒立？点击纠正（绕 X 翻转 180°，仅本场景生效）'}>
                    {/* ★ 2026-10-25 蓝色按钮去魅（用户："这个蓝色按钮没啥用代表不了啥"）：
                        原 overrideTransform 为真时 type="primary" ⇒ 卡片上恒显一个蓝底主色按钮，
                        与旁边的删除图标并列、无文字，读者无法判断它是什么。功能保留（倒立纠正仍需可达），
                        但一律降级为 text 态："已纠正"状态改由 tooltip 与图标下的小勾表达。 */}
                    <Button
                      type="text"
                      size="small"
                      className={r.overrideTransform ? 'sc-btn--fixed-orient' : undefined}
                      icon={<ToolOutlined />}
                      aria-label={r.overrideTransform ? '撤销底模朝向纠正' : '纠正底模倒立朝向'}
                      onClick={() => {
                        if (r.overrideTransform) {
                          setRoomOverrideTransform(undefined);
                        } else {
                          // Spark Y 轴朝下约定 → 绕 X 轴转 π 纠正为正立
                          setRoomOverrideTransform({ rotation: [Math.PI, 0, 0], position: [0, 0, 0], scale: 1 });
                        }
                      }}
                    />
                  </Tooltip>
                );
              })()}
              <Popconfirm
                title={tf('移除空间底模？')}
                description={tf('移除后中栏不再渲染空间，商品实例与热点数据仍保留。')}
                okText="移除"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                onConfirm={() => setRoom(null)}
              >
                <Tooltip title={tf('移除空间底模')}>
                  <Button
                    type="text"
                    size="small"
                    danger
                    icon={<DeleteOutlined />}
                    aria-label={tf('移除空间底模')}
                  />
                </Tooltip>
              </Popconfirm>
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="sc-roomcard sc-roomcard--empty"
            onClick={onOpenRoomPicker}
          >
            <HomeOutlined aria-hidden="true" /> 从模型库选一个空间底模（sog / splat / spz / glb 均可）
          </button>
        )}
      </div>

      {/* ── 商品实例 ── */}
      <div className="sc-panel__section">
        <div className="sc-panel__title">
          商品实例
          <Tag>{doc.instances.length}</Tag>
          <Button type="primary" size="small" icon={<PlusOutlined />} onClick={onOpenModelPicker}>
            添加商品
          </Button>
        </div>

        {/* ★ 落点确认：用户已用「落点」工具点选了位置 → 明确告知下一个商品将落在该点，
            避免"设了落点却没提示"导致的困惑（这也是旧版"坐标乱跑"体验的另一半根因）。 */}
        {hasPendingDrop && (
          <div className="sc-hint sc-pendingdrop">
            ● 已指定落点：新增商品将落在你点击的位置（按 Esc 可取消）
          </div>
        )}

        {doc.instances.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <span style={{ fontSize: 12 }}>
                还没有商品。添加后可在中栏摆放、落编号
                <br />
                高斯（sog/splat/spz）与网格（glb/stl/obj）可混合放进同一空间
              </span>
            }
          />
        ) : (
          <div className="sc-instlist">
            {doc.instances.map((inst, idx) => {
              const active = inst.instanceId === selectedId;
              return (
                <div
                  key={inst.instanceId}
                  className={`sc-institem${active ? ' is-active' : ''}`}
                >
                  <button
                    type="button"
                    className="sc-institem__main"
                    onClick={() => select(inst.instanceId, 'list')}
                    aria-current={active ? 'true' : undefined}
                    aria-label={`选择商品 ${inst.alias}，编号 ${idx + 1}，${inst.notes.length} 处标注`}
                  >
                    <span className="sc-institem__seq" aria-hidden="true">{String(idx + 1).padStart(2, '0')}</span>
                    <span className="sc-institem__thumb">
                      {inst.model.thumbnail ? (
                        <img src={inst.model.thumbnail} alt="" />
                      ) : (
                        <PictureOutlined aria-hidden="true" />
                      )}
                    </span>
                    <span className="sc-institem__body">
                      <span className="sc-institem__name" title={inst.alias}>
                        {inst.alias}
                      </span>
                      {/* 状态行只留补充信息（编号已由左侧徽标表达，不再重复文字） */}
                      <span className="sc-institem__meta">
                        <span>{inst.notes.length} 处标注</span>
                        {inst.fit.autoScaled && (
                          <>
                            <span className="sc-institem__meta-dot">·</span>
                            <span>{tf('实高已校')}</span>
                          </>
                        )}
                      </span>
                    </span>
                  </button>
                  <span className="sc-institem__ops">
                    <Dropdown
                      trigger={['click']}
                      menu={{
                        items: [
                          { key: 'up', label: tf('上移（影响编号顺序）'), icon: <ArrowUpOutlined />, disabled: idx === 0 },
                          { key: 'down', label: tf('下移（影响编号顺序）'), icon: <ArrowDownOutlined />, disabled: idx === doc.instances.length - 1 },
                          { type: 'divider' as const },
                          { key: 'duplicate', label: tf('创建副本（Ctrl+D）'), icon: <CopyOutlined /> },
                          { key: 'delete', label: tf('删除（可撤销）'), icon: <DeleteOutlined />, danger: true },
                        ],
                        onClick: ({ key, domEvent }) => {
                          domEvent.stopPropagation();
                          if (key === 'up') reorderInstance(inst.instanceId, -1);
                          else if (key === 'down') reorderInstance(inst.instanceId, 1);
                          else if (key === 'duplicate') duplicateInstance(inst.instanceId);
                          else if (key === 'delete') removeInstance(inst.instanceId);
                        },
                      }}
                    >
                      <Button
                        type="text"
                        size="small"
                        icon={<MoreOutlined />}
                        aria-label={`${inst.alias} 的更多操作`}
                        onClick={(e) => e.stopPropagation()}
                      />
                    </Dropdown>
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <SceneObjectList
        cards={cards}
        selectedCardId={selectedCardId}
        onSelectCard={onSelectCard}
        onAddCard={onAddCard}
        onDeleteCard={onDeleteCard ?? removeCard}
        panels={doc.panels ?? []}
        selectedPanelId={selectedPanelId}
        onSelectPanel={onSelectPanel}
        onLocatePanel={onLocatePanel}
        onDeletePanel={onDeletePanel ?? removePanel}
        waypoints={doc.cruise.waypoints ?? []}
        selectedWaypointId={selectedWaypointId}
        onSelectWaypoint={onSelectWaypoint}
      />
    </div>
  );
}
