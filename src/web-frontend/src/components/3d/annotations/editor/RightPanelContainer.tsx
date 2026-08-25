/**
 * RightPanelContainer - 右侧「Tab 面板容器」
 *
 * ★ 从 panelRegistry 取 slot='right' 的已启用面板，渲染为 Tabs。
 * ★ 新增/替换/停用面板只需改 registerPanel，布局容器零改动。
 */
import React, { createElement, useEffect, useState } from 'react';
import { usePanelRegistry, type PanelSlot } from '../panelRegistry';
import { useEditorStore } from './editorStore';
import { useShallow } from 'zustand/react/shallow';

export const RightPanelContainer: React.FC<{ slot: PanelSlot }> = ({ slot }) => {
  const registry = usePanelRegistry();
  const [panels, setPanels] = useState(() => registry.getPanelsBySlot(slot));
  useEffect(() => {
    return registry.subscribePanels(() => setPanels(registry.getPanelsBySlot(slot)));
  }, [registry, slot]);
  const [activeId, setActiveId] = useState<string>(() => panels[0]?.id);
  // ★ 第 10 轮：tab 区域 ☰ 收拢/展开整个右侧面板
  const { isZh, rightCollapsed, toggleRightPanel } = useEditorStore(useShallow((s) => ({
    isZh: s.isZh, rightCollapsed: s.rightCollapsed, toggleRightPanel: s.toggleRightPanel,
  })));

  useEffect(() => {
    if (panels.length && !panels.some((p) => p.id === activeId)) {
      setActiveId(panels[0].id);
    }
  }, [panels, activeId]);

  if (panels.length === 0) {
    return <div className="aeed-right-panel aeed-empty">No right panels</div>;
  }

  const active = panels.find((p) => p.id === activeId) ?? panels[0];

  return (
    <div className="aeed-right-panel">
      <div className="aeed-right-tabs" role="tablist">
        {panels.map((p) => (
          <button
            key={p.id}
            className={p.id === activeId ? 'active' : ''}
            onClick={() => setActiveId(p.id)}
            title={p.title}
            role="tab"
            aria-selected={p.id === activeId}
            id={`tab-${p.id}`}
            aria-controls={`panel-${p.id}`}
          >
            {p.icon && <span className="aeed-tab-icon">{p.icon}</span>}
            <span className="aeed-tab-label">{p.title}</span>
          </button>
        ))}
        {/* ★ 第 10 轮：tab 区域右侧 ☰ 收拢/展开按钮 */}
        <button
          className="aeed-right-collapse-btn"
          onClick={toggleRightPanel}
          title={rightCollapsed ? (isZh ? '展开右侧面板' : 'Expand right panel') : (isZh ? '收拢右侧面板（让画布扩大）' : 'Collapse right panel')}
          aria-label="collapse-toggle"
        >
          {rightCollapsed ? '↦' : '↤'}
        </button>
      </div>
      <div
        className="aeed-right-body"
        role="tabpanel"
        id={`panel-${active.id}`}
        aria-labelledby={`tab-${active.id}`}
      >
        {createElement(active.component)}
      </div>
    </div>
  );
};
