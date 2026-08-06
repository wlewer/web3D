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

export const AnnotationLayer: React.FC<AnnotationLayerProps> = ({
  modelId,
  modelUrl,
  editing = false,
  isStreaming,
  customSettingsUrl,
  customPosterUrl,
  customCamera,
  customModelTransform,
  backgroundColor = '#0f172a',
  refreshKey = 0,
  className,
  style,
}) => {
  // 构建 viewer26 iframe URL（与 SogLabCard 同样的格式）
  const iframeSrc = useMemo(() => {
    if (!modelUrl) return '';
    const params = new URLSearchParams();
    params.set('content', modelUrl);
    params.set('webgl', '1');
    // 始终隐藏 viewer26 自带 UI（NavCursor 工具栏），避免覆盖编辑器自己的顶部栏/工具栏。
    // 相机交互（旋转/缩放）由引擎内部 inputController 处理，noui 仅隐藏 UI 层不影响交互。
    // 编辑模式通过 window.postMessage 的 pick/focus 命令与引擎通信。
    params.set('noui', '1');

    // settings URL：优先 custom，否则用后端 API
    let settingsUrl = customSettingsUrl;
    if (!settingsUrl && modelId) {
      settingsUrl = `/api/v1/models/${modelId}/viewer-settings`;
    }
    if (settingsUrl) params.set('settings', settingsUrl);

    if (customPosterUrl) {
      params.set('poster', customPosterUrl);
    } else if (!isStreaming && modelId) {
      params.set('poster', `/static/previews/${modelId}.webp`);
    }

    if (customCamera) params.set('camera', customCamera);
    if (customModelTransform) params.set('modelTransform', customModelTransform);

    return `/app/supersplat-viewer26/index.html?${params.toString()}`;
  }, [modelUrl, modelId, editing, isStreaming, customSettingsUrl, customPosterUrl, customCamera, customModelTransform]);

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
      src={iframeSrc}
      allow="autoplay; fullscreen; cross-origin-isolated; xr-spatial-tracking"
      className={className}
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
};

export default AnnotationLayer;