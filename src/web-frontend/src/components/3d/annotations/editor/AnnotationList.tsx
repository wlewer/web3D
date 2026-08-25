/**
 * AnnotationList - 标注编辑器右侧标注列表（F5 独立布局块，接 context）
 *
 * ★ 职责：列出当前模型标注，选中/删除/悬停联动画布。
 *   属性编辑走中央模态（第二轮接入 edit 模式）。
 *
 * @date 2026-08-24（S1 · 方案 A 重写）
 */
import React from 'react';
import { useEditorStore } from './editorStore';
import { useShallow } from 'zustand/react/shallow';

export const AnnotationList: React.FC = () => {
  const { isZh, annotations, selectedIds, deleteAnnotation, setHoveredId, openEditModal, focusAnnotation } =
    useEditorStore(useShallow((s) => ({
      isZh: s.isZh, annotations: s.annotations, selectedIds: s.selectedIds,
      deleteAnnotation: s.deleteAnnotation, setHoveredId: s.setHoveredId,
      openEditModal: s.openEditModal, focusAnnotation: s.focusAnnotation,
    })));

  return (
    <div className="aeed-right">
      <div className="aeed-list-title">
        <span>{isZh ? '标注列表' : 'Annotations'}</span>
        <span>{annotations.length}</span>
      </div>
      <div className="aeed-list-body scrollbar">
        {annotations.length === 0 && (
          <div className="aeed-list-empty">{isZh ? '暂无标注' : 'No annotations'}</div>
        )}
        {annotations.map((a) => {
          const selected = selectedIds.has(a.id);
          return (
            <div
              key={a.id}
              className={`aeed-item ${selected ? 'aeed-item-active' : ''}`}
              onClick={() => focusAnnotation(a)} // ★ 点击 → 飞相机到标注位置 + 选中
              onMouseEnter={() => setHoveredId(a.id)}
              onMouseLeave={() => setHoveredId(null)}
            >
              <span className="aeed-item-ico" style={{ background: a.color || '#3b82f6' }}>
                {a.icon || '🏷️'}
              </span>
              <div className="aeed-item-info">
                <div className="aeed-item-title">{a.title || (isZh ? '未命名' : 'Untitled')}</div>
                <div className="aeed-item-meta">
                  {a.type || 'pin'}
                  {a.subtitle ? ` · ${a.subtitle}` : ''}
                  {a.visible === false ? ` · ${isZh ? '隐藏' : 'hidden'}` : ''}
                </div>
              </div>
              <div className="aeed-item-actions">
                <button
                  className="aeed-btn-s"
                  title={isZh ? '定位到此标注' : 'Focus this annotation'}
                  onClick={(e) => { e.stopPropagation(); focusAnnotation(a); }}
                >
                  🔍
                </button>
                <button
                  className="aeed-btn-s"
                  title={isZh ? '编辑' : 'Edit'}
                  onClick={(e) => { e.stopPropagation(); openEditModal(a); }}
                >
                  ✏️
                </button>
                <button
                  className="aeed-btn-s"
                  title={isZh ? '删除' : 'Delete'}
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
  );
};
