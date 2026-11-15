/**
 * LeftToolbar - 标注编辑器左侧工具栏（Phase 1 · 由 AnnotationTypeSchema 聚合）
 *
 * ★ 其域标准：select(选择) / pin(标注→两步走) / text / measure / shape / rect / layer
 *   编辑模式才可点；pin 触发 startPick 两步走。
 * ★ Phase 1 插件化：工具清单 = 内置浏览工具(select/layer) + listAnnotationTypes()，
 *   新增标注类型 = 注册一个 AnnotationTypeSchema，工具栏自动出现，零改动本文件。
 *
 * @date 2026-08-24（S1 · 第二轮）；2026-08-25（Phase 1 · Schema 聚合）
 */
import React from 'react';
import { useEditorStore } from './editorStore';
import { useShallow } from 'zustand/react/shallow';
import { listAnnotationTypes, getAnnotationFlow } from '../annotationTypeSchema';
import type { ToolType } from './editorTypes';

/** 工具清单：内置浏览工具 + AnnotationTypeSchema 聚合（插件化） */
const TOOL_ITEMS: { id: ToolType; icon: string; labelZh: string; labelEn: string; shortcut: string }[] = [
  { id: 'select', icon: '↖', labelZh: '选择', labelEn: 'Select', shortcut: 'V' },
  ...listAnnotationTypes().map((sc) => ({
    id: sc.type as ToolType,
    icon: sc.tool.icon,
    labelZh: sc.tool.labelZh,
    labelEn: sc.tool.labelEn,
    shortcut: sc.tool.shortcut.toUpperCase(),
  })),
];

export const LeftToolbar: React.FC = () => {
  const { isZh, editing, activeTool, drawMode, setActiveTool, startPick, startDraw, setEditing } = useEditorStore(useShallow((s) => ({
    isZh: s.isZh, editing: s.editing, activeTool: s.activeTool, drawMode: s.drawMode,
    setActiveTool: s.setActiveTool, startPick: s.startPick, startDraw: s.startDraw, setEditing: s.setEditing,
  })));

  const handleTool = (id: ToolType) => {
    // 选任意工具即进入编辑态（落实"进来就能标注"）
    if (!editing) setEditing(true);
    if (id === 'pin') { startPick(); return; }
    // ★ Phase 1：绘制型工具按 schema.flow 分发（不再写死 rect/measure/shape）
    const flow = getAnnotationFlow(id);
    if (flow === 'draw-2' || flow === 'draw-vertices') { startDraw(id); return; }
    setActiveTool(id);
  };

  return (
    <div className="aeed-toolbar">
      <div className="aeed-toolbar-label">{isZh ? '工具' : 'Tools'}</div>
      {TOOL_ITEMS.map((t) => {
        const active = activeTool === t.id || drawMode === t.id;
        return (
          <button
            key={t.id}
            className={`aeed-tool ${active ? 'aeed-tool-active' : ''} ${!editing ? 'aeed-tool-disabled' : ''}`}
            onClick={() => handleTool(t.id)}
            disabled={!editing}
            title={`${isZh ? t.labelZh : t.labelEn} (${t.shortcut})`}
          >
            <span className="aeed-tool-icon">{t.icon}</span>
            <span className="aeed-tool-label">{isZh ? t.labelZh : t.labelEn}</span>
          </button>
        );
      })}
    </div>
  );
};
