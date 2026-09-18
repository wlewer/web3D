/**
 * AnnotationEditorV2Page —— 标注编辑器「界面与架构重构」Demo（设计稿落地验证）
 *
 * 设计稿：docs/02-设计文档/标注编辑器界面与架构重构设计方案-v1.0.md
 *
 * ★ 设计目标（对应设计稿第三章信息架构）：
 *   顶栏（模型/工具/撤销/导入导出/保存/预览发布/设置）
 *   左栏 = 图层树（Outliner，dnd-kit 拖拽排序）
 *   中栏 = 复用真实 EditorCanvas（viewer26 iframe + AnnotationLayer）+ 屏幕布局编辑覆盖层（react-moveable）
 *   右栏 = Inspector 四 Tab（样式/交互/数据/高级，Schema 驱动折叠分组 + 条件显隐）
 *
 * ★ 复用纪律（零重写内核）：Provider / store / EditorCanvas / AnnotationEditModal 全部复用现有实现，
 *   本模块只新增"外壳与表达层"，不动拾取/投影/渲染/保存链路。
 *
 * @date 2026-09-14
 */
import React, { useCallback, useState } from 'react';
import { Group, Panel, Separator, type Layout } from 'react-resizable-panels';
import { AnnotationEditorProvider } from '@/components/3d/annotations/editor/AnnotationEditorContext';
import { ToastProvider } from '@/components/3d/annotations/editor/ToastProvider';
import { EditorErrorBoundary } from '@/components/3d/annotations/editor/EditorErrorBoundary';
import { EditorCanvas } from '@/components/3d/annotations/editor/EditorCanvas';
import { AnnotationEditModal } from '@/components/3d/annotations/AnnotationEditModal';
import { EDITOR_CSS } from '@/components/3d/annotations/editor/editorCss';
import { useEditorStore } from '@/components/3d/annotations/editor/editorStore';
import { useShallow } from 'zustand/react/shallow';
import { V2TopBar } from './components/V2TopBar';
import { LeftDock } from './components/LeftDock';
import { InspectorPanel } from './components/InspectorPanel';
import { ScreenLayoutOverlay } from './components/ScreenLayoutOverlay';
import { V2StatusBar } from './components/V2StatusBar';
import { CanvasEmptyState } from './components/CanvasEmptyState';
import { AlertBridge } from './alert/AlertBridge';
import { ModelSwitcherSidebar } from '@/components/ModelSwitcherSidebar';
import './styles.css';

/** 布局壳（必须在 Provider 内：全部子组件从 store 取数，零 props 传递） */
const V2Shell: React.FC = () => {
  const {
    theme, editModalOpen, editModalMode, editModalInit, pendingPick, confirmModal, cancelModal, isZh,
    showSwitcher, setShowSwitcher, currentModel, setCurrentModel,
  } = useEditorStore(useShallow((s) => ({
    theme: s.theme,
    editModalOpen: s.editModalOpen,
    editModalMode: s.editModalMode,
    editModalInit: s.editModalInit,
    pendingPick: s.pendingPick,
    confirmModal: s.confirmModal,
    cancelModal: s.cancelModal,
    isZh: s.isZh,
    showSwitcher: s.showSwitcher,
    setShowSwitcher: s.setShowSwitcher,
    currentModel: s.currentModel,
    setCurrentModel: s.setCurrentModel,
  })));

  /** 布局持久化：v4 的布局是 { panelId: flexGrow } 映射，直接落 localStorage */
  const [layout, setLayout] = useState<Layout | undefined>(() => {
    try {
      const raw = localStorage.getItem('aev2-layout');
      return raw ? (JSON.parse(raw) as Layout) : undefined;
    } catch { return undefined; }
  });
  const onLayoutChanged = useCallback((l: Layout) => {
    setLayout(l);
    try { localStorage.setItem('aev2-layout', JSON.stringify(l)); } catch { /* 隐私模式忽略 */ }
  }, []);

  return (
    <div className="aev2-root" data-theme={theme}>
      {/* 顶栏：模型上下文 + 工具组 + 撤销/导入导出 + 保存态 + 预览发布 + 设置 */}
      <V2TopBar />

      {/* 三栏：可拖拽分隔条；布局写入 localStorage，刷新后保持（设计稿 §11.1-1） */}
      <Group
        orientation="horizontal"
        className="aev2-body"
        defaultLayout={layout}
        onLayoutChanged={onLayoutChanged}
      >
        <Panel id="left" defaultSize="19%" minSize="13%" collapsible collapsedSize="0%" className="aev2-panel">
          <LeftDock />
        </Panel>
        <Separator className="aev2-resize" />

        <Panel id="center" minSize="30%" className="aev2-panel aev2-panel--center">
          <div className="aev2-stage">
            {/* ★ 复用真实画布（零 props，只读 store） */}
            <EditorCanvas />
            {/* ★ 屏幕布局编辑覆盖层（react-moveable：8 角拖拽/缩放/旋转 HUD 卡） */}
            <ScreenLayoutOverlay />
            {/* ★ 空态引导：明确「选择已有模型 / 导入新模型」两个出口（S0，设计稿 §5.7） */}
            <CanvasEmptyState />
          </div>
        </Panel>

        <Separator className="aev2-resize" />
        <Panel id="right" defaultSize="32%" minSize="22%" collapsible collapsedSize="0%" className="aev2-panel">
          <InspectorPanel />
        </Panel>
      </Group>

      <V2StatusBar />

      {/* ★ 告警桥：订阅 twinEventBus.METRIC_ALERT → 3D 侧告警态（设计稿 §6，补齐原本缺失的订阅端） */}
      <AlertBridge />

      {/* ★ 模型抽屉：顶栏「模型」与空态「选择已有模型」共用此入口（此前 V2 壳漏渲染 →
          点"选择模型"没反应 = 用户反馈"模型不知道从哪导入"的直接原因） */}
      {showSwitcher && (
        <ModelSwitcherSidebar
          activeModelId={currentModel?.id}
          onModelChange={(m) => { setCurrentModel(m); setShowSwitcher(false); }}
          onClose={() => setShowSwitcher(false)}
          visible
          side="right"
          position="absolute"
          width={340}
        />
      )}

      {/* 复用既有创建/编辑弹窗（放置标注的两步走确认） */}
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

export const AnnotationEditorV2Page: React.FC<{ pageConfig?: Record<string, any> }> = ({ pageConfig }) => (
  <EditorErrorBoundary>
    <ToastProvider>
      <AnnotationEditorProvider pageConfig={pageConfig}>
        <V2Shell />
      </AnnotationEditorProvider>
    </ToastProvider>
  </EditorErrorBoundary>
);

export default AnnotationEditorV2Page;
