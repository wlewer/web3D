/**
 * PublishedViewerPage - 发布展示页（Phase 4 · 商业化闭环）
 *
 * 路由 /view/:modelId —— 只读复现编辑器保存的标注（annotation:sync 下发）：
 * 加载模型（fetchPublicModelById）+ 后端 model_annotations 表标注 → PublishedModelViewer。
 * 客户/游客打开即见"编辑后的交付效果"，无需登录编辑。
 *
 * ★ 渲染引擎闭环：与 Showcase 同款 iframe 链路，
 *   流式模型优先用 stream_url(meta.json)，传递 camera/modelTransform/poster 给 viewer26。
 */
import React, { useEffect, useMemo, useState } from 'react';
import { fetchPublicModelById, type GalleryModelItem, resolveGalleryStreamUrl } from './Gallery/gallery.api';
import { PublishedModelViewer } from '../components/3d/annotations/PublishedModelViewer';
import { tf } from '@/i18n/dict';

const center: React.CSSProperties = {
  height: '100vh', width: '100%',
  display: 'flex', alignItems: 'center', justifyContent: 'center',
  background: '#0f172a', color: '#94a3b8', fontSize: 14,
};

export const PublishedViewerPage: React.FC = () => {
  const modelId = (window.location.pathname.split('/').filter(Boolean).pop() || '').trim();
  const [model, setModel] = useState<GalleryModelItem | null>(null);
  const [state, setState] = useState<'loading' | 'ok' | 'missing' | 'error'>('loading');

  useEffect(() => {
    if (!modelId) { setState('missing'); return; }
    let alive = true;
    // ★ 精确查询：调用 GET /api/v1/models/public?id=xxx，后端跳过分页直接定位
    fetchPublicModelById(modelId)
      .then((m) => {
        if (!alive) return;
        if (m) { setModel(m); setState('ok'); }
        else setState('missing');
      })
      .catch(() => { if (alive) setState('error'); });
    return () => { alive = false; };
  }, [modelId]);

  // ★ 与 Showcase 同款的流式 URL 解析：stream_url(meta.json) > model_url(原始文件)
  const modelUrl = useMemo(() => {
    if (!model) return '';
    return resolveGalleryStreamUrl(model);
  }, [model]);

  // ★ 从 metadata_json.renderConfig 提取 modelTransform（与 Showcase 一致）
  const modelTransform = useMemo(() => {
    if (!model?.metadata_json?.renderConfig?.modelTransform) return undefined;
    try {
      return JSON.stringify(model.metadata_json.renderConfig.modelTransform);
    } catch { return undefined; }
  }, [model]);

  // ★ 相机参数（已保存的镜头位置）
  const cameraParam = useMemo(() => {
    if (!model?.camera_params) return undefined;
    try {
      // 验证是否为合法 JSON
      JSON.parse(model.camera_params);
      return model.camera_params;
    } catch { return undefined; }
  }, [model]);

  if (!modelId || state === 'missing') {
    return <div style={center}>{tf('模型不存在或未发布')}</div>;
  }
  if (state === 'error') {
    return <div style={{ ...center, color: '#ff6b6b' }}>{tf('加载失败，请稍后重试')}</div>;
  }
  if (state === 'loading' || !model) {
    return <div style={center}>{tf('加载中…')}</div>;
  }

  const isStreaming = !!(model.has_streaming || model.stream_url);

  return (
    <div style={{ height: '100vh', width: '100%', background: '#0f172a' }}>
      <PublishedModelViewer
        modelId={model.id}
        modelUrl={modelUrl}
        isStreaming={isStreaming}
        title={model.name}
        camera={cameraParam}
        modelTransform={modelTransform}
        posterUrl={model.thumbnail_url || undefined}
      />
    </div>
  );
};

export default PublishedViewerPage;
