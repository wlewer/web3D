/**
 * OutlinerPanel —— 图层树（设计稿 §5）
 *
 * 对标参考图 `left-看板图层.png`：树 + 搜索 + 显隐/锁定 + 拖拽排序。
 * 现状问题（旧 `AnnotationList`）：平铺列表、无分组维度、无拖拽排序。
 *
 * ★ 拖拽排序用开源 **@dnd-kit/sortable**（D3：禁自研），落库走既有
 *   `updateAnnotationUndo(id,{sortOrder})` + 同一 coalesceKey ⇒ 整次拖拽只压一条撤销。
 *
 * @date 2026-09-14
 */
import React, { useMemo, useState } from 'react';
import { Badge, Button, Empty, Input, Segmented, Space, Tag, Tooltip } from 'antd';
import {
  DeleteOutlined, EyeInvisibleOutlined, EyeOutlined, HolderOutlined,
  LockOutlined, SearchOutlined, UnlockOutlined,
} from '@ant-design/icons';
import {
  DndContext, closestCenter, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useEditorStore } from '@/components/3d/annotations/editor/editorStore';
import { getAnnotationType } from '@/components/3d/annotations/annotationTypeSchema';
import { getDataset } from '@/components/3d/annotations/dataset/datasetRegistry';
import type { ExtendedAnnotation } from '@/components/3d/annotations/editor/editorTypes';
import { useAlertStore } from '../alert/alertStore';
import { useShallow } from 'zustand/react/shallow';

type GroupBy = '数据集' | '类型' | '分类' | '平坦';
/** ★ 数据优先：默认按「数据集」分组（设计稿 §5.2） */
const GROUP_OPTIONS = ['数据集', '类型', '分类', '平坦'] as const;

/** 排序键：优先 sortOrder，其次数组下标（保持与画布/编号一致） */
const orderOf = (a: ExtendedAnnotation, idx: number) => (typeof a.sortOrder === 'number' ? a.sortOrder : 10000 + idx);

const OutlinerRow: React.FC<{ ann: ExtendedAnnotation; isZh: boolean }> = ({ ann, isZh }) => {
  const { selectedIds, setSelectedIds, hoveredId, setHoveredId, focusAnnotation, updateAnnotationUndo } =
    useEditorStore(useShallow((s) => ({
      selectedIds: s.selectedIds,
      setSelectedIds: s.setSelectedIds,
      hoveredId: s.hoveredId,
      setHoveredId: s.setHoveredId,
      focusAnnotation: s.focusAnnotation,
      updateAnnotationUndo: s.updateAnnotationUndo,
    })));

  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: ann.id });
  const schema = getAnnotationType(ann.type);
  const selected = selectedIds.has(ann.id);
  const title = ann.title || (isZh ? '未命名' : 'Untitled');
  const locked = !!ann.locked;
  /** ★ 告警态（数据越阈值）——由 AlertBridge 订阅事件写入 */
  const alerted = useAlertStore((s) => !!s.alerts[ann.id]);
  const dsName = getDataset(ann.datasetId)?.name;

  const onClick = (e: React.MouseEvent) => {
    if (e.ctrlKey || e.metaKey) {
      const next = new Set(selectedIds);
      if (next.has(ann.id)) next.delete(ann.id); else next.add(ann.id);
      setSelectedIds(next);
    } else {
      setSelectedIds(new Set([ann.id]));
      focusAnnotation(ann);
    }
  };

  return (
    <div
      ref={setNodeRef}
      className={`aev2-row${selected ? ' is-selected' : ''}${hoveredId === ann.id ? ' is-hovered' : ''}${isDragging ? ' is-dragging' : ''}${alerted ? ' is-alert' : ''}`}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      onClick={onClick}
      onMouseEnter={() => setHoveredId(ann.id)}
      onMouseLeave={() => setHoveredId(null)}
    >
      {/* 拖拽把柄：仅此图标可拖，避免与点击选中冲突 */}
      <span className="aev2-row__handle" {...attributes} {...listeners} onClick={(e) => e.stopPropagation()}>
        <HolderOutlined />
      </span>
      <span className="aev2-row__icon">{schema?.tool.icon || '📍'}</span>
      <div className="aev2-row__main">
        <div className="aev2-row__title" title={title}>{title}</div>
        <div className="aev2-row__sub">
          <Tag bordered={false} style={{ marginInlineEnd: 4, fontSize: 10, lineHeight: '14px', padding: '0 4px' }}>
            {schema ? (isZh ? schema.tool.labelZh : schema.tool.labelEn) : ann.type}
          </Tag>
          {dsName && <span className="aev2-row__ds">{dsName}</span>}
          {ann.category && <span className="aev2-row__cat">{ann.category}</span>}
          {alerted && <span className="aev2-row__alert" title={isZh ? '数据越阈值' : 'Over threshold'}>⚠</span>}
          {typeof ann.level === 'number' && ann.level > 0 && <span className="aev2-row__lv">L{ann.level}</span>}
        </div>
      </div>
      <Space size={0} className="aev2-row__ops">
        <Tooltip title={ann.visible === false ? (isZh ? '显示' : 'Show') : (isZh ? '隐藏' : 'Hide')}>
          <Button
            type="text" size="small"
            icon={ann.visible === false ? <EyeInvisibleOutlined /> : <EyeOutlined />}
            onClick={(e) => { e.stopPropagation(); updateAnnotationUndo(ann.id, { visible: ann.visible === false }); }}
          />
        </Tooltip>
        <Tooltip title={locked ? (isZh ? '解锁' : 'Unlock') : (isZh ? '锁定（禁止改数据）' : 'Lock')}>
          <Button
            type="text" size="small" danger={locked}
            icon={locked ? <LockOutlined /> : <UnlockOutlined />}
            onClick={(e) => { e.stopPropagation(); updateAnnotationUndo(ann.id, { locked: !locked }); }}
          />
        </Tooltip>
      </Space>
    </div>
  );
};

export const OutlinerPanel: React.FC = () => {
  const { annotations, isZh, selectedIds, setSelectedIds, batchUpdateAnnotations, deleteSelected, editable } =
    useEditorStore(useShallow((s) => ({
      annotations: s.annotations,
      isZh: s.isZh,
      selectedIds: s.selectedIds,
      setSelectedIds: s.setSelectedIds,
      batchUpdateAnnotations: s.batchUpdateAnnotations,
      deleteSelected: s.deleteSelected,
      editable: s.editable,
    })));

  const [keyword, setKeyword] = useState('');
  /** ★ 默认按数据集分组（数据优先，设计稿 §5.2） */
  const [groupBy, setGroupBy] = useState<GroupBy>('数据集');

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  /** 排序 + 过滤 */
  const sorted = useMemo(
    () => annotations
      .map((a, i) => ({ a, k: orderOf(a, i) }))
      .sort((x, y) => x.k - y.k)
      .map((x) => x.a),
    [annotations],
  );

  const filtered = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    if (!q) return sorted;
    return sorted.filter((a) => [a.title, a.subtitle, a.description, a.category, ...(a.tags || [])]
      .filter(Boolean).some((v) => String(v).toLowerCase().includes(q)));
  }, [sorted, keyword]);

  /** 分组（类型 / 分类 / 平坦） */
  const groups = useMemo(() => {
    if (groupBy === '平坦') return [{ key: isZh ? '全部标注' : 'All', items: filtered }];
    const map = new Map<string, ExtendedAnnotation[]>();
    filtered.forEach((a) => {
      const schema = getAnnotationType(a.type);
      const key: string = groupBy === '类型'
        ? (schema ? (isZh ? schema.tool.labelZh : schema.tool.labelEn) : String(a.type || (isZh ? '未知' : 'Unknown')))
        : groupBy === '数据集'
          ? (getDataset(a.datasetId)?.name || (isZh ? '未绑定数据' : 'No dataset'))
          : (a.category || (isZh ? '未分类' : 'Uncategorized'));
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(a);
    });
    return Array.from(map.entries()).map(([key, items]) => ({ key, items }));
  }, [filtered, groupBy, isZh]);

  /** 拖拽结束：在该组内重排 → 回写 sortOrder（同一 coalesceKey = 一条撤销） */
  const onDragEnd = (e: DragEndEvent, items: ExtendedAnnotation[]) => {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const ids = items.map((i) => i.id);
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    const next = arrayMove(items, from, to);
    // 只回写顺序发生变化的项（从 min(from,to) 起），避免全量写库
    const start = Math.min(from, to);
    for (let i = start; i < next.length; i += 1) {
      if (next[i].sortOrder === i) continue;
      useEditorStore.getState().updateAnnotationUndo(next[i].id, { sortOrder: i }, 'outliner-reorder');
    }
  };

  return (
    <div className="aev2-outliner">
      <div className="aev2-panel__head">
        <span className="aev2-panel__title">{isZh ? '图层树' : 'Layers'}</span>
        <Badge count={annotations.length} showZero color="#8c8c8c" />
      </div>

      <div className="aev2-outliner__tools">
        <Input
          size="small" allowClear prefix={<SearchOutlined />}
          placeholder={isZh ? '搜索标题/描述/分类/标签' : 'Search…'}
          value={keyword} onChange={(e) => setKeyword(e.target.value)}
        />
        <Segmented
          size="small" block value={groupBy} options={[...GROUP_OPTIONS]}
          onChange={(v) => setGroupBy(v as GroupBy)}
        />
      </div>

      <div className="aev2-outliner__list">
        {filtered.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={<span className="aev2-hint">{keyword ? (isZh ? '无匹配结果' : 'No match') : (isZh ? '暂无标注：选中工具后点击模型表面' : 'No annotations yet')}</span>}
          />
        ) : (
          groups.map((g) => (
            <div key={g.key} className="aev2-group">
              <div className="aev2-group__head">
                <span>{g.key}</span>
                <span className="aev2-group__count">{g.items.length}</span>
              </div>
              <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={(e) => onDragEnd(e, g.items)}>
                <SortableContext items={g.items.map((i) => i.id)} strategy={verticalListSortingStrategy}>
                  {g.items.map((a) => <OutlinerRow key={a.id} ann={a} isZh={isZh} />)}
                </SortableContext>
              </DndContext>
            </div>
          ))
        )}
      </div>

      {/* 批量条：仅多选时出现（设计稿 §5 批量操作） */}
      {selectedIds.size > 1 && (
        <div className="aev2-batchbar">
          <span className="aev2-batchbar__count">{isZh ? `已选 ${selectedIds.size}` : `${selectedIds.size} selected`}</span>
          <Space size={2}>
            <Tooltip title={isZh ? '显示' : 'Show'}>
              <Button size="small" type="text" disabled={!editable}
                onClick={() => batchUpdateAnnotations([...selectedIds], { visible: true })}>👁</Button>
            </Tooltip>
            <Tooltip title={isZh ? '隐藏' : 'Hide'}>
              <Button size="small" type="text" disabled={!editable}
                onClick={() => batchUpdateAnnotations([...selectedIds], { visible: false })}>🚫</Button>
            </Tooltip>
            <Tooltip title={isZh ? '锁定' : 'Lock'}>
              <Button size="small" type="text" disabled={!editable}
                onClick={() => batchUpdateAnnotations([...selectedIds], { locked: true })}>🔒</Button>
            </Tooltip>
            <Tooltip title={isZh ? '解锁' : 'Unlock'}>
              <Button size="small" type="text" disabled={!editable}
                onClick={() => batchUpdateAnnotations([...selectedIds], { locked: false })}>🔓</Button>
            </Tooltip>
            <Tooltip title={isZh ? '删除' : 'Delete'}>
              <Button size="small" type="text" danger icon={<DeleteOutlined />}
                onClick={() => deleteSelected()} />
            </Tooltip>
            <Button size="small" type="link" onClick={() => setSelectedIds(new Set())}>
              {isZh ? '清空' : 'Clear'}
            </Button>
          </Space>
        </div>
      )}
    </div>
  );
};
