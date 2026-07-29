/**
 * ShowcasePage — 3DGS 官网展示页 v3.0
 *
 * ★ 核心改进：
 *   - 点击模型 → 弹框预览（centered modal，复用 sg-modal 风格）
 *   - 智能路由：根据 streamUrl / has_streaming 自动选择最佳引擎
 *   - 流式模型（带 meta.json + *.ply）→ iframe viewer26（流式播放最佳）
 *   - 静态模型 → EngineManager canvas 渲染（高画质 + 后处理）
 *   - 模态框内支持引擎快速切换 + 截图保存 + 顶栏 + 底部元数据栏
 *   - 缩略图兜底：渐变色 + 格式徽章
 *   - 完全模仿 SuperSplatGalleryPage 的弹框视觉
 */

import { useEffect, useRef, useState, useCallback, useMemo, forwardRef, useImperativeHandle, type MutableRefObject } from 'react';
import { createPortal } from 'react-dom';
import type { RenderConfig, ModelTransformParams } from '../../types/render-config';
import { EngineManager } from '../engine/EngineManager';
import {
  detectModelFormat,
  getFormatLabel,
  resolveModelUrl,
  selectBestEngine,
  detectDeviceTier,
  getEnginesForDevice,
  getFormatColor,
} from '../utils/formatDetector';
import { getEngineFromUrl } from '../utils/engineSelector';
import type { EngineType, ModelFormat, DeviceTier, EngineStatus } from '../types/showcase';
import './ShowcasePage.css';

// ─── 引擎选项配置 ───
type EngineOptionUI = {
  id: EngineType;
  label: string;
  icon: string;
  desc: string;
  formats: string[];
  streamingOnly?: boolean;
};

const ENGINE_OPTIONS: EngineOptionUI[] = [
  { id: 'iframe', label: 'iframe', icon: '🖼️', desc: '流式播放 / 兼容性最好', formats: ['PLY', 'SPZ', 'Splat', 'GLB'], streamingOnly: false },
  { id: 'spark', label: 'Spark', icon: '⚡', desc: '流式 LOD + 后处理（推荐）', formats: ['PLY', 'GLB', 'OBJ', 'STL'] },
  { id: 'playcanvas', label: 'PlayCanvas', icon: '🎮', desc: 'SuperSplat 高画质', formats: ['PLY', 'SPZ', 'Splat'] },
  { id: 'mkkellogg', label: 'MKelloGG', icon: '🧊', desc: 'KSPLAT/RAD 压缩格式', formats: ['KSPLAT', 'RAD'] },
  { id: 'threepipe', label: 'Threepipe', icon: '🔧', desc: '多格式通用引擎', formats: ['GLB', 'OBJ', 'STL', 'PLY'] },
];

// ★ viewer26 路径（iframe 模式使用）
const VIEWER_HTML = '/app/supersplat-viewer26/index.html';

// ─── 数据结构 ───
interface CardItem {
  id: string;
  name: string;
  modelUrl: string;
  streamUrl?: string;
  format: ModelFormat;
  formatLabel: string;
  thumbnailUrl?: string;
  category?: string;
  fileSize?: number;
  engineHint?: EngineType;
  isStreaming: boolean;        // ★ 是否有流式 URL（meta.json + 分片 .ply）
  hasStreamingFlag?: boolean;  // ★ 后端 has_streaming 标记
  description?: string;
  createdAt?: string;
  /** ★ 上次保存的相机参数 JSON（用于下次打开恢复到该视角） */
  cameraParams?: string;
  /** ★ 海报版本号，每次截图保存后 +1，强制 canvas 重绘（无刷新替换） */
  thumbnailVersion?: number;
  /** 单模型方向/坐标系校正（来自 metadata_json.renderConfig.modelTransform） */
  modelTransform?: ModelTransformParams;
}

// ★ 相对路径转绝对路径
function absoluteUrl(path: string): string {
  if (!path) return '';
  if (path.startsWith('http://') || path.startsWith('https://')) return path;
  const origin = window.location.origin;
  return `${origin}${path.startsWith('/') ? '' : '/'}${path}`;
}

// ─── 智能引擎选择（v2.0 — 支持流式路由） ───
function selectShowcaseEngine(
  item: CardItem,
  preferred: EngineType,
  deviceTier: DeviceTier
): EngineType {
  // 1. URL 参数优先级最高：便于通过链接直接指定渲染引擎，例如 ?engine=spark
  const urlEngine = getEngineFromUrl();
  if (urlEngine) return urlEngine;

  // 2. 流式模型优先使用 iframe（Spark 等本地引擎无法加载渐进式流式切片）
  if (item.isStreaming && item.streamUrl) {
    return 'iframe';
  }

  // 3. 无特殊规则，继续评估
  //     ★ modelTransform 现在在 iframe 和 Spark 引擎中都已支持，不再强制指定引擎

  // 4. 普通静态模型走智能策略
  return selectBestEngine(item.format, item.fileSize, deviceTier);
}

// ───────────────────────────────────────────────────────────────
// ShowcaseStaticViewer — 静态模型共享单实例
// 每个静态模型只创建一个 EngineManager 实例；通过 createPortal 在
// 「卡片预览槽位」与「弹框视口」之间移动，从而实现：
//   1) 悬停即预加载（卡片里就开始渲染）
//   2) 打开弹框时复用同一实例，不再 new EngineManager() 从头加载
// （与 Gallery 的 UniversalGaussianCardV3 共享池方案一致）
// ───────────────────────────────────────────────────────────────
export interface ShowcaseStaticViewerHandle {
  capture: () => Promise<string | null>;
  getCamera: () => { position: [number, number, number]; target: [number, number, number] } | null;
}

const ShowcaseStaticViewer = forwardRef<
  ShowcaseStaticViewerHandle,
  { model: CardItem; engine: EngineType; deviceTier: DeviceTier; onStatus: (status: EngineStatus, msg?: string) => void }
>(function ShowcaseStaticViewer({ model, engine, deviceTier, onStatus }, ref) {
  const containerRef = useRef<HTMLDivElement>(null);
  const emRef = useRef<EngineManager | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let cancelled = false;
    const em = new EngineManager();
    emRef.current = em;
    const unsub = em.subscribe((status) => {
      if (cancelled) return;
      if (status === 'ready') onStatus('ready');
      else if (status === 'error') onStatus('error');
    });
    (async () => {
      try {
        await em.mount(container, deviceTier, engine);
        if (cancelled) return;
        await em.loadModel(model.modelUrl, { modelTransform: model.modelTransform });
      } catch (e) {
        if (!cancelled) onStatus('error', e instanceof Error ? e.message : '加载失败');
      }
    })();
    const ro = new ResizeObserver(() => {
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w > 0 && h > 0) em.resize(w, h);
    });
    ro.observe(container);
    return () => {
      cancelled = true;
      try { ro.disconnect(); } catch { /* noop */ }
      try { unsub(); } catch { /* noop */ }
      try { em.unmount(); } catch { /* noop */ }
      emRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model.id, engine, deviceTier]);

  useImperativeHandle(ref, () => ({
    capture: () => emRef.current?.captureScreenshot() ?? Promise.resolve(null),
    getCamera: () => emRef.current?.getCameraState() ?? null,
  }));

  return <div ref={containerRef} className="sg-shared-viewer" />;
});

// ─── 缩略图占位符（改用纯 CSS，替代原 canvas drawPlaceholder） ───
// 旧 drawPlaceholder 已废弃：<img onError> 会创建 .showcase-card-placeholder div
// 这里保留注释空位，便于未来添加 SVG 占位图

// 缩略图占位内容：格式图标 + 名称 + 格式标签
function PlaceholderContent({ name, format }: { name: string; format: ModelFormat }) {
  const icon =
    format === 'glb' || format === 'gltf' ? '🧊' :
    format === 'spz' || format === 'splat' ? '✨' :
    format === 'ply' ? '☁️' :
    format === 'obj' ? '📐' :
    format === 'stl' ? '🏗️' :
    format === 'ksplat' || format === 'rad' ? '🧩' : '🎲';
  return (
    <>
      <div className="showcase-thumb-icon">{icon}</div>
      <div className="showcase-thumb-name">{name}</div>
      <div className="showcase-thumb-format" style={{ color: getFormatColor(format) }}>
        {format.toUpperCase()}
      </div>
    </>
  );
}

// ─── 列表卡片（点击触发模态框） ───
// ★ 改用 <img> 而非 <canvas>：避免 CSS 强制拉伸 canvas 缓冲区导致图不显示
function ModelCard({
  item,
  onPreview,
  registerSlot,
  onHoverStart,
  onHoverEnd,
  isPreloaded,
}: {
  item: CardItem;
  onPreview: () => void;
  registerSlot: (id: string, el: HTMLDivElement | null) => void;
  onHoverStart: (id: string) => void;
  onHoverEnd: (id: string) => void;
  isPreloaded: boolean;
}) {
  // ★ 强制 cache-bust：thumbnailVersion 变化时立即换 URL
  const cacheBustSrc = useMemo(() => {
    if (!item.thumbnailUrl) return '';
    const sep = item.thumbnailUrl.includes('?') ? '&' : '?';
    return `${item.thumbnailUrl}${sep}_v=${item.thumbnailVersion || 0}&_r=${Math.random().toString(36).slice(2)}`;
  }, [item.thumbnailUrl, item.thumbnailVersion]);

  return (
    <div className="showcase-card" onClick={onPreview}>
      <div
        className="showcase-card-preview"
        onMouseEnter={() => { if (!item.isStreaming) onHoverStart(item.id); }}
        onMouseLeave={() => { if (!item.isStreaming) onHoverEnd(item.id); }}
      >
        {/* 静态模型共享 viewer 槽位（悬停预加载时显示，复用单实例） */}
        {!item.isStreaming && (
          <div
            ref={(el) => registerSlot(item.id, el)}
            className="showcase-card-viewer-slot"
            style={{ display: isPreloaded ? 'block' : 'none' }}
          />
        )}
        {item.thumbnailUrl ? (
          <img
            key={cacheBustSrc}  // ★ key 变化时 React 强制重渲染 <img>
            src={cacheBustSrc}
            alt={item.name}
            className="showcase-card-thumb"
            style={{ opacity: isPreloaded && !item.isStreaming ? 0 : 1 }}
            loading="lazy"
            crossOrigin="anonymous"
            onError={(e) => {
              // 图加载失败：显示占位内容
              const target = e.currentTarget;
              target.style.display = 'none';
              const parent = target.parentElement;
              if (parent && !parent.querySelector('.showcase-card-placeholder')) {
                const ph = document.createElement('div');
                ph.className = 'showcase-card-placeholder';
                const formatIcon =
                  item.format === 'glb' || item.format === 'gltf' ? '🧊' :
                  item.format === 'spz' || item.format === 'splat' ? '✨' :
                  item.format === 'ply' ? '☁️' :
                  item.format === 'obj' ? '📐' :
                  item.format === 'stl' ? '🏗️' :
                  item.format === 'ksplat' || item.format === 'rad' ? '🧩' : '🎲';
                ph.innerHTML = `<div class="showcase-thumb-icon">${formatIcon}</div><div class="showcase-thumb-name">${item.name}</div><div class="showcase-thumb-format" style="color:${getFormatColor(item.format)}">${item.format.toUpperCase()}</div>`;
                parent.appendChild(ph);
              }
            }}
          />
        ) : (
          <div className="showcase-card-placeholder" style={{ opacity: isPreloaded && !item.isStreaming ? 0 : 1 }}>
            <PlaceholderContent name={item.name} format={item.format} />
          </div>
        )}
        {/* ★ 流式标签（绿色脉冲） */}
        {item.isStreaming && (
          <div className="showcase-card-stream-badge" title="支持流式播放">
            <span className="showcase-stream-dot" />
            STREAM
          </div>
        )}
        {/* ★ 引擎推荐标签 */}
        {item.engineHint && (
          <div className="showcase-card-engine-badge">
            {ENGINE_OPTIONS.find((e) => e.id === item.engineHint)?.icon} {item.engineHint.toUpperCase()}
          </div>
        )}
        {/* 格式标签 */}
        <div
          className="showcase-card-format-badge"
          style={{ background: getFormatColor(item.format) }}
        >
          {item.format.toUpperCase()}
        </div>
        {/* 悬停查看按钮 */}
        <div className="showcase-card-hover-layer">
          <button className="showcase-card-view-btn">🔍 点击查看</button>
        </div>
      </div>
      <div className="showcase-card-title">{item.name}</div>
    </div>
  );
}

// ─── 弹框预览组件（关键：复用 sg-modal 风格） ───
interface StaticLoadState {
  progress: number;
  ready: boolean;
  error: string | null;
}

interface ModelPreviewModalProps {
  item: CardItem;
  deviceTier: DeviceTier;
  engine: EngineType;
  onEngineChange: (e: EngineType) => void;
  onClose: () => void;
  /** 截图保存成功后回调，用于实时刷新列表缩略图 + 相机参数 */
  onThumbnailSaved?: (id: string, url: string, cameraParams: any) => void;
  /** ★ 上次保存的相机参数（为空则使用默认视角） */
  initialCameraParams?: string | null;
  /** ★ 静态模型加载状态（来自共享池） */
  staticLoad: Record<string, StaticLoadState>;
  /** ★ 静态模型共享 viewer 引用（用于截图/相机） */
  sharedViewerRefs: MutableRefObject<Map<string, ShowcaseStaticViewerHandle>>;
}

function ModelPreviewModal({
  item,
  deviceTier,
  engine,
  onEngineChange,
  onClose,
  onThumbnailSaved,
  initialCameraParams,
  staticLoad,
  sharedViewerRefs,
}: ModelPreviewModalProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [is3DReady, setIs3DReady] = useState(false);
  const [loadProgress, setLoadProgress] = useState(0);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const savingRef = useRef(false);
  // ★ 暂存 viewer 回传的相机状态 JSON（等截图返回时一起 POST 到后端）
  const pendingCameraRef = useRef<any>(null);
  // ★ 用于重置超时定时器
  const saveTimeoutRef = useRef<number | null>(null);
  // ★ 防止重复恢复相机（引擎切换时重置）
  const cameraRestoredRef = useRef(false);

  // ★ 静态（非 iframe）模型：加载状态来自父级共享池
  const sli = staticLoad[item.id];

  // ★ iframe src（仅在 iframe 引擎下使用）
  const iframeSrc = useMemo(() => {
    // 流式模型用 streamUrl（meta.json），静态模型用 modelUrl（直接 .ply）
    const contentUrl = item.isStreaming && item.streamUrl
      ? item.streamUrl
      : item.modelUrl;
    const abs = absoluteUrl(contentUrl);
    const params = new URLSearchParams({
      content: abs,
      noui: 'true',
      autoplay: 'true',
      webgl: '1',
    });
    // ★ 设备自适应 splat budget（控制 LOD 精度上限，平衡性能与画质）
    const budgetMap: Record<DeviceTier, number> = { high: 50, medium: 25, low: 10 };
    params.set('budget', String(budgetMap[deviceTier] || 25));
    // ★ saved camera_params 通过 URL 传入 iframe（viewer26 在 DOMContentLoaded 读取）
    if (initialCameraParams) {
      params.set('camera', initialCameraParams);
    }
    // ★ modelTransform（旋转/位置/缩放）通过 URL 传入 iframe（用于修复倒立模型）
    if (item.modelTransform) {
      params.set('modelTransform', JSON.stringify(item.modelTransform));
    }
    return `${VIEWER_HTML}?${params.toString()}`;
  }, [item.modelUrl, item.streamUrl, item.isStreaming, item.modelTransform, deviceTier, initialCameraParams]);

  // ★ 监听 iframe 进度消息（viewer:progress / viewer:loaded）
  useEffect(() => {
    if (engine !== 'iframe') return;
    let progressTimer: number | undefined;
    let timeoutTimer: number | undefined;
    let simulatedProgress = 0;
    let lastRealProgress = 0;
    let stalled = false;

    const handler = (e: MessageEvent) => {
      // ★ viewer26 通过 postMessage 回传两类消息：
      //   - 字符串消息：
      //     'viewer-loaded'      → 仅表示 viewer 初始化完成（模型还没加载！只推进度）
      //     'viewer:first-frame' → 模型真正渲染出第一帧（此时才算 ready）
      //   - JSON 消息：{ type: 'viewer:progress', progress }
      //   注意：不能把 'viewer-loaded' 当成加载完成——它在 new Viewer() 后立即发出，
      //   若据此提前撤掉海报/加载遮罩，会露出 iframe 内部 viewer26 自己的加载条，
      //   造成"多层加载、大屏切来切去"的闪切现象。
      if (typeof e.data === 'string') {
        if (e.data === 'viewer-loaded') {
          // viewer 初始化完成：进度至少推到 40%，但保持海报遮罩直到第一帧
          setLoadProgress((p) => Math.max(p, 40));
          return;
        }
        if (e.data === 'viewer:first-frame' || e.data === 'viewer:ready') {
          setLoadProgress(100);
          setTimeout(() => setIs3DReady(true), 200);
        }
        return;
      }
      const msg = e.data as { type?: string; progress?: number } | null;
      if (!msg || !msg.type) return;

      if (msg.type === 'viewer:progress' && typeof msg.progress === 'number') {
        lastRealProgress = msg.progress;
        // ★ 单调保护：防止 viewer26 内部进度倒退（如 24% → 5%）
        setLoadProgress((p) => Math.max(p, msg.progress));
      }
      if (msg.type === 'viewer:loaded' || msg.type === 'viewer:ready') {
        setLoadProgress(100);
        setTimeout(() => setIs3DReady(true), 200);
      }
    };

    // iframe 加载完成时至少给 30% 反馈，避免 0% 卡死
    const iframeLoadHandler = () => {
      setLoadProgress((p) => Math.max(p, 30));
    };
    iframeRef.current?.addEventListener('load', iframeLoadHandler);

    // 模拟进度：当真实进度长时间未更新时，缓慢递增，防止用户认为卡住
    progressTimer = window.setInterval(() => {
      if (lastRealProgress >= 100) return;
      stalled = lastRealProgress === 0 || lastRealProgress === simulatedProgress;
      if (stalled) {
        simulatedProgress = Math.min(simulatedProgress + 2, 85);
        // ★ 单调保护：避免模拟进度倒退（真实进度回到低值时不应倒退）
        setLoadProgress((p) => Math.max(p, simulatedProgress));
      } else {
        simulatedProgress = lastRealProgress;
      }
    }, 1000);

    // 超长时间未加载完成则提示用户（避免空等）
    timeoutTimer = window.setTimeout(() => {
      if (!is3DReady) {
        setEngineError('加载时间超过 60 秒，可能是网络较慢或模型文件较大。请稍后或切换引擎重试。');
      }
    }, 60000);

    window.addEventListener('message', handler);

    return () => {
      window.removeEventListener('message', handler);
      iframeRef.current?.removeEventListener('load', iframeLoadHandler);
      if (progressTimer) window.clearInterval(progressTimer);
      if (timeoutTimer) window.clearTimeout(timeoutTimer);
    };
  }, [engine, is3DReady]);

  // ★ 模型加载完成 + 有上次保存的相机参数 → 还原到拍摄时的镜头
  //    1. 只在 iframe 引擎下生效（canvas 引擎无 postMessage 桥）
  //    2. 每个 modal 会话只还原一次（cameraRestoredRef），避免重复触发
  //    3. 引擎切换 / item.id 变化 → 重置还原标志
  useEffect(() => {
    cameraRestoredRef.current = false;
  }, [item.id, engine]);

  useEffect(() => {
    if (!is3DReady) return;
    if (engine !== 'iframe') return;
    if (!initialCameraParams) return;
    if (cameraRestoredRef.current) return;

    const tryRestore = () => {
      const cw = iframeRef.current?.contentWindow;
      if (!cw) return false;
      try {
        // ★ viewer26 命令格式：restore-camera:<JSON 字符串>
        cw.postMessage(`restore-camera:${initialCameraParams}`, '*');
        cameraRestoredRef.current = true;
        setSaveMsg('📍 已恢复上次保存的镜头');
        setTimeout(() => setSaveMsg(null), 2000);
        return true;
      } catch {
        return false;
      }
    };

    // ★ 等 viewer 内 CameraManager 完全就绪（viewer26 内部也有 200ms~10s 重试）
    setTimeout(() => {
      if (!tryRestore()) {
        // 失败再补 2 次重试（800ms / 2000ms）
        setTimeout(tryRestore, 800);
        setTimeout(tryRestore, 2000);
      }
    }, 400);
  }, [is3DReady, engine, initialCameraParams, item.id]);

  // ★ 监听截图保存消息（viewer 回传的缩略图 + 相机状态）
  useEffect(() => {
    const handler = async (event: MessageEvent) => {
      const data = event.data;
      if (typeof data !== 'string') return;

      // 1. viewer 回传的缩略图（base64 JPEG）→ 立即 POST 到后端
      if (data.startsWith('thumbnail-data:')) {
        const dataUrl = data.slice('thumbnail-data:'.length);
        // ★ 防御：空数据 / 长度过短 → 视为失败
        if (!dataUrl || dataUrl.length < 200) {
          savingRef.current = false;
          setSaveMsg(`❌ 截图为空 (${dataUrl.length}B)`);
          setTimeout(() => setSaveMsg(null), 3000);
          return;
        }

        try {
          // ★ 后端 camera_params 字段是 String，必须发 JSON 字符串（dict/对象在 SQLite/Postgres 中无法直接绑定到 String 列）
          const cameraJson = pendingCameraRef.current
            ? (typeof pendingCameraRef.current === 'string'
                ? pendingCameraRef.current
                : JSON.stringify(pendingCameraRef.current))
            : null;

          const resp = await fetch(`/api/v1/models/${item.id}/thumbnail`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              data_url: dataUrl,
              // ★ 同步保存相机状态（必须是字符串），后端可作为下次打开的默认镜头
              camera_params: cameraJson,
            }),
          });
          if (!resp.ok) {
            const errText = await resp.text().catch(() => '');
            throw new Error(`HTTP ${resp.status} ${errText.slice(0, 200)}`);
          }
          const result = await resp.json().catch(() => ({}));
          const newUrl = result?.thumbnail_url;
          // ★ 通知主页面更新列表卡片缩略图 + 同步保存相机参数（下次打开 modal 用新视角）
          //    用 typeof + try-catch 双重防御，避免任何回调异常中断成功消息
          if (newUrl) {
            try {
              if (typeof onThumbnailSaved === 'function') {
                onThumbnailSaved(item.id, newUrl, cameraJson);
              } else {
                console.warn('[Showcase] onThumbnailSaved 未传入，跳过列表刷新');
              }
            } catch (cbErr: any) {
              console.warn('[Showcase] 回调执行失败（不影响已保存）:', cbErr);
            }
          }
          savingRef.current = false;
          setSaveMsg('✅ 截图已保存为列表海报（镜头已记录）');
        } catch (err: any) {
          savingRef.current = false;
          setSaveMsg(`❌ 保存失败: ${err?.message || '网络错误'}`);
        } finally {
          setTimeout(() => setSaveMsg(null), 3000);
        }
        return;
      }

      // 2. viewer 回传的相机状态（JSON 字符串）→ 暂存，等截图请求回来时一起 POST
      if (data.startsWith('camera-saved:')) {
        const json = data.slice('camera-saved:'.length);
        console.log('[Showcase] 收到 camera-saved, len=' + json.length);
        try {
          pendingCameraRef.current = JSON.parse(json);
        } catch {
          pendingCameraRef.current = json;
        }
        // ★ 立即触发截图（viewer 端会在 300ms 内返回 thumbnail-data）
        try {
          console.log('[Showcase] 发送 capture-thumbnail 给 viewer');
          iframeRef.current?.contentWindow?.postMessage('capture-thumbnail', '*');
        } catch (e) {
          console.error('[Showcase] postMessage 失败:', e);
        }
        return;
      }

      // 3. viewer 端截图失败 → 把错误信息显示给用户
      if (data.startsWith('thumbnail-error:')) {
        const errInfo = data.slice('thumbnail-error:'.length);
        savingRef.current = false;
        const hint =
          errInfo.includes('Security') ? '（跨域 canvas 被污染）' :
          errInfo.includes('canvas-not-found') ? '（找不到 canvas）' :
          errInfo.includes('canvas-not-sized') ? '（canvas 还在 1x1 初始化，模型未加载完）' :
          errInfo.includes('canvas-zero-size') ? '（canvas 尺寸为 0）' :
          errInfo.includes('empty-data') ? '（截图数据为空）' :
          errInfo.includes('solid-color') ? '（截图基本纯色，模型可能没渲染）' :
          errInfo.includes('app-not-ready') ? '（viewer 还没初始化好）' :
          '';
        console.warn('[Showcase] 截图失败:', errInfo);
        setSaveMsg(`❌ 截图失败 ${hint}: ${errInfo.slice(0, 60)}`);
        setTimeout(() => setSaveMsg(null), 5000);
        return;
      }
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, [item.id]);

  // ★ 静态（非 iframe）模型不再在 modal 内创建 EngineManager：
  //   统一由父级 ShowcasePage 的「共享单实例池」(createPortal) 渲染并复用，
  //   从而打开弹框时零等待、悬停即预加载。modal 仅提供 modalSlotRef 挂载点。

  // ★ ESC 关闭 + 清理超时定时器
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handler);
    return () => {
      window.removeEventListener('keydown', handler);
      // 卸载时清掉保存超时（避免切换引擎时遗留定时器）
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current);
        saveTimeoutRef.current = null;
      }
      savingRef.current = false;
    };
  }, [onClose]);

  // ★ 截图功能：
  //   - iframe 引擎：发 save-camera → 等 camera-saved → capture-thumbnail（viewer26 回传）
  //   - 静态 canvas 引擎：直接调用共享 viewer 的 capture()/getCamera()（单实例复用，无需重新加载）
  const handleSave = useCallback(() => {
    if (savingRef.current) return;

    // —— iframe 引擎：保持原有 postMessage 流程 ——
    if (engine === 'iframe') {
      if (!is3DReady) {
        setSaveMsg('⏳ 等待 3D 加载完成…');
        setTimeout(() => setSaveMsg(null), 2000);
        return;
      }
      savingRef.current = true;
      pendingCameraRef.current = null;
      setSaveMsg('📷 正在截图…');
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current);
        saveTimeoutRef.current = null;
      }
      saveTimeoutRef.current = window.setTimeout(() => {
        if (savingRef.current) {
          savingRef.current = false;
          setSaveMsg('⏱️ 保存超时（请重试或切换引擎）');
          setTimeout(() => setSaveMsg(null), 3000);
        }
      }, 12000);
      try {
        iframeRef.current?.contentWindow?.postMessage(
          JSON.stringify({ command: 'save-camera' }),
          '*'
        );
      } catch (e) {
        savingRef.current = false;
        setSaveMsg('❌ 无法与 viewer 通信');
        setTimeout(() => setSaveMsg(null), 3000);
      }
      return;
    }

    // —— 静态 canvas 引擎：通过共享 viewer 直接截图（复用已加载实例）——
    if (!sli?.ready) {
      setSaveMsg('⏳ 等待 3D 加载完成…');
      setTimeout(() => setSaveMsg(null), 2000);
      return;
    }
    const h = sharedViewerRefs.current.get(item.id);
    if (!h) {
      setSaveMsg('❌ viewer 未就绪');
      setTimeout(() => setSaveMsg(null), 3000);
      return;
    }
    savingRef.current = true;
    setSaveMsg('📷 正在截图…');
    (async () => {
      try {
        const dataUrl = await h.capture();
        if (!dataUrl || dataUrl.length < 200) throw new Error('截图为空');
        const camera = h.getCamera();
        const cameraJson = camera ? JSON.stringify(camera) : null;
        const resp = await fetch(`/api/v1/models/${item.id}/thumbnail`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ data_url: dataUrl, camera_params: cameraJson }),
        });
        if (!resp.ok) {
          const t = await resp.text().catch(() => '');
          throw new Error(`HTTP ${resp.status} ${t.slice(0, 200)}`);
        }
        const result = await resp.json().catch(() => ({}));
        const newUrl = result?.thumbnail_url;
        if (newUrl && typeof onThumbnailSaved === 'function') {
          onThumbnailSaved(item.id, newUrl, cameraJson);
        }
        savingRef.current = false;
        setSaveMsg('✅ 截图已保存为列表海报（镜头已记录）');
      } catch (err: any) {
        savingRef.current = false;
        setSaveMsg(`❌ 保存失败: ${err?.message || '网络错误'}`);
      } finally {
        setTimeout(() => setSaveMsg(null), 3000);
      }
    })();
  }, [engine, is3DReady, sli, item.id, sharedViewerRefs, onThumbnailSaved]);

  // 引擎切换时重置，并同步 URL 参数，便于分享链接时直接指定引擎
  const handleEngineSwitch = (eid: EngineType) => {
    onEngineChange(eid);
    setIs3DReady(false);
    setLoadProgress(0);
    setEngineError(null);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('engine', eid);
      window.history.replaceState({}, '', url.toString());
    } catch {
      /* ignore */
    }
  };

  // ★ 文件大小格式化
  const fileSizeText = item.fileSize
    ? item.fileSize > 1024 * 1024
      ? `${(item.fileSize / (1024 * 1024)).toFixed(1)}MB`
      : `${(item.fileSize / 1024).toFixed(0)}KB`
    : '—';

  return (
    <>
      {/* 遮罩层（点击关闭） */}
      <div className="sg-modal-overlay" onClick={onClose} />

      {/* 顶栏（高于卡片，但点击穿透到 iframe 不影响） */}
      <div className="sg-modal-expanded-bar" onClick={(e) => e.stopPropagation()}>
        <div className="sg-modal-bar-left">
          <span className="sg-modal-name">{item.name}</span>
          {item.isStreaming && (
            <span className="sg-modal-stream-tag" title="流式模型">
              <span className="showcase-stream-dot" /> STREAM
            </span>
          )}
          <span
            className="sg-modal-format-tag"
            style={{ background: getFormatColor(item.format) }}
          >
            {item.format.toUpperCase()}
          </span>
          <span className="sg-modal-meta">{fileSizeText}</span>
          {item.category && <span className="sg-modal-meta">· {item.category}</span>}
        </div>
        <div className="sg-modal-actions">
          {/* 引擎快速切换 */}
          {ENGINE_OPTIONS.map((opt) => {
            // 过滤不可用引擎
            if (item.isStreaming && opt.id !== 'iframe' && opt.id !== 'spark' && opt.id !== 'playcanvas') {
              return null;
            }
            return (
              <button
                key={opt.id}
                className={`sg-modal-engine-btn ${engine === opt.id ? 'active' : ''}`}
                onClick={() => handleEngineSwitch(opt.id)}
                title={opt.desc + ' | 支持: ' + opt.formats.join(', ')}
              >
                <span>{opt.icon}</span>
                <span>{opt.label}</span>
              </button>
            );
          })}
          {saveMsg && <span className="sg-modal-save-msg">{saveMsg}</span>}
          <button className="sg-modal-save-btn" onClick={handleSave} title="保存当前镜头截图">
            📷
          </button>
          <button className="sg-modal-close-btn" onClick={onClose} title="关闭 (ESC)">
            ✕
          </button>
        </div>
      </div>

      {/* 弹框主体（iframe 引擎时一直存在，canvas 引擎时切换） */}
      {engine === 'iframe' ? (
        <div className="sg-modal-viewer" onClick={(e) => e.stopPropagation()}>
          {/* 海报占位：流式/大模型加载完成前先显示封面，避免黑屏 */}
          {!is3DReady && !engineError && (
            <div className="sg-modal-poster">
              {item.thumbnailUrl ? (
                <img src={item.thumbnailUrl} alt={item.name} className="sg-modal-poster-img" />
              ) : (
                <div className="sg-modal-poster-fallback">
                  <span className="sg-modal-poster-icon">🎬</span>
                  <span className="sg-modal-poster-name">{item.name}</span>
                </div>
              )}
            </div>
          )}
          <iframe
            ref={iframeRef}
            src={iframeSrc}
            className="sg-modal-iframe"
            title={item.name}
            data-model-id={item.id}
            allow="autoplay; cross-origin-isolated; xr-spatial-tracking"
          />
          {/* 加载中遮罩（半透，让海报可见） */}
          {!is3DReady && !engineError && (
            <div className="sg-modal-loading">
              <div className="sg-modal-loading-spinner" />
              <span className="sg-modal-loading-text">
                {item.isStreaming ? '流式加载中... ' : '加载中... '}{loadProgress}%
              </span>
              <div className="sg-modal-loading-bar">
                <div className="sg-modal-loading-progress" style={{ width: `${loadProgress}%` }} />
              </div>
            </div>
          )}
        </div>
      ) : null /* 静态 canvas 模型的 3D 由父级常驻 static-layer 渲染（单实例复用，零重载） */}

      {/* 底部元数据栏 */}
      <div className="sg-modal-footer" onClick={(e) => e.stopPropagation()}>
        <span className="sg-modal-footer-item">
          📦 {item.format.toUpperCase()} · {fileSizeText}
        </span>
        {item.isStreaming && (
          <span className="sg-modal-footer-item">
            <span className="showcase-stream-dot" /> 流式播放
          </span>
        )}
        {item.category && <span className="sg-modal-footer-item">🏷️ {item.category}</span>}
        {item.engineHint && (
          <span className="sg-modal-footer-item">
            🎯 推荐 {ENGINE_OPTIONS.find((e) => e.id === item.engineHint)?.label || item.engineHint}
          </span>
        )}
        <span className="sg-modal-footer-item sg-modal-footer-engine">
          当前引擎: {ENGINE_OPTIONS.find((e) => e.id === engine)?.icon} {engine.toUpperCase()}
        </span>
      </div>
    </>
  );
}

// ─── 主页面 ───
export function ShowcasePage() {
  const [models, setModels] = useState<CardItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [previewItem, setPreviewItem] = useState<CardItem | null>(null);
  // ── 静态模型共享单实例（悬停预加载 + createPortal 复用，与 Gallery 一致）──
  const [previewEngine, setPreviewEngine] = useState<EngineType>('iframe');
  const gridSlotRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const modalSlotRef = useRef<HTMLDivElement>(null);
  const sharedViewerRefs = useRef<Map<string, ShowcaseStaticViewerHandle>>(new Map());
  const [preloadIds, setPreloadIds] = useState<Set<string>>(new Set());
  const [staticLoad, setStaticLoad] = useState<Record<string, { progress: number; ready: boolean; error: string | null }>>({});

  const registerSlot = useCallback((id: string, el: HTMLDivElement | null) => {
    if (el) gridSlotRefs.current.set(id, el);
    else gridSlotRefs.current.delete(id);
  }, []);

  const handleHover = useCallback((id: string, hovering: boolean) => {
    setPreloadIds((prev) => {
      const next = new Set(prev);
      if (hovering) next.add(id);
      else if (previewItem?.id !== id) next.delete(id);
      return next;
    });
  }, [previewItem?.id]);

  const openStaticId = previewItem && !previewItem.isStreaming ? previewItem.id : null;
  const effectivePreload = useMemo(() => {
    const s = new Set(preloadIds);
    if (openStaticId) s.add(openStaticId);
    return s;
  }, [preloadIds, openStaticId]);

  // ★ 打开的静态模型在共享池中的加载状态（用于常驻 static-layer 显示海报/进度/错误）
  const openStaticLoad = openStaticId ? staticLoad[openStaticId] : undefined;
  const showStaticLayer = !!previewItem && !previewItem.isStreaming && previewEngine !== 'iframe';
  const [category, setCategory] = useState('all');
  const [categories, setCategories] = useState<string[]>(['all']);
  const [deviceTier, setDeviceTier] = useState<DeviceTier>('medium');
  const [preferredEngine, setPreferredEngine] = useState<EngineType>('iframe');

  // ─── 设备检测 + 引擎选择 ───
  useEffect(() => {
    const tier = detectDeviceTier();
    setDeviceTier(tier);
    const engines = getEnginesForDevice(tier);
    if (engines.length > 0) {
      setPreferredEngine(engines[0].id);
    }
  }, []);

  // ─── 获取模型数据 ───
  useEffect(() => {
    (async () => {
      try {
        const resp = await fetch('/api/v1/models/public?page_size=100');
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = await resp.json();
        const items: any[] = data?.data || [];

        const cats = new Set<string>(['all']);
        items.forEach((m: any) => m.category && cats.add(m.category));
        setCategories([...cats]);

        const mapped: CardItem[] = items.map((m: any) => {
          const streamUrl = m.stream_url || '';
          const modelUrl = m.model_url || '';
          const resolvedUrl = resolveModelUrl(streamUrl, modelUrl);
          const fmt = detectModelFormat(resolvedUrl, m.format);
          const size = m.file_size;
            // ★ 流式检测：has_streaming 标志 或 streamUrl 指向 meta.json
            const hasStreamingFlag = !!m.has_streaming;
            const isStreaming = hasStreamingFlag || !!streamUrl;
            // ★ 相机参数（上次保存的视角）
            const cameraParams = m.camera_params || null;
            // ★ 模型方向校正（来自 metadata_json.renderConfig.modelTransform）
            const meta = m.metadata_json || {};
            const renderConfig = (meta.renderConfig || {}) as RenderConfig;
            const modelTransform = renderConfig.modelTransform;

            return {
              id: m.id,
              name: m.name || m.display_name || 'unnamed',
              modelUrl: resolvedUrl,
              streamUrl: streamUrl,
              format: fmt,
              formatLabel: getFormatLabel(fmt),
              thumbnailUrl: m.thumbnail_url,
              category: m.category,
              fileSize: size,
              engineHint: selectBestEngine(fmt, size, deviceTier),
              isStreaming,
              hasStreamingFlag,
              description: m.description,
              createdAt: m.created_at,
              cameraParams,
              modelTransform,
            };
        });

        setModels(mapped);
      } catch (e) {
        console.warn('[Showcase] 获取模型失败:', e);
      } finally {
        setLoading(false);
      }
    })();
  }, [deviceTier]);

  // ★ 流式 + 静态分类统计
  const stats = useMemo(() => {
    const streaming = models.filter((m) => m.isStreaming).length;
    const static_ = models.length - streaming;
    return { total: models.length, streaming, static: static_ };
  }, [models]);

  const filtered = category === 'all'
    ? models
    : category === 'streaming'
      ? models.filter((m) => m.isStreaming)
      : category === 'static'
        ? models.filter((m) => !m.isStreaming)
        : models.filter((m) => m.category === category);

  // ★ 模态框打开/关闭
  const handleOpen = useCallback((item: CardItem) => {
    setPreviewItem(item);
    setPreviewEngine(selectShowcaseEngine(item, preferredEngine, deviceTier));
    document.body.style.overflow = 'hidden';
  }, [preferredEngine, deviceTier]);

  const handleClose = useCallback(() => {
    setPreviewItem(null);
    document.body.style.overflow = '';
    // ★ 关闭时清空全局加载进度，避免下次打开别的模型时残留旧值
    try { (window as any).__lastViewerProgress = 0; } catch {}
  }, []);

  // ★ modal 截图成功 → 立即更新列表卡片的海报 + 同步记录相机参数
  //    下次再打开同一模型时，modal 会用这个 cameraParams 还原到拍摄时的镜头
  const handleThumbnailSaved = useCallback((id: string, url: string, cameraParams: string | null) => {
    // ★ 加时间戳避免浏览器缓存旧缩略图
    const cacheBustedUrl = url + (url.includes('?') ? '&' : '?') + 't=' + Date.now();
    setModels((prev) =>
      prev.map((m) =>
        m.id === id
          ? { ...m, thumbnailUrl: cacheBustedUrl, cameraParams: cameraParams ?? m.cameraParams, thumbnailVersion: (m.thumbnailVersion || 0) + 1 }
          : m
      )
    );
  }, []);

  return (
    <div className="showcase-page">
      {/* ─── 顶部栏（标题+统计+分类按钮合并为一行） ─── */}
      <div className="showcase-topbar">
        <div className="showcase-topbar-info">
          <span className="showcase-stream-count">📡 {stats.streaming} 流式</span>
          <span className="showcase-topbar-divider">·</span>
          <span>📦 {stats.static} 静态</span>
          <span className="showcase-topbar-divider">·</span>
          <span>共 {stats.total} 个</span>
        </div>

        <div className="showcase-topbar-cats">
          <button
            className={`showcase-cat-btn ${category === 'all' ? 'active' : ''}`}
            onClick={() => setCategory('all')}
          >
            全部 ({stats.total})
          </button>
          <button
            className={`showcase-cat-btn showcase-cat-streaming ${category === 'streaming' ? 'active' : ''}`}
            onClick={() => setCategory('streaming')}
          >
            📡 流式 ({stats.streaming})
          </button>
          <button
            className={`showcase-cat-btn ${category === 'static' ? 'active' : ''}`}
            onClick={() => setCategory('static')}
          >
            📦 静态 ({stats.static})
          </button>
          <div className="showcase-cat-divider" />
          {categories.filter((c) => c !== 'all').map((cat) => (
            <button
              key={cat}
              className={`showcase-cat-btn ${category === cat ? 'active' : ''}`}
              onClick={() => setCategory(cat)}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      {/* ─── 模型网格 ─── */}
      {loading ? (
        <div className="showcase-loading-text">加载模型列表...</div>
      ) : filtered.length === 0 ? (
        <div className="showcase-loading-text">暂无模型</div>
      ) : (
        <div className="showcase-grid">
          {filtered.map((item) => (
            <ModelCard
              key={item.id}
              item={item}
              onPreview={() => handleOpen(item)}
              registerSlot={registerSlot}
              onHoverStart={(id) => handleHover(id, true)}
              onHoverEnd={(id) => handleHover(id, false)}
              isPreloaded={!item.isStreaming && effectivePreload.has(item.id) && openStaticId !== item.id}
            />
          ))}
        </div>
      )}

      {/* ★ 静态模型共享 viewer 层（常驻 DOM，display 切换显隐）：
          打开弹框时 modalSlotRef.current 已就绪，createPortal 把同一 EngineManager
          实例从卡片槽位直接搬入，实现真正零重载的单实例复用 */}
      <div
        className="sg-modal-viewer sg-modal-static-layer"
        style={{ display: showStaticLayer ? 'block' : 'none' }}
        onClick={(e) => e.stopPropagation()}
      >
        {previewItem && !previewItem.isStreaming && (
          <>
            {!openStaticLoad?.ready && !openStaticLoad?.error && (
              <div className="sg-modal-poster">
                {previewItem.thumbnailUrl ? (
                  <img src={previewItem.thumbnailUrl} alt={previewItem.name} className="sg-modal-poster-img" />
                ) : (
                  <div className="sg-modal-poster-fallback">
                    <span className="sg-modal-poster-icon">🎬</span>
                    <span className="sg-modal-poster-name">{previewItem.name}</span>
                  </div>
                )}
              </div>
            )}
            {/* 共享 viewer 挂载点（由父级 createPortal 注入 ShowcaseStaticViewer） */}
            <div ref={modalSlotRef} className="sg-modal-canvas-container" />
            {!openStaticLoad?.ready && !openStaticLoad?.error && (
              <div className="sg-modal-loading">
                <div className="sg-modal-loading-spinner" />
                <span className="sg-modal-loading-text">加载中... {openStaticLoad?.progress ?? 0}%</span>
                <div className="sg-modal-loading-bar">
                  <div className="sg-modal-loading-progress" style={{ width: `${openStaticLoad?.progress ?? 0}%` }} />
                </div>
              </div>
            )}
            {openStaticLoad?.error && (
              <div className="sg-modal-error">
                <span className="sg-modal-error-icon">⚠️</span>
                <span className="sg-modal-error-text">{openStaticLoad.error}</span>
                <span className="sg-modal-error-hint">请尝试切换引擎</span>
              </div>
            )}
          </>
        )}
      </div>

      {/* ─── 模态框预览 ─── */}
      {previewItem && (
        <ModelPreviewModal
          item={previewItem}
          deviceTier={deviceTier}
          engine={previewEngine}
          onEngineChange={setPreviewEngine}
          onClose={handleClose}
          onThumbnailSaved={handleThumbnailSaved}
          initialCameraParams={previewItem.cameraParams}
          staticLoad={staticLoad}
          sharedViewerRefs={sharedViewerRefs}
        />
      )}

      {/* ★ 静态模型共享 viewer 池：每个静态模型一个 EngineManager 实例，
          通过 createPortal 在「卡片预览槽位」与「弹框视口」之间移动，
          实现悬停预加载 + 单实例复用（打开弹框零等待） */}
      {Array.from(effectivePreload).map((id) => {
        const model = models.find((m) => m.id === id);
        if (!model || model.isStreaming) return null;
        const eng = openStaticId === id
          ? previewEngine
          : selectBestEngine(model.format, model.fileSize, deviceTier);
        if (eng === 'iframe') return null; // iframe 引擎由 modal 自身处理
        const isModalTarget = openStaticId === id;
        const target = isModalTarget ? modalSlotRef.current : gridSlotRefs.current.get(id);
        if (!target) return null;
        return createPortal(
          <ShowcaseStaticViewer
            ref={(el) => {
              if (el) sharedViewerRefs.current.set(id, el);
              else sharedViewerRefs.current.delete(id);
            }}
            model={model}
            engine={eng}
            deviceTier={deviceTier}
            onStatus={(status, msg) => {
              setStaticLoad((p) => {
                const cur = p[id] || { progress: 0, ready: false, error: null };
                if (status === 'ready') return { ...p, [id]: { progress: 100, ready: true, error: null } };
                if (status === 'error') return { ...p, [id]: { ...cur, ready: false, error: msg || '渲染失败' } };
                return p;
              });
            }}
          />,
          target,
          `showcase-shared-${id}`
        );
      })}
    </div>
  );
}
