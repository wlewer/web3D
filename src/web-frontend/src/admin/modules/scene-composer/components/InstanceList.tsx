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
 * 删除类动作一律二次确认（项目 L0 防护原则：防误删）。
 *
 * @date 2026-09-11
 */
import { Button, Empty, Popconfirm, Space, Tag, Tooltip } from 'antd';
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  DeleteOutlined,
  HomeOutlined,
  PictureOutlined,
  PlusOutlined,
  SwapOutlined,
  ToolOutlined,
} from '@ant-design/icons';
import { useComposer } from '../store';
import { formatBadgeOf } from '../format';
import { ROOM_SELECTION_ID } from '../types';

interface Props {
  onOpenRoomPicker: () => void;
  onOpenModelPicker: () => void;
  /**
   * ★ 已用「落点」工具在画布点选了落点（草稿）：在「添加商品」旁给出确认提示，
   *   让用户知道下一个商品会落到那个点，而不是又"随便乱跑"。
   */
  hasPendingDrop?: boolean;
}

export function InstanceList({ onOpenRoomPicker, onOpenModelPicker, hasPendingDrop = false }: Props) {
  const {
    doc,
    selectedId,
    select,
    setRoom,
    setRoomOverrideTransform,
    removeInstance,
    reorderInstance,
  } = useComposer();

  return (
    <div className="sc-panel">
      {/* ── 空间底模（v2 简化：名字 + 3DGS 标识 + 两个图标操作，去掉拥挤的按钮/标签行）── */}
      <div className="sc-panel__section">
        <div className="sc-panel__title">
          空间底模
          <Tooltip title={doc.room ? '更换空间底模' : '从模型库选择空间底模'}>
            <Button type="text" size="small" icon={<SwapOutlined />} onClick={onOpenRoomPicker} />
          </Tooltip>
        </div>
        {doc.room ? (
          <div
            className={`sc-roomcard${selectedId === ROOM_SELECTION_ID ? ' is-active' : ''}`}
            onClick={() => select(ROOM_SELECTION_ID, 'list')}
          >
            <div className="sc-roomcard__thumb">
              {doc.room.model.thumbnail ? (
                <img src={doc.room.model.thumbnail} alt="" />
              ) : (
                <HomeOutlined />
              )}
            </div>
            <div className="sc-roomcard__meta">
              <div className="sc-roomcard__name" title={doc.room.model.name}>
                {doc.room.model.name}
              </div>
              <span className="sc-roomcard__badge">{formatBadgeOf(doc.room.model)}</span>
            </div>
            <div className="sc-roomcard__ops">
              {(() => {
                const r = doc.room;
                if (!r) return null;
                return (
                  <Tooltip title={r.overrideTransform ? '已纠正朝向（点击撤销）' : '模型倒立？点击纠正（绕 X 翻转 180°，仅本场景生效）'}>
                    <Button
                      type={r.overrideTransform ? 'primary' : 'text'}
                      size="small"
                      icon={<ToolOutlined />}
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
                title="移除空间底模？"
                description="移除后中栏不再渲染空间，商品实例与热点数据仍保留。"
                okText="移除"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                onConfirm={() => setRoom(null)}
              >
                <Tooltip title="移除空间底模">
                  <Button type="text" size="small" danger icon={<DeleteOutlined />} />
                </Tooltip>
              </Popconfirm>
            </div>
          </div>
        ) : (
          <div className="sc-roomcard sc-roomcard--empty" onClick={onOpenRoomPicker}>
            <HomeOutlined /> 从模型库选一个空间底模（sog / splat / spz / glb 均可）
          </div>
        )}
      </div>

      {/* ── 商品实例 ── */}
      <div className="sc-panel__section sc-panel__section--grow">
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
                  onClick={() => select(inst.instanceId, 'list')}
                >
                  <div className="sc-institem__seq">{String(idx + 1).padStart(2, '0')}</div>
                  <div className="sc-institem__thumb">
                    {inst.model.thumbnail ? (
                      <img src={inst.model.thumbnail} alt="" />
                    ) : (
                      <PictureOutlined />
                    )}
                  </div>
                  <div className="sc-institem__body">
                    <div className="sc-institem__name" title={inst.alias}>
                      {inst.alias}
                    </div>
                    {/* 状态行只留补充信息（编号已由左侧徽标表达，不再重复文字） */}
                    <div className="sc-institem__meta">
                      <span>{inst.notes.length} 处标注</span>
                      {inst.fit.autoScaled && (
                        <>
                          <span className="sc-institem__meta-dot">·</span>
                          <span>实高已校</span>
                        </>
                      )}
                    </div>
                  </div>
                  <Space size={0} className="sc-institem__ops">
                    <Tooltip title="上移（影响编号顺序）">
                      <Button
                        type="text"
                        size="small"
                        disabled={idx === 0}
                        icon={<ArrowUpOutlined />}
                        onClick={(e) => {
                          e.stopPropagation();
                          reorderInstance(inst.instanceId, -1);
                        }}
                      />
                    </Tooltip>
                    <Tooltip title="下移（影响编号顺序）">
                      <Button
                        type="text"
                        size="small"
                        disabled={idx === doc.instances.length - 1}
                        icon={<ArrowDownOutlined />}
                        onClick={(e) => {
                          e.stopPropagation();
                          reorderInstance(inst.instanceId, 1);
                        }}
                      />
                    </Tooltip>
                    <Popconfirm
                      title={`删除「${inst.alias}」？`}
                      description="该实例的摆放与全部热点/子标注会一并删除，可通过「撤销」恢复。"
                      okText="删除"
                      cancelText="取消"
                      okButtonProps={{ danger: true }}
                      onConfirm={() => removeInstance(inst.instanceId)}
                    >
                      <Button
                        type="text"
                        size="small"
                        danger
                        icon={<DeleteOutlined />}
                        onClick={(e) => e.stopPropagation()}
                      />
                    </Popconfirm>
                  </Space>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
