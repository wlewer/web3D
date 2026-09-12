/**
 * TopBar - 标注编辑器顶栏（F5 独立布局块，接 context，零 props 传递）
 *
 * ★ 职责：模型切换 / 撤销重做 / 保存 / 发布预览 / 导入导出 / 设置抽屉。
 * ★ UI 优化（2026-08-27）：收拢顶栏——面板管理/拉取/推送/主题 移入「设置」抽屉，
 *   顶栏只留核心动作，避免按钮混乱。
 *
 * @date 2026-08-24（S1 · 方案 A 重写）；2026-08-27（UI 优化）
 */
import React from 'react';
import { message } from 'antd';
import { useEditorStore } from './editorStore';
import { useShallow } from 'zustand/react/shallow';
import { getAnnotationApiAdapter } from '../api/annotationAdapter';

export const TopBar: React.FC = () => {
  const {
    isZh, currentModel, save, saving, saveBanner,
    canUndo, undo, canRedo, redo, showSwitcher, setShowSwitcher, loadModels,
    drawMode, drawHint, completeDraw, cancelDraw,
    setShowSettings, saveConflict, resolveConflictReload, forceSave,
  } = useEditorStore(useShallow((s) => ({
    isZh: s.isZh, currentModel: s.currentModel,
    save: s.save, saving: s.saving, saveBanner: s.saveBanner, canUndo: s.canUndo, undo: s.undo,
    canRedo: s.canRedo, redo: s.redo, showSwitcher: s.showSwitcher, setShowSwitcher: s.setShowSwitcher,
    loadModels: s.loadModels,
    drawMode: s.drawMode, drawHint: s.drawHint, completeDraw: s.completeDraw, cancelDraw: s.cancelDraw,
    setShowSettings: s.setShowSettings,
    saveConflict: s.saveConflict, resolveConflictReload: s.resolveConflictReload, forceSave: s.forceSave,
  })));

  const token = (() => {
    try { return localStorage.getItem('token') || ''; } catch { return ''; }
  })();

  // ★ Phase 4：发布标注快照（写 metadata_json.published + 审计）→ 打开只读展示页
  const handlePublish = async () => {
    if (!currentModel?.id) return;
    const adapter = getAnnotationApiAdapter();
    if (adapter.publishModel && token) {
      try {
        await adapter.publishModel(currentModel.id, token);
        message.success(isZh ? '✅ 已发布标注快照，打开预览' : '✅ Snapshot published. Opening preview');
      } catch (e: any) {
        message.warning(isZh ? `发布快照失败（${e?.message || e}），直接打开预览` : 'Snapshot failed; opening preview');
      }
    } else if (!token) {
      message.warning(isZh ? '未登录，跳过快照直接预览' : 'Not signed in; preview without snapshot');
    }
    window.open(`/view/${currentModel.id}`, '_blank');
  };

  return (
    <div className="aeed-topbar">
      <div className="aeed-brand">📌 {isZh ? '空间标注编辑器' : 'Annotation Editor'}</div>
      <span className="aeed-model" title={currentModel?.name ?? ''}>
        {currentModel?.name || (isZh ? '未选模型' : 'No model')}
      </span>
      <button
        className={`aeed-btn ${showSwitcher ? 'aeed-btn-active' : ''}`}
        onClick={() => { setShowSwitcher(!showSwitcher); if (!showSwitcher) loadModels(); }}
        title={isZh ? '切换模型' : 'Switch model'}
      >
        🗂 {isZh ? '模型' : 'Models'}
      </button>
      <div className="aeed-sep" />
      <button className="aeed-btn" onClick={undo} disabled={!canUndo} title="Ctrl+Z">↩</button>
      <button className="aeed-btn" onClick={redo} disabled={!canRedo} title="Ctrl+Shift+Z">↪</button>
      <div className="aeed-spacer" />
      <div className="aeed-sep" />
      {saveBanner && <span className="aeed-banner">{saveBanner}</span>}
      {/* ★ P0-7 并发冲突提示：保存被 409 拒绝时给出明确决策入口 */}
      {saveConflict && (
        <span className="aeed-banner aeed-banner-conflict" role="alert">
          ⚠️ {isZh ? '标注已被他人更新' : 'Updated by others'}
          <button className="aeed-btn aeed-btn-mini" onClick={() => resolveConflictReload()} disabled={saving}>
            {isZh ? '重新载入' : 'Reload'}
          </button>
          <button className="aeed-btn aeed-btn-mini aeed-btn-primary" onClick={() => forceSave()} disabled={saving}>
            {isZh ? '以我的为准' : 'Keep mine'}
          </button>
        </span>
      )}
      {drawMode && (
        <>
          <span className="aeed-banner">{drawHint}</span>
          <button className="aeed-btn aeed-btn-primary" onClick={completeDraw}>
            ✓ {isZh ? '完成' : 'Done'}
          </button>
          <button className="aeed-btn" onClick={cancelDraw}>
            ✕ {isZh ? '取消' : 'Cancel'}
          </button>
        </>
      )}
      {/* ★ UI 收拢：导入/导出/标注工具均移出顶栏——导入导出到设置抽屉，标注工具已在左侧工具栏
          （顶栏只留"模型/撤销重做/保存/发布预览/设置"五个核心动作） */}
      <button className="aeed-btn aeed-btn-primary" onClick={() => save()} disabled={saving || !currentModel}>
        {saving ? '⏳...' : `💾 ${isZh ? '保存' : 'Save'}`}
      </button>
      <button
        className="aeed-btn"
        disabled={!currentModel?.id}
        onClick={handlePublish}
        title={isZh ? '发布标注快照并打开只读展示页' : 'Publish snapshot and open read-only view'}
      >
        🚀 {isZh ? '发布预览' : 'Publish'}
      </button>
      <button
        className="aeed-btn"
        onClick={() => setShowSettings(true)}
        title={isZh ? '设置（主题/面板/背景/同步）' : 'Settings (theme/panels/background/sync)'}
      >
        ⚙️ {isZh ? '设置' : 'Settings'}
      </button>
    </div>
  );
};
