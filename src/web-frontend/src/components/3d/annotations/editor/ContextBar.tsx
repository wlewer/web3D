/**
 * ContextBar - 顶部上下文参数栏（Excel/PhotoShop 置顶思路 · UI 简洁化）
 *
 * ★ 选中标注时：常用参数（标题/颜色/大小/可见/锁定）抽到顶部一条（右侧只留 样式/数据/高级）。
 *   未选中时：显示当前工具提示。通用操作置顶，避免右侧臃肿。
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
  const { isZh, annotations, selectedIds, activeTool, updateAnnotationUndo, batchUpdateAnnotations, deleteAnnotation, openEditModal, deleteSelected } =
    useEditorStore(useShallow((s) => ({
      isZh: s.isZh, annotations: s.annotations, selectedIds: s.selectedIds, activeTool: s.activeTool,
      updateAnnotationUndo: s.updateAnnotationUndo, batchUpdateAnnotations: s.batchUpdateAnnotations,
      deleteAnnotation: s.deleteAnnotation, openEditModal: s.openEditModal,
      deleteSelected: s.deleteSelected,
    })));
  const ann = annotations.find((a) => selectedIds.has(a.id));
  const multi = selectedIds.size > 1;
  // ★ 批量操作走 batchUpdateAnnotations：整体只压一条 undo（逐条 update 会压 N 条，撤销要按 N 次）
  const batchLock = (v: boolean) => batchUpdateAnnotations([...selectedIds], { locked: v });
  const batchVisible = (v: boolean) => batchUpdateAnnotations([...selectedIds], { visible: v });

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
      ) : (
        <>
          <span className="aeed-ctx-idle">
            {activeTool === 'pin' ? (isZh ? '📍 点击模型表面添加标注' : 'Click model surface to add pin')
              : activeTool === 'rect' || activeTool === 'measure' || activeTool === 'shape' ? (isZh ? '在模型上点击绘制' : 'Click to draw on model')
              : (isZh ? '选中标注可置顶编辑常用参数' : 'Select an annotation to edit quick params')}
          </span>
        </>
      )}
    </div>
  );
};

export default ContextBar;
