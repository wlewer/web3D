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

import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import type { RenderConfig, ModelTransformParams } from '../../types/render-config';
import { EngineManager } from '../engine/EngineManager';
import {
  detectModelFormat,
  getFormatLabel,
  resolveModelUrl,
  selectBestEngine,
  isValidModelUrl,
  detectDeviceTier,
  getEnginesForDevice,
  getFormatColor,
} from '../utils/formatDetector';
import { getEngineFromUrl } from '../utils/engineSelector';
import type { EngineType, ModelFormat, DeviceTier } from '../types/showcase';
import './ShowcasePage.css';

// ─── 引擎选项配置 ───
// ★ 后端驱动：apiEngines 由后端 /api/v1/settings/render-defaults 动态返回
//   BUILTIN_ENGINES 仅作为 API 不可用时的兜底（用于首屏渲染避免空白）
type EngineOptionUI = {
  id: EngineType;
  label: string;
  icon: string;
  desc: string;
  formats: string[];
  enabled?: boolean;
  priority?: number;
  streamingOnly?: boolean;
  engineType?: string;
};

// 后端不可用时的最终兜底（与后端 BUILTIN_RENDER_DEFAULTS.engines 完全一致）
const BUILTIN_ENGINES: EngineOptionUI[] = [
  { id: 'iframe', label: 'Frame', icon: '🖼️', desc: '流式播放 / 兼容性最好', formats: ['PLY', 'SPZ', 'Splat', 'GLB'], enabled: true, priority: 10, streamingOnly: false, engineType: 'iframe' },
  { id: 'spark', label: 'Spark', icon: '⚡', desc: '流式 LOD + 后处理（推荐）', formats: ['PLY', 'GLB', 'OBJ', 'STL'], enabled: true, priority: 20, streamingOnly: false, engineType: 'spark' },
  { id: 'playcanvas', label: 'PlayCanvas', icon: '🎮', desc: 'SuperSplat 高画质', formats: ['PLY', 'SPZ', 'Splat'], enabled: true, priority: 30, streamingOnly: false, engineType: 'playcanvas' },
  { id: 'mkkellogg', label: 'MKelloGG', icon: '🧊', desc: 'KSPLAT/RAD 压缩格式', formats: ['KSPLAT', 'RAD'], enabled: true, priority: 40, streamingOnly: false, engineType: 'mkkellogg' },
  { id: 'threepipe', label: 'Threepipe', icon: '🔧', desc: '多格式通用引擎', formats: ['GLB', 'OBJ', 'STL', 'PLY'], enabled: true, priority: 50, streamingOnly: false, engineType: 'threepipe' },
];

// ★ 按 id 取兜底引擎（API 拿到的是 id 字符串，需要前端用 EngineType）
function builtinEngineById(id: string): EngineOptionUI | undefined {
  return BUILTIN_ENGINES.find((e) => e.id === id);
}

// ★ 把后端引擎配置归一化为前端 EngineOptionUI
function normalizeEngine(e: any): EngineOptionUI | null {
  if (!e || typeof e.id !== 'string') return null;
  const fallback = builtinEngineById(e.id);
  return {
    id: e.id as EngineType,
    label: typeof e.label === 'string' ? e.label : fallback?.label ?? e.id,
    icon: typeof e.icon === 'string' ? e.icon : fallback?.icon ?? '🔧',
    desc: typeof e.desc === 'string' ? e.desc : fallback?.desc ?? '',
    formats: Array.isArray(e.formats) ? e.formats.map((x: any) => String(x)) : (fallback?.formats ?? []),
    enabled: e.enabled !== false,
    priority: typeof e.priority === 'number' ? e.priority : (fallback?.priority ?? 999),
    streamingOnly: e.streamingOnly === true,
    engineType: typeof e.engineType === 'string' ? e.engineType : e.id,
  };
}

// ★ 别名：兼容旧的只读位置（卡片"推荐引擎"图标展示等）。
//   这些位置不需要实时动态性，只展示一个静态引擎标识。
//   实际交互按钮（Modal 中）使用 modal 内的 engineOptions state。
const ENGINE_OPTIONS = BUILTIN_ENGINES;

// ★ viewer26 路径（iframe 模式使用）
const VIEWER_HTML = '/app/supersplat-viewer26/index.html';
// ★ GLB/GLTF/OBJ/STL 专用 model-viewer 页面
const GLB_VIEWER_HTML = '/app/supersplat-viewer26/glb-viewer.html';

// ★ 判断是否为 mesh 格式（需要走 Google model-viewer，SuperSplat 不支持）
function isMeshFormat(url: string, fmt?: string | null): boolean {
  if (fmt && /\b(glb|gltf|obj|stl)\b/i.test(fmt)) return true;
  if (!url) return false;
  return /\.(glb|gltf|obj|stl)(\?|#|$)/i.test(url);
}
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
  hasLod?: boolean;            // ★ 是否有 lod-meta.json LOD 渐进式格式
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

// ★★★ 智能预取：解析 meta.json 后按优先级预取 webp 分片 ★★★
//   策略：
//     1. 先拉 meta.json（小，15KB）
//     2. 解析出文件列表，按优先级预取前 N 个
//     3. means_l > sh0 > scales > quats > 其余（位置和颜色对首帧最重要）
//     4. 最多 3 个并发请求，避免阻塞首屏渲染
//     5. 卡片 hover 200ms 后触发（如已预取过则跳过）
// --------------------------------------------------------

interface PrefetchState {
  urls: Set<string>;           // 已预取的 URL
  pending: number;             // 当前并发数
  maxConcurrent: number;
  queue: Array<{ url: string; priority: number }>;
}

const _prefetchState: PrefetchState = {
  urls: new Set(),
  pending: 0,
  maxConcurrent: 3,
  queue: [],
};

// 分片优先级：位置 > 颜色 > 大小 > 旋转 > 细节
function _chunkPriority(name: string): number {
  const lower = name.toLowerCase();
  if (lower.includes('means_l') || lower.includes('means_lq')) return 0;
  if (lower.includes('sh0') || lower.includes('sh_0')) return 1;
  if (lower.includes('scales')) return 2;
  if (lower.includes('quats') || lower.includes('rot')) return 3;
  // shN / means_u 最后
  return 4;
}

function _prefetchNext(): void {
  while (_prefetchState.pending < _prefetchState.maxConcurrent && _prefetchState.queue.length > 0) {
    // 按优先级取
    _prefetchState.queue.sort((a, b) => a.priority - b.priority);
    const item = _prefetchState.queue.shift()!;
    if (_prefetchState.urls.has(item.url)) continue;

    _prefetchState.urls.add(item.url);
    _prefetchState.pending++;
    fetch(item.url, { method: 'GET', mode: 'cors', credentials: 'same-origin', cache: 'force-cache' })
      .then(() => { /* 缓存命中 */ })
      .catch(() => { /* 静默失败 */ })
      .finally(() => {
        _prefetchState.pending--;
        _prefetchSlice();
      });
  }
}

let _prefetchTimer: ReturnType<typeof setTimeout> | null = null;

function _prefetchSlice(): void {
  if (_prefetchTimer) clearTimeout(_prefetchTimer);
  // 延迟 200ms 执行，避免频繁调度
  _prefetchTimer = setTimeout(() => _prefetchNext(), 200);
}

// 预取 meta.json（轻量） + 可选解析出 webp 列表按优先级预取分片
//   deep=true: 解析 meta.json → 预取 webp 分片（hover / 即将打开时用）
//   deep=false: 仅拉 meta.json 进缓存（页面首次加载时批量用）
function prefetchStreamingMeta(streamUrl?: string, deep = false) {
  if (!streamUrl) return;
  const url = absoluteUrl(streamUrl);
  if (_prefetchState.urls.has(url)) return;

  _prefetchState.urls.add(url);
  _prefetchState.pending++;
  fetch(url, { method: 'GET', mode: 'cors', credentials: 'same-origin', cache: 'force-cache' })
    .then((r) => (r.ok ? r.json() : null))
    .then((meta) => {
      // ★ deep=true 才解析 SOG v2 协议文件列表（hover / 即将打开时）
      //   页面初始加载时仅拉 meta.json 进缓存（light），不下载 webp 分片
      if (!meta || !meta.means || !meta.scales || !deep) return null;

      const base = url.replace(/\/[^\/]+$/, '');
      const chunks: Array<{ url: string; priority: number }> = [];

      const collectFiles = (obj: any) => {
        if (!obj) return;
        const files: string[] = Array.isArray(obj.files) ? obj.files : (obj.file ? [obj.file] : []);
        for (const f of files) {
          chunks.push({ url: base + '/' + f, priority: _chunkPriority(f) });
        }
      };

      collectFiles(meta.means);
      collectFiles(meta.scales);
      collectFiles(meta.quats);
      for (const key of ['sh0', 'sh', 'shN', 'harmonics']) {
        if (meta[key] && typeof meta[key] === 'object') {
          if (Array.isArray(meta[key]?.files)) collectFiles(meta[key]);
          else if (!Array.isArray(meta[key])) collectFiles({ files: [meta[key]] });
        }
      }

      for (const c of chunks) _prefetchState.queue.push(c);
      return { url, chunks: chunks.length };
    })
    .then((info) => {
      if (info) {
        console.log(`[Prefetch] ${url.split('/').pop()} → ${info.chunks} 分片入队`);
      }
    })
    .catch(() => { /* 静默失败 */ })
    .finally(() => {
      _prefetchState.pending--;
      _prefetchSlice();
    });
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

  // 2. 流式模型优先使用 PlayCanvas iframe viewer26
  //    原因：Spark PagedSplats 仅支持 RAD 格式(.rad + chunks)，
  //          我们的模型是 SOG v2 (splat-transform meta.json + .webp)，
  //          Spark 不识别 → 黑屏不显示
  //          PlayCanvas gsplat resource 原生支持 SOG，且每个 webp 到达即 merge
  if (item.isStreaming && item.streamUrl) {
    return 'iframe';
  }

  // 3. 有模型方向校正 → 强制使用 Spark 引擎（当前只有 Spark 适配器实现了 modelTransform）
  if (item.modelTransform) {
    return 'spark';
  }

  // 4. 普通静态模型走智能策略
  return selectBestEngine(item.format, item.fileSize, deviceTier);
}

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
function ModelCard({ item, onPreview }: { item: CardItem; onPreview: () => void }) {
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ★ 智能预取：hover 200ms 后预取 meta.json + 关键分片
  const handleMouseEnter = useCallback(() => {
    if (!item.isStreaming || !item.streamUrl) return;
    hoverTimerRef.current = setTimeout(() => {
      prefetchStreamingMeta(item.streamUrl, true);
    }, 200);
  }, [item.isStreaming, item.streamUrl]);

  const handleMouseLeave = useCallback(() => {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  }, []);

  // 组件卸载时清理 timer
  useEffect(() => () => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
  }, []);

  // ★ 强制 cache-bust：thumbnailVersion 变化时立即换 URL
  const cacheBustSrc = useMemo(() => {
    if (!item.thumbnailUrl) return '';
    const sep = item.thumbnailUrl.includes('?') ? '&' : '?';
    return `${item.thumbnailUrl}${sep}_v=${item.thumbnailVersion || 0}&_r=${Math.random().toString(36).slice(2)}`;
  }, [item.thumbnailUrl, item.thumbnailVersion]);

  return (
    <div
      className="showcase-card"
      onClick={onPreview}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      <div className="showcase-card-preview">
        {item.thumbnailUrl ? (
          <img
            key={cacheBustSrc}  // ★ key 变化时 React 强制重渲染 <img>
            src={cacheBustSrc}
            alt={item.name}
            className="showcase-card-thumb"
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
          <div className="showcase-card-placeholder">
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
interface ModelPreviewModalProps {
  item: CardItem;
  deviceTier: DeviceTier;
  initialEngine: EngineType;
  onClose: () => void;
  /** 截图保存成功后回调，用于实时刷新列表缩略图 + 相机参数 */
  onThumbnailSaved?: (id: string, url: string, cameraParams: any) => void;
  /** ★ 上次保存的相机参数（为空则使用默认视角） */
  initialCameraParams?: string | null;
}

function ModelPreviewModal({ item, deviceTier, initialEngine, onClose, onThumbnailSaved, initialCameraParams }: ModelPreviewModalProps) {
  // ★ 引擎清单（后端驱动）：从 /api/v1/settings/render-defaults 拉的 engines
  //   API 失败时回退到 BUILTIN_ENGINES，保证首屏有按钮可点
  const [engineOptions, setEngineOptions] = useState<EngineOptionUI[]>(BUILTIN_ENGINES);
  useEffect(() => {
    let cancelled = false;
    fetch('/api/v1/settings/render-defaults')
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (cancelled) return;
        const list = json?.value?.engines;
        if (!Array.isArray(list) || list.length === 0) return;
        const normalized = list.map(normalizeEngine).filter((e: EngineOptionUI | null): e is EngineOptionUI => e !== null);
        if (normalized.length === 0) return;
        // 仅取 enabled=true 的引擎（后台关闭的不显示）
        const enabled = normalized.filter((e) => e.enabled !== false);
        // 按 priority 升序
        enabled.sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999));
        setEngineOptions(enabled);
      })
      .catch(() => {
        // API 不可达：保留 BUILTIN_ENGINES 兜底
        console.warn('[Showcase] render-defaults API 不可用，使用内置兜底引擎清单');
      });
    return () => { cancelled = true; };
  }, []);

  const iframeRef = useRef<HTMLIFrameElement>(null);
  const canvasContainerRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<EngineManager | null>(null);
  const [engine, setEngine] = useState<EngineType>(initialEngine);
  const [is3DReady, setIs3DReady] = useState(false);
  const [loadProgress, setLoadProgress] = useState(0);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const savingRef = useRef(false);
  // ★ 暂存 viewer 回传的相机状态 JSON（等截图返回时一起 POST 到后端）
  const pendingCameraRef = useRef<any>(null);
  // ★ 用于重置超时定时器
  const saveTimeoutRef = useRef<number | null>(null);

  // ★ iframe src（仅在 iframe 引擎下使用）
  const iframeSrc = useMemo(() => {
    // ★ 流式模型：viewer26 已升级到 PlayCanvas v1.28.0（支持 Streamed SOG / lod-meta.json）
    //   hasLod=true → lod-meta.json（LOD层级渐进式），hasLod=false → meta.json（普通SOG）
    const contentUrl = item.isStreaming && item.streamUrl
      ? (item.hasLod ? item.streamUrl.replace(/meta\.json$/, 'lod-meta.json') : item.streamUrl)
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
    // ★ GLB/GLTF/OBJ/STL 走 Google model-viewer，SuperSplat 不支持 mesh 格式
    const viewerHtml = isMeshFormat(abs, item.format) ? GLB_VIEWER_HTML : VIEWER_HTML;
    // ★ 如果有保存的镜头，作为 URL 参数传入，避免加载过程中 restore-camera 跳来跳去
    if (initialCameraParams) {
      params.set('camera', initialCameraParams);
    }
    return `${viewerHtml}?${params.toString()}`;
  }, [item.modelUrl, item.streamUrl, item.isStreaming, deviceTier, item.format, initialCameraParams, item.hasLod]);

  // ★ 监听 iframe 进度消息（viewer:progress / viewer:loaded / model-ready / camera-restored）
  useEffect(() => {
    if (engine !== 'iframe') return;
    let progressTimer: number | undefined;
    let timeoutTimer: number | undefined;
    let simulatedProgress = 0;
    let lastRealProgress = 0;
    let stalled = false;
    // ★ 模型加载稳定后再恢复镜头，避免加载过程中跳来跳去
    const modelReadyRef = { current: false };
    const cameraRestoredRefLocal = { current: false };

    const handler = (e: MessageEvent) => {
      let msg: { type?: string; progress?: number } | null = null;
      if (typeof e.data === 'string') {
        try { msg = JSON.parse(e.data); } catch { /* 非 JSON，跳过 */ }
      }
      if (msg && msg.type) {
        if (msg.type === 'viewer:progress' && typeof msg.progress === 'number') {
          lastRealProgress = msg.progress;
          // ★ 单调保护：viewer 在多资源并发加载时，watermark 突跳会导致 progress 回退
          //   这里强制只增不减，避免用户看到 30% → 2% 的视觉倒退
          setLoadProgress((p) => Math.max(p, msg.progress));
        }
        if (msg.type === 'viewer:loaded') {
          setLoadProgress(100);
          setTimeout(() => setIs3DReady(true), 200);
        }
        if (msg.type === 'viewer:first-frame') {
          // 第一帧渲染出来：提前移除遮罩（不等所有 chunk 加载完）
          // SOG v2 是渐进式渲染，分片到达即渲染，先让用户看到模型
          setIs3DReady(true);
        }
        if (msg.type === 'model-ready') {
          modelReadyRef.current = true;
        }
      }
      // 字符串消息
      if (typeof e.data === 'string') {
        if (e.data === 'model-ready') {
          modelReadyRef.current = true;
        }
        if (e.data === 'camera-restored') {
          cameraRestoredRefLocal.current = true;
        }
        // ★ 兼容 viewer26 字符串事件（前后端都支持）
        if (e.data === 'viewer-loaded' || e.data === 'viewer:first-frame') {
          setLoadProgress(100);
          setIs3DReady(true);
        }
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
        // ★ 单调保护：用内部 ref 跟踪 simulatedProgress 的最大值，避免
        //   timer 重置时回退旧值（React state 在并发更新中可能短暂落后）
        simulatedProgress = Math.min(simulatedProgress + 2, 85);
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

  // ★ 模型加载完成后无需再发送 restore-camera postMessage
  //    viewer 已通过 iframe URL 的 ?camera=<JSON> 参数在 firstFrame 时自动应用 saved 相机
  //    这样模型首帧就是从 saved 相机渲染，不会有"默认相机→saved相机"的镜头跳跃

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

  // ★ 引擎切换 → canvas 引擎的 mount/loadModel
  useEffect(() => {
    if (engine === 'iframe' || !canvasContainerRef.current) return;

    const targetEngine = engine;
    setLoadProgress(0);
    setEngineError(null);
    setIs3DReady(false);

    const em = new EngineManager();
    engineRef.current = em;

    const unsubscribe = em.subscribe((status, _fps) => {
      if (status === 'loading') setLoadProgress((p) => Math.min(p + 15, 90));
      if (status === 'ready') {
        setLoadProgress(100);
        setIs3DReady(true);
      }
      if (status === 'error') {
        setEngineError('渲染失败，请尝试切换引擎');
      }
    });

    (async () => {
      try {
        await em.mount(canvasContainerRef.current!, deviceTier, targetEngine);
        setLoadProgress(30);
        await em.loadModel(item.modelUrl, { modelTransform: item.modelTransform });
        // ★ 恢复保存的相机镜头（paged 模式加载完立即设置）
        if (initialCameraParams && em.adapter?.isReady) {
          setTimeout(() => em.restoreCamera(initialCameraParams), 100);
        }
      } catch (err) {
        console.error('[Showcase Modal] EngineManager 加载失败:', err);
        setEngineError('加载失败，请尝试其他引擎');
      }
    })();

    return () => {
      unsubscribe();
      em.unmount();
      engineRef.current = null;
    };
  }, [engine, deviceTier, item.modelUrl, item.modelTransform]);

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

  // ★ 截图功能：发 save-camera → 等 camera-saved 响应 → 立即触发 capture-thumbnail
  const handleSave = useCallback(() => {
    if (savingRef.current) return;
    if (engine !== 'iframe') {
      setSaveMsg('⚠️ 仅 iframe 引擎支持截屏');
      setTimeout(() => setSaveMsg(null), 2500);
      return;
    }

    // ★ 等待 viewer 加载完毕（不然 canvas 是黑的）
    if (!is3DReady) {
      setSaveMsg('⏳ 等待 3D 加载完成…');
      setTimeout(() => setSaveMsg(null), 2000);
      return;
    }

    savingRef.current = true;
    pendingCameraRef.current = null;
    setSaveMsg('📷 正在截图…');

    // 清掉旧超时（防御性）
    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = null;
    }
    // 12s 总超时（save-camera 重试 + toDataURL + POST）
    saveTimeoutRef.current = window.setTimeout(() => {
      if (savingRef.current) {
        savingRef.current = false;
        setSaveMsg('⏱️ 保存超时（请重试或切换引擎）');
        setTimeout(() => setSaveMsg(null), 3000);
      }
    }, 12000);

    // ★ 1. 请求相机状态（viewer 端会回 camera-saved:...，由上面的 message handler 接手）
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
  }, [engine, is3DReady]);

  // 引擎切换时重置，并同步 URL 参数，便于分享链接时直接指定引擎
  const handleEngineSwitch = (eid: EngineType) => {
    setEngine(eid);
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
          {engineOptions.map((opt) => {
            // 过滤不可用引擎
            if (item.isStreaming && opt.id !== 'iframe' && opt.id !== 'spark' && opt.id !== 'playcanvas') {
              return null;
            }
            return (
              <button
                key={opt.id}
                className={`sg-modal-engine-btn ${engine === opt.id ? 'active' : ''}`}
                onClick={() => handleEngineSwitch(opt.id)}
                title={opt.desc + ' | 支持: ' + opt.formats.join(', ') + (opt.enabled === false ? ' | 已禁用' : '')}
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
      ) : (
        <div className="sg-modal-viewer" onClick={(e) => e.stopPropagation()}>
          <div ref={canvasContainerRef} className="sg-modal-canvas-container" />
          {!is3DReady && !engineError && (
            <div className="sg-modal-loading">
              <div className="sg-modal-loading-spinner" />
              <span className="sg-modal-loading-text">加载中... {loadProgress}%</span>
              <div className="sg-modal-loading-bar">
                <div className="sg-modal-loading-progress" style={{ width: `${loadProgress}%` }} />
              </div>
            </div>
          )}
          {engineError && (
            <div className="sg-modal-error">
              <span className="sg-modal-error-icon">⚠️</span>
              <span className="sg-modal-error-text">{engineError}</span>
              <span className="sg-modal-error-hint">请尝试切换到 iframe 引擎</span>
            </div>
          )}
        </div>
      )}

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
              hasLod: !!m.has_lod,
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

  // ★ 轻量预取：只拉 meta.json（15KB）进浏览器缓存，不下载 webp 分片（GB 级）
  //   webp 分片预取由卡片 hover 触发（deep=true），避免页面加载时一次性拉数 GB
  useEffect(() => {
    models.forEach((m) => {
      if (m.isStreaming && m.streamUrl) {
        prefetchStreamingMeta(m.streamUrl, false);
      }
    });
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
    // ★ 用户点击卡片立即开始 deep 预取（不等 modal 渲染完才 fetch）
    //   此时 iframe 还没创建，但浏览器缓存已经在拉 webp 分片了
    //   iframe 创建的瞬间就能命中缓存，首帧更快
    if (item.isStreaming && item.streamUrl) {
      prefetchStreamingMeta(item.streamUrl, true);
    }
    setPreviewItem(item);
    document.body.style.overflow = 'hidden';
  }, []);

  const handleClose = useCallback(() => {
    setPreviewItem(null);
    document.body.style.overflow = '';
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

  // 模态框内的初始引擎：有方向校正的流式模型也走智能 3D 引擎，避免 iframe 无法翻转
  const modalInitialEngine: EngineType = previewItem
    ? selectShowcaseEngine(previewItem, previewItem.modelTransform ? 'spark' : preferredEngine, deviceTier)
    : 'iframe';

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
            <ModelCard key={item.id} item={item} onPreview={() => handleOpen(item)} />
          ))}
        </div>
      )}

      {/* ─── 模态框预览 ─── */}
      {previewItem && (
        <ModelPreviewModal
          item={previewItem}
          deviceTier={deviceTier}
          initialEngine={modalInitialEngine}
          onClose={handleClose}
          onThumbnailSaved={handleThumbnailSaved}
          initialCameraParams={previewItem.cameraParams}
        />
      )}
    </div>
  );
}
