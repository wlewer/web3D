/**
 * 场景装配清单：底模（锁定为世界原点）· 商品实例 · 已装配的模板引用
 * —— 设计依据：OK编辑器核心设计 §3.2 上半部分
 *
 * ★ 交互纪律：
 *   点「底模」只切换右栏内容，**不摘画布 Gizmo**（与旧版 selectBaseModel 同义）；
 *   点实例 = 选中并定位；只有命中画布绝对空白才取消选中（判定在画布内核里）。
 */
import { useState } from 'react';
import { message } from 'antd';
import { useComposer } from '../../scene-composer/store';
import { ROOM_SELECTION_ID } from '../../scene-composer/types';
import { IconBtn, Ic } from './icons';
import { tf } from '@/i18n/dict';

interface Props {
  selectedPanelId: string | null;
  onSelectPanel: (id: string | null) => void;
  /** 选中的浮层标签卡（右栏切到卡片属性；与面板互斥） */
  selectedCardId: string | null;
  onSelectCard: (id: string | null) => void;
  /** 聚焦到某个实例（镜头飞到 +2.2,+0.8,+2.2）—— 解决「模型跑出画面找不到」 */
  onFocusInstance: (instanceId: string) => void;
  /** 底模是否锁定为世界基准（true = 不可移动，避免误拖） */
  roomLocked: boolean;
  /** 切换底模锁定（解锁后可纠偏：扫描歪了/倒立时用移动·旋转·缩放工具摆正） */
  onToggleRoomLock: (locked: boolean) => void;
  /** 打开模型库选底模（空场景的主入口；已有底模时用于更换） */
  onPickRoom: () => void;
  /** ★ 2026-11-09：只渲染其中一份（左栏按"空间/标注"分弹框展示，避免一条长面板） */
  part?: 'all' | 'models' | 'refs';
  /** 「模型实例」加号：从模型库挑一个模型落成实例 */
  onAddInstance?: () => void;
}

const CARD_LABEL: Record<string, string> = {
  gauge: '圆牌', kpi: '指标卡', table: '项次表', entity: '设备属性',
  sop: 'SOP', reminder: '提醒', alert: '警示', text: tf('文字'),
};

const PANEL_LABEL: Record<string, string> = {
  kpi: '指标', line: '折线', table: '表格', status: '状态',
  image: '海报', video: '视频', sign: '展签',
};

function fileName(url?: string | null) {
  if (!url) return '未选择底模';
  const s = url.split('?')[0].split('/').pop() || url;
  return decodeURIComponent(s);
}

export function SceneTreePanel({ selectedPanelId, onSelectPanel, selectedCardId, onSelectCard, onFocusInstance, roomLocked, onToggleRoomLock, onPickRoom, part = 'all', onAddInstance }: Props) {
  const { doc, selectedId, select, removeInstance, removePanel, removeCard, loading, selectedIds, toggleSelected, duplicateInstances, removeInstances, clearSelection, lockedIds, toggleLocked, hiddenIds, toggleHidden, hideInstances, isolateInstances, showAllInstances } = useComposer();
  const [openList, setOpenList] = useState(true);
  const [openRefs, setOpenRefs] = useState(true);

  const cards = doc.data?.cards ?? [];
  const panels = doc.panels ?? [];
  /** 底模被选中（画布 Gizmo 挂点 = 底模 wrapper；锁定态画布不给 Gizmo） */
  const baseSelected = selectedId === ROOM_SELECTION_ID;

  /**
   * ★ 两类对象必须分栏，不能混在一串里（用户反馈「左边模型列表和展签点位挤在一起」）：
   *   ① 展签 / 点位：轻量标注（sign 面板 + 全部浮层卡片），挂实例、随设备走；
   *   ② 面板 / 媒体：承载内容与数据（海报 image / 视频 video / 状态·指标·折线·表格）。
   *   分组依据是「它是不是一块内容载体」，与渲染通道无关，所以不会出现同一项两边都列。
   */
  const signPoints = [
    ...panels.filter((p) => p.component === 'sign').map((p) => ({ id: p.id, kind: 'sign' as const, title: p.title || '未命名展签', tag: '展签', panelId: p.id, cardId: null })),
    ...cards.map((c) => ({ id: c.id, kind: (c.kind === 'gauge' ? 'gauge' : 'card') as 'gauge' | 'card', title: c.title || '未命名卡片', tag: CARD_LABEL[c.kind] || c.kind, panelId: null, cardId: c.id })),
  ];
  const contentPanels = panels
    .filter((p) => p.component !== 'sign')
    .map((p) => ({ id: p.id, kind: p.component as 'image' | 'video' | 'status' | 'kpi' | 'line' | 'table', title: p.title || '未命名面板', tag: PANEL_LABEL[p.component] || p.component, panelId: p.id, cardId: null }));

  return (
    <>
      {part !== 'refs' && (
      <section className="sp-sec" id="sp-sec-tree">
        <div
          className="sp-sec__hd"
          role="button"
          tabIndex={0}
          data-collapsed={openList ? '0' : '1'}
          onClick={() => setOpenList((v) => !v)}
          onKeyDown={(e) => { if (e.key === 'Enter') setOpenList((v) => !v); }}
        >
          <span className="sp-sec__ico"><Ic name="box" size={13} /></span>
          空间与模型
          <span className="sp-sec__n">{doc.instances.length} 件</span>
          <button
            type="button"
            className="sp-sec__plus"
            title={tf('从模型库选择 / 更换空间底模')}
            onClick={(e) => { e.stopPropagation(); onPickRoom(); }}
          >+</button>
          <span className="sp-sec__arr">▼</span>
        </div>

        <div className="sp-sec__bd" hidden={!openList}>
          {/* 底模：世界坐标系的唯一原点；选中后可在锁定/解锁之间切换（纠偏） */}
          <div
            className="sp-row sp-row--base"
            aria-selected={baseSelected}
            data-locked={roomLocked ? '1' : '0'}
            title={roomLocked
              ? '底模锁定为世界原点（防误拖）。点右侧「锁定」解锁后可移动/旋转/缩放纠偏'
              : '底模已解锁：用底部移动(W)·旋转(E)·缩放(R) 纠偏，完成后再点「已解锁」锁回'}
            onClick={() => { onSelectPanel(null); select(ROOM_SELECTION_ID, 'idle'); }}
          >
            <span className="sp-row__lock"><Ic name={roomLocked ? 'lock' : 'key'} size={13} /></span>
            <span className="sp-row__name">{tf('空间底模（世界原点）')}</span>
            {doc.room?.model ? (
              <button
                type="button"
                className={`sp-row__tag sp-row__tag--lock sp-lockbtn${roomLocked ? '' : ' is-unlocked'}`}
                title={roomLocked ? '解锁后可纠偏（完成建议锁回，防误拖漂移）' : '重新锁定为世界基准（推荐）'}
                aria-pressed={!roomLocked}
                onClick={(e) => { e.stopPropagation(); onToggleRoomLock(!roomLocked); }}
              >
                {roomLocked ? '锁定' : '已解锁'}
              </button>
            ) : (
              <button
                type="button"
                className="sp-row__tag sp-pickroom"
                title={tf('从模型库选择空间底模')}
                onClick={(e) => { e.stopPropagation(); onPickRoom(); }}
              >
                选择底模
              </button>
            )}
          </div>
          <p className="sp-row__meta" title={doc.room?.model.url || ''}>
            {loading ? '载入中…' : fileName(doc.room?.model.url)}
          </p>

          {/* 商品实例：与下方标注/面板分栏（图标 + 统计），一眼区分「模型」与「点位」 */}
          <div className="sp-subhd">
            <Ic name="target" size={12} />
            模型实例
            <span className="sp-subhd__n">{doc.instances.length}</span>
            {hiddenIds.length > 0 && (
              <button
                type="button"
                className="sp-chipbtn"
                style={{ height: 22, padding: '0 7px', fontSize: 11 }}
                title={tf('恢复显示全部实例')}
                onClick={(e) => { e.stopPropagation(); showAllInstances(); }}
              >{tf('显示全部')} {hiddenIds.length}</button>
            )}
            <button
              type="button"
              className="sp-subhd__plus"
              title={tf('从模型库选择模型，添加为实例')}
              onClick={(e) => { e.stopPropagation(); onAddInstance?.(); }}
            >+</button>
          </div>
          {selectedIds.length > 1 && (
            <div className="sp-batch">
              <span title={tf('方向键移动 · [ ] 旋转 · - = 缩放')}>{tf('已选')} <b>{selectedIds.length}</b></span>
              <button type="button" className="sp-chipbtn" onClick={() => {
                duplicateInstances(selectedIds);
                message.success(`${tf('已复制')} ${selectedIds.length} ${tf('个实例')}`);
              }}>{tf('复制')}</button>
              <button
                type="button" className="sp-chipbtn"
                style={{ color: 'var(--sp-danger, #ef4444)' }}
                onClick={() => {
                  removeInstances(selectedIds);
                  message.success(`${tf('已删除')} ${selectedIds.length} ${tf('个实例')}（Ctrl+Z 可撤销）`);
                }}
              >{tf('删除')}</button>
              <button type="button" className="sp-chipbtn" onClick={clearSelection}>{tf('取消')}</button>
              <button type="button" className="sp-chipbtn" onClick={() => hideInstances(selectedIds)}>{tf('隐藏')}</button>
              <button type="button" className="sp-chipbtn" onClick={() => isolateInstances(selectedIds)}>{tf('只看')}</button>
            </div>
          )}
          {doc.instances.map((inst) => (
            <div
              key={inst.instanceId}
              className={`sp-row${selectedIds.includes(inst.instanceId) ? ' is-batch' : ''}${lockedIds.includes(inst.instanceId) ? ' is-locked' : ''}${hiddenIds.includes(inst.instanceId) ? ' is-hidden' : ''}`}
              aria-selected={selectedId === inst.instanceId}
              onClick={() => { onSelectPanel(null); select(inst.instanceId, 'list'); onFocusInstance(inst.instanceId); }}
              title={`${inst.alias}${lockedIds.includes(inst.instanceId) ? '（已锁定）' : ''}${hiddenIds.includes(inst.instanceId) ? '（已隐藏）' : ''}\n位置 ${inst.transform.position.map((v) => v.toFixed(2)).join(', ')}\n距世界原点 ${Math.hypot(...inst.transform.position).toFixed(1)} m（F 聚焦 / 双击行）`}
              onDoubleClick={() => onFocusInstance(inst.instanceId)}
            >
              <button
                type="button"
                className={`sp-row__check${selectedIds.includes(inst.instanceId) ? ' is-on' : ''}`}
                aria-pressed={selectedIds.includes(inst.instanceId)}
                aria-label={tf('加入批量选择')}
                title={tf('批量选择（勾选后可批量复制/删除，方向键整体微调）')}
                onClick={(e) => { e.stopPropagation(); onSelectPanel(null); onSelectCard(null); toggleSelected(inst.instanceId); }}
              />
              <span className="sp-row__ico"><Ic name="box" size={13} /></span>
              <span className="sp-row__name">{inst.alias || '未命名实例'}</span>
              <span className="sp-row__tag">{inst.model.format || 'model'}</span>
              <span className="sp-row__acts">
                <IconBtn
                  name="eye"
                  label={hiddenIds.includes(inst.instanceId) ? tf('显示该实例') : tf('隐藏该实例（仅编辑器）')}
                  onClick={(e) => { e.stopPropagation(); toggleHidden(inst.instanceId); }}
                />
                <IconBtn
                  name={lockedIds.includes(inst.instanceId) ? 'lock' : 'key'}
                  label={lockedIds.includes(inst.instanceId) ? tf('解锁（允许移动）') : tf('锁定（防误拖，不进文档）')}
                  onClick={(e) => { e.stopPropagation(); toggleLocked(inst.instanceId); }}
                />
                <IconBtn
                  name="target"
                  label={tf('聚焦到它（F）')}
                  onClick={(e) => { e.stopPropagation(); onFocusInstance(inst.instanceId); }}
                />
                <IconBtn
                  name="trash"
                  label={tf('从场景移除')}
                  tone="danger"
                  onClick={(e) => { e.stopPropagation(); removeInstance(inst.instanceId); }}
                />
              </span>
            </div>
          ))}
        </div>
      </section>
      )}

      {part !== 'models' && (
      <section className="sp-sec" id="sp-sec-refs">
        <div
          className="sp-sec__hd"
          role="button"
          tabIndex={0}
          data-collapsed={openRefs ? '0' : '1'}
          onClick={() => setOpenRefs((v) => !v)}
          onKeyDown={(e) => { if (e.key === 'Enter') setOpenRefs((v) => !v); }}
        >
          <span className="sp-sec__ico"><Ic name="pin" size={13} /></span>
          标注与面板
          <span className="sp-sec__n">{panels.length + cards.length} 项</span>
          <span className="sp-sec__arr">▼</span>
        </div>

        <div className="sp-sec__bd" hidden={!openRefs}>
          {/* ① 展签 / 点位（轻标注，挂在设备上） */}
          {signPoints.length > 0 && (
            <>
              <div className="sp-subhd sp-subhd--tight">
                <Ic name="sign" size={12} />
                展签 · 点位
                <span className="sp-subhd__n">{signPoints.length}</span>
              </div>
              {signPoints.map((it) => (
                <div
                  key={it.id}
                  className="sp-row"
                  aria-selected={it.panelId ? selectedPanelId === it.panelId : it.cardId ? selectedCardId === it.cardId : false}
                  onClick={() => {
                    select(null, 'idle');
                    if (it.panelId) onSelectPanel(it.panelId);
                    else if (it.cardId) onSelectCard(it.cardId);
                  }}
                >
                  <span className="sp-row__ico"><Ic name={ic(it.kind)} size={13} /></span>
                  <span className="sp-row__name">{it.title}</span>
                  <span className="sp-row__tag">{it.tag}</span>
                  <span className="sp-row__acts">
                    <IconBtn
                      name="trash"
                      label={tf('移除该项')}
                      tone="danger"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (it.panelId) removePanel(it.panelId);
                        if (it.cardId) removeCard(it.cardId);
                      }}
                    />
                  </span>
                </div>
              ))}
            </>
          )}

          {/* ② 面板 / 媒体（承载内容与数据） */}
          {contentPanels.length > 0 && (
            <>
              <div className="sp-subhd sp-subhd--tight">
                <Ic name="layers" size={12} />
                面板 · 媒体
                <span className="sp-subhd__n">{contentPanels.length}</span>
              </div>
              {contentPanels.map((it) => (
                <div
                  key={it.id}
                  className="sp-row"
                  aria-selected={selectedPanelId === it.panelId}
                  onClick={() => { select(null, 'idle'); onSelectPanel(it.panelId); }}
                >
                  <span className="sp-row__ico"><Ic name={ic(it.kind)} size={13} /></span>
                  <span className="sp-row__name">{it.title}</span>
                  <span className="sp-row__tag">{it.tag}</span>
                  <span className="sp-row__acts">
                    <IconBtn
                      name="trash"
                      label={tf('移除该面板')}
                      tone="danger"
                      onClick={(e) => { e.stopPropagation(); if (it.panelId) removePanel(it.panelId); }}
                    />
                  </span>
                </div>
              ))}
            </>
          )}
        </div>
      </section>
      )}
    </>
  );
}

/** 行图标：同类不同形，扫一眼就知道是"模型 / 点位 / 媒体 / 数据" */
function ic(kind: string) {
  if (kind === 'image') return 'image' as const;
  if (kind === 'video') return 'video' as const;
  if (kind === 'sign') return 'sign' as const;
  if (kind === 'gauge' || kind === 'card') return 'pin' as const;
  return 'chart' as const;
}
