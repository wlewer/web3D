/**
 * ContextBar - 顶部上下文参数栏（Excel/PhotoShop 置顶思路 · UI 简洁化）
 *
 * ★ 只在「有选中项」时渲染（无选中项 → 整行不占位）：
 *   - 选中 1 个标注：常用参数置顶（标题 / 颜色 / 大小 / 可见 / 锁定）+ 编辑 / 删除
 *   - 选中 ≥2 个：批量操作（锁定 / 解锁 / 隐藏 / 显示 / 删除）
 *
 * ★ 为什么彻底去掉「无选中」时的静态工具提示（如"📍 点击模型表面添加标注"）：
 *   该提示在**空画布**上属误导，而"画布上到底有没有模型"没有可靠信号——
 *   ① `currentModel` 会被 `loadModels` 的 `list[0]` **默认选中**而恒非空（顶栏因此显示模型名）；
 *   ② `engineReady` 只代表 viewer26「查看器 UI 就绪」，模型未渲染/渲染失败时同样为真。
 *   两者都判不出空画布 → 条件渲染仍会在空画布上亮起提示栏（用户两次反馈的根因）。
 *   工具高亮已由左侧工具栏表达、放置引导由画布内的 pick hint 承担，此栏无需重复。
 */
import React from 'react';
import { useEditorStore } from './editorStore';
import { useShallow } from 'zustand/react/shallow';

const inputS: React.CSSProperties = {
  background: 'rgba(255,255,255,0.06)', color: 'var(--text,#e6e9f2)',
  border: '1px solid var(--border,rgba(255,255,255,0.12))', borderRadius: 6,
  padding: '4px 8px', fontSize: 12, outline: 'none',
};
const btnS: React.CSSProperties = {
  background: 'var(--bg-2,#12141c)', color: 'var(--text,#e6e9f2)',
  border: '1px solid var(--border,rgba(255,255,255,0.12))', borderRadius: 6,
  padding: '4px 9px', fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap',
};

export const ContextBar: React.FC = () => {
  const { isZh, annotations, selectedIds, updateAnnotationUndo, batchUpdateAnnotations, deleteAnnotation, openEditModal, deleteSelected } =
    useEditorStore(useShallow((s) => ({
      isZh: s.isZh, annotations: s.annotations, selectedIds: s.selectedIds,
      updateAnnotationUndo: s.updateAnnotationUndo, batchUpdateAnnotations: s.batchUpdateAnnotations,
      deleteAnnotation: s.deleteAnnotation, openEditModal: s.openEditModal,
      deleteSelected: s.deleteSelected,
    })));
  const ann = annotations.find((a) => selectedIds.has(a.id));
  const multi = selectedIds.size > 1;
  // ★ 批量操作走 batchUpdateAnnotations：整体只压一条 undo（逐条 update 会压 N 条，撤销要按 N 次）
  const batchLock = (v: boolean) => batchUpdateAnnotations([...selectedIds], { locked: v });
  const batchVisible = (v: boolean) => batchUpdateAnnotations([...selectedIds], { visible: v });

  // ★ 无选中项 → 这一栏不含任何可操作控件，纯占位 → 不渲染，回收整行垂直空间
  if (!multi && !ann) return null;

  return (
    <div className="aeed-contextbar">
      {multi ? (
        <>
          <span className="aeed-ctx-idle" style={{ fontWeight: 600 }}>{isZh ? `已选 ${selectedIds.size} 项` : `${selectedIds.size} selected`}</span>
          <button style={btnS} onClick={() => batchLock(true)}>{isZh ? '🔒 全部锁定' : 'Lock all'}</button>
          <button style={btnS} onClick={() => batchLock(false)}>{isZh ? '🔓 全部解锁' : 'Unlock all'}</button>
          <button style={btnS} onClick={() => batchVisible(false)}>{isZh ? '🙈 全部隐藏' : 'Hide all'}</button>
          <button style={btnS} onClick={() => batchVisible(true)}>{isZh ? '👁 全部显示' : 'Show all'}</button>
          <button style={{ ...btnS, color: '#ff6b6b' }} onClick={() => deleteSelected()}>{isZh ? '🗑 删除选中' : 'Delete selected'}</button>
        </>
      ) : ann ? (
        <>
          <input
            style={{ ...inputS, minWidth: 150, flex: '0 1 220px' }}
            value={ann.title ?? ''}
            onChange={(e) => updateAnnotationUndo(ann.id, { title: e.target.value }, 'title')}
            placeholder={isZh ? '标题' : 'Title'}
          />
          <label className="aeed-ctx-item" title={isZh ? '颜色' : 'Color'}>
            <input type="color" value={ann.color || '#3b82f6'} onChange={(e) => updateAnnotationUndo(ann.id, { color: e.target.value }, 'color')} style={{ width: 28, height: 24, border: 'none', background: 'none', cursor: 'pointer', padding: 0 }} />
          </label>
          <span className="aeed-ctx-item">{isZh ? '大小' : 'Size'}
            <input type="number" style={{ ...inputS, width: 58 }} value={ann.size ?? 24} min={8} max={64} onChange={(e) => updateAnnotationUndo(ann.id, { size: Number(e.target.value) || 24 }, 'size')} />
          </span>
          <label className="aeed-ctx-item aeed-ctx-toggle">
            <input type="checkbox" checked={ann.visible !== false} onChange={(e) => updateAnnotationUndo(ann.id, { visible: e.target.checked }, 'visible')} />
            {isZh ? '可见' : 'Visible'}
          </label>
          <label className="aeed-ctx-item aeed-ctx-toggle">
            <input type="checkbox" checked={!!ann.locked} onChange={(e) => updateAnnotationUndo(ann.id, { locked: e.target.checked }, 'locked')} />
            {isZh ? '锁定' : 'Locked'}
          </label>
          <button style={{ ...btnS, opacity: ann.locked ? 0.45 : 1 }} disabled={!!ann.locked} onClick={() => openEditModal(ann)} title={ann.locked ? (isZh ? '已锁定' : 'Locked') : undefined}>✏️ {isZh ? '编辑' : 'Edit'}</button>
          <button style={{ ...btnS, color: '#ff6b6b', opacity: ann.locked ? 0.45 : 1 }} disabled={!!ann.locked} onClick={() => deleteAnnotation(ann.id)}>🗑</button>
        </>
      ) : null}
    </div>
  );
};

export default ContextBar;
