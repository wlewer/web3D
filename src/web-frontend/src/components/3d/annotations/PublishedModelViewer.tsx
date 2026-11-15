/**
 * PublishedModelViewer - 只读发布展示组件（Phase 4 · 展示页 annotation:sync 下发）
 *
 * ★ 复用 EditorCanvas 同款渲染栈：viewer26 iframe + 引擎无关 AnnotationLayer（DOM 覆盖层）
 *   + IframeAnnotationViewerHandle 桥接相机矩阵；标注从后端 model_annotations 表读取。
 * ★ 只读：editable=false、无编辑面板、无工具栏——客户/游客打开的"交付视图"。
 * ★ 任意展示页（gallery/showcase/发布页）嵌入本组件即可复现编辑器保存的标注与几何渲染。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AnnotationLayer as Viewer26Iframe } from '../../annotation';
import { AnnotationLayer as EngineAnnotationLayer } from './AnnotationLayer';
import { createIframeAnnotationViewerHandle } from './IframeAnnotationViewerHandle';
import { getAnnotationApiAdapter } from './api/annotationAdapter';
import { AnnotationEditorProvider } from './editor/AnnotationEditorContext';
import { ToastProvider } from './editor/ToastProvider';
import type { ExtendedAnnotation } from './editor/editorTypes';

export const PublishedModelViewer: React.FC<{
  modelId: string;
  modelUrl: string;
  isStreaming?: boolean;
  title?: string;
  /** 保存的相机参数 JSON 字符串（透传 viewer26 ?camera=） */
  camera?: string;
  /** 模型坐标变换 JSON 字符串（透传 viewer26 ?modelTransform=） */
  modelTransform?: string;
  /** 海报/缩略图 URL（viewer26 加载期背景图） */
  posterUrl?: string;
}> = ({ modelId, modelUrl, isStreaming, title, camera, modelTransform, posterUrl }) => {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const handleRef = useRef<ReturnType<typeof createIframeAnnotationViewerHandle> | null>(null);
  const [annotations, setAnnotations] = useState<ExtendedAnnotation[]>([]);
  const [loading, setLoading] = useState(true);
  const annotationsRef = useRef(annotations);
  annotationsRef.current = annotations;

  // ★ annotation:sync 下发：优先发布快照（metadata_json.published，版本化），
  //   未发布回退 model_annotations 表（编辑器保存的主真源）
  useEffect(() => {
    let alive = true;
    setLoading(true);
    let token: string | undefined;
    try { token = localStorage.getItem('token') || undefined; } catch { token = undefined; }
    const adapter = getAnnotationApiAdapter();
    (async () => {
      let list: Record<string, any>[] | null = null;
      if (adapter.fetchPublished) {
        const pub = await adapter.fetchPublished(modelId, token).catch(() => null);
        list = pub?.annotations ?? null;
      }
      if (!list) {
        list = await adapter.listAnnotations(modelId, token).catch(() => []);
      }
      if (alive) setAnnotations((list as ExtendedAnnotation[]).map((a) => ({ ...a })));
    })().finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [modelId]);

  // 桥接 viewer26 相机矩阵（与 EditorCanvas 同款；modelId 变化重建句柄）
  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    const handle = createIframeAnnotationViewerHandle({
      iframe,
      getAnnotations: () => annotationsRef.current.map((a) => ({ id: a.id, position: a.position })),
    });
    handleRef.current = handle;
    return () => { handle.destroy(); handleRef.current = null; };
  }, [modelId]);

  const getViewer = useCallback(() => handleRef.current, []);

  return (
    // ★ 只读展示页复用 EditorCanvas 同款渲染栈：AnnotationLayer 依赖 editorStore，
    //   必须在 AnnotationEditorProvider 内渲染；Provider 内部又用 useToast()
    //   → 按 AnnotationEditorApp 的嵌套顺序：ToastProvider 在外层包裹。
    //   pageConfig.editable=false：不让展示页进入 placingMode/自动保存等编辑态。
    <ToastProvider>
    <AnnotationEditorProvider pageConfig={{ editable: false }}>
    <div style={{ position: 'relative', width: '100%', height: '100%', background: '#0f172a', overflow: 'hidden' }}>
      {title && (
        <div style={{
          position: 'absolute', top: 10, left: 12, zIndex: 30,
          color: '#e2e8f0', fontSize: 15, fontWeight: 600,
          textShadow: '0 1px 4px rgba(0,0,0,0.6)', pointerEvents: 'none',
        }}>
          {title}
        </div>
      )}
      {loading && (
        <div style={{
          position: 'absolute', inset: 0, zIndex: 28,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          color: '#94a3b8', background: 'rgba(15,23,42,0.4)', pointerEvents: 'none',
          fontSize: 13,
        }}>
          加载标注中…
        </div>
      )}
      <Viewer26Iframe
        ref={iframeRef}
        modelId={modelId}
        modelUrl={modelUrl}
        isStreaming={isStreaming}
        editing={false}
        className="ann-v2-viewer"
        customCamera={camera}
        customModelTransform={modelTransform}
        customPosterUrl={posterUrl}
      />
      {/* 引擎无关标注层（只读：点击 Pin 弹 Popup，由 Layer 内部处理选中） */}
      <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
        <EngineAnnotationLayer
          annotations={annotations}
          onGetViewer={getViewer}
          editable={false}
          enableOcclusion
          enableBackfaceCull
          maxDisplayDistance={0}
          pinSize={28}
          pinColor="#3b82f6"
          showNumbers
        />
      </div>
    </div>
    </AnnotationEditorProvider>
    </ToastProvider>
  );
};

export default PublishedModelViewer;
