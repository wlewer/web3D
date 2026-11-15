/**
 * AnnotationList - 标注编辑器右侧标注列表
 *
 * ★ Phase 5：窗口化虚拟滚动——1000+ 标注时只渲染可视区行（固定行高 + 缓冲区）。
 *
 * ★ P0-6（规范 §5.5）：补齐列表管理能力——原实现只有"虚拟滚动 + 定位 + 单选"，
 *   而工具描述还**虚标**已支持筛选/批量（`toolConfig.ts` 旧注释）。本次补齐：
 *   - **搜索**：标题 / 副标题 / 类型 / id
 *   - **类型过滤**：选项来自 `annotationTypeSchema`（单一真源，不再写死清单）
 *   - **排序**：默认序 / 编号 / 类型 / 层级
 *   - **多选**：`Ctrl/Cmd+单击` 切换、`Shift+单击` 区间选择、全选 / 清空
 *   - **批量操作**：锁定 / 解锁 / 隐藏 / 显示 / 删除（删除按规范 §3.3 走 **F4 确认**）
 *   - **行内显隐与锁定**：改为**可点**切换（原为不可点文本，用户看得见改不了 → 违 L2）
 *   - 按 §11.2：只读态（S1）与 `locked` 行的写操作一律禁用并说明原因
 *   - 按 §5.5 可访问性：行改为 `role="option"` + `tabIndex` + Enter/Space 可触发
 *
 * @date 2026-08-24（S1 · 方案 A 重写）；2026-08-25（Phase 5 · 虚拟化）；2026-09-11（P0-6 列表管理）
 */
import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useEditorStore } from './editorStore';
import { useShallow } from 'zustand/react/shallow';
import { listAnnotationTypes } from '../annotationTypeSchema';
import { filterAndSortAnnotations } from './annotationListQuery';

/** 每行近似高度（px）——窗口化估算用 */
const ROW_HEIGHT = 66;
/** 可视区上下各预渲染行数（滚动缓冲，避免白闪） */
const BUFFER_ROWS = 8;

type SortKey = 'default' | 'number' | 'type' | 'level';

export const AnnotationList: React.FC = () => {
  const {
    isZh, annotations, selectedIds, editing,
    deleteAnnotation, deleteSelected, setSelectedIds, batchUpdateAnnotations,
    updateAnnotationUndo, setHoveredId, openEditModal, focusAnnotation,
    setActiveTool, startPick,
  } = useEditorStore(useShallow((s) => ({
    isZh: s.isZh, annotations: s.annotations, selectedIds: s.selectedIds, editing: s.editing,
    deleteAnnotation: s.deleteAnnotation, deleteSelected: s.deleteSelected, setSelectedIds: s.setSelectedIds,
    batchUpdateAnnotations: s.batchUpdateAnnotations, updateAnnotationUndo: s.updateAnnotationUndo,
    setHoveredId: s.setHoveredId, openEditModal: s.openEditModal, focusAnnotation: s.focusAnnotation,
    setActiveTool: s.setActiveTool, startPick: s.startPick,
  })));

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(400);

  // ★ P0-6：列表管理状态
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [sortKey, setSortKey] = useState<SortKey>('default');
  /** Shift 区间选择的锚点（上一次点击的行序号，作用于**过滤后**的数组） */
  const anchorRef = useRef<number | null>(null);

  // 容器可视高度（ResizeObserver 自适应）
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const measure = () => setViewH(el.clientHeight || 400);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const typeOptions = useMemo(() => listAnnotationTypes(), []);

  /** 过滤 + 排序后的结果（虚拟化的数据源；所有下标都相对**本数组**）
      ★ 逻辑抽到 `annotationListQuery.ts`（纯函数），便于单测（规范 §13） */
  const rows = useMemo(
    () => filterAndSortAnnotations(annotations, { query, typeFilter, sortKey }),
    [annotations, query, typeFilter, sortKey],
  );

  const total = rows.length;
  const grandTotal = annotations.length;
  const selectedCount = selectedIds.size;

  const startIdx = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - BUFFER_ROWS);
  const endIdx = Math.min(total, Math.ceil((scrollTop + viewH) / ROW_HEIGHT) + BUFFER_ROWS);
  const visible = rows.slice(startIdx, endIdx);

  // ---------- 选择逻辑 ----------
  const toggleOne = (id: string) => {
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id); else next.add(id);
    setSelectedIds(next);
  };

  const handleRowClick = (a: (typeof rows)[number], idx: number, e: React.MouseEvent) => {
    // Ctrl/Cmd：切换单选；Shift：区间选择（以过滤后的顺序为准）
    if (e.metaKey || e.ctrlKey) {
      anchorRef.current = idx;
      toggleOne(a.id);
      return;
    }
    if (e.shiftKey && anchorRef.current !== null) {
      const [lo, hi] = anchorRef.current < idx ? [anchorRef.current, idx] : [idx, anchorRef.current];
      setSelectedIds(new Set(rows.slice(lo, hi + 1).map((r) => r.id)));
      return;
    }
    anchorRef.current = idx;
    focusAnnotation(a); // 单击 = 定位 + 单选（保持原有习惯）
  };

  const selectAllVisible = () => setSelectedIds(new Set(rows.map((r) => r.id)));

  /**
   * 批量操作的两个目标集合（★ P0-6-a 修复）：
   *  - `writableSelected`：**仅未锁定**项 —— 用于"锁定/隐藏/删除"这类**改数据**的操作
   *    （§11.2：`locked` 禁改数据）；
   *  - `allSelected`：**全部选中**（含已锁定）—— 用于"**解锁**"后再显示。
   *
   * 原实现两者共用 `writableSelected`，而「解锁」也用它 →
   * 选中里只要有已锁定项，`canWrite` 恒为 false → **已锁定标注永远解不开**（必现功能缺失）。
   * 解锁的本质正是"解除锁定"，因此**必须允许作用于锁定项**。
   */
  const writableSelected = useMemo(
    () => rows.filter((r) => selectedIds.has(r.id) && !r.locked).map((r) => r.id),
    [rows, selectedIds],
  );
  const allSelected = useMemo(
    () => rows.filter((r) => selectedIds.has(r.id)).map((r) => r.id),
    [rows, selectedIds],
  );

  const batchDelete = () => {
    if (writableSelected.length === 0) return;
    // ★ §3.3：批量删除属破坏性操作，必须 F4 确认（并说明可撤销）
    const ok = window.confirm(
      isZh
        ? `将删除 ${writableSelected.length} 条标注，此操作可撤销（Ctrl+Z），是否继续？`
        : `Delete ${writableSelected.length} annotations? This can be undone (Ctrl+Z).`,
    );
    if (!ok) return;
    // 只删除"可写"项：先把选择收敛为可写项，再走既有 deleteSelected（含 undo 与清理）
    setSelectedIds(new Set(writableSelected));
    deleteSelected();
  };

  const canWrite = editing && writableSelected.length > 0;
  // ★ P0-6-a：解锁/显示属"显示态"操作，必须作用到**含已锁定**的全集（allSelected），
  // 否则已锁定的标注永远解不开（原实现共用 writableSelected → 必现功能缺失）。
  const canDisplay = editing && allSelected.length > 0;

  return (
    <div className="aeed-list-panel">
      <div className="aeed-list-head">
        <span className="aeed-list-head-title">{isZh ? '标注' : 'Annotations'}</span>
        <span className="aeed-list-count">{total === grandTotal ? total : `${total}/${grandTotal}`}</span>
      </div>

      {/* ★ P0-6：搜索 / 类型过滤 / 排序（★ 无标注时整行隐藏，避免空态被工具栏噪音淹没） */}
      {grandTotal > 0 && (
        <div className="aeed-list-tools">
          <input
            className="aeed-list-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={isZh ? '搜索标题 / 类型 / ID' : 'Search title / type / id'}
            aria-label={isZh ? '搜索标注' : 'Search annotations'}
          />
          <select
            className="aeed-list-select"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            aria-label={isZh ? '按类型过滤' : 'Filter by type'}
          >
            <option value="all">{isZh ? '全部类型' : 'All types'}</option>
            {typeOptions.map((t) => (
              <option key={t.type} value={t.type}>{isZh ? t.tool.labelZh : t.tool.labelEn}</option>
            ))}
          </select>
          <select
            className="aeed-list-select"
            value={sortKey}
            onChange={(e) => setSortKey(e.target.value as SortKey)}
            aria-label={isZh ? '排序' : 'Sort'}
          >
            <option value="default">{isZh ? '默认序' : 'Default'}</option>
            <option value="number">{isZh ? '按编号' : 'By number'}</option>
            <option value="type">{isZh ? '按类型' : 'By type'}</option>
            <option value="level">{isZh ? '按层级' : 'By level'}</option>
          </select>
        </div>
      )}

      {/* ★ P0-6：多选与批量操作条（选中时才出现，避免常态占位） */}
      {selectedCount > 0 && (
        <div className="aeed-list-batch">
          <span className="aeed-list-batch-count">
            {isZh ? `已选 ${selectedCount}` : `${selectedCount} selected`}
          </span>
          <button className="aeed-list-chip" disabled={!canWrite} onClick={() => batchUpdateAnnotations(writableSelected, { locked: true })}>
            🔒 {isZh ? '锁定' : 'Lock'}
          </button>
          {/* 解锁作用全集（含已锁定），确保已锁项可解 */}
          <button className="aeed-list-chip" disabled={!canDisplay} onClick={() => batchUpdateAnnotations(allSelected, { locked: false })}>
            🔓 {isZh ? '解锁' : 'Unlock'}
          </button>
          <button className="aeed-list-chip" disabled={!canWrite} onClick={() => batchUpdateAnnotations(writableSelected, { visible: false })}>
            🙈 {isZh ? '隐藏' : 'Hide'}
          </button>
          {/* 显示作用全集（含已锁定），确保已锁项可重新显示 */}
          <button className="aeed-list-chip" disabled={!canDisplay} onClick={() => batchUpdateAnnotations(allSelected, { visible: true })}>
            👁 {isZh ? '显示' : 'Show'}
          </button>
          <button className="aeed-list-chip aeed-list-chip-danger" disabled={!canWrite} onClick={batchDelete}>
            🗑 {isZh ? '删除' : 'Delete'}
          </button>
          <button className="aeed-list-chip" onClick={selectAllVisible} disabled={total === 0}>
            {isZh ? '全选' : 'Select all'}
          </button>
          <button className="aeed-list-chip" onClick={() => setSelectedIds(new Set())}>
            {isZh ? '清空选择' : 'Clear'}
          </button>
        </div>
      )}

      {total === 0 ? (
        <div className="aeed-list-body scrollbar">
          {/* ★ 空态重设计（2026-09-11）：原为一行灰字，改为「图标 + 标题 + 说明 + 行动」层次结构；
              区分"一条都没有"（给出放置入口）与"筛选无结果"（给出清空筛选入口）两种语义。 */}
          <div className="aeed-empty-state aeed-empty-state-sm">
            <div className="aeed-empty-orb">{grandTotal === 0 ? '📋' : '🔍'}</div>
            <div className="aeed-empty-title">
              {grandTotal === 0
                ? (isZh ? '还没有标注' : 'No annotations yet')
                : (isZh ? '没有匹配的标注' : 'No matches')}
            </div>
            <div className="aeed-empty-desc">
              {grandTotal === 0
                ? (isZh ? '在模型表面点击即可放置标注点' : 'Click the model surface to drop a pin')
                : (isZh ? '换个关键词或清空筛选试试' : 'Try another keyword or clear the filters')}
            </div>
            <div className="aeed-empty-actions">
              {grandTotal === 0 ? (
                <button className="aeed-btn aeed-btn-primary" onClick={() => { setActiveTool('pin'); startPick(); }}>
                  📍 {isZh ? '放置标注点' : 'Place a pin'}
                </button>
              ) : (
                <button className="aeed-btn" onClick={() => { setQuery(''); setTypeFilter('all'); }}>
                  {isZh ? '清空筛选' : 'Clear filters'}
                </button>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div
          className="aeed-list-body scrollbar"
          ref={bodyRef}
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        >
          <div style={{ height: total * ROW_HEIGHT, position: 'relative' }}>
            {visible.map((a, i) => {
              const idx = startIdx + i;
              const selected = selectedIds.has(a.id);
              const locked = !!a.locked;
              const hidden = a.visible === false;
              const level = Number(a.level ?? 0);
              return (
                <div
                  key={a.id}
                  className={`aeed-item ${selected ? 'aeed-item-active' : ''}`}
                  role="option"
                  aria-selected={selected}
                  tabIndex={0}
                  style={{ position: 'absolute', top: idx * ROW_HEIGHT, left: 0, right: 0 }}
                  onClick={(e) => handleRowClick(a, idx, e)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      handleRowClick(a, idx, { metaKey: false, ctrlKey: false, shiftKey: false } as React.MouseEvent);
                    }
                  }}
                  onMouseEnter={() => setHoveredId(a.id)}
                  onMouseLeave={() => setHoveredId(null)}
                >
                  <span className="aeed-item-ico" style={{ background: a.color || '#3b82f6', opacity: hidden ? 0.4 : 1 }}>
                    {a.icon || '🏷️'}
                  </span>
                  <div className="aeed-item-info">
                    <div className="aeed-item-title">
                      {/* 锁定 / 隐藏状态在列表可见，且下方有可点开关（避免"看得到改不了"） */}
                      {locked ? '🔒 ' : ''}{a.title || (isZh ? '未命名' : 'Untitled')}
                    </div>
                    <div className="aeed-item-meta">
                      <span className="aeed-item-type">{a.type || 'pin'}</span>
                      {a.subtitle ? <span className="aeed-item-sub">{a.subtitle}</span> : null}
                      {hidden ? <span className="aeed-item-tag">{isZh ? '隐藏' : 'hidden'}</span> : null}
                    </div>
                  </div>
                  {/* ★ 层级徽标：让属性面板的「层级 L」字段有真实可见的落点 */}
                  {level > 0 && (
                    <span className="aeed-item-level" title={isZh ? `层级 ${level}` : `Level ${level}`}>L{level}</span>
                  )}
                  <div className="aeed-item-actions">
                    {/* ★ P0-6：显隐 / 锁定改为**可点**切换（S1 只读态或整行锁定时禁用并说明） */}
                    <button
                      className="aeed-btn-s"
                      disabled={!editing}
                      title={
                        !editing ? (isZh ? '只读模式' : 'Read-only')
                          : hidden ? (isZh ? '显示' : 'Show') : (isZh ? '隐藏' : 'Hide')
                      }
                      onClick={(e) => { e.stopPropagation(); updateAnnotationUndo(a.id, { visible: hidden }, 'visible'); }}
                    >
                      {hidden ? '🙈' : '👁'}
                    </button>
                    <button
                      className="aeed-btn-s"
                      disabled={!editing}
                      title={
                        !editing ? (isZh ? '只读模式' : 'Read-only')
                          : locked ? (isZh ? '解锁' : 'Unlock') : (isZh ? '锁定' : 'Lock')
                      }
                      onClick={(e) => { e.stopPropagation(); updateAnnotationUndo(a.id, { locked: !locked }, 'locked'); }}
                    >
                      {locked ? '🔒' : '🔓'}
                    </button>
                    <button
                      className="aeed-btn-s"
                      aria-label={isZh ? '定位到此标注' : 'Focus this annotation'}
                      title={isZh ? '定位到此标注' : 'Focus this annotation'}
                      onClick={(e) => { e.stopPropagation(); focusAnnotation(a); }}
                    >
                      🔍
                    </button>
                    <button
                      className="aeed-btn-s"
                      disabled={locked}
                      aria-label={isZh ? '编辑' : 'Edit'}
                      title={locked ? (isZh ? '已锁定' : 'Locked') : (isZh ? '编辑' : 'Edit')}
                      onClick={(e) => { e.stopPropagation(); openEditModal(a); }}
                    >
                      ✏️
                    </button>
                    <button
                      className="aeed-btn-s aeed-btn-s-danger"
                      disabled={locked}
                      aria-label={isZh ? '删除' : 'Delete'}
                      title={locked ? (isZh ? '已锁定' : 'Locked') : (isZh ? '删除' : 'Delete')}
                      onClick={(e) => { e.stopPropagation(); deleteAnnotation(a.id); }}
                    >
                      🗑
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
