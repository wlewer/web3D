/**
 * AnnotationLayer - viewer26 iframe 标注渲染层（可复用）
 *
 * 用 iframe + viewer26 引擎渲染模型（与 `/app/streamed-sog/` 实验界面一致）。
 * viewer26 自带完整 Annotation 系统（Pin、tooltip、遮挡、navigation）。
 *
 * 父组件只需要提供 modelUrl，组件自动构建 iframe URL。
 * 标注通过 settings.json API 注入。
 *
 * 用法：
 * ```tsx
 * <AnnotationLayer
 *   modelId={model.id}
 *   modelUrl={model.streamUrl || model.modelUrl}
 *   annotations={annotations}
 *   editing={editing}
 * />
 * ```
 *
 * @version 1.0.0
 */
import React, { useMemo } from 'react';
import { getT } from '../../i18n';
import { getModelBase } from '../../utils/apiConfig';

export interface AnnotationLayerProps {
  /** 模型 ID（用于 settings URL 和 poster URL） */
  modelId?: string;
  /** 模型 URL（meta.json 或 .spz/.ply 等） */
  modelUrl: string;
  /** 是否编辑模式（影响 viewer26 UI 可见性） */
  editing?: boolean;
  /** 是否流式模型（影响 iframe URL 构造） */
  isStreaming?: boolean;
  /** 自定义 settings URL（覆盖默认的 /api/v1/models/{id}/viewer-settings） */
  customSettingsUrl?: string;
  /** 自定义 poster URL */
  customPosterUrl?: string;
  /** 自定义 camera 参数（JSON 字符串） */
  customCamera?: string;
  /** 自定义 modelTransform（JSON 字符串） */
  customModelTransform?: string;
  /** 背景色（用于 iframe 内 viewer26 之外的背景过渡） */
  backgroundColor?: string;
  /** iframe key 强制刷新（用于标注保存后即时更新） */
  refreshKey?: number;
  /** 类名 */
  className?: string;
  style?: React.CSSProperties;
}

export const AnnotationLayer = React.forwardRef<HTMLIFrameElement, AnnotationLayerProps>(({
  modelId,
  modelUrl,
  editing: _editing = false, // ★ S1 修复：保留 props 向后兼容，但不再用于 iframe URL（避免编辑切换触发重建导致模型"消失"）
  isStreaming,
  customSettingsUrl,
  customPosterUrl,
  customCamera,
  customModelTransform,
  backgroundColor = '#0f172a',
  refreshKey = 0,
  className,
  style,
}, ref) => {
  // 构建 viewer26 iframe URL（与 SogLabCard 同样的格式）
  const iframeSrc = useMemo(() => {
    if (!modelUrl) return '';
    const params = new URLSearchParams();
    // ★ 缓存击穿：每次 viewer26 index.js 协议层升级必须同步改这里，否则浏览器/代理仍用旧版本
    params.set('_cb', '20260824-15');
    params.set('content', modelUrl);
    params.set('webgl', '1');
    // ★ 始终隐藏 viewer26 自带 UI（NavCursor 工具栏），避免覆盖编辑器自己的顶部栏/工具栏。
    // ★ 关键修复：把 editing 从 useMemo deps 移除（改成始终 noui=1）—— editing 切换不再触发 iframe 重建 → 模型不会"消失"。
    params.set('noui', '1');
    // ★ 禁用相机自动动画：否则 cameraMode 默认 'anim' 被动画接管，用户无法手动拖拽旋转。
    params.set('noanim', '1');

    // settings URL：优先 custom，否则用后端 API
    let settingsUrl = customSettingsUrl;
    if (!settingsUrl && modelId) {
      settingsUrl = `/api/v1/models/${modelId}/viewer-settings`;
    }
    if (settingsUrl) params.set('settings', settingsUrl);

    if (customPosterUrl) {
      params.set('poster', customPosterUrl);
    } else if (!isStreaming && modelId) {
      // ★ poster 必须直连后端（或 Nginx 反代 origin），iframe 里相对路径会落在 :5173 前端 dev server 导致 404
      params.set('poster', `${getModelBase()}/static/previews/${modelId}.webp`);
    }

    if (customCamera) params.set('camera', customCamera);
    if (customModelTransform) params.set('modelTransform', customModelTransform);

    return `/app/supersplat-viewer26/index.html?${params.toString()}`;
  }, [modelUrl, modelId, isStreaming, customSettingsUrl, customPosterUrl, customCamera, customModelTransform]);

  if (!modelUrl) {
    return (
      <div style={{
        width: '100%', height: '100%',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        background: backgroundColor, color: '#94a3b8',
      }}>
        {getT().viewer.loadingModel}
      </div>
    );
  }

  return (
    <iframe
      key={refreshKey}
      ref={ref}
      src={iframeSrc}
      allow="autoplay; fullscreen; cross-origin-isolated; xr-spatial-tracking"
      className={className}
      tabIndex={0}
      onLoad={(e) => {
        // 让 iframe 自动聚焦，确保 wheel/键盘事件优先进入引擎
        (e.currentTarget as HTMLIFrameElement).focus();
      }}
      style={{
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        border: 'none',
        background: backgroundColor,
        display: 'block',
        ...style,
      }}
      title={`model-${modelId || 'unknown'}`}
    />
  );
});
AnnotationLayer.displayName = 'AnnotationLayer';

export default AnnotationLayer;