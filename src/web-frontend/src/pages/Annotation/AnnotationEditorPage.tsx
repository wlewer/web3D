/**
 * AnnotationEditorPage - 标注编辑器（基于组件库重构版）
 *
 * 这是后台可配置的菜单页面（nav_menu.page_component = 'annotation-editor'）。
 * 内部组合 AnnotationLayer + AnnotationPanel + AnnotationToolbar 三个可复用组件。
 *
 * 后续可在其他菜单页面直接复用这些组件（不再需要跳转到这个页面）。
 *
 * 后台控制点：
 *   - default_model_id      : 默认模型ID
 *   - editable              : 是否允许编辑
 *   - show_model_switcher   : 是否显示模型切换面板
 *   - model_switcher_side   : 模型面板位置 'left'|'right'
 *
 * @version 3.0.0 - 重构为组件库版本
 */
import { useState, useCallback, useMemo, useEffect } from 'react';
import { ModelSwitcherSidebar } from '../../components/ModelSwitcherSidebar';
import type { GalleryModelItem } from '../Gallery/gallery.api';
import { fetchPublicModels } from '../Gallery/gallery.api';
import { AnnotationLayer, AnnotationPanel, AnnotationToolbar } from '../../components/annotation';
import type { ModelAnnotation } from '../../components/3d/annotations/types/ModelAnnotationTypes';

interface AnnotationEditorPageProps {
  onNavigate?: (page: string) => void;
  pageConfig?: Record<string, any>;
  layoutKey?: string;
}

const API_BASE = '/api/v1';

export function AnnotationEditorPage({
  onNavigate,
  pageConfig = {},
}: AnnotationEditorPageProps) {
  void onNavigate;

  const [, setModels] = useState<GalleryModelItem[]>([]);
  const [currentModel, setCurrentModel] = useState<GalleryModelItem | null>(null);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveBanner, setSaveBanner] = useState('');
  const [draftAnnotations, setDraftAnnotations] = useState<ModelAnnotation[]>([]);
  const [refreshKey, setRefreshKey] = useState(0);

  // 从后台 config 读取控制点
  const cfg = pageConfig || {};
  const showSwitcher = cfg.show_model_switcher !== false;
  const switcherSide: 'left' | 'right' = cfg.model_switcher_side === 'left' ? 'left' : 'right';
  const editable = cfg.editable !== false;
  const defaultModelId = cfg.default_model_id as string | undefined;

  // 加载模型列表
  const loadModels = useCallback(async () => {
    try {
      const res = await fetchPublicModels({ page_size: 100 });
      const data = (res.data || []).filter(m => m.stream_url || m.has_streaming || m.model_url);
      setModels(data);
      const target = defaultModelId
        ? data.find(m => m.id === defaultModelId)
        : data[0];
      if (target) setCurrentModel(target);
    } catch (e) {
      console.error('[AnnotationEditorPage] 加载模型列表失败:', e);
    }
  }, [defaultModelId]);

  useEffect(() => {
    loadModels();
  }, [loadModels]);

  // 切换模型时退出编辑模式
  useEffect(() => {
    setEditing(false);
    setSaveBanner('');
  }, [currentModel?.id]);

  // 从模型 metadata_json 读取已有标注
  const initialAnnotations = useMemo<ModelAnnotation[]>(() => {
    const meta = currentModel?.metadata_json;
    if (meta && Array.isArray(meta.annotations)) {
      return (meta.annotations as any[]).map((a, i) => ({
        id: a.id || `ann-${i}`,
        title: a.title || '标注',
        description: a.description || '',
        position: Array.isArray(a.position) && a.position.length === 3
          ? [a.position[0], a.position[1], a.position[2]] as [number, number, number]
          : [0, 0, 0],
        color: a.color,
      }));
    }
    return [];
  }, [currentModel]);

  // 进入编辑时同步 draft
  const handleStartEdit = useCallback(() => {
    setDraftAnnotations(initialAnnotations);
    setEditing(true);
  }, [initialAnnotations]);

  const handleCancel = useCallback(() => {
    setDraftAnnotations(initialAnnotations);
    setEditing(false);
  }, [initialAnnotations]);

  const handleSave = useCallback(async () => {
    if (!currentModel?.id) return;
    setSaving(true);
    setSaveBanner('💾 正在保存...');
    try {
      const existingMeta = currentModel.metadata_json || {};
      const annotationsForBackend = draftAnnotations.map(a => ({
        id: a.id,
        title: a.title,
        description: a.description,
        position: a.position,
        color: a.color,
      }));
      const nextMeta = { ...existingMeta, annotations: annotationsForBackend };
      const token = localStorage.getItem('token');
      const resp = await fetch(`${API_BASE}/models/${currentModel.id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ metadata_json: nextMeta }),
      });
      if (!resp.ok) {
        setSaveBanner(`⚠️ 保存失败(${resp.status})：需登录`);
        return;
      }
      setCurrentModel(prev => prev ? { ...prev, metadata_json: nextMeta } : prev);
      setSaveBanner(`✅ 已保存 ${draftAnnotations.length} 个标注`);
      setRefreshKey(k => k + 1); // 刷新 iframe，应用新 settings
      setEditing(false);
    } catch (e) {
      setSaveBanner(`⚠️ 保存异常：${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  }, [currentModel, draftAnnotations]);

  const handleModelChange = useCallback((model: GalleryModelItem) => {
    setCurrentModel(model);
  }, []);

  const currentAnnotations = editing ? draftAnnotations : initialAnnotations;
  const modelUrl = currentModel?.stream_url || currentModel?.model_url || '';
  const isStreaming = !!(currentModel?.has_streaming || currentModel?.stream_url);

  return (
    <div style={{
      minHeight: '100vh',
      background: 'linear-gradient(135deg, #0f172a, #1e293b)',
      color: '#fff',
      fontFamily: 'system-ui, sans-serif',
      display: 'flex',
      flexDirection: 'column',
    }}>
      {/* ── 顶部标题栏 ── */}
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        padding: '12px 20px',
        background: 'rgba(255,255,255,0.05)',
        borderBottom: '1px solid rgba(255,255,255,0.08)',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span style={{ fontSize: 18 }}>🏷️</span>
          <span style={{ fontSize: 15, fontWeight: 700 }}>模型标注编辑器</span>
          {currentModel && (
            <span style={{ fontSize: 12, color: '#94a3b8' }}>
              · {currentModel.name}
            </span>
          )}
        </div>
        <AnnotationToolbar
          editing={editing}
          editable={editable}
          saveBanner={saveBanner}
          saving={saving}
          onStartEdit={handleStartEdit}
          onCancelEdit={handleCancel}
          onSave={handleSave}
        />
      </div>

      {/* ── 主区（iframe + viewer26） ── */}
      <div style={{ flex: 1, position: 'relative' }}>
        {currentModel && (
          <AnnotationLayer
            modelId={currentModel.id}
            modelUrl={modelUrl}
            isStreaming={isStreaming}
            editing={editing}
            refreshKey={refreshKey}
          />
        )}

        {/* 左侧模型切换面板 */}
        {showSwitcher && (
          <ModelSwitcherSidebar
            activeModelId={currentModel?.id}
            onModelChange={handleModelChange}
            onClose={() => {}}
            visible
            side={switcherSide}
          />
        )}
      </div>

      {/* ── 标注编辑面板（编辑模式） ── */}
      <AnnotationPanel
        visible={editing && editable}
        editing={editing}
        annotations={currentAnnotations}
        onChange={setDraftAnnotations}
        onCancel={handleCancel}
        onSave={handleSave}
        side="right"
      />
    </div>
  );
}

export default AnnotationEditorPage;