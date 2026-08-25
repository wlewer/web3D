/**
 * TopBar - 标注编辑器顶栏（F5 独立布局块，接 context，零 props 传递）
 *
 * ★ 职责：模型切换入口 / 撤销重做 / 保存 / 编辑模式开关。
 *   样式走 .aeed-* 共享变量，可独立替换。
 *
 * @date 2026-08-24（S1 · 方案 A 重写）
 */
import React, { useState } from 'react';
import { message } from 'antd';
import { useEditorStore } from './editorStore';
import { useShallow } from 'zustand/react/shallow';
import { PanelManagerModal } from './PanelManagerModal';
import { pushAnnotations, pullAnnotations, type SyncableAnnotation } from '../api/sync.api';
import { exportActionLogs } from '../../../../utils/actionLogger';

/** 会话级 pull 游标（since）；首次空=全量。保持轻量，不跨刷新持久化。 */
let lastPullTime: string | undefined;

export const TopBar: React.FC = () => {
  const {
    isZh, currentModel, save, saving, saveBanner,
    canUndo, undo, canRedo, redo, showSwitcher, setShowSwitcher, loadModels,
    activeTool, setActiveTool, exportJSON, importJSON, annotations,
    drawMode, drawHint, completeDraw, cancelDraw, applyPull, applyPushResult,
    rightCollapsed, toggleRightPanel,
  } = useEditorStore(useShallow((s) => ({
    isZh: s.isZh, currentModel: s.currentModel,
    save: s.save, saving: s.saving, saveBanner: s.saveBanner, canUndo: s.canUndo, undo: s.undo,
    canRedo: s.canRedo, redo: s.redo, showSwitcher: s.showSwitcher, setShowSwitcher: s.setShowSwitcher,
    loadModels: s.loadModels, activeTool: s.activeTool, setActiveTool: s.setActiveTool,
    exportJSON: s.exportJSON, importJSON: s.importJSON, annotations: s.annotations,
    drawMode: s.drawMode, drawHint: s.drawHint, completeDraw: s.completeDraw, cancelDraw: s.cancelDraw,
    applyPull: s.applyPull, applyPushResult: s.applyPushResult,
    rightCollapsed: s.rightCollapsed, toggleRightPanel: s.toggleRightPanel,
  })));
  const [pmOpen, setPmOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const token = (() => {
    try { return localStorage.getItem('token') || ''; } catch { return ''; }
  })();

  const handlePush = async () => {
    if (!currentModel?.id || syncing) return;
    if (!token) { message.warning(isZh ? '未登录，无法同步' : 'Not signed in'); return; }
    setSyncing(true);
    try {
      const res = await pushAnnotations(
        currentModel.id,
        annotations as SyncableAnnotation[],
        token,
      );
      applyPushResult(res.newVersions, res.generatedUuids);
      if (res.conflicts.length) {
        message.warning(isZh
          ? `推送完成，但 ${res.conflicts.length} 条冲突待处理`
          : `Pushed, but ${res.conflicts.length} conflicts need review`);
      } else {
        message.info(isZh ? `已推送 ${res.applied} 条` : `Pushed ${res.applied}`);
      }
    } catch (e: any) {
      message.error(isZh ? `推送失败：${e?.message || e}` : `Push failed: ${e?.message || e}`);
    } finally {
      setSyncing(false);
    }
  };

  const handlePull = async () => {
    if (!currentModel?.id || syncing) return;
    if (!token) { message.warning(isZh ? '未登录，无法同步' : 'Not signed in'); return; }
    setSyncing(true);
    try {
      const res = await pullAnnotations(
        currentModel.id,
        token,
        annotations as SyncableAnnotation[],
        lastPullTime,
      );
      applyPull(res.merged);
      if (res.serverTime) lastPullTime = res.serverTime;
      message.info(isZh ? `已拉取 ${res.pulled} 条变更` : `Pulled ${res.pulled}`);
    } catch (e: any) {
      message.error(isZh ? `拉取失败：${e?.message || e}` : `Pull failed: ${e?.message || e}`);
    } finally {
      setSyncing(false);
    }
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
      <button className="aeed-btn" onClick={() => setPmOpen(true)} title={isZh ? '面板管理' : 'Panel Manager'} aria-label={isZh ? '面板管理' : 'Panel Manager'}>
        🧩 {isZh ? '面板' : 'Panels'}
      </button>
      <div className="aeed-spacer" />
      <div className="aeed-sep" />
      <button className="aeed-btn" onClick={handlePull} disabled={syncing || !currentModel?.id}
        title={isZh ? '从服务器拉取最新标注' : 'Pull latest from server'}>
        {syncing ? '⏳' : '☁️'} {isZh ? '拉取' : 'Pull'}
      </button>
      <button className="aeed-btn aeed-btn-primary" onClick={handlePush} disabled={syncing || !currentModel?.id}
        title={isZh ? '把本地标注推送到服务器' : 'Push local to server'}>
        {syncing ? '⏳' : '⬆️'} {isZh ? '推送' : 'Push'}
      </button>
      {saveBanner && <span className="aeed-banner">{saveBanner}</span>}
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
      <button className="aeed-btn" onClick={exportJSON} disabled={annotations.length === 0} title={isZh ? '导出 JSON' : 'Export JSON'}>
        📥 {isZh ? '导出' : 'Export'}
      </button>
      <label className="aeed-btn" title={isZh ? '导入 JSON' : 'Import JSON'}>
        📤 {isZh ? '导入' : 'Import'}
        <input type="file" accept=".json" hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) {
              const r = new FileReader();
              r.onload = () => importJSON(String(r.result));
              r.readAsText(f);
            }
            e.target.value = '';
          }}
        />
      </label>
      <>
        <button
          className={`aeed-btn ${activeTool === 'pin' ? 'aeed-btn-active' : ''}`}
          onClick={() => setActiveTool('pin')}
          title={isZh ? '点击模型表面添加标注' : 'Click model surface to add pin'}
        >
          📍 {isZh ? '标注' : 'Pin'}
        </button>
        <button className="aeed-btn aeed-btn-primary" onClick={save} disabled={saving || !currentModel}>
          {saving ? '⏳...' : `💾 ${isZh ? '保存' : 'Save'}`}
        </button>
        <button
          className="aeed-btn"
          onClick={toggleRightPanel}
          title={rightCollapsed ? (isZh ? '展开右侧面板' : 'Expand right panel') : (isZh ? '收拢右侧面板（让画布扩大）' : 'Collapse right panel (enlarge canvas)')}
        >
          {rightCollapsed ? '↦' : '↤'} {isZh ? '侧栏' : 'Panel'}
        </button>
        <button
          className="aeed-btn"
          onClick={() => exportActionLogs(`debug-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.log`)}
          title={isZh ? '导出操作日志 debug.log' : 'Export action log debug.log'}
        >
          🧾 日志
        </button>
      </>
      {pmOpen && <PanelManagerModal slot="right" onClose={() => setPmOpen(false)} />}
    </div>
  );
};
