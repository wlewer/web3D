// ★ frame 延迟方案常量（递增延迟，适应不同模型加载时间）
const FRAME_DELAYS = [500, 1500, 3000, 5000, 8000];

/**
 * 3D模型预览弹窗组件（智能流式加载）
 *
 * 加载策略（高斯泼溅最佳实践）：
 *   1. 有 streamUrl（meta.json + .webp）→ 使用 PlayCanvas Viewer 流式加载
 *      渐进式 LOD、极速首帧、最佳渲染效果
 *   2. 无 streamUrl → 使用 Three.js (UniversalGaussianCardV2) 回退渲染
 *      GLB/GLTF/PLY/SPZ/Splat 等多格式支持
 *   3. 自动居中镜头，标注流式标签
 */
import React, { useRef, useEffect, useState, useMemo } from 'react';
import { Modal, Tag, Button } from 'antd';
import { message } from '@/shared/message';
import { DownloadOutlined, LoadingOutlined, EyeOutlined } from '@ant-design/icons';
import { UniversalGaussianCardV2 } from '@/components/3d/UniversalGaussianCardV2';
import { modelApi } from '@/admin/modules/model/api';
import { useResolvedViewerBase } from '@/core/template/useResolvedViewerBase';
import { tf } from '@/i18n/dict';

// 将后端文件路径转换为浏览器可访问的URL
const resolveModelUrl = (url?: string): string => {
  if (!url) return '';
  if (url.startsWith('uploads/generation/')) {
    return '/generation-models/' + url.slice('uploads/generation/'.length);
  }
  if (url.startsWith('uploads/')) return '/' + url;
  if (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('/')) return url;
  return '/' + url;
};

interface ModelPreviewModalProps {
  visible: boolean;
  model: any;
  onClose: () => void;
}

export const ModelPreviewModal: React.FC<ModelPreviewModalProps> = ({
  visible,
  model,
  onClose,
}) => {
  // 注意：不能在 Hooks 之前提前 return（违反 Hooks 规则会触发
  // "Expected static flag was missing" 警告），null 检查移到所有 Hooks 之后
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [viewerReady, setViewerReady] = useState(false);
  // ★ 从 API 获取完整模型数据（含 metadataJson），因为列表页不返回该字段
  const [fullModelData, setFullModelData] = useState<any>(null);
  const fetchRef = useRef(false);
  useEffect(() => {
    if (visible && model?.id && !fetchRef.current) {
      fetchRef.current = true;
      // 失败留痕：拿不到 metadataJson 时预览信息会缺项，静默会让排查无从下手
      modelApi.getById(model.id).then(res => setFullModelData(res.data))
        .catch((err) => console.warn('获取模型完整数据失败（预览将缺少 metadataJson）:', err));
    }
    if (!visible) {
      fetchRef.current = false;
      setFullModelData(null);
    }
  }, [visible, model?.id]);
  // ★ 优先使用完整 API 数据，否则用列表数据（如无 metadataJson）
  const effectiveModel = fullModelData || model || {};

  const formatFileSize = (bytes: number) => {
    if (!bytes) return '-';
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(2)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  };

  // 智能 URL 解析：优先流式，回退原格式
  const rawUrl = effectiveModel.modelUrl || effectiveModel.model_url || '';
  const modelUrl = resolveModelUrl(rawUrl);
  const streamUrl = effectiveModel.streamUrl || effectiveModel.stream_url || '';
  const hasStreaming = !!(effectiveModel.hasStreaming || streamUrl);
  const format = (effectiveModel.format || '').toLowerCase();
  const supportedFormats = ['glb', 'gltf', 'ply', 'splat', 'spz', 'stl', 'obj', 'sog'];

  // ★ 读取模型变换参数（用于修复倒立模型）
  //    axios 拦截器自动 snake_case → camelCase，所以后端 metadata_json 在前端是 metadataJson
  const modelTransform = useMemo(() => {
    const meta = (effectiveModel as any)?.metadataJson || (effectiveModel as any)?.metadata || {};
    const rc = meta.renderConfig || {};
    return rc.modelTransform || null;
  }, [effectiveModel]);

  // ★ 动态解析渲染引擎：默认使用全局 stable 的 iframe 引擎（后台可配置/绑定），
  //   不再硬编码 supersplat-viewer26，确保「引擎版本/菜单渲染引擎绑定」真正生效
  const { base: resolvedViewerBase, loading: viewerLoading } = useResolvedViewerBase('iframe');

  // 流式 Viewer URL 构建（PlayCanvas，最佳 GSplat 渲染）
  const streamViewerUrl = useMemo(() => {
    if (!streamUrl && !modelUrl) return '';
    // 如果已有 streamUrl 直接用，否则自动从 modelUrl 推断 meta.json
    const contentUrl = streamUrl || modelUrl.replace(/\/[^/]+\.(ply|spz|splat)$/, '/meta.json');
    // ★ Hook 已返回含入口的完整路径；仍在解析时（base 为空）不构造，交给上层 loading 守卫
    const base = resolvedViewerBase;
    if (!base) return '';
    // ★ 2026-11-08：不再加 `&ministats=true` —— 预览弹窗左下角那堆 Splats/Frame/GPU/VRAM 对用户无用，
    //   且会压住画面；按需渲染不依赖它（无 ministats 时只在相机变化/流式新数据时出帧）。
    let url = `${base}?content=${encodeURIComponent(contentUrl)}`;
    // ★ 传入 modelTransform（用于修正方向/位置/缩放）
    if (modelTransform) {
      url += `&modelTransform=${encodeURIComponent(JSON.stringify(modelTransform))}`;
    }
    return url;
  }, [streamUrl, modelUrl, modelTransform, resolvedViewerBase]);

  // 流式加载完成后自动居中镜头（递增延迟 frame，确保不同大小的模型都能准确定位）
  useEffect(() => {
    if (!visible || !hasStreaming) return;
    setViewerReady(false);
    let frameTimeout: NodeJS.Timeout | null = null;
    let attempts = 0;

    const handler = (event: MessageEvent) => {
      if (event.data === 'viewer-loaded') {
        setViewerReady(true);
        attempts = 0;
        const sendFrame = () => {
          attempts++;
          try { iframeRef.current?.contentWindow?.postMessage('frame', '*'); } catch {}
          if (attempts < FRAME_DELAYS.length) {
            frameTimeout = setTimeout(sendFrame, FRAME_DELAYS[attempts - 1]);
          }
        };
        sendFrame();
      }
    };
    window.addEventListener('message', handler);
    return () => {
      window.removeEventListener('message', handler);
      if (frameTimeout) clearTimeout(frameTimeout);
    };
  }, [visible, hasStreaming]);

  // ★ 所有 Hooks 已调用完毕，此处提前 return 是安全的
  if (!model) return null;

  const handleDownload = () => {
    if (streamUrl || modelUrl) {
      const a = document.createElement('a');
      a.href = streamUrl || modelUrl;
      a.download = model.name || 'model';
      a.click();
      message.success(tf('开始下载'));
    }
  };

  // ========== 渲染 ==========

  const titleContent = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <span>🎨 3D模型预览</span>
      <Tag color="blue">{model.format?.toUpperCase() || '未知'}</Tag>
      {hasStreaming && <Tag color="purple" icon={<EyeOutlined />}>{tf('流式渲染')}</Tag>}
      {model.status === 'approved' && <Tag color="green">{tf('已审核')}</Tag>}
    </div>
  );

  // 流式格式 + 支持 → 使用 PlayCanvas Viewer
  // ★ 引擎 base 解析完成前（viewerLoading）显示 loading 骨架，避免首帧回退 URL 再换源导致的重加载闪烁
  const showStreaming = hasStreaming && streamViewerUrl && !viewerLoading;

  return (
    <Modal
      title={titleContent}
      open={visible}
      onCancel={onClose}
      width={960}
      footer={
        <Button type="primary" icon={<DownloadOutlined />} onClick={handleDownload}
          disabled={!modelUrl && !streamUrl}>
          下载模型
        </Button>
      }
      destroyOnHidden
    >
      {/* 模型信息 */}
      <div style={{
        marginBottom: 12, display: 'grid', gridTemplateColumns: '1fr 1fr',
        gap: '6px 16px', fontSize: 13,
      }}>
        <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          <strong>{tf('模型名称：')}</strong>{model.name}
        </div>
        <div><strong>{tf('文件大小：')}</strong>{formatFileSize(model.fileSize)}</div>
        <div><strong>{tf('分类：')}</strong>{model.category === 'other' ? '其他' : model.category}</div>
        <div><strong>{tf('创建时间：')}</strong>{new Date(model.createdAt).toLocaleString('zh-CN')}</div>
      </div>

      {/* ===== 3D 预览区域 ===== */}
      {viewerLoading && hasStreaming ? (
        /* 引擎 base 解析中：显示 loading 骨架，避免首帧误入 Three.js 分支 / 闪烁 */
        <div style={{
          width: '100%', height: 480, background: '#0a0a14', borderRadius: 8,
          display: 'flex', flexDirection: 'column', gap: 12,
          alignItems: 'center', justifyContent: 'center', color: '#888',
        }}>
          <LoadingOutlined style={{ fontSize: 32, color: '#667eea' }} />
          <span style={{ fontSize: 13 }}>{tf('渲染引擎解析中...')}</span>
        </div>
      ) : showStreaming ? (
        <div style={{
          width: '100%', height: 480, background: '#000', borderRadius: 8,
          overflow: 'hidden', position: 'relative',
        }}>
          {!viewerReady && (
            <div style={{
              position: 'absolute', inset: 0, zIndex: 10,
              display: 'flex', flexDirection: 'column', gap: 12,
              alignItems: 'center', justifyContent: 'center',
              background: '#0a0a14', color: '#888',
            }}>
              <LoadingOutlined style={{ fontSize: 32, color: '#667eea' }} />
              <span style={{ fontSize: 13 }}>{tf('流式加载中（渐进式 LOD）...')}</span>
            </div>
          )}
          <iframe
            ref={iframeRef}
            src={streamViewerUrl}
            style={{ width: '100%', height: '100%', border: 'none', display: 'block' }}
            allow="xr-spatial-tracking; fullscreen"
          />
        </div>
      ) : modelUrl && supportedFormats.includes(format) ? (
        /* 无流式 → 回退 Three.js 渲染 */
        <div style={{
          width: '100%', height: 480, background: '#1a1a2e',
          borderRadius: 8, overflow: 'hidden', position: 'relative',
        }}>
          <UniversalGaussianCardV2
            modelUrl={modelUrl}
            layout="grid"
            autoRotate={true}
            autoCenter={true}
            modelTransform={modelTransform || undefined}
          />
        </div>
      ) : modelUrl ? (
        <div style={{
          width: '100%', height: 480, background: '#f5f5f5', borderRadius: 8,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          flexDirection: 'column', gap: 16,
        }}>
          <div style={{ fontSize: 64 }}>📦</div>
          <div style={{ fontSize: 16, color: '#666' }}>
            {model.format?.toUpperCase()} 格式暂不支持在线预览
          </div>
          <div style={{ fontSize: 12, color: '#999' }}>
            支持预览的格式：GLB, GLTF, PLY, SPZ
          </div>
        </div>
      ) : (
        <div style={{
          width: '100%', height: 480, background: '#f5f5f5', borderRadius: 8,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          flexDirection: 'column', gap: 16,
        }}>
          <div style={{ fontSize: 64 }}>❌</div>
          <div style={{ fontSize: 16, color: '#666' }}>{tf('模型文件地址无效')}</div>
        </div>
      )}
    </Modal>
  );
};

export default ModelPreviewModal;
