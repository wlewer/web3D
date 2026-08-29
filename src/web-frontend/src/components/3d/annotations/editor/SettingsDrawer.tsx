/**
 * SettingsDrawer - 编辑器「设置」抽屉（面板插件系统 v2 · 右侧抽屉）
 *
 * ★ 收拢顶栏按钮：主题(dark/light/pro) + 面板开关(panelRegistry) + 背景/装饰 + 数据同步(推/拉)
 *   都收纳到本抽屉，顶栏只留核心动作，解决"顶部按钮混乱"。
 *
 * @date 2026-08-27（UI 优化 · 设置抽屉）
 */
import React, { useState } from 'react';
import { message } from 'antd';
import { useEditorStore } from './editorStore';
import { useShallow } from 'zustand/react/shallow';
import { usePanelRegistry, type PanelDef } from '../panelRegistry';
import { BackgroundSettingsPanel } from './BackgroundSettingsPanel';
import { pushAnnotations, pullAnnotations, type SyncableAnnotation } from '../api/sync.api';
import type { EditorTheme } from './editorTypes';

const THEMES: { id: EditorTheme; label: string }[] = [
  { id: 'dark', label: '深色' },
  { id: 'light', label: '浅色' },
  { id: 'pro', label: '专业' },
];

export const SettingsDrawer: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const { isZh, theme, setTheme, annotations, currentModel, applyPull, applyPushResult, exportJSON, importJSON } =
    useEditorStore(useShallow((s) => ({
      isZh: s.isZh, theme: s.theme, setTheme: s.setTheme,
      annotations: s.annotations, currentModel: s.currentModel,
      applyPull: s.applyPull, applyPushResult: s.applyPushResult,
      exportJSON: s.exportJSON, importJSON: s.importJSON,
    })));
  const registry = usePanelRegistry();
  const [panels, setPanels] = useState<PanelDef[]>(() =>
    registry.getAllPanelsBySlot('right').concat(registry.getAllPanelsBySlot('left'), registry.getAllPanelsBySlot('topbar')));
  const [syncing, setSyncing] = useState(false);

  React.useEffect(() => {
    return registry.subscribePanels(() =>
      setPanels(registry.getAllPanelsBySlot('right').concat(registry.getAllPanelsBySlot('left'), registry.getAllPanelsBySlot('topbar'))),
    );
  }, [registry]);

  const togglePanel = (id: string, enabled: boolean) => registry.setPanelEnabled(id, enabled);

  const token = (() => { try { return localStorage.getItem('token') || ''; } catch { return ''; } })();

  const doPush = async () => {
    if (!currentModel?.id || syncing) return;
    if (!token) { message.warning(isZh ? '未登录，无法同步' : 'Not signed in'); return; }
    setSyncing(true);
    try {
      const res = await pushAnnotations(currentModel.id, annotations as SyncableAnnotation[], token);
      applyPushResult(res.newVersions, res.generatedUuids);
      message.info(isZh ? `已推送 ${res.applied} 条` : `Pushed ${res.applied}`);
    } catch (e: any) { message.error(isZh ? `推送失败：${e?.message || e}` : `Push failed: ${e?.message || e}`); }
    finally { setSyncing(false); }
  };
  const doPull = async () => {
    if (!currentModel?.id || syncing) return;
    if (!token) { message.warning(isZh ? '未登录，无法同步' : 'Not signed in'); return; }
    setSyncing(true);
    try {
      const res = await pullAnnotations(currentModel.id, token, annotations as SyncableAnnotation[], undefined);
      applyPull(res.merged);
      message.info(isZh ? `已拉取 ${res.pulled} 条` : `Pulled ${res.pulled}`);
    } catch (e: any) { message.error(isZh ? `拉取失败：${e?.message || e}` : `Pull failed: ${e?.message || e}`); }
    finally { setSyncing(false); }
  };

  return (
    <>
      <div className={`ae-settings-mask ${open ? 'open' : ''}`} onClick={onClose} />
      <div className={`ae-settings-drawer ${open ? 'open' : ''}`} role="dialog" aria-modal="true">
        <div className="ae-settings-head">
          <span className="ae-settings-title">⚙️ {isZh ? '设置' : 'Settings'}</span>
          <button className="ae-settings-close" onClick={onClose}>✕</button>
        </div>
        <div className="ae-settings-body">
          {/* 主题 */}
          <section className="ae-settings-sec">
            <div className="ae-settings-label">{isZh ? '主题' : 'Theme'}</div>
            <div className="ae-theme-switch">
              {THEMES.map((t) => (
                <button
                  key={t.id}
                  className={`ae-theme-btn ${theme === t.id ? 'active' : ''}`}
                  onClick={() => setTheme(t.id)}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </section>

          {/* 面板开关（动态调动：右侧属性/数据/看板 等可开可关） */}
          <section className="ae-settings-sec">
            <div className="ae-settings-label">{isZh ? '面板（动态调动）' : 'Panels'}</div>
            {panels.length === 0 && <div className="ae-settings-empty">{isZh ? '无面板' : 'No panels'}</div>}
            {panels.map((p) => (
              <div key={p.id} className="ae-settings-row">
                <span className="ae-settings-row-ico">{p.icon || '▫️'}</span>
                <span className="ae-settings-row-name">{p.title}</span>
                <button
                  className={`ae-switch ${p.enabled ? 'on' : ''}`}
                  onClick={() => togglePanel(p.id, !p.enabled)}
                  aria-label={`toggle-${p.id}`}
                  title={p.enabled ? (isZh ? '关闭' : 'Off') : (isZh ? '开启' : 'On')}
                />
              </div>
            ))}
          </section>

          {/* 背景/装饰 */}
          <section className="ae-settings-sec">
            <div className="ae-settings-label">{isZh ? '背景与装饰' : 'Background & Decoration'}</div>
            <div className="ae-settings-bg"><BackgroundSettingsPanel /></div>
          </section>

          {/* 数据同步 */}
          <section className="ae-settings-sec">
            <div className="ae-settings-label">{isZh ? '数据同步（云端/本地）' : 'Data Sync'}</div>
            <div className="ae-settings-row-actions">
              <button className="ae-btn" onClick={doPush} disabled={syncing || !currentModel?.id}>
                ⬆️ {isZh ? '推送' : 'Push'}
              </button>
              <button className="ae-btn" onClick={doPull} disabled={syncing || !currentModel?.id}>
                ☁️ {isZh ? '拉取' : 'Pull'}
              </button>
            </div>
          </section>

          {/* ★ 导入/导出（低频管理动作，从顶栏收拢到设置抽屉） */}
          <section className="ae-settings-sec">
            <div className="ae-settings-label">{isZh ? '导入 / 导出' : 'Import / Export'}</div>
            <div className="ae-settings-row-actions">
              <button className="ae-btn" onClick={exportJSON} disabled={annotations.length === 0}>
                📥 {isZh ? '导出 JSON' : 'Export JSON'}
              </button>
              <label className="ae-btn" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}>
                📤 {isZh ? '导入 JSON' : 'Import JSON'}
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
            </div>
          </section>
        </div>
      </div>
      <style>{`
        /* ★ 第 15 轮：设置抽屉改为右侧面板内嵌（不占全屏，只占面板区域） */
        .ae-settings-mask{position:absolute;inset:0;background:rgba(5,8,14,.5);z-index:180;display:none}
        .ae-settings-mask.open{display:block}
        .ae-settings-drawer{position:absolute;top:0;left:0;right:0;bottom:0;width:100%;height:100%;background:var(--panel,#171a24);z-index:190;transform:translateX(100%);transition:transform .25s ease;display:flex;flex-direction:column}
        .ae-settings-drawer.open{transform:none}
        .ae-settings-head{padding:11px 14px;border-bottom:1px solid var(--border,rgba(255,255,255,.1));display:flex;align-items:center;flex-shrink:0}
        .ae-settings-title{font-size:13px;font-weight:700}
        .ae-settings-close{margin-left:auto;background:none;border:none;color:var(--text-dim,#8a90a3);font-size:14px;cursor:pointer}
        .ae-settings-close:hover{color:var(--text,#e6e9f2)}
        .ae-settings-body{flex:1;overflow-y:auto;padding:12px 14px;display:flex;flex-direction:column;gap:14px}
        .ae-settings-label{font-size:10px;text-transform:uppercase;letter-spacing:.8px;color:var(--text-dim,#8a90a3);margin-bottom:6px}
        .ae-theme-switch{display:flex;gap:4px;padding:3px;background:var(--bg-2,#12141c);border-radius:7px}
        .ae-theme-btn{flex:1;padding:5px 8px;border-radius:6px;font-size:11px;cursor:pointer;color:var(--text-dim,#8a90a3);border:none;background:transparent;transition:all .15s}
        .ae-theme-btn.active{background:var(--primary,#3b82f6);color:#fff}
        .ae-settings-row{display:flex;align-items:center;gap:8px;padding:7px 0;border-bottom:1px solid var(--border,rgba(255,255,255,.06));font-size:11px}
        .ae-settings-row-ico{font-size:13px}
        .ae-settings-row-name{flex:1}
        .ae-settings-empty{font-size:11px;color:var(--text-dim,#8a90a3)}
        .ae-switch{width:32px;height:18px;border-radius:9px;background:var(--panel-2,#1d2130);border:1px solid var(--border,rgba(255,255,255,.12));position:relative;cursor:pointer;transition:background .2s}
        .ae-switch::after{content:'';position:absolute;top:2px;left:2px;width:12px;height:12px;border-radius:50%;background:var(--text-dim,#8a90a3);transition:all .2s}
        .ae-switch.on{background:var(--primary,#3b82f6)}
        .ae-switch.on::after{left:16px;background:#fff}
        .ae-settings-bg{padding:2px 0}
        .ae-settings-row-actions{display:flex;gap:6px}
        .ae-btn{flex:1;padding:5px 10px;border-radius:5px;cursor:pointer;font-size:11px;border:1px solid var(--border,rgba(255,255,255,.1));background:var(--bg-2,#12141c);color:var(--text,#e6e9f2)}
        .ae-btn:hover{border-color:var(--primary,#3b82f6);color:var(--primary,#3b82f6)}
        .ae-btn:disabled{opacity:.4;cursor:not-allowed}
      `}</style>
    </>
  );
};

export default SettingsDrawer;
