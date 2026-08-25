/**
 * AnnotationEditorApp - 标注编辑器组装层（方案 A：LayoutShell + 面板注册表 + 状态上下文）
 *
 * ★ 架构：LayoutShell 三栏骨架 + PanelSlot 从 panelRegistry 渲染注册面板。
 *   布局块（TopBar/AnnotationList）经 registerPanel 注册，可随时替换/停用。
 *   状态经 AnnotationEditorContext 全局共享，布局块零 props 传递。
 *
 * ★ 路由入口：前台 /annotation-editor、后台 /admin/annotation-editor 均指本组件。
 *
 * @date 2026-08-24（S1 · 方案 A 重写）
 */
import React from 'react';
import { LayoutShell, PanelSlot } from '../LayoutShell';
import { registerPanel, PanelRegistryProvider } from '../panelRegistry';
import { useEditorStore } from './editorStore';
import { useShallow } from 'zustand/react/shallow';
import { AnnotationEditModal } from '../AnnotationEditModal';
import { StatusBar } from '../StatusBar';
import { TOOLS } from './toolConfig';
import { EditorCanvas } from './EditorCanvas';
import { AnnotationList } from './AnnotationList';
import { TopBar } from './TopBar';
import { LeftToolbar } from './LeftToolbar';
import { PropertiesPanel } from './PropertiesPanel';
import { DataPanel } from './DataPanel';
import { RightPanelContainer } from './RightPanelContainer';
import { AnnotationEditorProvider } from './AnnotationEditorContext';
import { ToastProvider } from './ToastProvider';
import { EditorErrorBoundary } from './EditorErrorBoundary';
import { EDITOR_CSS } from './editorCss';
import { useActionLogger } from '../../../../utils/actionLogger';

// ---- 面板注册（LayoutShell 插槽 ← PanelRegistry 渲染） ----
registerPanel({ id: 'editor-topbar', slot: 'topbar', title: 'TopBar', component: TopBar, order: 0 });
registerPanel({ id: 'editor-left', slot: 'left', title: '工具栏', component: LeftToolbar, order: 0 });
// ★ 右侧面板系统：Tabs（标注列表 / 属性 / 数据看板）——新增面板=新增一行 registerPanel
registerPanel({ id: 'editor-list', slot: 'right', title: '标注列表', component: AnnotationList, order: 0, icon: '📋' });
registerPanel({ id: 'editor-properties', slot: 'right', title: '属性', component: PropertiesPanel, order: 1, icon: '⚙️' });
registerPanel({ id: 'editor-data', slot: 'right', title: '数据看板', component: DataPanel, order: 2, icon: '📊' });

/** 状态栏包装：从 context 取数传给纯展示 StatusBar */
const StatusBarShell: React.FC = () => {
  const { isZh, activeTool, annotations, selectedIds, currentModel, editing } = useEditorStore(useShallow((s) => ({
    isZh: s.isZh, activeTool: s.activeTool, annotations: s.annotations, selectedIds: s.selectedIds,
    currentModel: s.currentModel, editing: s.editing,
  })));
  const tb = TOOLS.find((x) => x.id === activeTool);
  return (
    <StatusBar
      isZh={isZh}
      toolLabel={tb ? (isZh ? tb.labelZh : tb.label) : activeTool}
      annotationCount={annotations.length}
      selectedCount={selectedIds.size}
      modelName={currentModel?.name}
      editing={editing}
      editingStatusText={isZh ? '编辑中' : 'Editing'}
      readOnlyText={isZh ? '只读' : 'Read-only'}
    />
  );
};

/** 布局根（在 Provider 内） */
const EditorRoot: React.FC = () => {
  const { isZh, pendingPick, editModalOpen, editModalMode, editModalInit, confirmModal, cancelModal, rightCollapsed } =
    useEditorStore(useShallow((s) => ({
      isZh: s.isZh, pendingPick: s.pendingPick, editModalOpen: s.editModalOpen, editModalMode: s.editModalMode,
      editModalInit: s.editModalInit, confirmModal: s.confirmModal, cancelModal: s.cancelModal,
      rightCollapsed: s.rightCollapsed,
    })));
  // ★ 操作行为日志：全局监听鼠标/键盘/滚轮 + 业务动作（放置标注/切工具/保存等）自动写入 debug 日志
  useActionLogger({ enabled: true, autoListen: true });

  return (
    <div className="aeed-layout">
      <LayoutShell
        topbar={<PanelSlot slot="topbar" />}
        left={<PanelSlot slot="left" />}
        center={<EditorCanvas />}
        right={
          <div className={`aeed-right ${rightCollapsed ? 'aeed-right-collapsed' : ''}`}>
            <RightPanelContainer slot="right" />
          </div>
        }
        statusbar={<StatusBarShell />}
      />
      <AnnotationEditModal
        open={editModalOpen}
        isZh={isZh}
        mode={editModalMode}
        position={pendingPick}
        initial={editModalInit}
        onCancel={cancelModal}
        onConfirm={confirmModal}
      />
      <style>{EDITOR_CSS}</style>
    </div>
  );
};

/** 标注编辑器应用（错误隔离 + 全局提示 + Provider + 布局根） */
export const AnnotationEditorApp: React.FC<{ pageConfig?: Record<string, any> }> = ({ pageConfig }) => (
  <EditorErrorBoundary>
    <ToastProvider>
      <AnnotationEditorProvider pageConfig={pageConfig}>
        <PanelRegistryProvider>
          <EditorRoot />
        </PanelRegistryProvider>
      </AnnotationEditorProvider>
    </ToastProvider>
  </EditorErrorBoundary>
);

export default AnnotationEditorApp;
