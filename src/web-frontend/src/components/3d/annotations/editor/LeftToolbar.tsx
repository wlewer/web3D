/**
 * LeftToolbar - 标注编辑器左侧工具栏（6 工具，数据驱动 TOOLS）
 *
 * ★ 其域标准：select(选择) / pin(标注→两步走) / text / measure / shape / layer
 *   编辑模式才可点；pin 触发 startPick 两步走。
 *
 * @date 2026-08-24（S1 · 第二轮）
 */
import React from 'react';
import { useEditorStore } from './editorStore';
import { useShallow } from 'zustand/react/shallow';
import { TOOLS } from './toolConfig';

export const LeftToolbar: React.FC = () => {
  const { isZh, editing, activeTool, drawMode, setActiveTool, startPick, startDraw, setEditing } = useEditorStore(useShallow((s) => ({
    isZh: s.isZh, editing: s.editing, activeTool: s.activeTool, drawMode: s.drawMode,
    setActiveTool: s.setActiveTool, startPick: s.startPick, startDraw: s.startDraw, setEditing: s.setEditing,
  })));

  const handleTool = (id: (typeof TOOLS)[number]['id']) => {
    // 选任意工具即进入编辑态（落实"进来就能标注"）
    if (!editing) setEditing(true);
    if (id === 'pin') { startPick(); return; }
    if (id === 'rect' || id === 'measure' || id === 'shape') { startDraw(id); return; }
    setActiveTool(id);
  };

  return (
    <div className="aeed-toolbar">
      <div className="aeed-toolbar-label">{isZh ? '工具' : 'Tools'}</div>
      {TOOLS.map((t) => {
        const active = activeTool === t.id || drawMode === t.id;
        return (
          <button
            key={t.id}
            className={`aeed-tool ${active ? 'aeed-tool-active' : ''} ${!editing ? 'aeed-tool-disabled' : ''}`}
            onClick={() => handleTool(t.id)}
            disabled={!editing}
            title={`${isZh ? t.labelZh : t.label} (${t.shortcut})`}
          >
            <span className="aeed-tool-icon">{t.icon}</span>
            <span className="aeed-tool-label">{isZh ? t.labelZh : t.label}</span>
          </button>
        );
      })}
    </div>
  );
};
