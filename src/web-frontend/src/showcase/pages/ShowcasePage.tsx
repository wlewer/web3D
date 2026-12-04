/* eslint-disable react-hooks/rules-of-hooks -- FIXME(lint-debt): 遗留页面存在"条件调用 Hook"（39 处），
   属真实缺陷但涉及大范围重构；已登记到 test-artifacts/lint-debt-*.json，修复后请删除本行。*/
/**
 * ShowcasePage — 3DGS 官网展示页 v3.1
 *
 * ★ 核心改进：
 *   - 点击模型 → 弹框预览（centered modal，复用 sg-modal 风格）
 *   - 智能路由：根据 streamUrl / has_streaming 自动选择最佳引擎
 *   - 流式模型（带 meta.json + *.ply）→ iframe viewer26（流式播放最佳）
 *   - 静态模型 → EngineManager canvas 渲染（高画质 + 后处理）
 *   - 模态框内支持引擎快速切换 + 截图保存 + 顶栏 + 底部元数据栏
 *   - 缩略图兜底：渐变色 + 格式徽章
 *   - 完全模仿 SuperSplatGalleryPage 的弹框视觉
 *
 * ★ v3.1 新增：
 *   - mode='sog-lab'：3D-SOG 实验模式（内嵌渲染，不再跳转独立窗口）
 *     全屏 iframe + 模型切换列表 + 进度 overlay + poster 渐进预览
 */

import { useEffect, useRef, useState, useCallback, useMemo, forwardRef, useImperativeHandle, type MutableRefObject } from 'react';
import { createPortal } from 'react-dom';
import { usePageContext } from '../../core/template/PageContext';
import type { RenderConfig, ModelTransformParams } from '../../types/render-config';
import { EngineManager } from '../engine/EngineManager';
import { IframeProgressiveOverlay } from '../engine/iframeProgressiveOverlay';
import { IframeCameraProxy } from '../engine/iframeCameraProxy';
import { SplatFileType } from '@sparkjsdev/spark';
import {
  detectModelFormat,
  getFormatLabel,
  resolveModelUrl,
  selectBestEngine,
  detectDeviceTier,
  getEnginesForDevice,
  getFormatColor,
  FORMAT_ENGINE_RULES,
  isFormatOverridable,
} from '../utils/formatDetector';
import { getEngineFromUrl } from '../utils/engineSelector';
import { prefetchLodPackage } from '../utils/lodPrefetch';
// ★ 2026-10-13 网格滚动分页每页条数：PC 多加载些（24），移动端省流量（12）。
//   后端 /api/v1/models/public 的 page_size 上限 100，库内 199 条 ⇒ 必须分页才取得全。
const GRID_PAGE_SIZE = typeof window !== 'undefined' && window.matchMedia?.('(max-width: 820px)').matches ? 12 : 24;
import { computeFrameCamera, isCameraParamsUsable, type FrameCamera } from '../../components/stream/StreamModelCard';
import { parseCameraParamsLoose, parseCameraConfig } from '@/utils/cameraParams';
import ModelRail from '../../components/ModelRail';

import type { EngineType, ModelFormat, DeviceTier, EngineStatus } from '../types/showcase';
import type { NavEngineConfig } from '../../types/template';
import { resolveViewer, mapEngineKindToEngineType } from '../../core/template/resolveViewer';
import { ShareModal } from '../../components/ShareModal';
import { viewerParamsToSearchParams, type ViewerParams } from '../../core/template/viewerParams';
// ★ 2026-11-22 SOG 实验室卡片只抽 sg-card-* 子集（SogLab.css），不整包引入
//   SuperSplatGalleryPage.css：后者还定义了另一套 .sg-modal-*，会把本页 ModelPreviewModal
//   的 fixed 全屏布局覆盖成 0 高度（打开模型不渲染）。
import './SogLab.css';
import './ShowcasePage.css';
import { useTranslation, formatMessage } from '../../i18n';
import { debugPush } from '../../admin/core/utils/debugLog';
import { tf } from '@/i18n/dict';

// ─── 引擎选项配置 ───
type EngineOptionUI = {
  id: EngineType;
  label: string;
  icon: string;
  formats: string[];
  streamingOnly?: boolean;
};

// ★ Showcase 只暴露真实可用的 3 个引擎按钮：
//   - iframe: SuperSplat/PlayCanvas 预构建 viewer（源码级开源，3DGS 族格式最全）
//   - spark: @sparkjsdev/spark（3DGS + 传统网格）
//   - threepipe: threepipe（传统网格通用；3DGS/PLY/SPLAT/KSPLAT/STL 不在 threepipe 内置加载器中，避免写进标签误导客户）
const ENGINE_OPTIONS: EngineOptionUI[] = [
  { id: 'iframe', label: 'iframe', icon: '🖼️', formats: ['PLY', 'SPZ', 'Splat', 'SOG', 'KSPLAT'], streamingOnly: false },
  { id: 'spark', label: 'Spark', icon: '⚡', formats: ['PLY', 'SPZ', 'Splat', 'SOG', 'KSPLAT', 'GLB', 'OBJ', 'GLTF', 'STL'] },
  { id: 'threepipe', label: 'Threepipe', icon: '🔧', formats: ['GLB', 'GLTF', 'OBJ', 'FBX', 'DRACO', 'ZIP'] },
];

// ★ 引擎「实际可渲染」格式能力表（弹窗切换按钮裁剪的唯一真源，与 selectBestEngine / engineSelector 对齐）
//   用途：只展示能渲染「当前模型格式」的引擎按钮，杜绝手动误选 threepipe 渲染 PLY / iframe 渲染 GLB 等导致空白。
//   注意：这是「能力」而非「展示标签」——spark 的 stl 在 ENGINE_OPTIONS.formats 未列出（仅为展示简洁），但 spark 的
//   traditionalLoader 支持 STL，故此处列入；UI 裁剪以本表为准。
const ENGINE_CAN_RENDER: Record<string, string[]> = {
  iframe: ['ply', 'spz', 'splat', 'ksplat', 'rad', 'sog', 'streaming'],
  spark: ['ply', 'spz', 'splat', 'ksplat', 'rad', 'glb', 'gltf', 'obj', 'stl'],
  threepipe: ['glb', 'gltf', 'obj', 'fbx', 'draco', 'zip'],
};

// ★★ 2026-10-15 徽标格式真源：以「实际传给引擎的内容 URL」为准，而非 DB format 字段。
//   背景：LOD 转换后 DB format 仍是原始 ply ⇒ 石头绿植园徽标误标 PLY，用户无法区分管线
//   （用户定案：LOD 转换版必须标 LOD、单层流式标 meta，其余按实际格式区别）。
//   判定顺序（与 viewer26 index.html 的 LOD 判据同口径，禁止再内联拷贝）：
//     ① LOD 分级流式：URL 为 lod-meta.json / .octree，或后台 stream_format='lod-sog' /
//        has_lod 标记 ⇒ 'LOD'；
//     ② 单层流式：URL 为 meta.json ⇒ 'meta'；
//     ③ 其余按 URL 实际扩展名（ply/spz/splat/sog/glb/gltf/obj/ksplat…，大写展示）；
//     ④ URL 不可判时回落 DB format。
function resolveActualFormat(item: {
  modelUrl: string; streamUrl?: string; isStreaming: boolean;
  streamFormat?: string; hasLod?: boolean; format: string;
}): string {
  const raw = String(item.isStreaming && item.streamUrl ? item.streamUrl : item.modelUrl || '');
  const base = raw.split('?')[0].split('/').pop() || '';
  if (/^lod-meta\.json$/i.test(base) || /\.octree$/i.test(base)
      || item.streamFormat === 'lod-sog' || item.hasLod === true) return 'LOD';
  if (/^meta\.json$/i.test(base)) return 'meta';
  const m = /\.([a-z0-9]+)$/i.exec(base);
  if (m && m[1].toLowerCase() !== 'json') return m[1].toUpperCase();
  return (item.format || 'unknown').toUpperCase();
}

// 徽标配色：LOD=紫（分级流式管线专属识别色）、meta=绿（单层流式），其余沿用 formatDetector 色表
function badgeFormatColor(f: string): string {
  if (f === 'LOD') return 'rgba(139,92,246,0.9)';
  if (f === 'meta') return 'rgba(16,185,129,0.9)';
  return getFormatColor(f as ModelFormat);
}

// ★ viewer26 路径（iframe 模式使用）
//   修复(2026-08-04): 使用相对路径 /app/supersplat-viewer26/index.html（与 SogLabView 实验界面一致），
//   而非 getEngineBase() 拼接的绝对路径 http://localhost:8000/app/...。
//   原因：绝对路径在 Docker/WSL2 环境下 localhost 可能解析到虚拟网卡 IP（如 172.18.144.1）导致超时；
//         相对路径继承父页面 origin（localhost:5173），由 Vite proxy 转发，稳定可靠。

/**
 * ★ 灰度开关（2026-11-12）：?viewer=next 时改用「官方 supersplat 1.29」渲染，
 *   不改任何默认行为（默认仍是 viewer26），去掉参数即回滚，零配置零数据库改动。
 *   用途：先在官网用 URL 灰度验证新内核（WebGL2 可用、LOD 体验更好）。
 */
const VIEWER_OVERRIDE: string | null = (() => {
  try {
    const v = new URL(window.location.href).searchParams.get('viewer');
    // 指向标准化「内核适配层」：机位/modelTransform/poster 由桥接翻译（内核可换，业务不改）
    if (v === 'next') return '/app/viewer-bridge/supersplat-next/index.html';
  } catch { /* ignore */ }
  return null;
})();
const VIEWER_HTML = VIEWER_OVERRIDE ?? `/app/supersplat-viewer26/index.html`;
// ★ iframe 文档版本戳：每次 bump viewer26 任意 mod 的 _cb 时务必同步此值（见下方 iframeSrc 的 _wbv）。
const VIEWER_VERSION = '20261128b';

// ★ 分类名双语映射（数据库存英文 key，UI 根据语言动态选择）
//   来源：models_3d.category 字段（后端无 i18n，前端做展示层翻译）
const CATEGORY_I18N: Record<string, { zh: string; en: string }> = {
  architecture: { zh: '建筑风光', en: 'Architecture' },
  nature:       { zh: '自然风景', en: 'Nature' },
  vehicle:      { zh: '交通工具', en: 'Vehicle' },
  food:         { zh: '美食',     en: 'Food' },
  art:          { zh: '艺术',     en: 'Art' },
  animal:       { zh: '动物',     en: 'Animal' },
  character:    { zh: '人物角色', en: 'Character' },
  industry:     { zh: '工业',     en: 'Industry' },
  other:        { zh: '其他',     en: 'Other' },
};

/**
 * 根据当前语言返回分类标签
 * @param key 数据库中的英文 category key
 * @param lang 当前语言 ('zh-CN' | 'en-US')
 */
const labelCategory = (key: string, lang: string = 'zh-CN'): string => {
  const entry = CATEGORY_I18N[key];
  if (!entry) return key; // 未知 key 原样显示
  return lang.startsWith('en') ? entry.en : entry.zh;
};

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
  /** ★ 分级流式包（lod-meta.json + 分块）总字节；与 fileSize（源包）两个口径，徽标用这个 */
  lodSizeBytes?: number;
  engineHint?: EngineType;
  isStreaming: boolean;        // ★ 是否有流式 URL（meta.json + 分片 .ply）
  hasStreamingFlag?: boolean;  // ★ 后端 has_streaming 标记
  streamFormat?: string;       // ★ 后端 stream_format（如 'lod-sog'）：标记走 octree 分级流式通道
  hasLod?: boolean;             // ★ 后端 has_lod 标记（lod-meta.json 存在）：LOD octree 渲染通道信号
  description?: string;
  createdAt?: string;
  /** ★ 上次保存的相机参数 JSON（用于下次打开恢复到该视角） */
  cameraParams?: string;
  /** ★ 海报版本号，每次截图保存后 +1，强制 canvas 重绘（无刷新替换） */
  thumbnailVersion?: number;
  /** 单模型方向/坐标系校正（来自 metadata_json.renderConfig.modelTransform） */
  modelTransform?: ModelTransformParams;
  /**
   * ★ 2026-10-29 碰撞体 URL（后端 /models/public 探测同目录 scene.voxel.json/.bin 或
   *   .collision.glb 后下发）。有值才向 iframe 透传 ?collision= ⇒ 引擎放开行走模式。
   */
  collisionUrl?: string;
  /** ★ 2026-11-05（#97）：碰撞体行走自检结论（后端 collision_meta.walk_ok）。
   *  false ⇒ 父页传 nowalk=1，引擎不开放行走（避免"进得去走不了/被重定位"）。 */
  collisionWalkOk?: boolean;
  /** ★ 产品标签（来自后端 product_tags / metadata_json.products） */
  products?: Array<{ nameZh: string; nameEn?: string; color: string }>;
}

// ★ 路径处理（iframe src 使用）
//   修复(2026-08-04): 不再拼接 getEngineBase() 绝对前缀，直接返回原路径。
//   原因同 VIEWER_HTML：绝对路径在 Docker/WSL2 下可能解析到虚拟网卡 IP 导致超时；
//         相对路径由 Vite proxy / Nginx 反代转发，稳定可靠。
//   已是绝对 URL（http(s)://）的直接返回，相对路径原样透传给 iframe。
function iframeSrcPath(path: string): string {
  if (!path) return '';
  if (path.startsWith('http://') || path.startsWith('https://')) return path;
  return path;
}

/**
 * ★ 2026-11-28：camera_params 在列表端点可能已经是对象（不是字符串）。
 *   旧代码只认 string ⇒ parseCameraParamsLoose 直接返回 null ⇒ 保存镜头被丢弃，
 *   引擎回落 sceneBound 自动取景（海报是塔山公园特写、渲染却跑到 13.5m 外）。
 *   这里统一归一成 JSON 字符串，恢复侧/快照侧共用。
 */
function cameraParamString(raw: unknown): string | null {
  if (!raw) return null;
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'object') {
    try { return JSON.stringify(raw); } catch { return null; }
  }
  return null;
}

// ─── 智能引擎选择（v3.0 — 硬性格式规则） ───
/**
 * 判断后台菜单绑定的引擎是否为 iframe 类（SuperSplat/PlayCanvas/Viewer26/Twin 等）。
 * iframe 类引擎能渲染 Showcase 全部格式，因此允许它整页强制走 iframe 并由菜单解析版本/路径；
 * spark/threepipe 等本地引擎不能渲染 PLY/KSPLAT/SOG 等格式，禁止它们覆盖格式自动推断。
 */
function isIframeClassMenu(menuEngine?: NavEngineConfig | null): boolean {
  if (!menuEngine?.engine_key) return false;
  const key = menuEngine.engine_key.toLowerCase();
  const iframeEngineKeyPrefixes = ['iframe', 'supersplat', 'sog', 'viewer', 'twin'];
  return iframeEngineKeyPrefixes.some((p) => key.startsWith(p));
}

/**
 * ★ v3.0 引擎选择（硬性规则优先）
 *
 * 优先级链：
 *   1. URL ?engine= 参数 → 最高优先
 *   2. 流式模型 → 强制 iframe
 *   3. ★ 格式硬性规则（FORMAT_ENGINE_RULES.required）→ 不可被任何菜单绑定覆盖
 *   4. 菜单绑定覆盖 → 仅对 overridable=true 的格式生效
 *   5. 默认推荐：留空时跟随后台全局 stable 策略（render_engines 表），
 *      仅对「无 size 依赖且允许覆盖」的格式生效；其余回退硬编码 selectBestEngine。
 */
function selectShowcaseEngine(
  item: CardItem,
  _preferred: EngineType,
  deviceTier: DeviceTier,
  menuEngine?: NavEngineConfig | null,
  globalEngine?: EngineType | null
): EngineType {
  // 1. URL 参数优先级最高：便于通过链接直接指定渲染引擎，例如 ?engine=spark
  const urlEngine = getEngineFromUrl();
  if (urlEngine) return urlEngine;

  // 2. 流式模型 / LOD octree 优先使用 iframe（Spark 等本地引擎无法加载渐进式流式切片；
  //    lod-sog 走 GSplatOctreeParser，同样只能由 SuperSplat viewer26 渲染）
  if ((item.isStreaming && item.streamUrl) || item.streamFormat === 'lod-sog' || item.hasLod) {
    return 'iframe';
  }

  // 用 URL 反推格式，避免后端 format='other/unknown' 时误判
  const fmt = detectModelFormat(item.modelUrl, item.format);

  // ★ 3. 硬性规则：某些格式只能走特定引擎，不允许菜单绑定覆盖
  const rule = FORMAT_ENGINE_RULES[fmt];
  if (rule?.required) {
    return rule.required;
  }

  // 4. 菜单绑定覆盖：仅对 overridable **且 iframe 真能渲染**的格式生效。
  //    ★ 2026-09-23 修复（用户实测：GLB 时 Spark/Threepipe 两个 chip 全不选中、加载卡 40%）：
  //    原条件只看 overridable —— glb/gltf/obj/stl 均为 true，于是被菜单绑定判成 iframe；
  //    但 iframe 的 ENGINE_CAN_RENDER 不含这些格式 → chip 被裁剪、0 高亮，且 iframe 硬吃 glb。
  //    收口口径与能力表同源：**iframe 渲染不了的格式，菜单绑定无权覆盖**。
  if (
    isIframeClassMenu(menuEngine) &&
    !item.isStreaming &&
    isFormatOverridable(fmt) &&
    (ENGINE_CAN_RENDER.iframe ?? []).includes(fmt)
  ) {
    return 'iframe';
  }

  // 5. 默认推荐：留空时跟随后台全局 stable 策略，避免硬编码写死引擎。
  //    ★ 安全约束：仅对「无 size 依赖 + 可覆盖」格式（glb/gltf/obj/stl）生效，
  //      以免破坏 PLY 大文件动态选引擎、SPZ/Splat 色彩还原等既有规则。
  if (
    globalEngine &&
    DYNAMIC_FALLBACK_FORMATS.includes(fmt) &&
    ENGINE_CAN_RENDER[globalEngine]?.includes(fmt)
  ) {
    return globalEngine;
  }
  return selectBestEngine(fmt, item.fileSize, deviceTier);
}

/** 留空默认可跟随全局 stable 动态切换的格式（无 size 依赖、允许覆盖） */
const DYNAMIC_FALLBACK_FORMATS: ModelFormat[] = ['glb', 'gltf', 'obj', 'stl'];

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

type ProgressiveStage = 'idle' | 'parsing' | 'skeleton' | 'filling' | 'ready';

const ShowcaseStaticViewer = forwardRef<
  ShowcaseStaticViewerHandle,
  { model: CardItem; engine: EngineType; deviceTier: DeviceTier; onStatus: (status: EngineStatus, msg?: string) => void; menuEngine?: NavEngineConfig | null; onStageChange?: (stage: ProgressiveStage) => void }
>(function ShowcaseStaticViewer({ model, engine, deviceTier, onStatus, menuEngine = null, onStageChange }, ref) {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement>(null);
  const emRef = useRef<EngineManager | null>(null);
  const stageRef = useRef<ProgressiveStage>('idle');

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let cancelled = false;
    stageRef.current = 'idle';
    onStageChange?.('idle');
    const em = new EngineManager();
    // ★ 菜单级引擎选配（OK 渲染引擎插件化方案）：使后台菜单版本生效
    em.menuEngine = menuEngine;
    emRef.current = em;
    // ★ ready 放行门控（2026-09-29 修复「进 modal 黑屏」）：EngineManager 的 ready
    //   只代表 mount 完成，Spark 渐进管线此时骨架薄膜还没上屏（要等下载+解析）——
    //   提前揭海报 = 黑屏窗口。规则：mountReady 且「内核首帧真实上屏（stage ≥ skeleton，
    //   即骨架/薄膜已渲染）」或「无骨架路径 loadModel 完成（传统网格）」才报 ready。
    let mountReady = false;
    let loadDone = false;
    let readyTimer: number | undefined;
    const maybeReportReady = () => {
      if (cancelled || !mountReady) return;
      const stageOrder = { idle: 0, parsing: 1, skeleton: 2, filling: 3, ready: 4 } as const;
      const kernelFirstFrame = stageOrder[stageRef.current] >= stageOrder.skeleton;
      if (!kernelFirstFrame && !loadDone) return;
      if (readyTimer !== undefined) return;
      readyTimer = window.setTimeout(() => {
        readyTimer = undefined;
        if (!cancelled) onStatus('ready');
      }, 450);
    };
    const unsub = em.subscribe((status) => {
      if (cancelled) return;
      if (status === 'ready') {
        mountReady = true;
        maybeReportReady();
        return;
      }
      if (status === 'error') onStatus('error');
    });
    (async () => {
      try {
        // ★ 第 4 参：engine 是否为显式指定（不可被菜单覆盖）。
        //   硬性规则（required）+ URL参数 + 流式 → true；
        //   菜单绑定覆盖（仅 overridable 格式）→ false。
        const fmt = detectModelFormat(model.modelUrl, model.format);
        const isExplicit = !!getEngineFromUrl() || (model.isStreaming && !!model.streamUrl) || !isFormatOverridable(fmt);
        await em.mount(container, deviceTier, engine, isExplicit);
        if (cancelled) return;
        // ★ 2026-11-28：mount() resolve 即代表适配器已就绪。此前 mountReady 只靠
        //   EngineManager 的 ready 事件置位；Spark GLB 实测漏事件 ⇒ 海报永不撤、
        //   盖在 canvas 上拦截拖拽（用户看到“重影/拖不动”）。这里显式置位兜底。
        mountReady = true;
        maybeReportReady();
        await em.loadModel(model.modelUrl, {
          modelTransform: model.modelTransform,
          // ★ 透传内核阶段事件 → 驱动阶段 chips（与 SparkLodDemo 同款 onStage）
          onStage: (msg: string) => {
            const order = { idle: 0, parsing: 1, skeleton: 2, filling: 3, ready: 4 } as const;
            let target: ProgressiveStage = 'idle';
            if (/剪影|轮廓|骨架先行/.test(msg)) target = 'skeleton';
            else if (/写实|加密|填充|渐现|接管/.test(msg)) target = 'filling';
            else if (/采样|解码|解包|元信息|fetch|下载|拉取/.test(msg)) target = 'parsing';
            else return;
            // ★ 顺序保护：只前进不回退（避免后期采样日志把阶段倒拨）
            if (order[target] >= order[stageRef.current]) {
              stageRef.current = target;
              onStageChange?.(target);
              // ★ 骨架/薄膜阶段 = 内核首帧已真实上屏 → 满足 ready 放行条件
              maybeReportReady();
            }
          },
        });
        // ★ loadModel 返回 = 无骨架路径（传统网格/GLB）已渲染完成，放行 ready
        loadDone = true;
        maybeReportReady();
      } catch (e) {
        if (!cancelled) onStatus('error', e instanceof Error ? e.message : t.showcase.loadFailedFallback);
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
    // ★ menuEngine 用原始值入依赖：切换菜单绑定的引擎版本时需重新 mount 才能生效；
    //   用对象引用会因父组件每次渲染新建对象而无限重挂载
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model.id, model.streamUrl, model.isStreaming, model.format, engine, deviceTier, menuEngine?.engine_key, menuEngine?.version, menuEngine?.viewer_path]);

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
  isReady,
  onTagClick,
  previewHeight,
}: {
  item: CardItem;
  onPreview: () => void;
  registerSlot: (id: string, el: HTMLDivElement | null) => void;
  onHoverStart: (id: string) => void;
  onHoverEnd: (id: string) => void;
  isPreloaded: boolean;
  isReady: boolean;
  onTagClick?: (tagName: string) => void;
  previewHeight?: string;
}) {
  const { t } = useTranslation();
  // ★ 缩略图 URL：thumbnailVersion 变化时才换 URL，避免每次随机数导致的强制重新下载
  const cacheBustSrc = useMemo(() => {
    if (!item.thumbnailUrl) return '';
    const sep = item.thumbnailUrl.includes('?') ? '&' : '?';
    return `${item.thumbnailUrl}${sep}_v=${item.thumbnailVersion || 0}`;
  }, [item.thumbnailUrl, item.thumbnailVersion]);

  return (
    <div className="showcase-card" onClick={onPreview}>
      <div
        className="showcase-card-preview"
        style={previewHeight ? { height: previewHeight } : undefined}
        onMouseEnter={() => {
          if (!item.isStreaming) onHoverStart(item.id);
          // ★★ 方案 C（2026-10-13）：LOD 包悬停预热——用户悬停即开始拉取最粗层到
          //   HTTP 缓存（immutable 86400），点击打开时引擎取瓦片零网络等待。
          //   静默失败不影响正常加载。URL 正则判定避免为卡片扩展类型字段。
          const lodUrl = item.streamUrl || item.modelUrl || '';
          if (/lod-meta\.json(\?|$)/i.test(lodUrl)) prefetchLodPackage(lodUrl);
        }}
        onMouseLeave={() => { if (!item.isStreaming) onHoverEnd(item.id); }}
      >
        {/* 静态模型共享 viewer 槽位（悬停预加载时显示在 thumbnail 下方，ready 后再揭开） */}
        {!item.isStreaming && (
          <div
            ref={(el) => registerSlot(item.id, el)}
            className="showcase-card-viewer-slot"
            style={{ display: isPreloaded ? 'block' : 'none' }}
          />
        )}
        {item.thumbnailUrl ? (
          <>
            {/* 海报填满背景：同一张图 cover+模糊铺底（卡片是宽幅、海报多為正方形，contain 会留黑边） */}
            <div
              className="poster-blurfill"
              style={{
                backgroundImage: `url("${cacheBustSrc}")`,
                opacity: isPreloaded && isReady && !item.isStreaming ? 0 : 1,
              }}
              aria-hidden
            />
            <img
              key={cacheBustSrc}  // ★ key 变化时 React 强制重渲染 <img>
              src={cacheBustSrc}
              alt={item.name}
              className="showcase-card-thumb"
              style={{ opacity: isPreloaded && isReady && !item.isStreaming ? 0 : 1 }}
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
          </>
        ) : (
          <div className="showcase-card-placeholder" style={{ opacity: isPreloaded && isReady && !item.isStreaming ? 0 : 1 }}>
            <PlaceholderContent name={item.name} format={item.format} />
          </div>
        )}
        {/* ★ 流式标签（绿色脉冲） */}
        {item.isStreaming && (
          <div className="showcase-card-stream-badge" title={t.showcase.streamBadgeTitle}>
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
        {/* 格式标签（★ 以实际引擎内容 URL 为准：LOD 转换版标 LOD、单层流式标 meta） */}
        <div
          className="showcase-card-format-badge"
          style={{ background: badgeFormatColor(resolveActualFormat(item)) }}
        >
          {resolveActualFormat(item)}
        </div>
        {/* ★ 产品标签（来自后台「编辑产品标签」，点击可过滤） */}
        {item.products && item.products.length > 0 && (
          <div className="showcase-card-product-tags">
            {item.products.slice(0, 2).map((p, idx) => (
              <span
                key={idx}
                className="showcase-product-tag"
                style={{
                  backgroundColor: p.color || '#22c55e',
                  cursor: onTagClick ? 'pointer' : undefined,
                }}
                onClick={(e) => {
                  e.stopPropagation(); // 阻止冒泡到卡片打开预览
                  onTagClick?.(p.nameZh);
                }}
                title={onTagClick ? `按「${p.nameZh}」筛选` : undefined}
              >
                {p.nameZh}
              </span>
            ))}
            {item.products.length > 2 && (
              <span className="showcase-product-tag-more">+{item.products.length - 2}</span>
            )}
          </div>
        )}
        {/* ★ 模型标题：叠在预览区底部透明渐变背景上显示（不再单独占 div 行）
            长名称省略号（CSS 控制），点击卡片任意处即打开预览 */}
        <div className="showcase-card-title-overlay" title={item.name}>
          {item.name}
        </div>
      </div>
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
  /** ★★ 2026-11-24：快照接口取到比列表更新的机位时回调（回写列表，下次打开/其它入口用最新值） */
  onCamRefreshed?: (id: string, cameraParams: string, thumbnailUrl?: string | null) => void;
  /** ★ 海报也取最新：快照的 thumbnail_url 与列表不同时回调（页面层展示海报用） */
  onPosterRefreshed?: (url: string) => void;
  /** ★ 最新机位就绪前不挂 iframe（先把最新 camera 写进 URL） */
  deferLoad?: boolean;
  /** ★ 上次保存的相机参数（为空则使用默认视角） */
  initialCameraParams?: string | null;
  /** ★ 静态模型加载状态（来自共享池） */
  staticLoad: Record<string, StaticLoadState>;
  /** ★ 渐进加载阶段（Spark 内核上报，驱动阶段 chips） */
  stage: ProgressiveStage;
  /** ★ 渐进阶段上报（iframe 四层预览内核 onStage 也经此驱动 chips） */
  onStageChange?: (stage: ProgressiveStage) => void;
  /** ★ 静态模型共享 viewer 引用（用于截图/相机） */
  sharedViewerRefs: MutableRefObject<Map<string, ShowcaseStaticViewerHandle>>;
  /** ★ 菜单级渲染引擎选配（驱动菜单绑定版本生效；之前的 iframe 是写死的 viewer26） */
  menuEngine?: NavEngineConfig | null;
  /** ★ 菜单 id：用于 L1-L4 特效档案的菜单级覆盖解析 */
  menuId?: string;
}

function ModelPreviewModal({
  item,
  engine,
  deviceTier,
  onEngineChange,
  onClose,
  onThumbnailSaved,
  onCamRefreshed,
  onPosterRefreshed,
  deferLoad = false,
  initialCameraParams,
  staticLoad,
  stage,
  onStageChange,
  sharedViewerRefs,
  menuEngine = null,
  menuId = '',
}: ModelPreviewModalProps) {
  const { t, language: modalLang } = useTranslation();
  const ENGINE_DESC: Record<EngineType, string> = {
    iframe: t.showcase.engIframe,
    aholo: t.showcase.engAholo,
    spark: t.showcase.engSpark,
    playcanvas: t.showcase.engPlaycanvas,
    mkkellogg: t.showcase.engMkkellogg,
    threepipe: t.showcase.engThreepipe,
  };
  const iframeRef = useRef<HTMLIFrameElement>(null);
  // ★★ 2026-11-24 机位「最新值」动态跟踪（用户口径：保存镜头会替换库中值，必须按最新渲染）：
  //   列表里的 cameraParams 可能是旧快照（例如别处又保存过一次）⇒ 打开时用 /snapshot
  //   （no-store）取库里最新值；与列表不同 ⇒ 立刻回推引擎（此刻海报还盖着，不跳帧）
  //   + 回写列表，供下次打开/其它入口使用。相同 ⇒ 一个字节都不动（零回归）。
  const freshCamRef = useRef<{ id: string; position: number[]; target: number[]; camera?: unknown } | null>(null);
  const pushFreshCam = useCallback(() => {
    const fc = freshCamRef.current;
    if (!fc) return;
    try {
      iframeRef.current?.contentWindow?.postMessage(
        { type: 'restore-camera', content: { position: fc.position, target: fc.target, camera: fc.camera } }, '*');
    } catch { /* 引擎未就绪 ⇒ viewer-loaded 时再推 */ }
  }, []);
  // ★★ 2026-11-24：交棒用「最佳机位」——快照优先、其次列表机位；带 angles/distance/fov
  //   让引擎走完整还原分支（构图与海报一致），而不是只给 position/target 的 look()。
  const pushBestCam = useCallback(() => {
    try {
      const fc = freshCamRef.current;
      if (fc && fc.id === item?.id && fc.camera) {
        iframeRef.current?.contentWindow?.postMessage(
          { type: 'restore-camera', content: { position: fc.position, target: fc.target, camera: fc.camera } }, '*');
        return true;
      }
      const raw: any = parseCameraParamsLoose((item as unknown as { cameraParams?: string })?.cameraParams);
      const cfg = parseCameraConfig((item as unknown as { cameraParams?: string })?.cameraParams);
      if (!raw || !cfg) return false;
      const ang = Array.isArray(raw.angles) ? raw.angles : raw.a;
      const dist = typeof raw.distance === 'number' ? raw.distance : raw.d;
      const fov = [raw.vfov, raw.fov, raw.f].find((v: unknown) => typeof v === 'number' && isFinite(v as number));
      const camera = (Array.isArray(ang) && ang.length >= 3 && typeof dist === 'number' && isFinite(dist) && dist > 0)
        ? { position: cfg.position, angles: ang, distance: dist, vfov: fov, fov, mode: 'orbit' }
        : null;
      iframeRef.current?.contentWindow?.postMessage(
        { type: 'restore-camera', content: { position: cfg.position, target: cfg.target, camera } }, '*');
      return true;
    } catch { return false; }
  }, [item]);
  /**
   * ★ 2026-11-28：揭幕密度闸。
   *   旧逻辑只要 L1 有 1 个点就揭海报；本机实测 758 万点模型 L1 只画 5 万点（0.66%），
   *   揭幕后是一屏巨大圆点，持续几十秒，用户实诉“一点观赏价值都没有”。
   *   这里要求真实显形水位至少到 45%（revealK 是点数时按 count 归一，是 0~1 时直接比较），
   *   海报继续盖住稀疏阶段；字段缺失（旧引擎/LOD 路线）不阻断，保留原兜底。
   */
  // ?wbhold=0~1 可调揭幕密度（默认 0.45；0≈旧行为「有一点就揭」，供对照完整 L1→L4）
  const REVEAL_HOLD = useMemo(() => {
    try {
      const rawHold = new URLSearchParams(window.location.search).get('wbhold');
      // 注意：get() 缺省返回 null，Number(null)=0 会把默认值悄悄变成 0（曾导致密度闸失效）。
      if (rawHold == null || rawHold === '') return 0.95;
      const v = Number(rawHold);
      return Number.isFinite(v) && v >= 0 && v <= 1 ? v : 0.45;
    } catch { return 0.45; }
  }, []);
  const revealDensityOk = useCallback((min = REVEAL_HOLD): boolean => {
    try {
      const w = iframeRef.current?.contentWindow as
        { __wbPhase?: { revealK?: number; phase?: string }; __wbSkeleton?: { state?: () => { count?: number } } } | null;
      const ph = w?.__wbPhase;
      const k = ph?.revealK;
      const n = w?.__wbSkeleton?.state?.()?.count;
      if (typeof k !== 'number' || !Number.isFinite(k) || k <= 0) return true;
      // fast-reveal 早于 m15 首帧回写时会读到初值 k=1（phase 仍 L1）⇒ 误判已满密度。
      // 明确处于 L1 且 k=1 时视为“尚未推进”，必须等 m15 写入真实水位。
      if (ph?.phase && ph.phase !== 'L4' && k >= 0.999) return false;
      // m15 有时直接写 0~1 分数（本机实测 L1=0.0066），此时不依赖 count 即可判密度。
      if (k <= 1) return k >= min;
      if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return true;
      return k / n >= min;
    } catch {
      return true;
    }
  }, [REVEAL_HOLD]);

  useEffect(() => {
    freshCamRef.current = null;
    const id = item?.id;
    if (!id) return;
    let dead = false;
    fetch(`/api/v1/models/${encodeURIComponent(id)}/snapshot`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((s) => {
        if (dead || !s) return;
        // ★ 海报也取最新（别处重拍过就换显示）
        const freshThumb = (typeof s.thumbnail_url === 'string' && s.thumbnail_url) ? s.thumbnail_url : '';
        if (freshThumb && freshThumb !== (item as unknown as { thumbnailUrl?: string })?.thumbnailUrl) {
          const busted = freshThumb + (freshThumb.includes('?') ? '&' : '?') + '_v=' + Date.now();
          setPosterUrl(busted);
          onPosterRefreshed?.(busted);
        }
        const freshCamStr = cameraParamString(s.camera_params);
        if (!freshCamStr) return;
        const cur = cameraParamString((item as unknown as { cameraParams?: unknown }).cameraParams) || '';
        if (freshCamStr === cur) return;             // 列表已是最新 ⇒ 不动画面
        const cam = parseCameraConfig(freshCamStr);
        if (!cam || !Array.isArray(cam.position) || !Array.isArray(cam.target)) return;
        // ★ 与 URL ?camera= 同效的完整机位（角度/距离/FOV）：引擎优先走这条，构图与海报一致
        const rawObj: any = parseCameraParamsLoose(freshCamStr) || {};
        const _ang = Array.isArray(rawObj.angles) ? rawObj.angles : (Array.isArray(rawObj.a) ? rawObj.a : null);
        const _dist = typeof rawObj.distance === 'number' ? rawObj.distance : (typeof rawObj.d === 'number' ? rawObj.d : null);
        const _fov = [rawObj.vfov, rawObj.fov, rawObj.f].find((v) => typeof v === 'number' && isFinite(v));
        const camFull = _ang && _ang.length >= 3 && typeof _dist === 'number' && isFinite(_dist) && _dist > 0
          ? { position: cam.position, angles: _ang, distance: _dist, vfov: _fov, fov: _fov, mode: 'orbit' }
          : null;
        freshCamRef.current = { id, position: cam.position as number[], target: cam.target as number[], camera: camFull };
        pushFreshCam();
        window.setTimeout(pushFreshCam, 700);            // 引擎消息监听可能尚未挂好
        onCamRefreshed?.(id, freshCamStr, s.thumbnail_url || null);
      })
      .catch(() => { /* 快照不可用 ⇒ 沿用列表机位（零回归） */ });
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.id]);
  // ★ 四层颗粒预览层（iframe 引擎 + .ply/.splat 时挂载；与 Spark 同内核）
  const previewHostRef = useRef<HTMLDivElement>(null);
  // ★ 方案 C：交棒后的事件代理层（终态渲染归引擎、交互归我们）
  const camProxyHostRef = useRef<HTMLDivElement>(null);
  const camProxyRef = useRef<IframeCameraProxy | null>(null);
  // ★ 引擎原生四层模式下，相机代理接管的初始机位（与引擎 &camera= 入参同源，接管零跳变）
  const camPoseRef = useRef<{ position: [number, number, number]; target: [number, number, number] } | null>(null);
  const overlayRef = useRef<IframeProgressiveOverlay | null>(null);
  const previewStageRef = useRef<ProgressiveStage>('idle');
  const [is3DReady, setIs3DReady] = useState(false);
  // ★ 第 22 轮：分享弹窗状态
  const [shareOpen, setShareOpen] = useState(false);
  // ★ 海报/加载层拆分：first-frame 先藏 spinner，ready/settle 后再淡出海报纸，避免 first-frame 与真正可见帧之间的黑屏
  const [posterVisible, setPosterVisible] = useState(true);
  // ★★ 2026-11-24 显示层海报取最新：/snapshot 的 thumbnail_url 更新时只换显示，
  //   不动 iframe URL（否则 poster 参数变化 ⇒ iframe 重载）。
  const [posterUrl, setPosterUrl] = useState<string | undefined>(item?.thumbnailUrl);
  useEffect(() => { setPosterUrl(item?.thumbnailUrl); }, [item?.id, item?.thumbnailUrl]);
  // ★ 2026-11-21 高精度细化进度：大 LOD 模型海报期会等 8~12s（细节闸门），必须如实给出进度
  const [refinePct, setRefinePct] = useState<number | null>(null);

  // ★ 灰度 next 模式：官方 1.29 不会向父页发 first-frame/ready 消息，
  //   旧逻辑下外层海报永远不撤（盖住 iframe ⇒ 用户觉得"没有反应"）。这里兜底 3s 后撤。
  useEffect(() => {
    if (!VIEWER_OVERRIDE) return;
    const t = window.setTimeout(() => { setPosterVisible(false); }, 3000);
    return () => window.clearTimeout(t);
  }, []);
  const [posterFading, setPosterFading] = useState(false);
  /**
   * 引擎侧的 LOD 渲染后端判定（index.html 写 window.__wbLodRoute.notice）。
   * 分级流式本该走 WebGPU；回落 WebGL2 时只能吃 CPU 排序（本机真窗口实测移动 ~33fps，
   * 且 m27 的 WGSL 特效链整条不可用）。这个事实以前只有一张压在画面上的横幅能说明，
   * 而嵌入态不该被横幅挡画面 ⇒ 改成父页脚标一处轻提示。
   */
  const [lodNotice, setLodNotice] = useState<string | null>(null);
  // ★★ 2026-10-07 海报「压暗过渡」态（用户诉求：动态效果一出现，海报就该无缝让位）：
  //   数据开始下载（viewer:progress 首报）时海报先压到 32% 透明（缩略图转为氛围底图），
  //   四层微尘长出时**透过半透明海报可见**；L1/L2 信号到达再完全淡出。
  //   为什么不等 L1 才动海报：超大流式模型的解码/上传会独占主线程十几秒，L1 广播
  //   被冻结在队列里（实测 4.5s 起跑、19.6s 才送达）⇒ 等 L1 = 白白多挡 15s。
  //   ★ 2026-10-07 用户定稿：**默认不压暗**（海报完整展示，L1 信号到达即无缝淡出
  //     替换——淡出时底下已是点云，不跳变）；压暗仅在 `?posterdim=1` 时启用
  //     （想提前透过海报看微尘生长的场景用）。
  const POSTER_DIM_ENABLED = (() => {
    try { return new URLSearchParams(window.location.search).get('posterdim') === '1'; }
    catch { return false; }
  })();
  const [posterDimmed, setPosterDimmed] = useState(false);
  const [spinnerVisible, setSpinnerVisible] = useState(true);
  const [, setFirstFrameArrived] = useState(false);
  const [loadProgress, setLoadProgress] = useState(0);
  // ★ 显示用的进度：requestAnimationFrame 插值，避免 0→100 突变时视觉闪烁
  const [displayProgress, setDisplayProgress] = useState(0);
  const targetProgressRef = useRef(0);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const savingRef = useRef(false);
  // ★ 暂存 viewer 回传的相机状态 JSON（等截图返回时一起 POST 到后端）
  const pendingCameraRef = useRef<any>(null);
  // ★ 用于重置超时定时器
  const saveTimeoutRef = useRef<number | null>(null);
  // ★ 防止重复恢复相机（引擎切换时重置）
  const cameraRestoredRef = useRef(false);
  // ★ 方案 A：流式模型无用户保存镜头时，预取 meta.json 算 bbox 固化相机兜底，
  //   避免引擎按增量 bbox 自动 fit 触发 figure-8 飘移 -> 末帧跳到萎缩一团。
  // ★★ 2026-09-30 修「camera_params 有值却不生效 → 萎缩一团」：
  //   旧判定用**字符串真值**（`initialCameraParams` 非空就算有相机）⇒ DB 里只要存了值
  //   （哪怕是短键 {p,a,d,f} 或解析不出的脏数据），就**永远不走 bbox 兜底**，
  //   而 URL 构造侧又转换不出有效相机 ⇒ 两侧皆空 ⇒ 引擎 auto-fit 到增量 bbox ⇒
  //   「中央小簇 + 近点巨斑/拖条」。现改为按**有效性**（能解析出 position 且能得出朝向）判定。
  // ★★ 2026-10-01：判定逻辑提为**单一真源** `isCameraParamsUsable`（StreamModelCard 导出），
  //   首页卡片 / 展示页 / 画廊共用同一口径 —— 此前两处各写一份，极易再次走偏。
  const camParamsValid = useMemo(() => isCameraParamsUsable(initialCameraParams), [initialCameraParams]);
  // ★★ 2026-10-13「海报揭开后萎缩一团」收口（探针+DB 三重实锤）：
  //   流式模型 **总是** 预取 meta.json bbox 得 fallbackCamera——不再因 camParamsValid 提前返回。
  //   原因：DB 保存的机位可能是**历史坏机位**（引擎增量 bbox 漂移期被存下），
  //   如壁炉的客厅 camera_params d=121.2 而 |p−center|≈7（自洽性崩坏）⇒ 忠实还原=模型缩成一小团。
  //   fallbackCamera 同时用于：① 下方 iframeSrc 的机位自洽校验；② 保存侧防再污染。
  const [fallbackCamera, setFallbackCamera] = useState<FrameCamera | null>(null);
  // ★ 保存 handler（deps=[item.id]）闭包会固化旧 state —— 兜底逻辑读 ref 版本
  const fallbackCameraRef = useRef<FrameCamera | null>(null);
  useEffect(() => { fallbackCameraRef.current = fallbackCamera; }, [fallbackCamera]);
  useEffect(() => {
    if (!item.isStreaming) { setFallbackCamera(null); return; }
    const contentUrl = item.streamUrl || item.modelUrl;
    if (!contentUrl) { setFallbackCamera(null); return; }
    let alive = true;
    computeFrameCamera(contentUrl).then(c => { if (alive) setFallbackCamera(c); }).catch(() => {});
    return () => { alive = false; };
  }, [item.isStreaming, item.streamUrl, item.modelUrl]);

  // ── ★★ 镜头单一真源 savedCam（2026-10-17「海报→模型渲染无缝衔接」收口）────────────
  //   iframeSrc 的 ?camera=、四层颗粒 overlay 的 cameraHint、IframeCameraProxy 的初始 pose
  //   三处必须消费**同一个镜头决策**，否则「引擎机位 ≠ overlay/代理机位」⇒ 揭幕/接管瞬间
  //   跳变（2026-09-30 用户 9 帧抽样实锤的「薄膜镜头与最终不一致」即此类分叉）。
  //   决策：DB 保存镜头（短键别名归一 + fallbackCamera 自洽校验）通过才用；
  //   缺失/不通过 ⇒ null ⇒ **三处一致走引擎 sceneBound 自动取景**（实测艺术展 d≈24.86）。
  //   ⚠️ 铁律：禁止把 computeFrameCamera 的 bbox 兜底相机当机位消费（means.min/max 被飞点
  //     撑爆：艺术展 halfLen 124 vs 密集 16.5 → d=268 → 模型缩成小簇/黑卡）。本组件里
  //     fallbackCamera 只允许作 saneSavedCam 的**参照系**，绝不是机位值。
  type CamLike = { position?: number[]; angles?: number[]; target?: number[]; distance?: number; fov?: number; mode?: string };
  // ★ 短键别名归一（2026-09-30 修「camera_params 有值却不生效」）：DB 同列混 4 种生产者形状，
  //   {p,a,d,f,…} 与 {position,angles,distance,fov,mode} 本就是引擎原生 orbit 语义；
  //   只做键名别名、保留原始数值，**绝不走 orbit↔target 二次换算**（本项目并存两种欧拉约定，
  //   round-trip 会让视角方向漂移，实测建造设计 yaw206.9° 前向 x 分量符号翻转）。
  const aliasShortKeys = (o: CamLike | null): CamLike | null => {
    if (!o) return null;
    let r: any = o;
    if (!r.position && Array.isArray((o as any).p)) r = { ...r, position: (o as any).p };
    if (!r.angles && Array.isArray((o as any).a)) r = { ...r, angles: (o as any).a };
    if (typeof r.distance !== 'number' && typeof (o as any).d === 'number') r = { ...r, distance: (o as any).d };
    if (typeof r.fov !== 'number' && typeof (o as any).f === 'number') r = { ...r, fov: (o as any).f };
    return r as CamLike;
  };
  // ★★ 保存机位「自洽性」校验（萎缩一团收口·恢复侧，2026-10-13 建立，2026-10-18 补结构守卫）：
  //   DB 坏机位实测（壁炉的客厅）：p 在室内而 d=121.2（ratio=0.058，p 与 d 自相矛盾——
  //   历史上引擎增量 bbox 漂移期 target 飞走后被存下）。判据（fallbackCamera 仅作参照系）：
  //   ① ratio=|p−center|/d ∈ [0.15,5]；② d < fbDist×8（远超模型尺度=缩成点）。
  //   ⚠️ 2026-10-18 删除原「③ d > fbDist×0.15（深入模型内部）」尺度下限：
  //     该检查依赖 fbDist，而 fbDist 由 computeFrameCamera 的 bbox 推导，对非 SOG 的
  //     世界坐标 means 历史上被 log 域误判虚高（诚品实证）→ 把合法大空间近景机位
  //     （d=9.65, ratio=0.47, 朝向 OK）误杀 ⇒ 保存镜头永不还原。真正能捕获坏机位的是
  //     ratio（自洽性）+ 朝向 + 俯仰三项；深入模型内部的坏位由「朝向背离中心」拦截。
  //   fb=null（非流式/fetch 失败）→ 结构守卫仍然生效（见下），强校验放行
  //   （trust-until-disproven：坏机位在 fb 迟到时才翻案，翻案发生在海报揭幕前 ⇒ 用户不可见；
  //   翻案后 src 变化重载也被海报盖住）。
  // ★★ 2026-10-18 结构守卫（fb 无关，用户实锤「bbox 预取失败+坏机位=萎缩一团」链条收口）：
  //   日晷实证 camera_params pitch=-86.4°（相机在模型上方 6.9m、orbit 距 6.3m ⇒ target 被反推
  //   到 13.2m 高空=背对模型）——旧校验 ratio=0.49 在 [0.15,5] 内**放行**，只靠 fbDist 尺度项
  //   拦截；一旦 computeFrameCamera 失败（fb=null）即还原 ⇒ 模型不在画面=萎缩一团。
  //   ④ 俯仰钳制：|pitch|>75° 的轨道机位在模型展示中无合法构图，只可能来自瞬态
  //      （auto-fit 动画中途/首帧默认位/切模式瞬间）被存下 ⇒ 直接弃用（走引擎自动取景）。
  //   ⑤ 朝向校验（fb 存在时）：相机前向必须指向模型中心（点积>0），背对/侧后=瞬态坏位。
  // ★★ 2026-10-19 #颗粒膜 第五刀：⑤类 fb 依赖检查**整体废弃**（铜马首像实锤）。
  //   【病灶链】真 SOG 的 meta means.mins/maxs 是 log 域 ⇒ 飞点 log 值 ±5~6 展开成 ±300m+
  //     ⇒ fb（bbox 拟合）本身被撑爆：铜马首像实测 halfLen=440m / target 偏离内容 172m
  //     ⇒ 三项 fb 检查（ratio=5.7>5 拒、d>fbDist×8、朝向 dot=−115≤0 拒）**全部误杀**，
  //     DB 好镜头（d=30.4 用户看过且满意的视角）被弃 ⇒ 自动取景 d=108 ⇒
  //     「点开镜头不是保存海报的镜头」（用户实锤多个模型）。
  //   【为什么不是收紧 fb】fb 的病根=飞点撑爆 bbox（stale_camera 记忆早有结论：
  //     「静态 min/max 无法判定坏镜头」）——参照系不可靠时，检查越严误杀越多。
  //     m10 两级稳健紧凑化已让 sceneBound（引擎侧）可信，但它在 iframe 加载后才存在，
  //     镜头决策发生在构建 src 之时 ⇒ 前端拿不到可靠参照。
  //   【取舍】保存镜头的语义=用户在真实渲染里看过且点了保存的视角；误杀=批量性伤害
  //     （每个误杀模型每次打开都错），陈旧镜头=个别数据问题（用户重存一次即修正，且
  //     2026-10-17 后保存链路已不写坏机位）。两害取其轻：**信任结构合法的保存镜头**。
  //   【保留】结构检查（无需任何参照系）：俯仰钳制（|pitch|>75°=瞬态坏位实锤）+
  //     数值自洽（position/angles/distance 齐全且有限）。
  const saneSavedCam = (c: CamLike | null, _fb: FrameCamera | null): boolean => {
    if (!c) return false;
    const pos = c.position as number[] | undefined;
    const ang = c.angles as number[] | undefined;
    const d = typeof c.distance === 'number' ? c.distance : null;
    if (!pos || !ang || !Array.isArray(ang) || d == null || !(d > 0)) return false;
    // 数值自洽：位置/朝向必须全有限（脏数据兜底）
    if (!pos.every(Number.isFinite) || !ang.every(Number.isFinite)) return false;
    if (!(Math.abs(pos[0]) < 1e6 && Math.abs(pos[1]) < 1e6 && Math.abs(pos[2]) < 1e6)) return false;
    // ④ 结构守卫：俯仰钳制（fb 无关）
    if (Math.abs(ang[0]) > 75) return false;
    // ⑤ 枢纽尺度守卫（2026-11-19，用户实锤「再次进来朝向天空」）：
    //    园博园拉丁美洲花园 DB 里存的是 d=0.1、position 距内容中心 ~13m 的坏位——
    //    结构完全合法，但枢纽离相机只有 0.1m、视线还朝外 ⇒ 打开就是"仰望树梢天空"。
    //    判据：枢纽距离至少要有「相机到内容中心距离」的 2%（50 倍余量，只拦明显崩坏，
    //    不误杀近景/室内镜头）；fb 不可用时跳过该检查（不做无参照的猜测）。
    const fbTarget = (_fb as { target?: number[] } | null)?.target;
    if (fbTarget && fbTarget.length >= 3) {
      const camToCtr = Math.hypot(pos[0] - fbTarget[0], pos[1] - fbTarget[1], pos[2] - fbTarget[2]);
      // ★ 2026-11-28：2% → 1%。塔山公园 fallbackTarget 被飞点撑到 (-25.8,-19.1,27)，
      //   camToCtr≈43m ⇒ 2%=0.86m，把合法的 d=0.77 特写镜头误杀。1% 仍能挡住 d≈0.1 坏位。
      if (d < 0.01 * Math.max(1, camToCtr)) return false;
    }
    // ★ 2026-10-19：fb 依赖检查（ratio / d>fbDist×8 / 朝向点积）已废弃——
    //   fb 是飞点撑爆 bbox（铜马首像 halfLen=440m 实锤），不可作参照系（见上方大注释）。
    return true;
  };
  const savedCam = useMemo<CamLike | null>(() => {
    // ★ 2026-10-18：宽容解析——DB 存量存在无引号键脏数据（诚品实证），严格 JSON.parse
    //   抛错会被当成「无保存相机」⇒ 保存的镜头永不还原（用户实锤）。
    const raw = camParamsValid
      ? aliasShortKeys(parseCameraParamsLoose(initialCameraParams) as CamLike | null)
      : null;
    if (!raw) return null;
    if (!saneSavedCam(raw, fallbackCamera)) {
      console.warn('[Showcase] ⚠️ DB 保存机位未通过自洽校验（ratio/尺度崩坏）⇒ 弃用，改走引擎 sceneBound 自动取景',
        { distance: raw.distance, fallback: !!fallbackCamera });
      return null;
    }
    return raw;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camParamsValid, initialCameraParams, fallbackCamera]);

  // ★ 切换模型/引擎时重置海报与加载层，避免旧状态导致新模型无海报或提前揭开
  useEffect(() => {
    setIs3DReady(false);
    setPosterVisible(true);
    setPosterFading(false);
    setPosterDimmed(false);
    posterDimmedRef.current = false;
    setSpinnerVisible(true);
    setFirstFrameArrived(false);
    setLoadProgress(0);
    setEngineError(null);
    setLodNotice(null);
  }, [item.id, engine]);

  // ★ 用 ref 同步 poster 状态，避免消息监听 effect 因 state 变化反复订阅/清理

  const posterVisibleRef = useRef(true);
  const posterFadingRef = useRef(false);
  const posterDimmedRef = useRef(false);
  // ★ 2026-10-07：流式海报「同源直查」轮询的停止钩子（在下一次 effect 重挂载/卸载时调用，
  //   防止旧模型的轮询定时器跨模型残留、对已销毁的 iframe 反复读状态）
  const pollStopRef = useRef<(() => void) | null>(null);
  useEffect(() => { posterVisibleRef.current = posterVisible; }, [posterVisible]);
  useEffect(() => { posterFadingRef.current = posterFading; }, [posterFading]);

  // ★ 进度条平滑插值：targetProgressRef 是引擎/模拟器上报的目标值，
  //   displayProgress 通过 requestAnimationFrame 逐步逼近，避免 0→100 突变时闪烁。
  //   系数 0.18 控制"追上去"的速度——值越大越快追上，越小越平滑。
  useEffect(() => {
    targetProgressRef.current = loadProgress;
  }, [loadProgress]);

  useEffect(() => {
    let raf = 0;
    const tick = () => {
      setDisplayProgress((prev) => {
        const target = targetProgressRef.current;
        const diff = target - prev;
        if (Math.abs(diff) < 0.3) return target;
        return prev + diff * 0.18;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  // ★ 静态（非 iframe）模型：加载状态来自父级共享池
  const sli = staticLoad[item.id];

  // ★ iframe src（仅在 iframe 引擎下使用）
  //   仿照 Gallery（buildViewerSrc 191-235 行）的极简+海报垫底策略：
  //     流式模型：必须传 poster（哪怕是缩略图），给 viewer26 内部背景图，否则大文件 1.79GB 加载期间
  //              用户看到的就是黑屏（loadingWrap 默认在 iframe 内部，外层看不到）。
  //     非流式模型：可选 poster（流式时一律传，非流式时如库里有缩略图也传）。
  //   不用 locklod / budget / autoplay / modelTransform：
  //     - 流式走 viewer26 原生"自然流式到终态"，LOD 锁会让 1.79GB 永远卡 22%
  //     - direction/lod 校正由 viewer26 从 meta.json 内部 transform 字段读取，浏览器再传反而叠加
  //
  // ★ 修复(2026-08-05)：原代码 iframe.src = `${VIEWER_HTML}?…`，VIEWER_HTML 是模块常量
  //   '/app/supersplat-viewer26/index.html'，完全绕开 resolveViewer → 菜单级 menuEngine 绑定
  //   (后台把 supersplat 引擎绑到 3D 展厅) 不生效。改为：进入 modal 时按优先级链解析一次，
  //   menuEngine 命中时直接拿到引擎记录 viewer_path（如 '/app/supersplat/index.html' 官方原版）；
  //   未绑定时回退全局 stable iframe → 仍然是 viewer26（行为兼容）。
  //   ★ 关键是相对路径（/app/...）不要拼 getEngineBase()（Docker/WSL2 跨网超时问题，已踩坑）。
  /**
   * ★ 引擎兜底自愈（2026-09-23）：传入引擎若**渲染不了当前格式**，就地纠正为格式最优引擎。
   *   历史故障链（用户实测 GLB「Spark/Threepipe 都不选中、卡 40%」）：菜单 iframe 绑定把 glb
   *   判成 iframe → chip 按能力表裁剪掉 iframe → 0 个 active；而 iframe 分支仍硬吃 glb。
   *   本自愈与 chip 裁剪**同口径**（ENGINE_CAN_RENDER + 流式/未知特判），保证：
   *   按钮高亮、加载分支、iframe 解析三处永远指向同一个能用的引擎。
   */
  const engineCanRender = useCallback(
    (id: EngineType): boolean => {
      const f = (item.format || '').toLowerCase();
      // ★ LOD octree 流式（lod-meta.json）只有 viewer26 iframe 能渲染（GSplatOctreeParser）：
      //   Spark/Base3DViewer 不解析 octree bundle，切过去必然加载失败/黑屏 ⇒ 引擎池只保留 iframe。
      if (item.streamFormat === 'lod-sog' || item.hasLod) return id === 'iframe';
      if (item.isStreaming) return id === 'iframe' || id === 'spark';
      if (f === '' || f === 'unknown') return id === 'iframe' || id === 'spark';
      return (ENGINE_CAN_RENDER[id] || []).includes(f);
    },
    [item.format, item.isStreaming, item.streamFormat, item.hasLod],
  );
  const effEngine: EngineType = engineCanRender(engine)
    ? engine
    : selectBestEngine((item.format || 'unknown').toLowerCase() as ModelFormat, item.fileSize, deviceTier);
  // ★ 四层颗粒预览适用性：iframe 引擎 + 高斯族（.ply/.splat/.sog 单文件 + meta.json 流式）。
  //   URL 与 iframe content 参数同源（流式用 streamUrl=meta.json，共享同一份下载）。
  const previewUrl = (item.isStreaming && item.streamUrl ? item.streamUrl : item.modelUrl) || '';
  const isGaussianModel = !!previewUrl
    && (/\.(ply|splat|spz|sog)(?:$|\?)/i.test(previewUrl) || /meta\.json(?:$|\?)/i.test(previewUrl));
  // ★★ 引擎内建四层渐进（m13/m14/m15，?wb=1 触发）已**开启**（2026-09-30 决策）：
  //   四层全程由 viewer26 引擎原生渲染，L1→L4 是**同一个模型**连续成形，杜绝「overlay 粒子
  //   → 引擎」的换模型跳变。
  //   · 单文件 (.splat/.spz/.ksplat)：m14 字节重排 ⇒ splatId=空间(Morton)显形序 ⇒ L1 剪影→L2 薄膜
  //     →L3 写实→L4 满模，空间均匀薄膜。
  //   · SOG/meta.json（webp 瓦片纹理，GPU 内按瓦片序）：无法做均匀薄膜，引擎原生即「按瓦片
  //     分阶段浮现」同一模型（无跳变，但非均匀薄膜）。用户已确认接受此方案（瓦片分阶段）。
  //   交互仍由 IframeCameraProxy 接管（引擎原生鼠标链路不可靠），但代理不再依赖 overlay，
  //   改为对高斯 iframe 模型独立建立（见下方 camera-proxy effect）。
  const IFRAME_WB_IN_ENGINE = true;
  const isGaussianPreview = effEngine === 'iframe' && !IFRAME_WB_IN_ENGINE && isGaussianModel;

  const [viewerBase, setViewerBase] = useState<string>(VIEWER_HTML);
  const [, setResolvedVersion] = useState<string>('');
  // ★ 第 22 轮：从 resolveViewer 获取引擎版本级 viewerParams（后台属性页签配置）
  const [resolvedEntryParams, setResolvedEntryParams] = useState<ViewerParams>({});
  const meKey = menuEngine?.engine_key ?? '';
  const meVer = menuEngine?.version ?? '';
  const mePath = menuEngine?.viewer_path ?? '';
  useEffect(() => {
    // 仅在 iframe 引擎时解析（spark/playcanvas 等走 canvas，不消费 viewerBase）；用 effEngine 与加载分支同口径
    if (effEngine !== 'iframe') return;
    let cancelled = false;
    resolveViewer({
      engineType: 'iframe',
      menuEngine,
      // 流式模型走 urlEngineKey 等显式指定时由 resolveViewer 内置逻辑处理；这里空降 menuEngine
      relativePath: true,
    }).then((res) => {
      if (cancelled) return;
      setResolvedVersion(res.version || '');
      // 灰度强制优先：?viewer=next 时解析结果不再覆盖（其它情况保持原逻辑不动）
      let resolved = VIEWER_OVERRIDE ?? (res.viewerPath || VIEWER_HTML);
      // ★ 2026-09-23 修复倒立（用户实测：/showcase 倒立、/gallery 正常同一模型）：
      //   菜单引擎可能解析到**未实现 modelTransform 参数**的旧查看器（如 supersplat-sog /
      //   supersplat-viewer 均无该参数处理）；参数被忽略后 viewer26 的 else 分支还会硬翻
      //   180° → 倒立。凡带方向校正的模型，一律钉回支持该参数的查看器。
      // ★ 2026-11-09：viewer30（官方 1.42 + 自研桥）也已实测支持 modelTransform
      //   （scripts/_probe-viewer30.mjs 探针：splat 实体 rotDeg/pos/scale 均按参数生效），
      //   故放行 viewer30；其它引擎仍钉回 viewer26。
      if (!VIEWER_OVERRIDE && item.modelTransform && !/viewer(26|30)/.test(resolved)) {
        console.warn('[ShowcaseModal] 模型带方向校正，但解析到的查看器不支持 modelTransform，回退 viewer26:', resolved);
        resolved = VIEWER_HTML;
      }
      if (resolved !== viewerBase) {
        console.log('[ShowcaseModal] 引擎解析:', res.version, '→', resolved, '(相对路径)');
        setViewerBase(resolved);
      }
      // ★ 第 22 轮：同步保存引擎版本级 viewerParams（后台属性页签配置）
      if (res.entryParams) setResolvedEntryParams(res.entryParams);
    }).catch(() => { /* 解析失败保持兜底 viewer26 */ });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effEngine, meKey, meVer, mePath, item.modelTransform]);

  // ★ 四层模式开关（state，可被透明按钮实时切换）：'1' = 四层渐进（L1→L4 闭环）；
  //   'direct' = 引擎纯原生直渲（无四层调制）。URL ?wbmode= 是初始值，localStorage 持久化用户选择。
  const [wbMode, setWbMode] = useState<'1' | 'direct'>(() => {
    try {
      const v = new URLSearchParams(window.location.search).get('wbmode')
        || localStorage.getItem('wb:mode') || '1';
      console.info('[Showcase] wb mode =', v, '（来源：',
        new URLSearchParams(window.location.search).get('wbmode') ? 'url' : 'localStorage/默认', '）');
      return String(v).toLowerCase() === 'direct' ? 'direct' : '1';
    } catch { return '1'; }
  });
  const toggleWbMode = (): void => {
    const next = wbMode === 'direct' ? '1' : 'direct';
    try { localStorage.setItem('wb:mode', next); } catch { /* 忽略 */ }
    setWbMode(next);   // ⇒ iframeSrc 的 wb 参数变化 ⇒ iframe 重载到新模式
  };

  // ★ 2026-11-21 细化进度轮询：只在「高斯 iframe + 海报可见 + 大模型」时跑；读引擎上屏点数，
  //   给海报期一个诚实的 0~99%。海报撤下/引擎不可达 ⇒ 隐藏。
  useEffect(() => {
    if (!posterVisible || effEngine !== 'iframe' || !isGaussianModel) { setRefinePct(null); return; }
    let stop = false;
    const tick = () => {
      if (stop) return;
      try {
        const w = iframeRef.current?.contentWindow as any;
        const st = w?.__wbOctreeFx && w.__wbOctreeFx.state ? w.__wbOctreeFx.state() : null;
        let live = st && st.liveSplats ? st.liveSplats : 0;
        let cnt = st && st.count ? st.count : 0;
        // ★ 2026-11-28：quad/GLSL 路线 __wbOctreeFx.count 恒 0，旧逻辑直接隐藏进度 →
        //   海报期 20s 看起来像卡死。改读 m15 的 __wbPhase.revealK / __wbSkeleton.count，
        //   并把 100% 对齐「揭幕密度 30%」，让用户看到诚实的细化进度。
        if (!cnt) {
          const ph = w?.__wbPhase;
          const sk = w?.__wbSkeleton?.state?.();
          const k = ph?.revealK;
          const n = sk?.count;
          if (typeof k === 'number' && typeof n === 'number' && n > 0) {
            cnt = n;
            live = k <= 1 ? k * n : k;
          }
        }
        if (cnt > 0 && live > 0) {
          const gate = st && st.count ? Math.min(800000, cnt * 0.5) : Math.max(1, cnt * 0.3);
          const pct = Math.min(99, Math.max(1, Math.round((live / gate) * 100)));
          setRefinePct(pct >= 98 ? null : pct);
        } else {
          setRefinePct(null);
        }
      } catch { setRefinePct(null); }
    };
    const id = window.setInterval(tick, 800);
    tick();
    return () => { stop = true; window.clearInterval(id); };
  }, [posterVisible, effEngine, isGaussianModel, item.id, wbMode]);

  // ★ 2026-10-16：相机三模式（Orbit/Fly/Walk）切换（对齐官方 supersplat-viewer v1.37 三按钮）。
  //   引擎本就内置三模式（m06 模式管理 + m08 键盘 1/2/3），仅缺 UI；此处父页按钮经 m12 消息通道
  //   （wb:set-camera-mode / wb:get-camera-mode / 回传 wb:camera-mode）驱动，与引擎零耦合。
  //   walk 仅在引擎侧 state.walkAllowed 为真时可用（需模型带碰撞数据 + 场景≥5m，同官方）。
  // ★ 2026-11-06（如实自证）：初始值必须是「未知(null)」而不是猜 'orbit'。
  //   引擎对「无动画、非物体体验、无碰撞」的大场景默认起步在 **fly**，
  //   父页猜 orbit ⇒ 一打开就亮着「环绕」，用户按这个亮着的按钮去拖，
  //   手感却是飞行（拖拽=原地转向）⇒ 用户报的「环绕按钮操控跟飞行一样」。
  //   现在只在引擎回传 wb:camera-mode 后才点亮对应按钮（≤1s 轮询 + 立即 ack）。
  const [camMode, setCamMode] = useState<'orbit' | 'fly' | 'walk' | null>(null);
  const [walkAllowed, setWalkAllowed] = useState(false);
  // ★ v2：三按钮列吸附在 iframe 内 m24 特效面板（#wb-fx-panel）正下方，右侧统一操控。
  //   每 1s 随轮询同测面板底边（iframe 同源可读 DOM）；面板缺失时回落垂直居中。
  const [fxColTop, setFxColTop] = useState<number | null>(null);
  // 水平也跟随面板：桌面面板 right:14、手机 media query 收窄到 right:10，写死会有 4px 错位
  const [fxColRight, setFxColRight] = useState<number | null>(null);
  // 按钮尺寸跟随面板（38/44px），让整列与 m24 面板视觉统一
  const [fxColBtnSize, setFxColBtnSize] = useState<number | null>(null);
  const colRef = useRef<HTMLDivElement>(null);   // 量列自身实际高度（v3 防遮挡用）
  const sendCamMode = useCallback((mode: 'orbit' | 'fly' | 'walk'): void => {
    const frame = iframeRef.current;
    const w = frame?.contentWindow;
    if (!w) return;
    w.postMessage({ type: 'wb:set-camera-mode', content: { mode } }, '*');
    // ★ 2026-10-30「点了行走却不迈步」根因修复：WASD 由 iframe 内 window 的 keydown 监听
    //   消费（m01-input.js:399），而模式按钮画在父页 ⇒ 真实点击后焦点留在父页按钮上
    //   （实测 activeElement=BUTTON、frame.hasFocus()=false），按键永远进不了引擎。
    //   walk/fly 需要按键，点击后把焦点交给 iframe；orbit 用不到按键，收回到父页，
    //   父页的 ESC 关弹窗等快捷键照常。
    if (mode === 'orbit') {
      if (document.activeElement === frame) frame?.blur();
    } else {
      frame?.focus();
    }
  }, []);
  // ★ 2026-10-31 相机速度（父页滑块 → m12 wb:set-camera-speed）：
  //   官方 walk-source.walkSpeed / fly-source.flySpeed 都是 4 m/s；orbit 无速度字段，
  //   引擎侧 m05 缩放输入增量。倍率 0.25~4，默认 1（= 官方手感），记在 localStorage。
  const [camSpeed, setCamSpeed] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem('wb:cam-speed'));
      return Number.isFinite(v) && v >= 0.25 && v <= 4 ? v : 1;
    } catch { return 1; }
  });
  const sendCamSpeed = useCallback((v: number): void => {
    const w = iframeRef.current?.contentWindow;
    if (!w) return;
    w.postMessage({ type: 'wb:set-camera-speed', content: { value: v } }, '*');
  }, []);
  useEffect((): void => {
    try { localStorage.setItem('wb:cam-speed', String(camSpeed)); } catch { /* 忽略 */ }
    // 引擎每次重载/渲染就绪后同步一次（iframe 换 src 会丢引擎侧状态）
    if (is3DReady) sendCamSpeed(camSpeed);
  }, [camSpeed, is3DReady, sendCamSpeed]);
  useEffect((): (() => void) => {
    // 监听引擎回传的相机模式 / walk 可用性（覆盖键盘 1/2/3 切换的同步）
    const onMsg = (e: MessageEvent): void => {
      if (e.source !== iframeRef.current?.contentWindow) return;
      const d = e.data;
      if (!d || d.type !== 'wb:camera-mode') return;
      // 引擎拒绝（无碰撞体 / 场景 <5m）：如实收回 walk，不能停在「已切换」的高亮上
      if (d.error) {
        setWalkAllowed(false);
        return;
      }
      if (d.mode) setCamMode(d.mode);
      if (typeof d.walkAllowed === 'boolean') setWalkAllowed(d.walkAllowed);
      // ★ 2026-11-06「界面如实自证」：回传只是一条通道，不能当唯一真源 ——
      //   实测（上海展览中心）点「飞行」后引擎确实切到了 fly、wb:camera-mode 也确实到达
      //   父页 window（同源、source 一致），但按钮高亮始终停在「环绕」⇒ 用户看到亮着的
      //   环绕钮、拖拽却是飞行手感（就是本轮报的"环绕像飞行"）。
      //   与其猜消息为什么丢，不如每秒**直读**同源引擎状态（下面 poll 里 syncFromEngine），
      //   回传只用来做即时刷新（walk 被拒时立刻收起高亮）。
      // 引擎侧自己退出 walk/fly（按 ESC 等）后，把焦点收回父页，恢复父页快捷键
      const frame = iframeRef.current;
      if (d.mode && d.mode !== 'walk' && d.mode !== 'fly' && document.activeElement === frame) {
        frame?.blur();
      }
    };
    window.addEventListener('message', onMsg);
    // ★ 2026-11-06：直读引擎真值（同源 iframe 的 __wbGlobal().state），不依赖回传通道。
    //   `m12-entry` 暴露了 `window.__wbGlobal()`；这是引擎**同一份**状态对象，读它必真。
    const syncFromEngine = (): void => {
      try {
        const cw = iframeRef.current?.contentWindow as unknown as
          { __wbGlobal?: () => { state?: { cameraMode?: string; walkAllowed?: boolean } } } | null;
        const st = cw?.__wbGlobal?.().state;
        const m = st?.cameraMode;
        if (m === 'orbit' || m === 'fly' || m === 'walk') setCamMode(m);
        if (typeof st?.walkAllowed === 'boolean') setWalkAllowed(st.walkAllowed);
      } catch { /* 引擎未就绪 / 跨域：忽略 */ }
    };
    // 轮询：抓取 walkAllowed（碰撞加载后才就绪）+ 引擎内键盘切换的当前模式
    const timer = setInterval(() => {
      const frame = iframeRef.current;
      if (frame?.contentWindow) frame.contentWindow.postMessage({ type: 'wb:get-camera-mode' }, '*');
      syncFromEngine();
      // ★ v2：同步三按钮列位置 —— 吸附 iframe 内 m24 特效面板（#wb-fx-panel）下方 12px。
      //   ★ v3：矮 iframe 不再钳制上提；下方放不下就贴底；列高量自身实际高度。
      //   ★ v5：量面板内最后一个**可见按钮**的底边做锚点（容器 rect 可能不含 dur）。
      //   ★ v6（用户 DevTools 实证 + 坐标系审计）：**iframe 内元素的 getBoundingClientRect()
      //   返回的是 iframe 视口坐标，不是父页坐标**！此前拿它直接减 viewer 的 rect（父页
      //   坐标）= 两套坐标系混用，列恒被抬高「iframe.top」（我 48px / 用户 49px），恰好
      //   盖住 15s/auto。修正：锚点 rect 先加 frame.top/left 换算成父页坐标，再相对
      //   offsetParent（CSS top 的真正解析基准）求差——任何 modal 结构差异都免疫。
      //   ★ v7（用户 DevTools 实证）：m24 桌面端把图案弹出面板 #wb-fx-pop 挂为 panel 的
      //   **子元素**（m24:701 panel.appendChild(pop)）—— v5/v6 用 panel.querySelectorAll('button')
      //   会在 pop 打开时把 pop 网格的特效按钮也当成锚点候选 ⇒ 锚到最后一个 pop 按钮
      //   ⇒ 列跳到右下角（用户截图：操控钮被挤到低处）。修复：
      //   ① 水平对齐/默认垂直锚只认**直属按钮**（:scope > button，pop 排除在外）；
      //   ② pop 打开时垂直避让，按其**挂载形态**分两种（m24:700-701 coarse 分支）：
      //      · 桌面（panel 子级，absolute 右侧网格）→ 列让位到网格**下方**（锚 pop 底边）；
      //      · 矮窗/触屏（body 子级 #wb-fx-pop-mob，fixed 底部横条 bottom:98px）→
      //        列避到横条**上方**（锚 pop 顶边）。pop 关闭自动回落，永不重叠。
      //   ★ v8（用户口径「操控钮应该一直在 auto 旁边」）：桌面 pop 在面板**左侧**展开
      //      （right:58px），与列**水平错开、根本不冲突**——v7 的无条件垂直避让属于过度
      //      防御（高 pop 放不下时触发贴底分支，列反而跑到右下角，用户实测老虎模型）。
      //      改为**水平重叠判定**：只有 pop 右边缘越过面板左边缘（真会盖住列）才避让
      //      （即 fixed 全宽横条形态）；否则列纹丝不动，永远贴 auto 正下方。
      try {
        const panel = frame?.contentDocument?.querySelector('#wb-fx-panel');
        const colEl = colRef.current;
        if (panel && frame && colEl) {
          // 面板**直属**可见按钮（display:none 的 dur 会被过滤，getClientRects 为空）
          const directBtns = [...panel.querySelectorAll(':scope > button')]
            .filter((b) => b.getClientRects().length > 0);
          const hAnchor = directBtns[directBtns.length - 1] ?? panel;
          let vAnchor: Element = hAnchor;
          let vMode: 'below' | 'above' = 'below';
          const pop = panel.querySelector(':scope > #wb-fx-pop')
            || frame.contentDocument!.querySelector('body > #wb-fx-pop');
          if (pop && pop.classList.contains('wb-fx-open') && pop.getClientRects().length > 0) {
            // ★ 水平重叠判定（坐标都换算到父页）：pop 右边缘 ≥ 面板左边缘-4 才算盖住列。
            //   桌面 pop 向左展开 ⇒ popRight < panelLeft ⇒ 不避让，列稳在 auto 正下方。
            const frTmp = frame.getBoundingClientRect();
            const popRightPage = pop.getBoundingClientRect().right + frTmp.left;
            const panelLeftPage = hAnchor.getBoundingClientRect().left + frTmp.left;
            if (popRightPage >= panelLeftPage - 4) {
              vAnchor = pop;
              const win = pop.ownerDocument.defaultView;
              if (win && win.getComputedStyle(pop).position === 'fixed') vMode = 'above';
            }
          }
          // ★ 锚点 rect 是【iframe 视口坐标】，必须先换算到父页视口坐标
          const fr = frame.getBoundingClientRect();
          const arV = vAnchor.getBoundingClientRect();
          const arH = hAnchor.getBoundingClientRect();
          const anchorBottomPage = arV.bottom + fr.top;
          const anchorTopPage = arV.top + fr.top;
          const anchorRightPage = arH.right + fr.left;
          // 列的定位祖先 = offsetParent（sg-modal-viewer）；fallback 到父元素
          const host = (colEl.offsetParent as HTMLElement | null) ?? colEl.parentElement;
          const hr = (host ?? colEl).getBoundingClientRect();
          const colH = colEl.offsetHeight;
          let top: number;
          if (vMode === 'above') {
            // 列底 = pop 顶 - 12；顶上放不下（极端矮窗）→ 回退贴底
            const above = anchorTopPage - hr.top - 12 - colH;
            top = above >= 8 ? above : Math.max(8, hr.height - colH - 8);
          } else {
            const below = anchorBottomPage - hr.top + 12;
            top = below + colH <= hr.height - 8 ? below : Math.max(8, hr.height - colH - 8);
          }
          setFxColTop(Math.round(top));
          setFxColRight(Math.round(hr.right - anchorRightPage));   // 水平对齐锚点
          // 按钮尺寸与面板一致（桌面 38 / 移动端 44），间距 10 同面板 gap。
          //   注意不能用 instanceof：iframe 是跨 realm 的，其元素 instanceof 父页构造函数恒 false。
          const w = hAnchor.tagName === 'BUTTON' ? Math.round((hAnchor as HTMLElement).offsetWidth) : 0;
          setFxColBtnSize(w >= 30 && w <= 60 ? w : null);
        } else {
          setFxColTop(null);   // 面板未挂载（非高斯模型/加载中）→ 回落垂直居中
        }
      } catch { setFxColTop(null); }
    }, 1000);
    // ★ 2026-10-29 挂载即问一次（原先只等 1s 轮询，进场高亮会错 1s）
    iframeRef.current?.contentWindow?.postMessage({ type: 'wb:get-camera-mode' }, '*');
    syncFromEngine();
    return () => {
      window.removeEventListener('message', onMsg);
      clearInterval(timer);
    };
  }, []);

  // ★★ 2026-10-12v：LOD(octree) 判据**唯一真源**。
  //   此前同一判据被内联拷贝 4 处且口径不一（A=含 URL 正则，B=只看 streamFormat/hasLod）
  //   ⇒ 老数据「streamUrl 以 lod-meta.json 结尾但未置标志位」时会自相矛盾：src 构建按
  //     LOD 处理（不传 webgl=1，正确），而揭幕逻辑按非 LOD 走 quad 的 __wbSkeleton
  //     轮询 ⇒ 提前揭幕 ⇒ 黑屏。⇒ 之后所有分支一律调用本函数，禁止再内联。
  const isLodModel = (m: CardItem | null | undefined): boolean => {
    if (!m) return false;
    const raw = String(m.isStreaming && m.streamUrl ? m.streamUrl : m.modelUrl || '');
    const abs = iframeSrcPath(raw);
    return m.streamFormat === 'lod-sog' || m.hasLod === true
        || /lod-meta\.json(\?|$)/i.test(abs) || /\.octree(\?|$)/i.test(abs);
  };

  // ★★ 方案 C（2026-10-13）：详情打开即预热当前 LOD 包的「最粗层」到 HTTP 缓存——
  //   与引擎 3~4s 的引导/解析并行抢跑，二次打开时引擎取瓦片直接命中 immutable 缓存，
  //   海报停留显著缩短。首访也无害（引擎自会按 URL 重新请求，缓存头 immutable）。
  useEffect(() => {
    if (!isLodModel(item)) return;
    const raw = String(item.isStreaming && item.streamUrl ? item.streamUrl : item.modelUrl || '');
    if (raw) prefetchLodPackage(iframeSrcPath(raw));
  }, [item]);

  const iframeSrc = useMemo(() => {
    // ★ 流式模型必须传 meta.json，viewer26 才能走 octree 流式加载并读取内部 transform；
    //   传 output.ply 会被当普通大文件加载，1.35GB 首帧数据不齐 → 黑屏/萎缩团状。
    const contentUrl = item.isStreaming && item.streamUrl
      ? item.streamUrl
      : item.modelUrl;
    const abs = iframeSrcPath(contentUrl);
    // ★ LOD 流式内容（lod-meta.json / .octree）绝不能强制 WebGL：octree 只有 WebGPU
    //   hybrid 渲染器能完整呈现（viewer26 index.html 已内置「LOD 自动切 webgpu」例外，
    //   但该例外被显式 webgl 参数关闭）。2026-10-12 用户实测定案：强传 webgl=1 ⇒
    //   引擎回落 quad/GLSL ⇒ 渲染残缺 + m27 图案切换（octree WGSL 注入）整体失效，
    //   且弹「LOD 流式模型渲染受限」横幅。判据与引擎 GSplatHandler._getParser 同口径。
    //   Y 轴翻转的 webgl=1 只保留给非 LOD 内容（原修复口径不变）。
    const isLodContent = isLodModel(item);
    const params = new URLSearchParams({
      content: abs,
      // ★ viewer26 之外同步关闭相机动画 + UI 面板（与 Gallery 保持一致）
      noui: 'true',
      noanim: 'true',
    });

    // ★ 灰度默认预算（2026-11-13）：官方内核在不带 budget 时会全量加载（实测首帧 4.4s+），
    //   给它补默认 200 万 ⇒ 首帧回到 1.4–2.0s。默认（viewer26）路径完全不受影响。
    if (VIEWER_OVERRIDE) {
      let _bud = '';
      try { _bud = new URLSearchParams(window.location.search).get('budget') || ''; } catch { /* 忽略 */ }
      params.set('budget', _bud || '2');
    }
    if (!isLodContent) {
      // ★ 强制 WebGL：流式模型的 WebGPU 路径在某些场景下 Y 轴翻转，与后台预览对齐
      // ★ 2026-10-31 性能 A/B 开关（?gpu=1）：非 LOD 也走 WebGPU（GPU 排序）。
      //   默认仍关——只有实测确认无 Y 翻转、且帧率明显更好，才会考虑改默认。
      let forceGpu = false;
      try { forceGpu = new URLSearchParams(window.location.search).get('gpu') === '1'; } catch { /* 忽略 */ }
      if (forceGpu) params.set('webgpu', '1');
      else params.set('webgl', '1');
    }
    // ★ 引擎内建四层渐进（?wb=1，仅高斯族）：四层在引擎场景内渲染，父页面 overlay 停用。
    //   wbMode='direct' ⇒ 传 wb=direct：viewer26 侧 mods 总开关只认 wb=1 ⇒ direct = 引擎
    //   纯原生流式直渲（无四层调制），留作 A/B 对比与兜底。
    if (IFRAME_WB_IN_ENGINE && isGaussianModel) {
      params.set('wb', wbMode === 'direct' ? 'direct' : '1');
      // ★ 2026-11-23（用户实锤「L1-L4 没有了」+ 实测反证 11-20 的黑屏顾虑）：
      //   强制进入即演四层。实测 1.64GB LOD 大模型：海报揭掉后 L1 亮度 51.9/覆盖 77%，
      //   L1→L4 约 14s，**暗窗 0s**（旧注释的"12~20s 灰暗"已不成立：首帧闸门+海报首亮交接已修）。
      //   父页 `?wbplay=0` 可退回"直接 L4"（排障/极弱机型）；其它入口（管理端预览）不受影响。
      let _wbPlay = true;
      try { _wbPlay = new URLSearchParams(window.location.search).get('wbplay') !== '0'; } catch { /* ignore */ }
      if (_wbPlay) params.set('wbentry', '1');
      // ★ 2026-11-23：显形序 A/B/排障透传（?wbfx=radial 退回模型中心；默认为 radialcam 相机中心）
      try {
        const _wbfx = new URLSearchParams(window.location.search).get('wbfx');
        if (_wbfx) params.set('wbfx', _wbfx);
      } catch { /* 忽略 */ }
      // ★ 2026-11-24：引擎流式路线的 GLSL 门控（相机中心径向，viewer 内置默认 0.45）。
      //   ?wblodrad=0 关闭；?wblodrad=0.6 覆盖下限（0.15~0.85）。传数值才带，缺省不传。
      try {
        const _wlr = new URLSearchParams(window.location.search).get('wblodrad');
        if (_wlr && /^[0-9.]+$/.test(_wlr)) params.set('wblodrad', _wlr);
      } catch { /* 忽略 */ }
      // ★ 2026-11-24：L2 轮廓光晕试验口（?wbglow=l2，默认不传；仅 L2 抬 Bloom）
      try {
        const _wbg = new URLSearchParams(window.location.search).get('wbglow');
        if (_wbg) params.set('wbglow', _wbg);
      } catch { /* 忽略 */ }
      // ★ 2026-11-24：源画质擦拭试验口 —— ?wbwipe=0 回旧四层；?wbwipe=<ms> 改擦拭时长
      try {
        const _wwp = new URLSearchParams(window.location.search).get('wbwipe');
        if (_wwp && /^[0-9]+$/.test(_wwp)) params.set('wbwipe', _wwp);
      } catch { /* 忽略 */ }
      // ★ 2026-11-24：评测/排障透传「禁相机动画」（?noanim=1）。官方 m06 有存储的相机动画模型
      //   会在 L3→L4 飞行，跨相位截图机位不同 ⇒ 饱和度/中心先行这类判定全部失准（雅鹿实测
      //   L4 抓到飞行中途的模糊帧）。只作评测口径，不带则不传。
      try {
        if (new URLSearchParams(window.location.search).get('noanim') === '1') params.set('noanim', '1');
      } catch { /* 忽略 */ }
    }
    // ★ 透传「真实环境自检器」开关（2026-10-01）：父页面 URL 带 ?wbselftest=1 ⇒ 引擎 iframe
    //   内的 m20 自检器启动，在真机 GPU 上量化 L1→L4 并在页面左上角出 PASS/FAIL 报告。
    //   用途：本机浏览器自动化被安全策略拦截，运行时验证只能借用户真机完成。
    if (new URLSearchParams(window.location.search).has('wbselftest')) {
      params.set('wbselftest', '1');
    }
    // ★ 透传「POINTS 微尘层」开关（2026-10-19 #颗粒膜 E0 复验用）：
    //   父页 URL `?wbpts=1`（接管）/ `?wbpts=2`（排障：画但不让位，用于区分「没出画」与「闸致黑」）
    //   ⇒ 转发给引擎 iframe 内的 m31-wb-points.js（它读 iframe 自己的 location.search）。
    //   缺省不传 ⇒ m31 MODE=0（层关闭，走既有四刀观感，上线零回归）。
    //   ⚠️ 仅供验证/调参，观感达标后由常量固化，不依赖用户手输参数。
    const _wbpts = new URLSearchParams(window.location.search).get('wbpts');
    if (_wbpts != null && _wbpts !== '') {
      params.set('wbpts', _wbpts);
    }
    // ★ 透传「显形预算台阶」开关（#46 观感 A/B 用）：父页 `?wbladbud=0` ⇒ 引擎内 m27 完全按
    //   出厂 splatBudget 跑（= 修前语义），与默认臂同一构建、同一机位、按进度对齐取样。
    //   ⚠️ 仅供验证，默认不带 ⇒ 台阶生效。
    const _wbladbud = new URLSearchParams(window.location.search).get('wbladbud');
    if (_wbladbud != null && _wbladbud !== '') {
      params.set('wbladbud', _wbladbud);
    }
    // ★ 透传「radial 幂指数」取证开关（#20 单变量 A/B）：父页 `?wbradp=2` ⇒ 引擎内 m27 强制该指数。
    //   存在的理由：上一轮我拿两个"同时改了两个量"的读数下结论，这次留一个只动指数的闸门。
    const _wbradp = new URLSearchParams(window.location.search).get('wbradp');
    if (_wbradp != null && _wbradp !== '') {
      params.set('wbradp', _wbradp);
    }
    // ★ 透传「归一化域」开关（#52 双真源的域侧收口）：父页 `?wbdomain=0` ⇒ 引擎内 m27 退回
    //   全量 AABB 域（旧口径）。密集盒改的是**所有** LOD 图案的落位与尺度，必须留一个
    //   同构建单变量闸门，达标与否对着曲线量，不靠肉眼点头。
    const _wbdomain = new URLSearchParams(window.location.search).get('wbdomain');
    if (_wbdomain != null && _wbdomain !== '') {
      params.set('wbdomain', _wbdomain);
    }
    // ★ 透传「splat 预算」以便把 LOD 档位钉死（#57 噪声底标定用）。
    //   为什么需要：亮区 meanLuma/litFrac 的 run-to-run 离散主要来自引擎按预算自选 LOD 档位
    //   （同构建两次实测 meanLuma 104.571 vs 103.987），门槛被抬到 Δ 的 5~7 倍，
    //   任何形状/域差异都判不出来。`?budget=20`（百万单位）> 源点数 ⇒ 恒取最细档 ⇒ 噪声塌下去。
    // ★ 透传「图案中心口径」开关（#56）：父页 `?wbcenter=0` ⇒ m27 退回相机视线焦点（旧口径）。
    //   默认已对齐 m23 契约（模型密集中心）；闸门只为同构建 A/B 与出问题时的快速回退。
    const _wbcenter = new URLSearchParams(window.location.search).get('wbcenter');
    if (_wbcenter != null && _wbcenter !== '') {
      params.set('wbcenter', _wbcenter);
    }
    const _budget = new URLSearchParams(window.location.search).get('budget');
    if (_budget != null && _budget !== '') {
      params.set('budget', _budget);
    }
    // ★ 海报：流式 / 静态都传，只要库里有缩略图就透传；
    //   viewer26 内部 #loadingWrap 背景图就是靠这个参数注入，避免用户看到 1.79GB 加载期的黑屏。
    if (item.thumbnailUrl) {
      const sep = item.thumbnailUrl.includes('?') ? '&' : '?';
      params.set('poster', iframeSrcPath(item.thumbnailUrl) + sep + '_v=' + (item.thumbnailVersion || 0));
    }
    // ★★ 2026-10-17「镜头单一真源」重构：镜头决策（短键归一 + 自洽校验 + 缺失/坏机位时
    //   改走引擎 sceneBound 自动取景）已提为组件级 `savedCam`（见组件上方），iframeSrc /
    //   四层 overlay cameraHint / IframeCameraProxy 初始 pose 三处统一消费它 ⇒ 引擎、
    //   粒子预览、代理层机位恒一致，揭幕/接管零跳变。此处只做原生格式透传。
    const camRaw: CamLike | null = savedCam;
    let cam: string | undefined;
    if (camRaw && Array.isArray(camRaw.position)) {
      // ★ 2026-10-29 保存机位的**交互模式**（mode / 短键 cm）不透传给 iframe：
      //   库里约 30 条是「飞行时刻」存下的（室内场景居多），透传 ⇒ 引擎 restoreCameraState
      //   直接把 cameraMode 设成 fly：① 用户每次打开都从飞行起步、环绕钮不亮；
      //   ② 切 L1↔L4 会重载 iframe，把用户刚选的「环绕」再次打回「飞行」；
      //   ③ fly 下的 distance 是上一段轨道残留，回到环绕时半径失真 ⇒「环绕像飞行」。
      //   模式属交互态而非构图（构图 = position/angles/fov，一律原样保留）⇒ 让引擎按默认
      //   orbit 起步（m10 缺 mode 即 orbit，并会对齐轨道枢纽到模型中心）。
      const camBody: CamLike = { ...camRaw };
      delete camBody.mode;
      delete (camBody as { cm?: string }).cm;
      if (Array.isArray(camRaw.angles)) {
        cam = JSON.stringify(camBody);                      // 已是原生格式，原样透传
      } else if (Array.isArray(camRaw.target)) {
        const pos = camRaw.position;
        const tgt = camRaw.target;
        const dx = pos[0] - tgt[0], dy = pos[1] - tgt[1], dz = pos[2] - tgt[2];
        const dist = Math.hypot(dx, dy, dz) || 1;
        const yaw = Math.atan2(dx, dz) * 180 / Math.PI;
        const pitch = Math.asin(-dy / dist) * 180 / Math.PI;
        // ★ 2026-11-12：老格式 {position,target,zoom} 没有 fov ⇒ 取引擎默认 75（与当年方形海报
        //   的纵向 FOV 同口径）；此前回退 60 ⇒ 还原后比海报"贴近"一圈（保存镜头不一致的另一来源）。
        cam = JSON.stringify({
          position: pos, angles: [pitch, yaw, 0], distance: dist, fov: camRaw.fov || 75,
          // 历史库归一脚本写入的纵向 FOV（按海报裁切反推），有就一定带上
          ...(Number.isFinite((camRaw as { vfov?: number }).vfov) ? { vfov: (camRaw as { vfov?: number }).vfov } : {}),
        });
      }
    }
    // ★★ 2026-10-17 修复「萎缩成一团」：若上面没产出相机（脏/缺 angles+target 或保存镜头未过自洽校验），
    //   **不再用 bbox 兜底相机**（其按 means.min/max 算，被飞点撑爆→相机推到 268 远→模型缩成小簇）。
    //   改为不传 ?camera=，交引擎 sceneBound 紧凑盒（m10-renderer 离群抑制 124→16.5）自动取景，
    //   实测艺术展 d=24.86、模型填满画面。用户保存且自洽的镜头仍最高优先（上方分支已透传）。
    if (cam) {
      params.set('camera', cam);
    }
    // ★ 2026-10-16 根治「展厅改了 viewer 代码刷新不生效」：modal iframe 加载的是
    //   index.html?content=...（带参 URL 本身无版本号），部分浏览器对其做了磁盘/memory 缓存，
    //   导致后端虽是 no-cache、mods 虽带 _cb，用户刷新仍在用旧 iframe 文档（实测控制台 m23 仍
    //   停留在旧 _cb=g）。此处给 iframe 文档 URL 追加 _wbv 版本戳，每次 bump viewer mods 时
    //   同步此值 ⇒ 浏览器视其为全新 URL ⇒ 必然重新拉最新 index.html（含最新 mods _cb）。
    //   ⚠️ 改动 viewer26 任意 mod 后，必须同步 bump 下面这个值！
    params.set('_wbv', VIEWER_VERSION);
    // ★ 2026-11-22 L1-L4 特效：把本页绑定的引擎 key/版本与模型 id 透传给 viewer（m38 解析档案用）
    if (menuEngine?.engine_key) params.set('wbengine', menuEngine.engine_key);
    if (menuEngine?.version) params.set('wbversion', String(menuEngine.version));
    if (item.id) params.set('wbeffmodel', item.id);
    if (menuId) params.set('wbeffmenu', menuId);
    // ★ 单模型方向/坐标系校正透传给 viewer26，替换其内部硬编码的 180° 翻转
    if (item.modelTransform) {
      params.set('modelTransform', JSON.stringify(item.modelTransform));
    }
    // ★★ 2026-10-29 行走模式（walk）打通：碰撞体 URL 透传 ?collision=（引擎亦认 ?voxel=）。
    //   引擎侧硬门槛（camera-manager isWalkAllowed）：① collision 非空 ② 场景 bbox 水平
    //   X、Z 均 ≥5m。满足才 state.walkAllowed=true ⇒ 引擎 #fpsCamera 与父页「行走 Walk」
    //   按钮才会出现（无碰撞体时按钮被 MODES.filter 直接过滤，等于"隐藏"）。
    //   扩展名分流：.json → VoxelCollision（配套 .bin），.glb/.gltf → MeshCollision。
    //   加载失败引擎是 catch→null 静默回退，不影响出画，故此处无需再判失败分支。
    if (item.collisionUrl) {
      params.set('collision', iframeSrcPath(item.collisionUrl));
      // ★ 2026-11-05（#97）：碰撞体自检不达标 ⇒ 显式关闭行走（引擎 nowalk=1）。
      //   引擎原生只看"场景 ≥5m"，不知道 walk_ok ⇒ 刘祠这类产物会给出行走入口却走不动。
      if (item.collisionWalkOk === false) params.set('nowalk', '1');
    }
    // ★ 第 22 轮：将后台引擎属性页签配置的 viewerParams 拼接到 URL（渲染+操控参数）
    viewerParamsToSearchParams(resolvedEntryParams, params);
    return `${viewerBase}?${params.toString()}`;
  }, [viewerBase, item.modelUrl, item.streamUrl, item.isStreaming, item.thumbnailUrl, item.thumbnailVersion, savedCam, item.modelTransform, item.collisionUrl, item.collisionWalkOk, resolvedEntryParams, wbMode, menuEngine?.engine_key, menuEngine?.version, item.id, menuId]);

  // ★ iframe 四层颗粒点云预览（2026-09-29）：与 Spark 同内核（loadProgressiveGaussian previewOnly），
  //   剪影→薄膜→写实填充→纹理浮现 前三层在父页面透明 canvas 上先行；viewer26 首帧
  //   （revealPoster / first-frame 兜底）时交叉淡出交棒。引擎零侵入。
  useEffect(() => {
    if (!isGaussianPreview) return;
    const host = previewHostRef.current;
    if (!host) return;
    previewStageRef.current = 'idle';
    onStageChange?.('idle');
    const ov = new IframeProgressiveOverlay();
    overlayRef.current = ov;
    ov.mount(host);
    // ★ 方案 C：准备事件代理层（预览期保持 none，交棒后启用驱动引擎相机）
    camProxyRef.current?.dispose();
    camProxyRef.current = camProxyHostRef.current
      ? new IframeCameraProxy(camProxyHostRef.current, () => iframeRef.current)
      : null;
    // 与 iframe content 参数同源 URL（共享 HTTP 缓存/Range 语义）
    const url = iframeSrcPath(previewUrl);
    const fileType = /\.splat$/i.test(previewUrl) ? (SplatFileType.SPLAT as never) : undefined;
    // ★ 镜头同源（2026-09-29）：overlay 采用与 viewer26 相同的库机位，消除「粒子镜头与
    //   引擎渲染不对应 → 交接整块跳变」。
    // ★★ 2026-10-17：hint 改用单一真源 savedCam——**绝不用 fallbackCamera 撑爆盒当机位**：
    //   旧写法无 DB 相机时 hint=d=268 撑爆机位，而引擎已改走 sceneBound 自动取景 ⇒
    //   揭幕交接瞬间整块跳变（=「海报退出没有无缝衔接模型渲染」）。savedCam=null ⇒
    //   hint=null ⇒ overlay 用预览数据自动取景（同为紧凑口径，与引擎机位天然接近）。
    let cameraHint: { position?: number[]; target?: number[]; fov?: number } | null = null;
    try {
      const parsed = savedCam;
      if (parsed && Array.isArray(parsed.position) && Array.isArray(parsed.target)) {
        // 形态 A：{position, target}（预览计算相机）
        cameraHint = { position: parsed.position, target: parsed.target };
      } else if (parsed && Array.isArray(parsed.position) && Array.isArray(parsed.angles)) {
        // 形态 B：viewer26 开发版相机快照 {position, angles:[pitch,yaw,roll], distance, fov, mode}
        //   target = position + forward·distance；forward = R(angles)·(0,0,-1)。
        //   R 逐分量照抄引擎 Quat.setFromEulerAngles（vendor-engine.js:3023，不猜 THREE 欧拉顺序）
        const D = Math.PI / 360;   // 0.5 × DEG_TO_RAD
        const ex = parsed.angles[0] * D, ey = parsed.angles[1] * D, ez = (parsed.angles[2] ?? 0) * D;
        const sx = Math.sin(ex), cx = Math.cos(ex);
        const sy = Math.sin(ey), cy = Math.cos(ey);
        const sz = Math.sin(ez), cz = Math.cos(ez);
        const qx = sx * cy * cz - cx * sy * sz;
        const qy = cx * sy * cz + sx * cy * sz;
        const qz = cx * cy * sz - sx * sy * cz;
        const qw = cx * cy * cz + sx * sy * sz;
        const dist = Number(parsed.distance) || 1;
        const pos = parsed.position;
        // q·(0,0,-1)（单位四元数旋转向量，展开式）
        const fwd = [-2 * (qw * qy + qx * qz), 2 * (qw * qx - qy * qz), 2 * qx * qx + 2 * qy * qy - 1];
        cameraHint = {
          position: [pos[0], pos[1], pos[2]],
          target: [pos[0] + fwd[0] * dist, pos[1] + fwd[1] * dist, pos[2] + fwd[2] * dist],
          fov: Number(parsed.fov) || undefined,
        };
      }
    } catch { /* 非法 JSON → 走 overlay 自动取景 */ }
    // ★ 排障留痕：镜头 hint 是否解析成功（控制台一眼可判 overlay 为何取景不对）
    console.info('[Showcase] overlay 镜头 hint：', cameraHint ? cameraHint : '未解析（savedCam=null ⇒ overlay 自动取景）');
    void ov.run(url, {
      modelTransform: item.modelTransform,
      fileType,
      cameraHint,
      onStage: (msg: string) => {
        // 内核阶段消息 → chips（与 ShowcaseStaticViewer 同一套映射，另接「预览就绪→ready」）
        const order = { idle: 0, parsing: 1, skeleton: 2, filling: 3, ready: 4 } as const;
        let target: ProgressiveStage = 'idle';
        if (/纹理完成|预览就绪|骨架退场/.test(msg)) target = 'ready';
        else if (/剪影|轮廓|骨架先行/.test(msg)) target = 'skeleton';
        else if (/写实|加密|填充|渐现|接管/.test(msg)) target = 'filling';
        else if (/采样|解码|解包|元信息|fetch|下载|拉取/.test(msg)) target = 'parsing';
        else return;
        if (order[target] >= order[previewStageRef.current]) {
          previewStageRef.current = target;
          onStageChange?.(target);
          // ★ 薄膜出现即退进度条（与海报同权；2026-09-29 用户定稿「薄膜出现进度条就退掉」）
          if (order[target] >= order.skeleton) {
            setSpinnerVisible(false);
            setLoadProgress(100);
          }
        }
      },
    });
    return () => {
      ov.dispose();
      if (overlayRef.current === ov) overlayRef.current = null;
      // ★ 切模型/卸载：交出交互权（避免代理层残留拦截事件）
      camProxyRef.current?.dispose();
      camProxyRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isGaussianPreview, item.id, previewUrl]);

  // ★ 引擎原生四层（IFRAME_WB_IN_ENGINE=true）：overlay 不再挂载，L1~L4 全由 viewer26 引擎
  //   同一模型渲染。但终态交互仍需 IframeCameraProxy（引擎原生鼠标链路不可靠）→ 在此独立建立，
  //   不再依赖 overlay（overlay 路径在 isGaussianPreview 为真时才走，本 effect 反之）。
  useEffect(() => {
    if (isGaussianPreview) return;                 // overlay 路径会自行建立代理
    // ★ 灰度 next 模式：官方 1.29 自带交互（轨道/缩放），父页不再接管鼠标，否则事件被私有协议吞掉 ⇒「没反应」
    if (VIEWER_OVERRIDE) return;
    if (effEngine !== 'iframe' || !isGaussianModel) return;
    const host = camProxyHostRef.current;
    if (!host) return;
    camProxyRef.current?.dispose();
    camProxyRef.current = new IframeCameraProxy(host, () => iframeRef.current);
    // 初始机位同源（库机位），与引擎 &camera= 入参一致 ⇒ 接管零跳变。
    // ★★ 2026-10-17：改用单一真源 savedCam（与 iframeSrc 同决策）；savedCam=null ⇒
    //   pose=null ⇒ enable 不执行 ⇒ 事件落引擎原生链路（引擎此时正自动取景，口径一致）。
    //   禁止再用 fallbackCamera 撑爆盒当 pose——旧写法与引擎实际机位必然分叉 ⇒ 接管跳变。
    const parsed: any = savedCam;
    let pose: { position: [number, number, number]; target: [number, number, number] } | null = null;
    // ★★ 2026-10-05：退化机位（position==target）**不能**当轨道枢轴——实测会让
    //   IframeCameraProxy 的轨道半径恒为 0 ⇒ 拖/滚全失效（用户报「鼠标没反应」）。
    //   ⇒ 退化就当"没机位"处理（pose=null ⇒ enable 不执行 ⇒ 事件落引擎原生链路）。
    const isDegenerate = (p?: number[], t?: number[]) =>
      !p || !t || p.length < 3 || t.length < 3 ||
      !(Math.hypot(p[0] - t[0], p[1] - t[1], p[2] - t[2]) > 1e-6);
    if (parsed && Array.isArray(parsed.position) && Array.isArray(parsed.target)) {
      if (!isDegenerate(parsed.position as number[], parsed.target as number[])) {
        pose = { position: parsed.position as [number, number, number], target: parsed.target as [number, number, number] };
      }
    } else if (parsed && Array.isArray(parsed.position) && Array.isArray(parsed.angles)) {
      const D = Math.PI / 360;
      const ex = parsed.angles[0] * D, ey = parsed.angles[1] * D, ez = (parsed.angles[2] ?? 0) * D;
      const sx = Math.sin(ex), cx = Math.cos(ex), sy = Math.sin(ey), cy = Math.cos(ey), sz = Math.sin(ez), cz = Math.cos(ez);
      const qx = sx * cy * cz - cx * sy * sz, qy = cx * sy * cz + sx * cy * sz, qz = cx * cy * sz - sx * sy * cz, qw = cx * cy * cz + sx * sy * sz;
      const dist = Number(parsed.distance) || 1;
      const pos = parsed.position as number[];
      const fwd = [-2 * (qw * qy + qx * qz), 2 * (qw * qx - qy * qz), 2 * qx * qx + 2 * qy * qy - 1];
      pose = { position: [pos[0], pos[1], pos[2]], target: [pos[0] + fwd[0] * dist, pos[1] + fwd[1] * dist, pos[2] + fwd[2] * dist] };
    }
    camPoseRef.current = pose;
    return () => {
      camProxyRef.current?.dispose();
      camProxyRef.current = null;
    };
    // ★ wbMode：切换渲染模式 ⇒ iframe 重载 ⇒ 代理层同步重建（否则旧实例 active 状态跨iframe残留）
     
  }, [isGaussianPreview, effEngine, isGaussianModel, item.id, savedCam, wbMode]);

  // ★ 引擎原生四层阶段广播（m15-wb-skeleton → postMessage 'wb:stage'）→ 驱动 chips。
  //   overlay 路径不再运行，故四层进度需改由引擎回传；非高斯模型引擎不会广播，安全忽略。
  useEffect(() => {
    if (effEngine !== 'iframe') return;
    const onMsg = (e: MessageEvent) => {
      const d = e.data as { type?: string; phase?: string; done?: boolean } | null;
      if (!d || d.type !== 'wb:stage') return;
      let target: ProgressiveStage = 'idle';
      if (d.done || d.phase === 'L4') target = 'ready';
      else if (d.phase === 'L3' || d.phase === 'L2') target = 'filling';
      else if (d.phase === 'L1') target = 'skeleton';
      else return;
      onStageChange?.(target);
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [effEngine, onStageChange]);

  // ★ 监听 iframe 进度消息（viewer:progress / viewer:first-frame / viewer:ready）
  useEffect(() => {
    if (effEngine !== 'iframe') return;
    let progressTimer: number | undefined;
    let timeoutTimer: number | undefined;
    let settleTimer: number | undefined;
    let readyTimer: number | undefined;
    let hardTimer: number | undefined;      // ★ 绝对兜底上限（见下）
    let simulatedProgress = 0;
    let lastRealProgress = 0;
    let stalled = false;
    // ★★ 2026-10-19 黑屏终修（用户实锤「有些模型海报久留后黑屏」）：
    //   根因 = POSTER_HARD_MAX_MS/60s 超时**无条件强揭**海报。大 .sog 整包（好八连/上海贵州路
    //   展馆等）真机慢网下载 >25s ⇒ 硬顶把海报揭掉时 count 仍为 0 ⇒ 揭给空画布 = 纯黑。
    //   引擎对流式下载是**逐 chunk** fire progress（index.bundle-legacy.js 流式 reader），
    //   m12 转发 viewer:progress ⇒ 「最近 5s 内有进度上报」即下载仍活跃，此时强揭必然黑屏。
    //   改为：下载活跃 ⇒ 顺延再查（海报+进度条继续，观感=正常加载）；进度停报（出错/卡死/
    //   下载完成但四层失效）才强揭——保留 2026-10-12v 防死锁初衷。ALIVE 取 5s：覆盖 chunk 间隔
    //   与进度条平滑窗，又不至于让真死锁多等太久。
    const PROGRESS_ALIVE_MS = 5000;
    let lastProgressAt = 0;
    const loadAlive = () => lastProgressAt > 0 && (Date.now() - lastProgressAt) < PROGRESS_ALIVE_MS;

    // ★ 揭屏策略（2026-08-16 修复黑屏 v2）：
    //   经验教训：
    //     - viewer:ready 在流式/大模型下会早于真正可见帧触发，用它揭开海报 → 中间黑屏/萎缩团状；
    //     - 必须等 first-frame 后模型再“稳定渲染一阵”才淡出海报纸；
    //     - 流式/大模型需要更长的 settle 时间，小模型可快速揭开。
    //   规则：
    //     - viewer:ready：只隐藏 spinner，不揭开海报（避免 early reveal）。
    //     - viewer:first-frame：标记首帧到达，根据流式/大小计算 settle 时间后淡出海报纸。
    //     - 兜底：first-frame 后最长 12s 仍揭开，避免永远卡住。
    // ★★ 2026-10-05 提速（用户诉求「别让海报占太久」）：淡出 500ms → 240ms。
    //   淡出一旦开始 `.sg-modal-poster--fading` 就带 `pointer-events:none`（ShowcasePage.css:843），
    //   所以**决定"海报吃多久事件"的是 fade 起点**，把 settle 缩短 = 同一时刻更早唤起 fade。
    // ★★ 2026-10-06【修真实缺陷：淡出被截断】
    //   实测 CSS 是 `.sg-modal-poster { transition: opacity 0.5s }`（ShowcasePage.css:837），
    //   而本常量是 240ms ⇒ JS 在 240ms 就把海报 `posterVisible=false` 卸载，
    //   **淡出动画只跑了 240/500 = 48% 就被硬切** ⇒ 观感是「海报啪一下消失」而非「淡出」。
    //   ⇒ 两者必须同源：这里取 CSS 的 500ms。
    //   ★ 这不是为了变慢，而是让淡出**跑完整**；且 wbNative 下 settle 已为 0，
    //     总停留 ≈ 0 + 500ms 淡出，比改动前的 350 + 240(截断) 观感更好。
    // ★★ 2026-10-17 提速（用户诉求「海报少占用停留、L1-L4 尽早出现」）：500ms → 300ms。
    //   揭幕判定本身已被下面 120ms 轮询压到最短，剩下的纯遮挡就是这段淡出；
    //   300ms 仍是完整跑完的柔和交叉淡出（CSS .sg-modal-poster transition 已同步为 0.3s，
    //   两者必须同源，否则会在淡出中途 abrupt 摘掉海报层出现"啪"一下）。
    //   附带收益：本计时结束才发 'wb:poster-lifted'（通知引擎恢复瓦片并发解码）⇒ 提前 200ms，
    //   L2/L3 填充期解码更快 ⇒ 点云长满更早。
    const POSTER_FADE_DURATION_MS = 300;
    // ★★ 2026-10-17 提速：揭幕判定轮询 400ms → 120ms（四层 phase 轮询 + LOD coarseReady 轮询共用）。
    //   揭开时刻 = 「四层 L1 起跑/粗层就绪」+ 本间隔，400ms 时最多白等 400ms（平均 200ms）。
    //   读的是 iframe 内 __wbSkeleton.state() / __wbOctreeFx.state() 两个纯读函数
    //   （无 DOM 操作、不触发引擎计算），120ms(≈8/s) 开销可忽略，主线程被解码阻塞时自然顺延。
    const REVEAL_POLL_MS = 120;
    // ★ 2026-09-30 提速：引擎原生四层（wb=1）下，first-frame 即可见帧（四层微尘/薄膜就是加载观感），
    //   海报不再按「流式 1.8s + 体积加成」干等 ⇒ 350ms 快速揭幕，让用户立刻看到模型逐层生长。
    // ★ P1-7：direct 模式无四层观感去掩盖早期帧 ⇒ 不享受 350ms 提速（沿用原口径，
    //   防 2026-08-16 修过的「early reveal 黑屏/萎缩团状」回归）。
    const wbNative = IFRAME_WB_IN_ENGINE && isGaussianModel && wbMode !== 'direct';
    // ★★ 2026-10-05 提速：流式档 1800ms → 700ms、普通档 600ms → 300ms。
    //   【依据】`viewer:first-frame` 此刻引擎已经在画了，海报下面就是真实渲染（四层也已开跑），
    //   settle 只是防「揭开瞬间还是空屏」。原先流式档干等 1.8s 是实测「海报占太久」的主因
    //   （取证：_probe-timing.mjs —— 点卡片 2175ms 才 first-frame，再 +1800+500 才揭开）。
    //   【为什么留 700/300 而不是直接归零】见下方 2026-08-16「early reveal 黑屏/萎缩团状」的回归教训：
    //   首帧到"真可见帧"之间仍有黑屏/稀疏断层的窗口，settle 是这段的保险；只砍到"够用"即可。
    //   ★ 逃生口：本 settle 是随卡片动态计算的局部常量（`?wbfill=` 管的是另一件事——
    //     切图案后的回填时长，见 m24）；若某种机型仍感黑屏/断层，把这里调回原值即可，
    //     验收脚本 `_verify-swap-fast.mjs` 的 P3 阴性对照覆盖这条回归。
    // ★ 2026-10-06【海报停留优化·用户诉求「海报停留太久」】
    //   实测（79.94MB PLY，事件驱动打点，非轮询）：
    //     first-frame @1265ms → 四层 stage:L1 @2715ms → 海报 fadeStart @2726ms
    //   ⇒ **海报在 first-frame 之后又盖了 1.46s**，而这 1.46s 里四层**已经在开跑**
    //     （L1 广播 @2715ms 早于淡出 @2726ms），只是被海报完全挡住看不见。
    //   CPU 采样归因该空窗：`(program)` 占 82.6%、**全部 JS 合计 <1000ms**
    //     ⇒ 它不是我们的代码在算，而是引擎"资源终态就绪→真正出画"的渲染积压
    //     （`m12:489` 注释也写明 first-frame 报的是**终态就绪**）。
    //   ⇒ 结论：**海报是唯一遮挡物，四层演出其实早就开始了。**
    //
    //   ★★ 为什么 wbNative 可以几乎零等待就揭开（三条依据，缺一即翻车）：
    //     ① 2026-08-16「early reveal 黑屏/萎缩团状」的教训是针对 **direct 模式**——
    //        没有四层观感去掩盖早期帧 ⇒ 掀开就是空屏。`wbNative` 下掀开看到的是
    //        **骨架微尘/薄膜**，是内容不是空屏（本文件 1038 行原注释已确认此前提）。
    //     ② 不动 `L1_MIN_WATCH_MS`（用户 2026-10-04 明确要求 L1 ≥3s「避免一晃而过」）
    //        —— 改的是**海报遮挡**，不是**演出时长**。L1 该看多久仍看多久，
    //        只是观众从第 1 帧就看得见（这才是"消除干等"的正解，不是"缩短演出"）。
    //     ③ 保留 `direct` 分支原口径不动（仍 700/300 + sizeExtra），防历史回归复发。
    // ══════════════════════════════════════════════════════════════════════
    // ★★★ 2026-10-06【黑屏回归修复 + 海报停留优化·信号驱动版】
    //
    // 【我犯的错】第一版把 `wbNative`（= IFRAME_WB_IN_ENGINE && isGaussianModel
    //   && wbMode!=='direct'）当归零条件，**里面没有 isStreaming** ⇒ 流式模型也被归零。
    //   流式的 first-frame 只表示"引擎开画"，画面仍是空的 ⇒ 揭开即黑屏
    //   （用户实测：STREAMING 82.6MB 全黑截图）。连带 sizeExtraMs 在 wbNative 下
    //   也被置 0（81MB 本该+1000ms）⇒ **双重失保**。
    //   ⇒ 教训：**只用单发 PLY 验证就推广到全部分类 = 单例当普适结论。**
    //     凡「按模型形态分档」的常量，判据必须显式含形态。
    //
    // 【为什么流式不能只"等固定时长"】实测流式卡（STREAMING 2026国庆）：
    //   first-frame @2227ms → 海报淡出 @4614ms（遮挡 2387ms）→ L1 广播 @4590ms
    //   ⇒ 遮挡时长**完全由常量决定**，与「数据是否真的填出画面」无关
    //   ⇒ 等 1700ms 只是碰巧接近，且换个网络/体积就又不对。
    //
    // 【本版方案：等"四层真的出画面"这个信号，而非猜时长】
    //   `wb:stage`(phase='L1') 由 m15 postStage() 广播（m15:174）⇒ 那一刻四层
    //   真正开始出画面。实测它与海报淡出几乎同步（L1@4590 / fade@4614，差 24ms）
    //   ⇒ 它就是「画面可看」的权威时刻，比任何时长常量都准。
    //   · 单发（数据一次到位）：first-frame 时下面已是内容 ⇒ 立即淡出（0ms 等待）。
    //   · 流式：等 wb:stage=L1（最迟等到 maxWait 兜底）⇒ 揭开即有画面。
    //   · direct（无四层，无 wb:stage）：沿用旧常量口径，防 2026-08-16 回归。
    // ══════════════════════════════════════════════════════════════════════
    // ★★ 2026-10-19 #195 定案：**撤销「非流式 0ms 快揭」**（原判据见下方 1363 行的三条依据）。
    //   原判据是「单发（数据一次到位）⇒ first-frame 时下面已是内容 ⇒ 立即淡出」。
    //   GPU 实测（ANGLE D3D11，扬州博物馆国宝厅 41.4MB SOG）**证伪**：
    //     +2177ms  first-frame 揭幕时 phase=**idle**（四层尚未起跑）
    //               画面 = 引擎原生全量点云：litRatio 0.9999 / meanLuma **83.9**
    //     +4070ms  四层 L1 起跑，把画面压成微尘：0.267 / **21.4**  ← 亮度骤降 74%
    //     +6.2s~+14s L2 渐亮 0.27→0.99，+17.7s L4
    //   ⇒ 用户看到的是「海报淡出 → 画面闪一下 → 骤然变暗 → 慢慢亮回来」，
    //     这就是 #195「海报退出黑屏空隙」的真身（不是"来不及渲染"）。
    //   ⇒ 非流式与流式统一：**等四层 L1 起跑（微尘已可见）再揭**，演出从第一眼就是连续的。
    //     微尘可见度由 m14 的 DUST_K_BASE 保证（0.0027 ⇒ L1 meanLuma 21.4，已标定）。
    //   兜底：① startPhasePoll 的「四层未安装」快速兜底；② POSTER_SETTLE_MAX_MS 硬顶。
    //     ⇒ 四层没起来时不会死等海报、也不会比旧版慢多少（见 startPhasePoll 内注释）。
    //   ★ 若要回退：把本行恢复为 `wbNative && !item.isStreaming` 即可（其余分支自动跟随）。
    const posterCanRevealFast = false;
    const POSTER_SETTLE_BASE_MS = posterCanRevealFast ? 0 : (item.isStreaming ? 700 : 300);
    const sizeMb = (item.fileSize || 0) / (1024 * 1024);
    const sizeExtraMs = posterCanRevealFast ? 0 : Math.min(Math.floor(sizeMb / 500) * 1000, 6000);
    const POSTER_SETTLE_FROM_FIRST_FRAME_MS = POSTER_SETTLE_BASE_MS + sizeExtraMs;
    // ★ 流式的兜底上限：不能无限等 L1 信号（万一四层没起来要有出路）
    // ★ 2026-11-28：硬顶 12s → 20s。实测 758 万点模型 12s 时真实显形仅十几%，
    //   揭开仍是稀疏大点；20s 通常已到 30%+，海报多等 8s 换第一眼可用画面。
    const POSTER_SETTLE_MAX_MS = posterCanRevealFast ? 0 : 90000;
    // ★ 2026-10-12v：无条件硬顶——无论 LOD/非 LOD、无论收到什么消息，到点必揭，
    //   杜绝「m27 未加载 + first-frame 未到达 ⇒ 海报永不揭」的真死锁。
    const POSTER_HARD_MAX_MS = 90000;

    /**
     * ★★ 2026-10-07「四层出画面即揭幕」同源直查通道（覆盖**所有**模型，不再只给流式）。
     *
     * 【为什么必须有它】揭幕原先只依赖 `viewer:first-frame`（引擎 `frame:ready` 事件）。
     *   实测（SOG 小模型「纳玛象」，300ms 抽帧取证）：四层 phase 已经完整走完
     *   L1 → L2 → **L4**，而 `first-frame` **始终没到** ⇒ 海报从头盖到尾（74s 未揭），
     *   用户眼里就是「海报挡着、L1-L4 一层都看不见」——正是本次要解决的观感问题。
     *
     * 【为什么它比消息可靠】postMessage 是即发即忘（首个 L1 广播常早于父页监听器挂好，
     *   或被首帧渲染阻塞 ⇒ 永久丢失）；而同源 iframe 可以**直接读**引擎权威状态
     *   `window.__wbSkeleton.state().phase`，不依赖任何时序。
     *
     * 【安全性】phase 到达 L1/L2/L4 意味着引擎**已经在出画面**（微尘/填充/终态），
     *   揭开必有内容，不会触发 2026-08-16 修过的「early reveal 黑屏/萎缩团状」回归
     *   （那条的前提是四层未接管时掀开空屏）。
     */
    /**
     * ══ 海报→模型 交接触发点清单（#20/#18 收口，2026-11-02）══
     *
     * 「无缝衔接」的唯一判据：**封面撤掉的这一刻，画面里必须已经有看得见的点**。
     * 两条渲染路线的权威信号不同，所以闸门分两套，但都收敛进 revealPoster(trigger)：
     *
     *   quad/GLSL 路线（四层 m15）  → phase ∈ {L1,L2,L4} ∧ count>0 ∧ contentFrame ∧ revealK>0
     *   LOD/octree 路线（m27）      → coarseReady（入队过→队列排空→瓦片已解析）
     *
     * rank 越小越可信（内容信号）；rank 越大越是兜底（时间信号）。排障口径：
     * 时间线上出现 rank≥8 的「揭」＝内容信号没兑现，要查的是引擎侧闸门，不是揭幕逻辑。
     *
     *  1 fast-reveal      引擎在早揭闩锁时直发；两条路线共用，最快也最权威。
     *  2 octree-coarse    m27 coarseReady 同源直查（LOD 主通道，不依赖 postMessage 时序）。
     *  3 octree-ready     同一信号的 postMessage 版（与 2 互兜：消息丢→轮询补，轮询慢→消息抢先）。
     *  4 skel-phase       四层三闸齐全（quad 主通道）。
     *  5 stage-L1         四层 L1 广播 + contentFrame 复核（quad 流式）。
     *  6 skel-uninstalled m15 自报 installed=false ×10 拍 ⇒ 引擎原生渲染，本身就是完整画面。
     *  7 settle-max-octree 未等到 2/3 ⇒ 时长兜底。
     *  8 settle-max-quad   未等到 4/5 ⇒ 时长兜底。
     *  9 settle-fixed      非四层引擎的固定 settle（旧口径，保留）。
     * 10 timeout-60s      60s 未加载且下载已停 ⇒ 报错并要求用户有出路（不能永久被海报挡住）。
     * 11 hard-max         绝对上限（与内容类型无关的最后出路，下载活跃则顺延）。
     */
    type PosterTrigger =
      | 'fast-reveal' | 'octree-coarse' | 'octree-ready' | 'skel-phase' | 'stage-L1'
      | 'skel-uninstalled' | 'settle-max-octree' | 'settle-max-quad' | 'settle-fixed'
      | 'timeout-60s' | 'hard-max';

    /** 交接时刻的闸门快照（只读、fail-soft）：把"为什么这一刻敢揭/不敢揭"钉在同一行日志里。
     *  cam 维度一并记录：2026-10-05 的「点开模型后鼠标全无反应」就是从 camNow=无 这条证据定性的
     *  （camNow 为空 ⇒ restore-camera 整段跳过 ⇒ 只剩无条件 enable() 兜底），别把它删掉。 */
    const posterGateSnapshot = (): string => {
      let s = 'gates=n/a';
      try {
        const w = iframeRef.current?.contentWindow as unknown as {
          __wbSkeleton?: { state?: () => { phase?: string; count?: number; contentFrame?: boolean; installed?: boolean } };
          __wbPhase?: { revealK?: number };
          __wbOctreeFx?: { state?: () => { coarseReady?: boolean } };
        } | null;
        const sk = w?.__wbSkeleton?.state?.();
        const ox = w?.__wbOctreeFx?.state?.();
        const cam = overlayRef.current?.getCameraState?.() ?? camPoseRef.current;
        s = 'phase=' + (sk?.phase ?? '-')
          + ' count=' + (sk?.count ?? -1)
          + ' frame=' + (sk?.contentFrame === true ? 'y' : 'n')
          + ' revealK=' + (typeof w?.__wbPhase?.revealK === 'number' ? w.__wbPhase.revealK : '-')
          + ' coarse=' + (ox?.coarseReady === true ? 'y' : 'n')
          + ' lod=' + (isLodModel(item) ? 'y' : 'n')
          + ' cam=' + (cam ? 'y' : 'n');
      } catch { /* iframe 未就绪：快照缺失不影响揭幕判定 */ }
      return s;
    };

    const startPhasePoll = () => {
      if (pollStopRef.current) return;    // 幂等：已启动
      let stopPoll = false;
      // ★ 2026-10-19 #195：「无四层」快速兜底计数（见 poll 内注释）
      let noSkelTicks = 0;
      pollStopRef.current = () => { stopPoll = true; };
      type SkelState = { installed?: boolean; phase?: string; done?: boolean; count?: number; contentFrame?: boolean };
      /** ★ 逐帧渲染态（m15 在渲染帧里写）：revealK = 当前实时水位 */
      type PhaseState = { revealK?: number; phase?: string; skelScale?: number; colorMix?: number; tone?: number };
      const readPhase = () => {
        const w = iframeRef.current?.contentWindow as unknown as
          {
            __wbSkeleton?: { state?: () => SkelState };
            __wbPhase?: PhaseState;
          } | null;
        return {
          st: w?.__wbSkeleton?.state?.() ?? null,
          ph: w?.__wbPhase ?? null,
        };
      };
      const poll = () => {
        if (stopPoll || posterFadingRef.current || !posterVisibleRef.current) return;
        let st: SkelState | null = null;
        let phLive: PhaseState | null = null;
        try { const r = readPhase(); st = r.st; phLive = r.ph; } catch { /* iframe 尚未就绪：下一拍再试 */ }
        const ph = st?.phase;
        // ★★ 2026-10-19 #195「无四层」快速兜底。
        //   非流式并入「等 L1」通道后，若四层压根没安装（旧引擎 / WebGPU 路径 / 安装失败），
        //   本通道永远等不到 phase ⇒ 只能挂到 POSTER_SETTLE_MAX_MS(90s) 才揭，
        //   比旧版「首帧即揭」慢 12 秒 —— 这是不可接受的回归。
        //   ⇒ 连续 10 拍（120ms/拍 ≈ 1.2s）拿不到「已安装」的四层状态 ⇒ 判定无四层 ⇒ 立即揭。
        //   此时画面是引擎原生渲染（本身就是完整内容），无黑屏风险，等同旧口径。
        //   ⚠ 只认 `installed === false`（m15 自己上报「安装失败」的桩，见 m15:53-58），
        //     **不认 st === null** —— null 表示 iframe 还没起来/脚本还没加载，
        //     此时快速揭幕就是「揭给空画布」，正是要防的黑屏。
        if (st && st.installed === false) {
          noSkelTicks += 1;
          if (noSkelTicks > 10) {
            if (settleTimer) { clearTimeout(settleTimer); settleTimer = undefined; }
            console.log('[Showcase] 四层未安装（m15 installed=false）⇒ 按引擎原生渲染立即揭幕');
            revealPoster('skel-uninstalled');
            return;
          }
        } else noSkelTicks = 0;
        // ★★ 2026-10-17「必须有内容」闸门：揭幕=让位给点云，前提是**真的有点云可看**。
        //   实测（tests/probe-timeline-1017.mjs）：四层会在引擎刚武装、count 还是 0 时
        //   就上报 phase='L1'（此时数据仍在下载/解码，画面是空的）⇒ 只看 phase 就揭幕
        //   = 揭开一片空画布 = 用户最反感的「黑屏」（2026-08-16 回归同型）。
        //   ⇒ 必须 phase ∈ {L1,L2,L4} **且 count>0**（四层手里已有点数）才揭。
        //   副作用是正面的：驱逐了「空揭」，揭幕时刻反而更准（就是首个点出现的时刻）。
        //   count 缺失（四层未安装/旧引擎）⇒ 本通道不揭，交给 settle 兜底与硬顶，不回归。
        // ★★ 2026-10-18「已渲染」闸门（用户实锤「海报退出有黑屏空隙」）：count>0 只表示
        //   点云数据已分配，GPU 上传/排序/渲染滞后 1~N 帧；noui=1 下引擎内部海报被隐藏、
        //   父页海报是唯一封面 ⇒ 数据就绪就揭 = 封面撤了画布还没渲出来 = 纯黑空隙。
        //   m15 在首帧内容提交后置 contentFrame=true（与 fast-reveal 同刻）⇒ 加这道闸门，
        //   与引擎内联淡出严格同口径；字段缺失（四层未安装）时不阻断，交兜底不回归。
        const hasContent = typeof st?.count === 'number' && st.count > 0;
        const frameReady = st ? st.contentFrame === true : false;
        // ★★★ 2026-10-20「黑屏」真因闸门（用户实锤：网格点开模型→海报进来就黑屏）：
        //   前两道闸门只证明「数据已分配」+「首帧已提交」，**不证明画面上已经有颗粒**。
        //   L1 起点 revealK 可能仍为 0（水位尚未推进 / 径向闸门尚未放行任何点）⇒
        //   海报此时淡出 = 揭开一片**什么都没画**的画布 = 用户看到的纯黑窗口。
        //   ⇒ 必须再要求「已显形点数 revealK > 0」：海报一直盖到**第一颗颗粒真的出现**，
        //     这才是「无缝衔接」的字面语义（封面下沿 = 颗粒起始帧）。
        //   死锁防护：revealK 字段缺失（四层未安装/旧引擎）**不阻断**（交 settle 兜底与
        //   25s 硬顶，硬顶已有下载活跃顺延逻辑 ⇒ 不会永久卡住）。
        // ★ 2026-10-20 补注（选型依据）：不能用 `st.skelK` 当「已显形点数」——
        //   m15 的 skelK 只是 **L1 水位常量**（count × skelRatio，封顶 5 万），
        //   L2/L4 相位不再重算 ⇒ 它等价于 count>0，证明不了当前帧画面上有点。
        //   正确真源 = `window.__wbPhase.revealK`：它由 m15 在**渲染帧**里写
        //   ⇒ revealK>0 同时证明「至少渲染了一帧」+「水位已推进」。
        const revealedK = typeof phLive?.revealK === 'number' ? phLive.revealK : null;
        // 字段缺失（四层未安装/旧引擎）⇒ 不阻断，交 settle 兜底与 25s 硬顶（已有活跃顺延）
        const hasRevealed = revealedK === null ? true : revealedK > 0;
        const density = revealedK === null ? 1 : (revealedK <= 1 ? revealedK : (st?.count ? revealedK / st.count : 1));
        const denseEnough = density >= REVEAL_HOLD;
        if ((ph === 'L1' || ph === 'L2' || ph === 'L4') && hasContent && frameReady && hasRevealed && denseEnough) {
          if (settleTimer) { clearTimeout(settleTimer); settleTimer = undefined; }
          console.log(`[Showcase] 四层 ${ph} 起跑，显形密度=${(density * 100).toFixed(1)}%（revealK=${revealedK ?? 'n/a'}/${st?.count}），首帧内容已提交 → 揭开海报纸`);
          revealPoster('skel-phase');
          return;
        }
        window.setTimeout(poll, REVEAL_POLL_MS);
      };
      poll();
    };

    // ★★ 2026-10-12 LOD(octree) 揭幕通道（同源直查 m27 的 coarseReady，权威）。
    // 【为什么必须有它】探针实锤（tests/probe-lod-blackscreen.mjs）：octree 的
    //   `viewer:first-frame` 是"引擎出了帧"，但引擎在**任何瓦片解析前**就出空帧
    //   ⇒ 旧逻辑 first-frame+600ms 揭幕 = 揭给黑屏（26.8s 揭幕时最粗层 430 节点
    //   刚入队 1 秒）。权威信号 = m27 的 coarseReady（三重闸：入队过→队列排空→
    //   瓦片已解析 fileResources>0）。双通道：m27 闩锁时还会 postMessage
    //   'wb:octree-ready'（见 message handler），两路任一到达即揭，互为兜底。
    const startOctreeReadyPoll = () => {
      let stopPoll = false;
      const prevStop = pollStopRef.current;
      pollStopRef.current = () => { stopPoll = true; prevStop?.(); };
      const readReady = () => {
        const w = iframeRef.current?.contentWindow as unknown as
          { __wbOctreeFx?: { state?: () => { coarseReady?: boolean } } } | null;
        try { return w?.__wbOctreeFx?.state?.()?.coarseReady === true; } catch { return false; }
      };
      const poll = () => {
        if (stopPoll || posterFadingRef.current || !posterVisibleRef.current) return;
        if (readReady()) {
          if (settleTimer) { clearTimeout(settleTimer); settleTimer = undefined; }
          console.log('[Showcase] octree coarseReady（同源直查：粗层瓦片已解析+队列排空）→ 揭开海报纸');
          revealPoster('octree-coarse');
          return;
        }
        window.setTimeout(poll, REVEAL_POLL_MS);
      };
      poll();
    };

    const revealPoster = (trigger: PosterTrigger) => {
      // ══ 海报→模型 唯一交接口（2026-11-02 收口，见 POSTER_TRIGGERS 表）══
      //   揭不揭只由这里的两个 ref 决定（幂等闸门，11 个触发点共用，语义不变）；
      //   本次改动只把"谁触发的、当时内容闸门是什么"变成一条可检索的定版日志——
      //   此前 11 处各打各的话、抑制也报 WARN，时间线里看不出交接是正常还是错乱，
      //   这正是"调试错乱"的来源。日志走 debugPush 直发（父页 console 不在 iframe 挂钩范围内）。
      const gates = posterGateSnapshot();
      if (posterFadingRef.current || !posterVisibleRef.current) {
        // 抑制＝常态（兜底计时器到点时海报早已揭），不是故障 ⇒ info，不再刷 WARN。
        console.info('[Showcase] 海报交接·抑制 trigger=' + trigger + ' 状态=' + gates);
        debugPush('showcase', `[wb:poster] 抑制 trigger=${trigger} ${gates}`, { model: item?.name });
        return;
      }
      console.info('[Showcase] 海报交接·揭 trigger=' + trigger + ' ' + gates);
      debugPush('showcase', `[wb:poster] 揭 trigger=${trigger} ${gates}`, { model: item?.name });
      posterFadingRef.current = true;
      // ★ 揭幕后再问引擎要一次"渲染后端"结论：index.html 的 probeDevice 每 600ms 轮询，
      //   最迟约 20s 内定论；这里 4s 读一次已能覆盖绝大多数情况，读不到就不显示标记。
      window.setTimeout(() => {
        try {
          const w = iframeRef.current?.contentWindow as
            { __wbLodRoute?: { notice?: string } } | null;
          const n = w?.__wbLodRoute?.notice;
          if (n) setLodNotice(String(n));
        } catch { /* iframe 已卸载/跨域：不标记 */ }
      }, 4000);
      // ★ 2026-08-21 修复：进度条必须与海报同步收尾——海报纸淡出（模型真正可见）的同一刻
      //   才隐藏进度条遮罩，避免「进度条一闪消失、海报还盖着模型慢慢出来」的断层感。
      setSpinnerVisible(false);
      setPosterFading(true);
      // ★★ 交棒①：把 overlay 当前相机推给引擎（引擎原生协议 restore-camera，m12-entry.js:919
      //   → camera.look(position, target) + snap）⇒ 引擎接住用户已调好的机位，交接零跳变
      // ★ 引擎原生四层模式 overlay 不挂载 ⇒ 用 camPoseRef 作为接管机位（否则沿用 overlay 实时机位）
      const camNow = overlayRef.current?.getCameraState?.() ?? camPoseRef.current;
      // ★★ 2026-10-05 决定性修复「鼠标点击/拖拽/滚轮/双击都没反应」：
      //   交棒原本写成 `if (camNow) { postMessage; setTimeout(enable, 1100) }` —— camNow 一为空，
      //   **整段跳过** ⇒ 代理层 `active` 恒 false、`pe` 恒 none ⇒ 事件只能落引擎原生
      //   （既定结论：m08 自管链路不可靠）。实测无 DB 相机 + overlay 未挂载的流式 PLY 包
      //   就走这条路径（探针证据：交接日志行 cam=n，见 posterGateSnapshot）。
      //   ⇒ 拆成两半：`restore-camera` 仍只在**有效机位**下发（退化机位会把引擎机位写成
      //     position==target，反而毁掉构图），但 `enable()` **无条件调用**——它对缺失/退化
      //     机位会自动 disable() 退让，正好把"事件落引擎原生"这条兜底路径保住。
      //     （机位有无现记在交接日志的 cam= 字段里，见 posterGateSnapshot。）
      const poseValid = (p?: { position?: unknown; target?: unknown }): boolean => {
        const pos = p?.position as number[] | undefined;
        const tgt = p?.target as number[] | undefined;
        if (!pos || !tgt || pos.length !== 3 || tgt.length !== 3) return false;
        if (!pos.every(Number.isFinite) || !tgt.every(Number.isFinite)) return false;
        return Math.hypot(pos[0] - tgt[0], pos[1] - tgt[1], pos[2] - tgt[2]) > 1e-6;
      };
      if (camNow && poseValid(camNow)) {
        try {
          iframeRef.current?.contentWindow?.postMessage(
            { type: 'restore-camera', content: { position: camNow.position, target: camNow.target } }, '*');
        } catch { /* 忽略竞态 */ }
      }
      // ★ 交棒②：viewer26 首帧 settle 到位、海报淡出的同一刻，粒子预览层交叉淡出
      overlayRef.current?.revealToIframe();
      // ★★ 方案 C：overlay 淡出释放后（~1.1s），由事件代理层接管交互——
      //   终态渲染在引擎（最高清），拖拽/滚轮由我们算轨道相机后推给引擎
      // ★★ 交棒③：无条件 enable（见上）。机位都没有 ⇒ 不必等 overlay 淡出，立刻退让。
      window.setTimeout(() => {
        camProxyRef.current?.enable(camNow ?? null);
      }, camNow ? 1100 : 0);
      // ★★ 2026-10-18 提前解关节流（闭环探针实测修「海报撤除被饿 7.3s」）：
      //   'wb:poster-lifted' 原在 fade 计时**结束**才发——但这个 setTimeout 挂在与 iframe
      //   同线程的父页主线程上，大模型解码/上传期被饿（实测新鲜水果店 revealPoster
      //   5438ms → 海报纸移除 12740ms，引擎被节流多 7.3s ⇒ L2/L3 填充变慢、画面长时间稀疏）。
      //   淡出是合成器 opacity 动画，不受主线程解码抖动影响 ⇒ 淡出**开始**时即可放行引擎并发；
      //   计时器只负责 DOM 摘除/状态收尾。
      try {
        iframeRef.current?.contentWindow?.postMessage('wb:poster-lifted', '*');
      } catch { /* 忽略竞态 */ }
      readyTimer = window.setTimeout(() => {
        posterVisibleRef.current = false;
        setPosterVisible(false);
        setIs3DReady(true);
        console.info('[Showcase] 海报纸已移除（settle+淡出走完）');
      }, POSTER_FADE_DURATION_MS);
    };

    // ★★ 2026-10-12n：LOD(octree) 内容走**自己的**揭幕通道（m27 coarseReady），
    //   禁走 quad 的 phase 轮询 / wb:stage 广播——__wbSkeleton 是 quad 四层状态机，
    //   对 octree 零感知，其 phase 会误报（探针：24.3s 报 L1 时瓦片仍在下载⇒揭幕黑屏）。
    //   ★ 判据统一取 isLodModel()（唯一真源），避免此处口径漂移复活提前揭幕黑屏。
    const isLodContent = isLodModel(item);

    const handler = (e: MessageEvent) => {
      // ★ viewer26 通过 postMessage 回传两类消息：
      //   - 字符串消息：
      //     'viewer-loaded'      → 仅表示 viewer 初始化完成（模型还没加载！只推进度）
      //     'viewer:first-frame' → 引擎开始渲染 → 计算 settle 后淡出海报纸
      //     'viewer:ready'       → 引擎完全就绪 → 不揭海报（防止 early reveal），也不提前藏进度条
      //   - JSON 消息：{ type: 'viewer:progress', progress }，progress=0~1.0
      if (typeof e.data === 'string') {
        if (e.data === 'viewer-loaded') {
          pushFreshCam();   // ★ 最新机位补推（若快照比列表新，此刻引擎已能收消息）
          setLoadProgress((p) => Math.max(p, 40));
          subscribeCam();   // ★ 引擎已上车 → 补发订阅（防 load 竞态丢消息）
          // ★ 2026-10-07：四层接管模式下，从这一刻就开始盯引擎的四层 phase ——
          //   非流式模型（SOG）实测拿不到 first-frame（frame:ready 未触发）⇒ 海报会永盖不揭。
          // ★ 2026-10-12：LOD(octree) 内容禁走 phase 轮询——__wbSkeleton 是 quad 四层的
          //   状态机，对 octree 零感知，其 phase 不可信（可能误报 L1 提前揭幕→黑屏）。
          //   LOD 走 startOctreeReadyPoll（见 first-frame 分支）。
          if (wbNative && !isLodContent) startPhasePoll();
          return;
        }
        // ★★ 2026-10-16 fast-reveal 收尾通道（引擎侧 m15/m27 在标定/早揭闩锁时发出）：
        //   引擎直写 `.sg-modal-poster--fading` 只是「即时视觉」（合成器即刻淡出），
        //   该 class 由 React `posterFading` 受控，父页 re-render 会冲掉它 ⇒ 必须在此走
        //   setState 正式路径（revealPoster 幂等，会重加 class 并启动 500ms 收尾+交棒）。
        if (e.data === 'wb:fast-reveal') {
          if (posterVisibleRef.current && !posterFadingRef.current) {
            // ★ 2026-11-28：fast-reveal 可能早于 m15 写入真实相位（此时 __wbPhase 仍是
            //   {phase:'off', revealK:1}）。quad 四层路线必须等首个阶段/L2 再揭，否则
            //   依然会在 0.66% 密度时淡掉海报。direct / LOD 不走四层，直接放行。
            let earlyQuad = false;
            if (wbNative && !isLodContent) {
              try {
                const w = iframeRef.current?.contentWindow as
                  { __wbPhase?: { phase?: string; revealK?: number } } | null;
                const ph = w?.__wbPhase;
                earlyQuad = !ph || ph.phase === 'off'
                  || (ph.phase !== 'L4' && (typeof ph.revealK !== 'number' || ph.revealK >= 0.999));
              } catch { earlyQuad = true; }
            }
            if (earlyQuad || !revealDensityOk()) {
              // 引擎 fast-reveal 会直接改父页海报 inline opacity=0；密度不够时撤回，
              // 否则海报仍会被引擎提前淡掉（本机实测 8s 时 revealK 仅 0.66%）。
              try {
                const el = document.querySelector('.sg-modal-poster') as HTMLElement | null;
                if (el) {
                  el.style.opacity = '1';
                  el.style.pointerEvents = 'none';
                  el.classList.remove('sg-modal-poster--fading');
                }
              } catch { /* ignore */ }
              return;
            }
            console.log('[Showcase] ⚡ fast-reveal 收到引擎直发信号 → 走 setState 正式揭幕');
            revealPoster('fast-reveal');
          }
          return;
        }
        if (e.data === 'viewer:ready') {
          pushFreshCam();   // ★ 最新机位补推（引擎完全就绪，防早发丢失）
          // ★ 2026-08-21 修复：ready 早于 first-frame/可见帧时，若海报仍在显示则不打断进度条，
          //   否则进度条会提前一闪消失、海报却还盖着模型。仅在海报已揭开后才隐藏进度条兜底。
          if (!posterVisibleRef.current) setSpinnerVisible(false);
          subscribeCam();   // ★ 补发订阅
          return;
        }
        if (e.data === 'wb:octree-ready') {
          // ★ 2026-10-12：m27 粗层就绪闩锁（或 iframe 侧兜底放行）时发来——
          //   LOD 内容此刻揭幕必然有内容（粗层瓦片已解析），是黑屏的根治信号。
          if ((item.streamFormat === 'lod-sog' || item.hasLod)
              && posterVisibleRef.current && !posterFadingRef.current) {
            if (settleTimer) { clearTimeout(settleTimer); settleTimer = undefined; }
            console.log('[Showcase] wb:octree-ready（m27 粗层就绪）→ 揭开海报纸');
            revealPoster('octree-ready');
            // ★★ 2026-10-14 LOD 机位交棒（实测缺陷修复）：LOD 模型揭幕时 camNow 常为空
            //   （overlay 未挂载 + camPoseRef 无值）⇒ restore-camera 整段跳过 ⇒ 引擎停留在
            //   自己的 auto-fit（按 tree.bound，大场景常达千米级）⇒ 画面只占 5%，观感=没渲染。
            //   ⇒ 这里用 DB 相机参数（item.cameraParams）显式下发机位；orbit 语义下 target 取
            //   原点（与探针 FORCE-CAM 同款，已验证画面正确）。双发（0ms + 900ms）防引擎 refit 覆盖。
            // ★★ 2026-11-24 最新机位交棒（用户口径：必须按数据表最新镜头渲染）：
            //   旧版这里恒 false（担心 DB 机位指向空区）⇒ LOD 模型实际上从不使用保存机位。
            //   现在打开时已用 /snapshot 取最新值，且引擎 restore-camera 走「角度/距离/FOV
            //   完整还原」分支（与 ?camera= 同效）；双发防 refit 覆盖。
            try {
              const ok = pushBestCam();
              window.setTimeout(pushBestCam, 900);
              if (ok) console.log('[Showcase] LOD 机位交棒：已下发最新保存机位');
            } catch { /* 忽略 */ }
          }
          return;
        }
        if (e.data === 'viewer:first-frame') {
          setLoadProgress(100);
          setFirstFrameArrived(true);
          subscribeCam();   // ★ 补发订阅（首帧=引擎相机已就绪）
          // ★ 海报已提前揭开（无 settle 等待路径）→ 立即交棒粒子层
          if (!posterVisibleRef.current) overlayRef.current?.revealToIframe();
          // ★ 2026-08-21 修复：进度条不再随 first-frame 提前隐藏！first-frame 在流式/大模型下
          //   早于真正可见帧，此刻隐藏进度条会导致「进度条一闪没、海报盖着等模型出来」。
          //   进度条改为与海报同步：在 revealPoster（settle 完成、海报淡出、模型可见）时一并隐藏。
          // first-frame 后继续保留海报纸，按模型大小 settle 后再揭开
          if (!posterFadingRef.current && posterVisibleRef.current) {
            if (settleTimer) clearTimeout(settleTimer);
            // ── 流式 + 四层：**等「四层真的出画面」的信号**（wb:stage phase='L1'），
            //     不再用固定时长去猜。两条出路都留着：
            //       · 主路径：L1 广播到达 ⇒ 立刻揭开（画面已有内容 ⇒ 不会黑屏）
            //       · 兜底：POSTER_SETTLE_MAX_MS 到点 ⇒ 强制揭开（防四层没起来的死等）
            //     ⚠ 注意不能像单发那样直接 setTimeout(revealPoster, 0)：流式此刻画面是空的
            //     ⇒ 那正是用户截图里的黑屏。
            // ★ lod-sog（octree 分级流式）：first-frame 对 octree 是"空帧也算帧"
            //   （引擎在瓦片解析前就出帧）⇒ 旧 first-frame+600ms 揭幕=揭给黑屏
            //   （探针实锤 2026-10-12）。改为双通道等 m27 的 coarseReady：
            //   ① 'wb:octree-ready' postMessage（m27 闩锁/放行时发）② 同源直查轮询。
            //   MAX 兜底保留（防 m27 未加载/信号全丢的死等）。
            if (item.streamFormat === 'lod-sog' || item.hasLod) {
              // ★ 2026-11-19 黑屏修复（用户实锤：拍照保存后重进，撤海报即黑一段）：
              //   旧 12s 兜底会在 390MB LOD 上强揭——m27 早揭闩锁只要求「1 个瓦片真完成」
              //   （全树 1284 节点），实测揭幕时画布 luma=0.1 持续 8s、18s 才 2.5。
              //   内容闸门已下沉到 m27（canvasLitRatio 读回默认帧缓冲），父页兜底只做
              //   引擎失联的最后出路：延到 45s，且下载仍活跃则继续顺延（与 hard-max 同口径）。
              const armLodSettle = (delay: number) => {
                settleTimer = window.setTimeout(() => {
                  if (posterFadingRef.current || !posterVisibleRef.current) return;
                  if (loadAlive()) { armLodSettle(15000); return; }
                  console.log('[Showcase] ⚠ 未等到 octree 内容就绪（下载已停），按兜底上限揭开海报纸');
                  revealPoster('settle-max-octree');
                }, delay);
              };
              armLodSettle(45000);
              startOctreeReadyPoll();
              return;
            }
            // ★ 2026-10-19 #195：流式与非流式**统一**走本分支（等四层 L1 起跑再揭）。
            //   旧版把非流式排除在外、让它走下方 fixed settle（posterCanRevealFast ⇒ 0ms）
            //   ⇒ 揭在 phase=idle，随即被 L1 压暗（GPU 实测 meanLuma 83.9 → 21.4）。
            if (wbNative && !isLodContent) {
              settleTimer = window.setTimeout(() => {
                if (posterFadingRef.current || !posterVisibleRef.current) return;
                console.log('[Showcase] ⚠ 未等到四层 L1 起跑，按兜底上限揭开海报纸');
                revealPoster('settle-max-quad');
              }, POSTER_SETTLE_MAX_MS);
              startPhasePoll();
            } else {
              // ── 2026-10-19 #195 尝试过「四层已安装则改由三闸决定、撤掉 fixed settle」
              //    并已实测撤回（勿再改回去）：闸门生效（撤封面 2.8s→7.8s）但画面**更暗**
              //    （litRatio 0.0916→0.0137）⇒ 黑屏真因是 L1 微尘不可见，不是揭幕时机。
              //    详见 m15-wb-skeleton.js 同名注释。──
              settleTimer = window.setTimeout(() => {
                console.log(`[Showcase] first-frame settle 完成（isStreaming=${item.isStreaming}, sizeMb=${sizeMb.toFixed(1)}），揭开海报纸`);
                revealPoster('settle-fixed');
              }, Math.min(POSTER_SETTLE_FROM_FIRST_FRAME_MS, POSTER_SETTLE_MAX_MS));
              // ★★ 2026-10-18 黑屏空隙补口（非流式 wbNative 高斯，#195）：fixed settle 是
              //   「四层未安装」引擎的正确兜底，但对四层已装的非流式 SOG，first-frame 可能
              //   早于首帧内容上屏（43MB SOG 实测 settle 通道先揭、点云其后才可见）⇒ 揭给
              //   黑屏空隙。同源直查轮询带 phase+count+contentFrame 三闸：内容真上屏才抢先
              //   揭开（早于 settle 更早、晚于 settle 更稳）；四层未安装时轮询静默不揭，
              //   settle 兜底行为与旧版完全一致（零回归）。幂等：与流式通道共用 pollStopRef，
              //   切模型/卸载由既有 cleanup 统一停。
              startPhasePoll();
            }
          }
        }
        return;
      }
      const msg = e.data as { type?: string; progress?: number; phase?: string } | null;
      if (!msg || !msg.type) return;

      // ★★★ 2026-06【流式海报交棒】等「四层真的出画面」再揭开海报。
      //   `wb:stage`(phase='L1') 由 m15 postStage() 广播（m15-wb-skeleton.js:174），
      //   那一刻四层开始出画面 ⇒ 揭开必然无黑屏（比任何固定时长都准）。
      //   ⚠ 必须清掉兜底计时器，否则它到点会二次调用 revealPoster（内部有守卫，
      //     但留着会造成"日志出现兜底字样"的误导排障信号）。
      if (msg.type === 'wb:stage' && msg.phase === 'L1' && item.isStreaming && wbNative && !isLodContent) {
        // ★★ 2026-10-18 黑屏空隙修复（用户 67.7MB SOG 截图实锤）：消息通道也要
        //   contentFrame 闸门（与同源轮询通道同口径）。m15 在 count>0（数据分配）当刻
        //   即广播 L1，早于首帧光栅化 ⇒ 收到即揭 = 封面撤了画布还没渲出来 = 纯黑空隙。
        //   字段缺失（旧引擎）放行不阻断；false 拦截，等 600ms 补发/轮询通道再揭。
        let frameReady = true;
        try {
          const w = iframeRef.current?.contentWindow as unknown as
            { __wbSkeleton?: { state?: () => { contentFrame?: boolean } } } | null;
          const cf = w?.__wbSkeleton?.state?.()?.contentFrame;
          frameReady = cf !== false;   // undefined=旧引擎放行；false=内容未上屏拦截
        } catch { frameReady = false; }   // iframe 未就绪：拦截，等补发/兜底
        if (!frameReady) return;
        if (!revealDensityOk()) return;   // 稀疏 L1 不揭，等水位/轮询到 20% 再揭
        if (settleTimer) { clearTimeout(settleTimer); settleTimer = undefined; }
        if (!posterFadingRef.current && posterVisibleRef.current) {
          console.log('[Showcase] 四层 L1 起跑（流式：画面已可看且密度达标）→ 揭开海报纸');
          revealPoster('stage-L1');
        }
        return;
      }

      // ★ 订阅确认（排障用：控制台确认引擎广播真的开了）
      if (msg.type === 'camera:subscribe:done') {
        console.info('[Showcase] 引擎相机广播开关：', (msg as unknown as { enable?: boolean }).enable);
        return;
      }
      // ★ 引擎实时相机/模型矩阵 → overlay（2026-09-29 矩阵级同源：视角+空间全对齐）
      if (msg.type === 'camera:state') {
        camStateSeen = true;   // 订阅确认：停止重试
        overlayRef.current?.adoptEngineState(msg as unknown as { view?: number[]; proj?: number[]; camPos?: number[]; modelWorld?: number[] });
        // ★★ 兜底（2026-10-04 修「showcase 鼠标单击/双击/滚轮全失效」）：
        //   wbNative 路径 overlay 不挂载 ⇒ camPoseRef 只剩「库机位/fallbackCamera」两个来源；
        //   模型两者皆无（如无 DB 相机的流式包）时 camPoseRef 恒 null ⇒ revealPoster 的
        //   camNow=null ⇒ camProxy.enable() **永不执行** ⇒ 代理层 pe=none，事件落进引擎
        //   原生鼠标链路（既定结论：不可靠）⇒ 用户侧「点什么都没反应」。
        //   引擎每帧广播本身就是权威机位：position=camPos，target=模型中心
        //   （modelWorld 平移分量 —— 天然轨道枢轴，与 &camera= 缺省取景同口径）。
        if (!camPoseRef.current) {
          const m = msg as unknown as { camPos?: number[]; modelWorld?: number[] | null };
          if (Array.isArray(m.camPos) && m.camPos.length === 3 && m.camPos.every(Number.isFinite)) {
            // ★★ 2026-10-06 加固（用户 encore 反馈「鼠标拖不动」）：轨道枢轴 target 优先用模型中心
            //   （modelWorld 平移分量）；**缺失/退化时由相机位置反推一个非退化目标点**，
            //   保证代理层 enable 必能接管（dist>0），消除「事件被吞却拖不动」的失灵。
            //   原实现 modelWorld 缺失即令 t=[0,0,0]，若 camPos 与原点重合(dist=0)则 enable 拒接管 ⇒ 失灵。
            const c = m.camPos;
            let t: [number, number, number] = [0, 0, 0];
            if (Array.isArray(m.modelWorld) && m.modelWorld.length >= 14
                && m.modelWorld.slice(12, 15).every(Number.isFinite)) {
              t = [m.modelWorld[12], m.modelWorld[13], m.modelWorld[14]] as [number, number, number];
            } else {
              const r = Math.hypot(c[0], c[1], c[2]);
              if (r > 1e-6) {
                t = [c[0] * 0.5, c[1] * 0.5, c[2] * 0.5] as [number, number, number]; // 相机与原点中点 ⇒ dist=r/2>0
              } else {
                return; // camPos 也退化 ⇒ 无解，交回引擎原生（保持既有安全行为）
              }
            }
            // ★ 拒绝把退化机位当成轨道枢轴（position==target ⇒ 代理层轨道半径恒 0 ⇒ 拖/滚全失效）
            const dist = Math.hypot(c[0] - t[0], c[1] - t[1], c[2] - t[2]);
            if (!(dist > 1e-6)) return;
            camPoseRef.current = {
              position: [c[0], c[1], c[2]] as [number, number, number],
              target: t as [number, number, number],
            };
            // ★★ 2026-10-06 决定性修复「交棒后鼠标点击/双击/拖拽/滚轮全失灵」：
            //   上面填好了引擎权威机位，但 revealPoster 早已 return —— 它当时 camNow=null 调了
            //   enable(null) ⇒ 内部 disable() 退让（pe=none），不会再回来第二次 enable ⇒
            //   代理层永远不接管 ⇒ 事件落引擎原生（m08 链路不可靠）⇒ 用户侧"什么都没反应"。
            //   引擎广播一到立即补 enable：enable 内部 `if(active) return` ⇒ 已接管不跳变、幂等安全。
            camProxyRef.current?.enable(camPoseRef.current);
          }
        }
        return;
      }

      if (msg.type === 'viewer:progress' && typeof msg.progress === 'number') {
        const p = msg.progress;
        lastRealProgress = p;
        lastProgressAt = Date.now();   // ★ 黑屏终修：下载活跃心跳（硬顶/超时揭幕据此顺延）
        // ★ viewer 进度显示 0~100%（cap 防止展示 >100% bug）
        setLoadProgress((prev) => Math.max(prev, Math.min(100, p * 100)));
        // ★★ 2026-10-07 海报「压暗过渡」：数据开始下载/解析（进度首报）即把海报压到
        //   32% 透明 —— 四层微尘长出时透过半透明海报**已经可见**，不再被不透明缩略图
        //   挡到 L1 广播穿透阻塞队列才揭幕（实测扎尕那 110MB：4.5s L1 起跑、19.6s 才揭，
        //   中间 15s 演出被主线程阻塞冻结在海报底下）。压暗由 CSS opacity transition
        //   驱动（合成线程），主线程被阻塞时也能平滑过渡。完全淡出仍由 L1/L2 信号触发。
        if (POSTER_DIM_ENABLED && !posterDimmedRef.current && p > 0 && posterVisibleRef.current) {
          posterDimmedRef.current = true;
          setPosterDimmed(true);
        }
      }
      if (msg.type === 'viewer:ready' || msg.type === 'viewer:loaded') {
        // 仅作兜底：海报已揭开时确保进度条收起，不提前打断加载态
        if (!posterVisibleRef.current) setSpinnerVisible(false);
      }
    };

    // ★ 订阅引擎相机广播（camera:state）：overlay 与引擎视角/模型空间逐帧对齐
    //   封装成可重发：iframe load 时引擎 message 监听可能尚未注册 → 重试 + 事件补发
    // ★ targetOrigin 用 '*'：引擎若是绝对地址（跨源）时，指定 origin 的 postMessage 会被
    //   浏览器直接丢弃 → 相机广播订阅失效 → overlay 不跟随 → 观感「鼠标没反应」。
    let camStateSeen = false;
    const subscribeCam = () => {
      try {
        iframeRef.current?.contentWindow?.postMessage({ type: 'camera:subscribe', enable: true }, '*');
      } catch { /* 忽略竞态 */ }
    };
    // 周期性重试直到收到 camera:state（最多 8 次），自愈加载竞态与跨源丢包
    let camSubTries = 0;
    const camSubTimer = window.setInterval(() => {
      if (camStateSeen || camSubTries >= 8) { window.clearInterval(camSubTimer); return; }
      camSubTries += 1;
      subscribeCam();
    }, 1500);

    // iframe 加载完成时至少给 30% 反馈，避免 0% 卡死
    // ★ viewer 的 [wb:*] 诊断转发进服务端 Debug 时间线（scope=showcase）。
    //   此前这些证据只活在浏览器 console 里：着色器编译失败/注入回滚/揭幕闩锁/驻留点数
    //   在「全局执行日志」上完全看不见 ⇒ 渲染类问题事后无从分析（本轮 invalid pipeline
    //   黑屏就是靠探针现场抓才定位到的）。同源 iframe ⇒ 直接包一层 console 即可，
    //   只白名单转发关键信号、限长、失败静默，绝不干扰渲染。
    // ★ 2026-11-02 口径统一（同类通道同一把尺子）：boot 缓冲用的是宽松的 `[wb:` 前缀，
    //   而这里原先只认 6 个 tag ⇒ `[wb:octree]`/`[wb:skeleton]`/`[wb:adaptive]` 这些
    //   运行期新打的行会**实时丢掉、只在 boot 回取那一刻有过**，时间线后半段全是空白。
    //   放宽代价由两道闸门兜住：同文去重（10s 内同一行只发一次）+ 单次打开上限 240 条。
    const WB_LOG_RE = /\[wb:[a-z-]+\]|Invalid (RenderPipeline|CommandBuffer)|编译失败|回滚|早揭闩锁|认领|图案切换|无损对账|驻留点数/;
    const fwdOnce = new WeakSet<object>();
    const lastFwd = new Map<string, number>();
    let fwdCount = 0;
    const forwardViewerLogs = () => {
      try {
        const wv = iframeRef.current?.contentWindow as (Window & { console: Console }) | undefined;
        if (!wv || fwdOnce.has(wv)) return;
        fwdOnce.add(wv);
        const raw = { log: wv.console.log, warn: wv.console.warn, error: wv.console.error };
        const emit = (level: 'info' | 'warn' | 'error', args: unknown[]) => {
          try {
            if (fwdCount >= 240) return;
            const txt = args.map((x) => (typeof x === 'string' ? x : '')).join(' ').trim();
            if (!txt || !WB_LOG_RE.test(txt)) return;
            const now = Date.now();
            const prev = lastFwd.get(txt);
            if (prev !== undefined && now - prev < 10000) return;   // 同一行 10s 内不重发
            lastFwd.set(txt, now);
            fwdCount += 1;
            debugPush('showcase', txt.slice(0, 400), { model: item?.name }, level);
          } catch { /* 转发失败不影响渲染 */ }
        };
        wv.console.log = (...a2: unknown[]) => { emit('info', a2); raw.log.apply(wv.console, a2); };
        wv.console.warn = (...a2: unknown[]) => { emit('warn', a2); raw.warn.apply(wv.console, a2); };
        wv.console.error = (...a2: unknown[]) => { emit('error', a2); raw.error.apply(wv.console, a2); };
      // ★ 回取 boot 期缓冲（#49）：父页挂钩前打出的 [wb:*] 行只活在 viewer 内存里，
      //   分三次取（挂钩即刻 / 1.5s / 6s）覆盖 m27 注入与早揭闩锁的完成时刻。
      const drain = () => {
        try {
          const b = (wv as unknown as { __wbLogBuf?: Array<{ level: string; text: string }> }).__wbLogBuf;
          if (!Array.isArray(b) || !b.length) return;
          while (b.length) {
            const e2 = b.shift();
            if (e2 && e2.text) {
              debugPush('showcase', '[boot] ' + e2.text, { model: item?.name },
                (e2.level === 'error' ? 'error' : e2.level === 'warn' ? 'warn' : 'info') as 'info' | 'warn' | 'error');
            }
          }
        } catch { /* 静默 */ }
      };
      drain();
      window.setTimeout(drain, 1500);
      window.setTimeout(drain, 6000);
      } catch { /* 跨域/未就绪 ⇒ 静默 */ }
    };

    // ★ #48 显形遥测时序：把「水位 / 驻留点 / 编译失败 / 档位」按固定间隔送进 Debug 时间线。
    //   为什么必须存在：L1→L4 观感问题（前段偏黑、高水位拍平）只有「现场此刻的数值」能定性，
    //   而此前这些数只活在 viewer 内存里，探针一关就没了 ⇒ 每轮都要重开一次 90s 窗口取证。
    //   前两轮失败的教训都写进代码里：
    //     ① 每拍比较 contentWindow 身份 ⇒ 首次就自终止（现在每拍重新取，绝不比较身份）；
    //     ② 静默 return ⇒ 「定时器没跑」和「跑了但读不到」分不清。现在**首拍无条件上报**，
    //        读不到就上报 na，让这条链路本身可观测。
    const TELEMETRY_EVERY_MS = 3000;
    const TELEMETRY_MAX_TICKS = 30;   // ≈90s，覆盖整段揭幕；到量自停，不长期占带宽
    let teleTicks = 0;
    let teleTimer = 0;

    // ═══════════════════════════════════════════════════════════════════════════
    // ★★ 2026-11-02 fps 口径重做（真窗口实测否定了两条旧假设，写在这里免得下轮又猜）
    // 取证脚本：logs/_probe_fpsbase.mjs / logs/_probe_fpsrest.mjs（PROBE_HEADED=1 真窗口，
    // 静止 + 揭幕 + 切图案 + 轨道拖拽 + 滚轮，共 30 个采样窗，逐窗四路对照）：
    //   父页 rAF 次数/s ≡ iframe rAF 次数/s ≡ 引擎 app.frame tick/s ≡ 引擎 postrender/s
    //   ——四路逐窗**完全相等**（实测真值 4.3 / 9.6 / 13.6 / 22.9 / 37.9 / 56.2fps）。
    //   ⇒ ①「静止时引擎不出帧所以自报 0」这个归因不成立：本应用静止段照样每 tick 出帧
    //      （流式/排序持续 frame:request），旧字段那轮恒 0/1 的现场是**rAF 被饿**——
    //      同一条时间线里 t=45s/48s/51s 精确 3s 递增（setInterval 正常）而 fps≈1，
    //      是窗口被遮挡/最小化时 Chrome 把 rAF 节流到 ~1Hz 的签名，不是渲染慢。
    //      ⇒ 单把采样器从引擎搬到父页**救不了它**（父页 rAF 与引擎 tick 是同一次
    //        rendering step，会一起读到 1）。所以这次同时补 gap=（本窗最大 rAF 空档），
    //        让「被饿」与「真掉帧」一眼可分，不再靠事后猜。
    //   ⇒ ②「取 rAF 间隔中位数」也实测否定：帧间隔是双峰的（16.7ms 众数 + 秒级空档），
    //      实测某拍真值 7.5fps，而 160 个间隔的中位数给 16.8ms ⇒ 换算 59.5fps，高估 8 倍。
    //      故速率一律用「本窗计数 / 本窗秒数」，中位数不再参与。
    //   ⇒ ③ 真正必须换掉旧字段的理由是**语义**：stats.frame.fps 数的是 tick
    //      （vendor-engine.js:50219 updateBasic 在 50228 的 autoRender 闸门**之前**调用），
    //      它永远不知道「这一秒有没有真的画」。一旦进入真按需静止（无人请求帧），它会报 60
    //      而屏幕是定格 0 帧。⇒ fps 只认引擎**真实出帧**计数（postrender 由 App.render()
    //      在渲染分支里 fire，见 vendor-engine.js:50623），本窗 0 帧就标 na，绝不用 0 冒充帧率。
    //   ★ 实现约束：只加只读事件监听 + 连续采样，不动任何渲染路径、不改 autoRender/
    //     renderNextFrame 语义；rAF 与监听器随本 effect 启停（见 return 里的清理）。
    // ═══════════════════════════════════════════════════════════════════════════

    // ① 父页 rAF 连续采样：计数用于均值口径节拍，顺带记本窗最大空档
    let rafCount = 0;
    let rafLastTs = 0;
    let rafWinGap = 0;
    let rafWinCount = 0;
    let rafId = 0;
    const rafSampler = (ts: number) => {
      const gap = rafLastTs ? ts - rafLastTs : 0;
      if (gap > rafWinGap) rafWinGap = gap;
      rafLastTs = ts;
      rafCount += 1;
      rafId = requestAnimationFrame(rafSampler);
    };
    rafId = requestAnimationFrame(rafSampler);

    // ② 引擎真实出帧计数：postrender 只在真渲染分支触发 ⇒ 它才是「画了几帧」。
    //   app 实例会随同页切模型/重建而换人 ⇒ 每拍核对身份，换人就重挂；
    //   挂不上（未就绪/结构变）本拍 eng=-1、fps=na，不拿旧字段顶替。
    type WbAppLike = {
      on?: (ev: string, cb: () => void) => void;
      off?: (ev: string, cb: () => void) => void;
      stats?: { frame?: Record<string, unknown> };
    };
    let engApp: WbAppLike | null = null;
    let engDrawCb: (() => void) | null = null;
    let engWinDraws = 0;
    let engAttachedAt = 0;
    const detachEngCounter = () => {
      try { if (engApp?.off && engDrawCb) engApp.off('postrender', engDrawCb); } catch { /* 静默 */ }
      engApp = null; engDrawCb = null; engAttachedAt = 0;
    };
    const attachEngCounter = (app: WbAppLike | null | undefined) => {
      if (!app || app === engApp) return;
      detachEngCounter();
      // 注意**不**清空 engWinDraws：换人前后同属这一拍窗口，此前画过的帧是真画了的，
      // 清掉会凭空造一个 fps=na 的假静止。
      engApp = app;
      engDrawCb = () => { engWinDraws += 1; };
      try {
        if (typeof app.on !== 'function') { detachEngCounter(); return; }
        app.on('postrender', engDrawCb);
        engAttachedAt = performance.now();
      } catch { detachEngCounter(); }
    };

    // 相邻两拍的真实窗长（首拍用 startTelemetry 打的锚点，避免把 boot 时间算进速率）
    let teleWinAt = 0;
    const r1 = (v: number) => Math.round(v * 10) / 10;

    const telemetryTick = () => {
      teleTicks += 1;
      const now = performance.now();
      const winStart = teleWinAt;
      const winSec = Math.max(0.5, (now - teleWinAt) / 1000);
      teleWinAt = now;
      const rafFps = r1((rafCount - rafWinCount) / winSec);
      rafWinCount = rafCount;
      const maxGap = Math.round(rafWinGap);
      rafWinGap = 0;
      try {
        const wv = iframeRef.current?.contentWindow as
          (Window & {
            __wbOctreeFx?: { state: () => Record<string, unknown> };
            __wbReveal?: { state: () => Record<string, unknown> };
            __wbDiag?: { rendererMode?: number };
            __wbCam?: () => { d?: number; mode?: string } | null;
            getApplication?: () => WbAppLike | null;
          }) | undefined;
        if (!wv) { debugPush('showcase', '[wb:telemetry] t=' + teleTicks + ' win=absent', { model: item?.name }); return; }
        const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 1000) / 1000 : 'na');
        const bo = (v: unknown) => (v === undefined ? 'na' : v ? '1' : '0');
        let fx = null as Record<string, unknown> | null;
        let rq = null as Record<string, unknown> | null;
        try { fx = wv.__wbOctreeFx ? wv.__wbOctreeFx.state() : null; } catch { fx = { err: 1 }; }
        try { rq = wv.__wbReveal ? wv.__wbReveal.state() : null; } catch { rq = { err: 1 }; }
        // LOD 路线以 octree 计数为准；quad 路线看 m14（revealK/总数）
        const lod = !!fx && typeof fx.count === 'number' && fx.count > 0;
        // ★ 2026-11-02 日志提档：把「引擎自报帧率 / 这一帧真的提交了多少点 / 机位距离」并进来。
        //   为什么必须一起看：#20 那条"中段偏黑"最早就是被单指标骗了两次——
        //     · 只看 live 会以为"点都在"（实测 gsplats 恒 14,379,011，点确实全提交）；
        //     · 只看像素覆盖率又会把"面板开着导致的亮底"当成画面内容（#51 前提就是这么作废的）。
        //   fps/drawn/dist 与 k/live 同一条时间线之后，"掉帧"还是"没内容"还是"机位太远"一眼可分。
        // ★ 帧率四件套（口径见上面那段实测）：
        //   fps=  本窗引擎真实出帧速率（0 帧 ⇒ na，绝不用 0 冒充帧率；计数器没挂上 ⇒ eng=-1）
        //   raf=  父页 rAF 均值节拍（证明采样环活着，并给出节拍上界）
        //   eng=  本窗引擎出帧只数（配合 fps 可自查窗长；-1 ⇒ 计数器未覆盖整窗，见下）
        //   gap=  本窗最大 rAF 空档 ms（大空档 + raf 低 ⇒ rAF 被饿，不是渲染慢）
        //   efs=  引擎自报 stats.frame.fps（旧口径，保留一轮做对照，确认后再摘）
        let efs: unknown = undefined, drawn: unknown = undefined, dist: unknown = undefined, camMode: unknown = undefined;
        let app: WbAppLike | null = null;
        try {
          app = wv.getApplication ? wv.getApplication() : null;
          const f = app && app.stats && app.stats.frame;
          if (f) { efs = f.fps; drawn = f.gsplats; }
          const cam = wv.__wbCam ? wv.__wbCam() : null;
          if (cam) { dist = cam.d; camMode = cam.mode; }
        } catch { /* 引擎未就绪 ⇒ 该拍留 na，不影响其余字段 */ }
        attachEngCounter(app);
        // eng=-1 ⇒ 出帧计数器没能覆盖这一整拍（还没挂上 / 本拍才挂上），
        //   此时 fps=na 的意思是"没观测"，不是"画面静止"，两者必须分得开。
        const engDraws = (engApp && engAttachedAt <= winStart) ? engWinDraws : -1;
        engWinDraws = 0;
        const fpsTxt = engDraws > 0 ? r1(engDraws / winSec) : 'na';
        const fpsTail = `fps=${fpsTxt} raf=${rafFps} eng=${engDraws} gap=${maxGap} efs=${num(efs)} drawn=${num(drawn)} dist=${num(dist)}`;
        const body = lod
          ? `r=lod k=${num(fx!.progress)} ph=${fx!.phase ?? 'na'} live=${num(fx!.liveSplats)} n=${num(fx!.count)} coarse=${bo(fx!.coarseReady)} cwfx=${bo(fx!.compiledWithFx)} cerr=${num(fx!.compileErrors)} rev=${bo(fx!.reverted)} patch=${bo(fx!.patched)} mode=${fx!.modeKey ?? 'na'} dust=${num(fx!.dustCap)} ks=${num(fx!.keyScale)} rp=${num(fx!.radP)} mov=${bo(fx!.camMoving)} bud=${num(fx!.revealBudget)} ebd=${num(fx!.engineBudget)} stall=${num(fx!.stalls)}/${num(fx!.stalledMs)} ${fpsTail} cam=${camMode ?? 'na'}`
          : (rq
            ? `r=quad k=${num(typeof rq.count === 'number' && rq.count ? (rq.revealK as number) / (rq.count as number) : undefined)} n=${num(rq.count)} ready=${bo(rq.dataReady)} otex=${bo(rq.orderTexReady)} frames=${num(rq.frames)} done=${bo(rq.done)} ${fpsTail} cam=${camMode ?? 'na'}`
            : `r=na fx=absent reveal=absent ${fpsTail}`);
        debugPush('showcase', `[wb:telemetry] t=${Math.round(teleTicks * TELEMETRY_EVERY_MS / 1000)}s ${body}`, { model: item?.name });
      } catch (e) {
        debugPush('showcase', '[wb:telemetry] 采样异常 ' + String((e as Error)?.message ?? e), { model: item?.name }, 'warn');
      }
    };
    const startTelemetry = () => {
      if (teleTimer) return;
      // 速率窗锚点：从"开始遥测"这一刻算窗长，别把 boot 时间算进第一拍的速率里
      teleWinAt = performance.now();
      rafWinCount = rafCount;
      window.setTimeout(telemetryTick, 4000);   // 首拍：boot 完成后立刻有一个点
      teleTimer = window.setInterval(() => {
        if (teleTicks >= TELEMETRY_MAX_TICKS) {
          window.clearInterval(teleTimer); teleTimer = 0;
          // 遥测到量自停时，采样环与出帧监听一起收掉：不让一个只用于观测的 rAF
          // 在揭幕结束后继续空转（那会把本来可以按需停帧的页面钉成持续出帧）。
          if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
          detachEngCounter();
          return;
        }
        telemetryTick();
      }, TELEMETRY_EVERY_MS);
    };

    const iframeLoadHandler = () => {
      setLoadProgress((p) => Math.max(p, 30));
      forwardViewerLogs();
      startTelemetry();
      subscribeCam();
      // ★ 竞态兜底：400ms / 1.5s 各补发一次（引擎自报事件也会补发）
      window.setTimeout(subscribeCam, 400);
      window.setTimeout(subscribeCam, 1500);
    };
    iframeRef.current?.addEventListener('load', iframeLoadHandler);

    // ★★ 2026-10-17 提速（用户诉求「从网格点开让 L1-L4 动态过程尽早出现」）：
    //   揭幕轮询**挂载即启动**，不再等 'viewer-loaded'（引擎 boot 完）/ first-frame（LOD）才开。
    //   旧链路：iframe 创建 → 引擎 boot 3.2s → viewer-loaded → 才开始轮询 → 再等最多 400ms 才揭幕；
    //   而四层 L1 可能就在这段窗口里起跑（被 viewer-loaded 的到达时机与 400ms 粒度双重推迟）。
    //   现在轮询从挂载那一刻就在盯引擎状态（readPhase/readReady 均有 try/catch + 未就绪继续下一拍），
    //   L1/coarseReady 一置位即被 120ms 粒度捕捉 ⇒ 揭幕紧贴在 L1 之后，不再有"信号已到但没人看"。
    //   ★ 两个 start* 内部都有「已启动则 return / 停止钩子链式合并」的幂等守卫，
    //     故下方 viewer-loaded / first-frame 分支里的同名调用不会开出第二条轮询。
    if (isLodContent) startOctreeReadyPoll();
    else if (wbNative) startPhasePoll();

    // 模拟进度：当真实进度长时间未更新时，缓慢递增，防止用户认为卡住
    let prevRealProgress = 0;
    progressTimer = window.setInterval(() => {
      if (lastRealProgress >= 100) return;
      // ★ 修复：3秒内进度增长<1% 即视为停滞（原逻辑要求严格相等 ===，微小更新绕过模拟）
      const delta = lastRealProgress - prevRealProgress;
      stalled = lastRealProgress === 0 || Math.abs(delta) < 1;
      prevRealProgress = lastRealProgress;
      if (stalled) {
        simulatedProgress = Math.min(simulatedProgress + 2, 92);
        // ★ 单调保护：避免模拟进度倒退（真实进度回到低值时不应倒退）
        setLoadProgress((p) => Math.max(p, simulatedProgress));
      } else {
        simulatedProgress = lastRealProgress;
      }
    }, 1000);

    // 超长时间未加载完成则提示用户（避免空等）
    // ★★ 2026-10-19 黑屏终修：下载仍活跃（viewer:progress 5s 内有上报）时**顺延**而非
    //   弹错误+强揭——大 .sog 慢网 >60s 是正常下载，此时揭=黑屏；进度停报才认定真超时。
    const armTimeoutTimer = () => {
      timeoutTimer = window.setTimeout(() => {
        if (!posterVisibleRef.current) return;
        if (loadAlive()) { armTimeoutTimer(); return; }
        setEngineError(t.showcase.timeoutError);
        // ★ 2026-10-12v：原实现只弹横幅**不撤海报** ⇒ 用户被海报永久挡住且无出路。
        //   这里同步强制揭幕（revealPoster 内部有幂等守卫，重复调用安全）。
        if (!posterFadingRef.current) revealPoster('timeout-60s');
      }, 60000);
    };
    armTimeoutTimer();

    // ★★ 2026-10-12v：**绝对兜底上限（无条件武装）**。
    //   此前兜底只挂在 `viewer:first-frame` 分支内 ⇒ 组合故障窗口：m27 未加载/注入
    //   失败 **且** first-frame 未到达（SOG 已有 74s 未到达的实测记录）⇒ 海报
    //   永不揭、60s 超时也只弹横幅。此定时器与内容类型无关，只做"最后出路"，
    //   不与既有揭幕逻辑竞争（revealPoster 幂等）。
    //   ★★ 2026-10-19 黑屏终修：硬顶不再是「到点必揭」——下载活跃时顺延再查。
    //     实测（探针 好八连/上海贵州路展馆）：.sog 整包 localhost 都要 ~17s，真机慢网
    //     >25s ⇒ 旧硬顶把海报揭到空画布上 = 用户实锤的黑屏。活跃判定与 60s 超时同源。
    const armHardTimer = (delay: number) => {
      hardTimer = window.setTimeout(() => {
        if (!posterVisibleRef.current || posterFadingRef.current) return;
        if (loadAlive()) { armHardTimer(PROGRESS_ALIVE_MS); return; }
        console.log('[Showcase] ⚠ 绝对兜底上限到达（' + POSTER_HARD_MAX_MS + 'ms）⇒ 强制揭开海报纸');
        revealPoster('hard-max');
      }, delay);
    };
    armHardTimer(POSTER_HARD_MAX_MS);

    window.addEventListener('message', handler);

    return () => {
      // ★ 退订引擎相机广播（省引擎每帧开销）
      if (camSubTimer) window.clearInterval(camSubTimer);
      try {
        iframeRef.current?.contentWindow?.postMessage({ type: 'camera:subscribe', enable: false }, '*');
      } catch { /* 忽略 */ }
      window.removeEventListener('message', handler);
      iframeRef.current?.removeEventListener('load', iframeLoadHandler);
      if (teleTimer) window.clearInterval(teleTimer);
      // ★ fps 采样环的收尾：父页 rAF 与引擎 postrender 监听都是本次为遥测加的只读观察者，
      //   离开这个模型必须一起摘掉，否则采样循环与监听器跨模型残留（残留监听还拿着旧 app）。
      if (rafId) cancelAnimationFrame(rafId);
      detachEngCounter();
      if (progressTimer) window.clearInterval(progressTimer);
      if (timeoutTimer) window.clearTimeout(timeoutTimer);
      if (settleTimer) window.clearTimeout(settleTimer);
      if (readyTimer) window.clearTimeout(readyTimer);
      if (hardTimer) window.clearTimeout(hardTimer);
      // ★ 2026-10-07：停掉流式「同源直查」轮询（避免跨模型残留定时器）
      pollStopRef.current?.();
      pollStopRef.current = null;
    };
  }, [engine, item.id, wbMode]);   // ★ wbMode：切换渲染模式 ⇒ iframe 重载 ⇒ 监听/海报逻辑按新模式重跑

  // ★ [已移除] 自动恢复上次保存的镜头 — 用户反馈每次打开模型自动恢复+弹提示反而体验不好
  //    （保存的镜头距离=6 对大场景太近，画面显糊；且反复弹 Toast 干扰操作）
  //    如需手动恢复，后续可加按钮触发 postMessage('restore-camera:...', '*')
  useEffect(() => {
    cameraRestoredRef.current = false;
  }, [item.id, engine]);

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
          setSaveMsg(formatMessage(t.showcase.saveEmpty, { bytes: dataUrl.length }));
          setTimeout(() => setSaveMsg(null), 3000);
          return;
        }

        try {
          // ★ 后端 camera_params 字段是 String，必须发 JSON 字符串（dict/对象在 SQLite/Postgres 中无法直接绑定到 String 列）
          // ★★ 2026-10-13 保存侧防污染：坏机位（自洽性崩坏）**不写库**，只存缩略图。
          //   DB 里的坏机位就是这里进来的（历史上引擎增量 bbox 漂移期保存）——壁炉的客厅
          //   camera_params d=121.2 vs |p−center|≈7 即为实证。判定口径与恢复侧一致。
          let cameraJson: string | null = pendingCameraRef.current
            ? (typeof pendingCameraRef.current === 'string'
                ? pendingCameraRef.current
                : JSON.stringify(pendingCameraRef.current))
            : null;
          // ★★ 2026-10-18 保存侧防污：近垂直(±78°)机位不写库——日晷实证 pitch=-86.4° 的
          //   瞬态位（auto-fit 动画中途/首帧默认位/切模式瞬间）被存下后，bbox 预取一旦失败
          //   即还原出「背对模型」画面=萎缩一团。只存缩略图、保留库里的旧好机位；加载侧
          //   saneSavedCam 已同步加 ±75° 钳制（双保险，阈值留 3° 带防边界抖动）。
          try {
              const _snap = typeof pendingCameraRef.current === 'string'
                  ? JSON.parse(pendingCameraRef.current)
                  : pendingCameraRef.current;
              const _pit = _snap?.angles?.[0] ?? _snap?.a?.[0];
              if (typeof _pit === 'number' && Math.abs(_pit) > 78) {
                  console.warn('[Showcase] ⚠️ 待保存机位俯仰近垂直（' + _pit.toFixed(1)
                      + '°）=瞬态坏位 ⇒ 不写 camera_params（仅存缩略图，保留旧机位）');
                  cameraJson = null;
              }
          } catch { /* 解析失败维持原逻辑（格式异常由加载侧兜底拦截） */ }
          // ★★ 2026-11-19 保存侧同步防污：与加载侧 `saneSavedCam` ⑤ 同一把尺子——
          //   枢纽距离 d 崩坏（d ≪ 相机到内容中心距离）的机位**不允许写库**，否则会把
          //   "仰望天空"的坏位持久化（用户实锤：保存后再次打开还是朝天空）。
          try {
              const _s2 = typeof pendingCameraRef.current === 'string'
                  ? JSON.parse(pendingCameraRef.current)
                  : pendingCameraRef.current;
              const _pos = _s2?.position;
              const _d = _s2?.distance;
              const _ctr = (fallbackCamera as { target?: number[] } | null)?.target;
              if (Array.isArray(_pos) && _pos.length >= 3 && typeof _d === 'number'
                  && Array.isArray(_ctr) && _ctr.length >= 3) {
                  const _camToCtr = Math.hypot(_pos[0] - _ctr[0], _pos[1] - _ctr[1], _pos[2] - _ctr[2]);
                  if (_d < 0.02 * Math.max(1, _camToCtr)) {
                      console.warn('[Showcase] ⚠️ 待保存机位枢纽距离崩坏（d=' + _d.toFixed(3)
                          + ', 相机↔内容中心=' + _camToCtr.toFixed(2) + 'm）⇒ 不写 camera_params（仅存缩略图）');
                      cameraJson = null;
                  }
              }
          } catch { /* 解析失败按原逻辑 */ }
          // ★★ 2026-10-17 修复「萎缩成一团」：保存侧**信任引擎回传的当前机位**（pendingCameraRef）。
          //   旧逻辑用 bbox 兜底机位（fallbackCamera，被飞点撑爆→d=268）做自洽校验，会把引擎正确的
          //   自动取景机位（艺术展 d=24.86）误判为"模型内部/过近"而丢弃，再回退写撑爆盒 → 把 bug 持久化。
          //   引擎回传的机位恒为有效（auto-fit 到 sceneBound 或用户当前视角），直接采用即可；
          //   即便偶发存到偏差机位，加载侧 saneSavedCam 仍会拦截并改走引擎自动取景，不会出坏画面。
          // ★★ 2026-10-16 兜底「海报保存了但镜头坐标没存」（用户实测参月陶艺 camera_params=NULL，
          //   下次打开无保存机位，bbox 预取再失败 ⇒ 引擎 auto-fit 飘移 ⇒「萎缩一团」）：
          //   引擎偶发不回 camera-saved（pendingCameraRef 空）⇒ cameraJson=null ⇒ 只存图。
          //   引擎偶发不回 camera-saved（pendingCameraRef 空）时**不再写撑爆 bbox 机位**（那会把 bug
          //   持久化）；改为只存缩略图、不写 camera_params——加载侧现已改为"无保存机位即走引擎
          //   sceneBound 自动取景"（d≈24.86 正确），不会回到旧的全量盒飘移。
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
          setSaveMsg(t.showcase.saveSaved);
        } catch (err: any) {
          savingRef.current = false;
          setSaveMsg(formatMessage(t.showcase.saveFailed, { msg: err?.message || t.showcase.saveFailedNet }));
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
          // ★ 2026-10-18：引擎回传了无引号键的非标 JSON（诚品实证的入库源头）⇒ 宽容解析后
          //   重新 stringify 成合法 JSON 再暂存；若宽容解析也失败才保留原串（加载侧兜底）。
          const loose = parseCameraParamsLoose(json);
          pendingCameraRef.current = loose ?? json;
          if (loose) console.warn('[Showcase] ⚠️ camera-saved 为非标 JSON（无引号键）⇒ 已归一为合法 JSON 再入库');
        }
        // ★ 不要在这里再发 capture-thumbnail！
        //   引擎的 doCapture() 是一次性把 camera-saved: 和 thumbnail-data: 都发完的，
        //   父页面只需被动等待 thumbnail-data: 即可。重新发 capture-thumbnail 会形成循环，
        //   导致引擎重复截图、thumbnail-data 多次到达，最终 success/fail 提示互相覆盖或丢失。
        return;
      }

      // 3. viewer 端截图失败 → 把错误信息显示给用户
      if (data.startsWith('thumbnail-error:')) {
        const errInfo = data.slice('thumbnail-error:'.length);
        savingRef.current = false;
        const hint =
          errInfo.includes('Security') ? t.showcase.capErrSecurity :
          errInfo.includes('canvas-not-found') ? t.showcase.capErrNotFound :
          errInfo.includes('canvas-not-sized') ? t.showcase.capErrNotSized :
          errInfo.includes('canvas-zero-size') ? t.showcase.capErrZeroSize :
          errInfo.includes('empty-data') ? t.showcase.capErrEmpty :
          errInfo.includes('solid-color') ? t.showcase.capErrSolid :
          errInfo.includes('app-not-ready') ? t.showcase.capErrNotReady :
          '';
        console.warn('[Showcase] 截图失败:', errInfo);
        setSaveMsg(formatMessage(t.showcase.saveCaptureFailed, { hint, info: errInfo.slice(0, 60) }));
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
    if (effEngine === 'iframe') {
      if (!is3DReady) {
        setSaveMsg(t.showcase.saveWaiting3D);
        setTimeout(() => setSaveMsg(null), 2000);
        return;
      }
      savingRef.current = true;
      pendingCameraRef.current = null;
      setSaveMsg(t.showcase.saveCapturing);
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current);
        saveTimeoutRef.current = null;
      }
      saveTimeoutRef.current = window.setTimeout(() => {
        if (savingRef.current) {
          savingRef.current = false;
          setSaveMsg(t.showcase.saveTimeout);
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
        setSaveMsg(t.showcase.saveCommError);
        setTimeout(() => setSaveMsg(null), 3000);
      }
      return;
    }

    // —— 静态 canvas 引擎：通过共享 viewer 直接截图（复用已加载实例）——
    if (!sli?.ready) {
      setSaveMsg(t.showcase.saveWaiting3D);
      setTimeout(() => setSaveMsg(null), 2000);
      return;
    }
    const h = sharedViewerRefs.current.get(item.id);
    if (!h) {
      setSaveMsg(t.showcase.saveViewerNotReady);
      setTimeout(() => setSaveMsg(null), 3000);
      return;
    }
    savingRef.current = true;
    setSaveMsg(t.showcase.saveCapturing);
    (async () => {
      try {
        const dataUrl = await h.capture();
        if (!dataUrl || dataUrl.length < 200) throw new Error(t.showcase.capEmptyMsg);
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
        setSaveMsg(t.showcase.saveSaved);
      } catch (err: any) {
        savingRef.current = false;
        setSaveMsg(t.showcase.saveFailed.replace('{{msg}}', err?.message || t.showcase.saveFailedNet));
      } finally {
        setTimeout(() => setSaveMsg(null), 3000);
      }
    })();
  }, [engine, is3DReady, sli, item.id, sharedViewerRefs, onThumbnailSaved]);

  // 引擎切换时重置，并同步 URL 参数，便于分享链接时直接指定引擎
  const handleEngineSwitch = (eid: EngineType) => {
    onEngineChange(eid);
    setIs3DReady(false);
    setPosterVisible(true);
    setPosterFading(false);
    setPosterDimmed(false);
    posterDimmedRef.current = false;
    setSpinnerVisible(true);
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

  /**
   * 体积徽标口径（2026-11-01）：走 LOD 通道时客户端下载的是**分级包**（lod_size_bytes），
   * 不是 DB 里的源包体积（实测丽水源 SOG 束 162.3MB / LOD 包 80.5MB）。以前两者共用一个
   * 数字，用户拿源体积去预估 LOD 的加载时长，结论必然偏。取不到分级包体积时回退源体积。
   */
  const lodSizeText = item.lodSizeBytes && item.lodSizeBytes > 0
    ? `${(item.lodSizeBytes / (1024 * 1024)).toFixed(1)}MB` : '';
  const sizeBadgeText = lodSizeText || fileSizeText;
  const sizeBadgeTitle = lodSizeText
    ? `分级流式包 ${lodSizeText}（按需取块，首屏只下载近处瓦片）；源包 ${fileSizeText}`
    : `模型文件体积 ${fileSizeText}`;

  return (
    <>
      {/* 遮罩层（点击关闭） */}
      <div className="sg-modal-overlay" onClick={onClose} />

      {/* 顶栏（高于卡片，但点击穿透到 iframe 不影响） */}
      <div className="sg-modal-expanded-bar" onClick={(e) => e.stopPropagation()}>
        <div className="sg-modal-bar-left">
          <span className="sg-modal-name">{item.name}</span>
          {item.isStreaming && (
            <span className="sg-modal-stream-tag" title={t.showcase.streamingModel}>
              <span className="showcase-stream-dot" /> STREAM
            </span>
          )}
          <span
            className="sg-modal-format-tag"
            style={{ background: badgeFormatColor(resolveActualFormat(item)) }}
          >
            {resolveActualFormat(item)}
          </span>
          <span className="sg-modal-meta" title={sizeBadgeTitle}>{sizeBadgeText}</span>
          {item.category && <span className="sg-modal-meta">· {labelCategory(item.category, modalLang)}</span>}
        </div>
        <div className="sg-modal-actions">
          {/* ★ 2026-11-28：删除右上角「重播」按钮。
              进入即演（wbentry=1）已经由引擎时间轴自动播放，重播与自动加载效果重复；
              保留只会占用顶栏并让用户以为必须手动点一下。 */}
          {/* 引擎快速切换 */}
          {ENGINE_OPTIONS.map((opt) => {
            // 仅展示「能渲染当前模型格式」的引擎按钮，避免手动误选导致空白/渲染失败：
            //   - 流式模型：仅 iframe / spark（threepipe 不支持流式）
            //   - 静态模型：按 ENGINE_CAN_RENDER 能力裁剪（3DGS/点云仅 iframe+spark；网格仅 spark+threepipe；iframe 不支持网格）
            //   - 未知/空格式：兜底允许 iframe / spark（安全引擎）
            const fmt = (item.format || '').toLowerCase();
            const canRender = item.isStreaming
              ? (opt.id === 'iframe' || opt.id === 'spark')
              : (fmt === '' || fmt === 'unknown')
                ? (opt.id === 'iframe' || opt.id === 'spark')
                : (ENGINE_CAN_RENDER[opt.id] || []).includes(fmt);
            if (!canRender) return null;
            return (
              <button
                key={opt.id}
                className={`sg-modal-engine-btn ${effEngine === opt.id ? 'active' : ''}`}
                onClick={() => handleEngineSwitch(opt.id)}
                title={ENGINE_DESC[opt.id] + ' | ' + t.showcase.supports + ': ' + opt.formats.join(', ')}
              >
                <span>{opt.icon}</span>
                <span>{opt.label}</span>
              </button>
            );
          })}
          {saveMsg && <span className="sg-modal-save-msg">{saveMsg}</span>}
          <button className="sg-modal-save-btn" onClick={handleSave} title={t.showcase.saveSnapshot}>
            📷
          </button>
          <button className="sg-modal-close-btn" onClick={onClose} title={t.showcase.closeEsc}>
            ✕
          </button>
        </div>
      </div>

      {/* 弹框主体（iframe 引擎时一直存在，canvas 引擎时切换） */}
      {effEngine === 'iframe' ? (
        <div className="sg-modal-viewer" onClick={(e) => e.stopPropagation()}>
          {/*
            ★ 海报占位：modal 覆盖显示（流式 + 静态都显示），让大文件加载期间用户能看到画面
              而不是纯黑屏。first-frame 时只藏 spinner，海报纸继续保留；ready 后再淡出，
              从而避免 first-frame 到真正可见帧之间的黑屏断层。
              流式 poster 由 viewer26 内部 #loadingWrap 处理（给 iframe 背景），
              我们这里再叠一层外层海报 + 加载遮罩，双重保险。
          */}
          {posterVisible && !engineError && (
            <div className={`sg-modal-poster ${posterDimmed ? 'sg-modal-poster--dimmed' : ''} ${posterFading ? 'sg-modal-poster--fading' : ''}`} style={{ pointerEvents: 'none' }}>{/* next 模式：海报不拦截鼠标 */}
              {item.thumbnailUrl ? (
                <>
                  <div className="poster-blurfill" style={{ backgroundImage: `url("${posterUrl}")` }} aria-hidden />
                  <img src={posterUrl} alt={item.name} className="sg-modal-poster-img" />
                </>
              ) : (
                <div className="sg-modal-poster-fallback">
                  <span className="sg-modal-poster-icon">🎬</span>
                  <span className="sg-modal-poster-name">{item.name}</span>
                </div>
              )}
              {refinePct !== null && (
                <div className="sg-modal-refine" aria-live="polite">
                  <span className="sg-modal-refine-text">{tf('正在细化')} {refinePct}%</span>
                  <span className="sg-modal-refine-bar"><i style={{ width: `${refinePct}%` }} /></span>
                </div>
              )}
            </div>
          )}
          {!deferLoad && (
          <iframe
            ref={iframeRef}
            src={iframeSrc}
            className="sg-modal-iframe"
            title={item.name}
            data-model-id={item.id}
            allow="autoplay; cross-origin-isolated; xr-spatial-tracking"
            // ★ 2026-11-06：iframe 会在 L1↔L4 / 重新揭幕时重载，引擎侧状态（含速度倍率）
            //   会回到官方默认 4 m/s。这里在每次 load 后把父页当前速度重发一次，
            //   保证"速度滑块"不会因为换层被悄悄打回 1×（用户口径：速度必须稳定可控）。
            onLoad={() => {
              try {
                sendCamSpeed(camSpeed);
              } catch { /* 引擎未就绪则忽略，1s 轮询/下次 load 会补 */ }
            }}
          />
          )}
          {/* ★ 四层颗粒预览层：盖在 iframe/poster 之上（z35），chips(z40) 仍在其上可见 */}
          {isGaussianPreview && (
            <div ref={previewHostRef} style={{ position: 'absolute', inset: 0, zIndex: 35 }} />
          )}
          {/* ★★ 事件代理层（方案 C）：终态由引擎渲染，交互由本层接管
               引擎原生四层模式下也需它（overlay 不挂载）→ 对高斯 iframe 模型始终渲染 */}
          {(effEngine === 'iframe' && isGaussianModel) && (
            <div ref={camProxyHostRef} style={{ position: 'absolute', inset: 0, zIndex: 36, pointerEvents: 'none' }} />
          )}
          {/* 加载中遮罩：first-frame 时即隐藏，海报纸继续占位避免黑屏。
              ★ 2026-09-30：iframe 引擎高斯路径（四层 wb=1 / 直接 wb=direct）**不再渲染进度条**——
                四层微尘→薄膜→写实（或 direct 的流式补块）本身就是替代进度条的观赏性加载特效，
                用户不该再盯着百分比干等；海报缩略图仅作防黑屏背板，first-frame 后 350ms 无缝淡出。 */}
          {spinnerVisible && !engineError && !(effEngine === 'iframe' && isGaussianModel) && (
            <div className="sg-modal-loading" style={isGaussianPreview ? { zIndex: 50 } : undefined}>
              <div className="sg-modal-loading-card">
                <span className="sg-modal-loading-percent">{Math.round(displayProgress)}%</span>
                <div className="sg-modal-loading-bar">
                  <div
                    className={`sg-modal-loading-progress ${displayProgress >= 99.5 ? 'sg-modal-loading-progress--complete' : ''}`}
                    style={{ width: `${displayProgress}%` }}
                  />
                </div>
              </div>
            </div>
          )}
          {/* ★ 渲染模式切换（仅 iframe 高斯模型）：四层渐进 L1→L4 ↔ 直接写实 L4。
              点击持久化 localStorage['wb:mode'] 并重载 iframe（wb 参数变化 ⇒ mods 分流）。
              ★ 2026-10-02 改为**图标按钮**（用户要求）：图标表达「可切换」的语义，文案仅保留
              英文技术标识 L1→L4 / L4 —— 零中文（与引擎页特效面板同一约定）。
              图标含义：L1→L4 = 三层堆叠（四层渐进）；L4 = 单个实心方块（直接写实）。 */}
          {/* VIEWER_OVERRIDE 时不显示 L1→L4：官方 1.29 不认 wb 参数，按钮无意义 */}
          {(effEngine === 'iframe' && isGaussianModel && !VIEWER_OVERRIDE) && (
            <button
              type="button"
              onClick={toggleWbMode}
              aria-label={wbMode === 'direct' ? 'Render mode: direct L4' : 'Render mode: progressive L1 to L4'}
              title={wbMode === 'direct' ? 'Render mode: direct L4 (native streaming) — click to switch' : 'Render mode: progressive L1→L4 — click to switch'}
              style={{
                position: 'absolute', top: 12, right: 12, zIndex: 45,
                display: 'flex', alignItems: 'center', gap: 6,
                padding: '5px 10px', borderRadius: 14, cursor: 'pointer',
                background: 'rgba(0,0,0,0.35)', color: 'rgba(255,255,255,0.9)',
                border: '1px solid rgba(255,255,255,0.22)', fontSize: 11, lineHeight: 1,
                letterSpacing: '0.3px', fontVariantNumeric: 'tabular-nums',
                backdropFilter: 'blur(6px)', pointerEvents: 'auto',
              }}
            >
              {wbMode === 'direct' ? (
                /* 单层实心：直接写实 L4 */
                <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true"
                  fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round">
                  <rect x="2.6" y="2.6" width="10.8" height="10.8" rx="2" fill="currentColor" fillOpacity="0.85" />
                </svg>
              ) : (
                /* 三层堆叠：四层渐进（由虚到实表示逐层填充） */
                <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true"
                  fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round">
                  <path d="M8 2.2 14 5.4 8 8.6 2 5.4Z" fillOpacity="0.85" fill="currentColor" stroke="none" />
                  <path d="M2 8 8 11.2 14 8" opacity="0.75" />
                  <path d="M2 10.7 8 13.9 14 10.7" opacity="0.45" />
                </svg>
              )}
              <span>{wbMode === 'direct' ? 'L4' : 'L1→L4'}</span>
            </button>
          )}

          {/* ★ 2026-11-21 用户裁决：删除右上角 ▶。四层重播已有面板内的「时长圆钮」
              （8s/15s/30s/auto，点击即 setDuration + 重播）这一既有入口，重复按钮无必要。 */}

          {/* ★ 2026-10-16 相机三模式竖排按钮（Orbit/Fly/Walk）：对齐官方 supersplat-viewer
              v1.37 三按钮。父页经 m12 消息通道（wb:set-camera-mode）驱动，与引擎零耦合。
              ★ v2（同日用户反馈）：① 位置从左侧移到右侧，吸附 iframe 内 m24 特效面板底边下方，
              与面板同列统一操控（面板高度动态测量，见 fxColTop 轮询）；② walk 无碰撞数据时
              直接不渲染（同官方 sse-hidden），而不是置灰 —— 避免用户点了一个永远无效的按钮。
              ★ v4：加 is3DReady 门控 —— 海报期（模型未渲染完）不显示相机按钮。
              修复用户观察的「海报期 2 个钮 → 渲染完变 3 个」的混乱过渡：海报期 m24 面板
              尚未挂载、列只能回落居中，等渲染完又跳到面板下方。现在海报一撤、列随面板
              一起出现，位置一次到位（面板在海报期内早已挂载并被轮询量好）。 */}
          {(effEngine === 'iframe' && is3DReady) && (() => {
            const MODES = [
              ['orbit', '环绕 Orbit'] as const,
              ['fly', '飞行 Fly'] as const,
              ['walk', '行走 Walk'] as const,
            ];
            return (
              <div
                ref={colRef}
                style={{
                  position: 'absolute', right: fxColRight != null ? fxColRight : 14,
                  top: fxColTop != null ? fxColTop : '50%',
                  transform: fxColTop != null ? 'none' : 'translateY(-50%)',
                  zIndex: 45, display: 'flex', flexDirection: 'column', gap: 10,
                  alignItems: 'center', pointerEvents: 'auto',
                }}
              >
                {/* walk 无碰撞数据 ⇒ 直接过滤掉（官方行为 sse-hidden），不渲染不可用的按钮 */}
                {MODES.filter(([mode]) => mode !== 'walk' || walkAllowed).map(([mode, label]) => {
                  const active = camMode === mode;
                  const sz = fxColBtnSize ?? 40;   // 与面板按钮同尺寸（38/44）
                  return (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => sendCamMode(mode)}
                      title={label}
                      aria-label={label}
                      style={{
                        width: sz, height: sz, borderRadius: '50%', cursor: 'pointer',
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                        background: active ? 'rgba(255,138,0,0.92)' : 'rgba(0,0,0,0.35)',
                        color: active ? '#fff' : 'rgba(255,255,255,0.85)',
                        border: '1px solid rgba(255,255,255,0.22)',
                        backdropFilter: 'blur(6px)', transition: 'all .18s',
                      }}
                    >
                      <svg width="20" height="20" viewBox="-2 -2 20 20" aria-hidden="true"
                        fill="currentColor" fillRule="evenodd" clipRule="evenodd">
                        {mode === 'orbit' && <path d="M4.44728 1.7561C6.14077 0.763957 8.53159 1.57857 10.4375 3.58357C12.75 3.02099 14.4585 3.40647 14.6491 4.73071C14.7831 5.66256 14.139 6.87994 12.9942 8.09008C13.7427 10.7586 13.2413 13.2551 11.5527 14.2444C9.85867 15.2369 7.46679 14.4208 5.56056 12.4143C3.34914 12.9521 1.691 12.6254 1.38412 11.4371L1.35092 11.2698C1.21678 10.3379 1.85972 9.11931 3.00457 7.90909C2.28693 5.34963 2.72037 2.94871 4.24741 1.88435L4.44728 1.7561ZM11.9889 9.03995C11.002 9.88136 9.79998 10.6808 8.47918 11.3303L8.13673 11.4937C7.70533 11.6942 7.28148 11.8681 6.8698 12.0172C7.32387 12.4287 7.79226 12.7587 8.25326 12.9983C9.39237 13.5903 10.3231 13.574 10.946 13.2092C11.5745 12.841 12.0613 12.0184 12.1263 10.7086C12.1518 10.1934 12.1065 9.62999 11.9889 9.03995ZM3.46225 9.20206C3.15128 9.5802 2.91825 9.93412 2.76238 10.2489C2.54363 10.6909 2.51958 10.967 2.53842 11.0985C2.54902 11.1721 2.56635 11.2146 2.67058 11.2763C2.81832 11.3636 3.12484 11.4626 3.6478 11.467C3.95641 11.4696 4.3074 11.4373 4.69402 11.3707C4.45655 11.0439 4.23084 10.6971 4.02215 10.3303C3.81017 9.95774 3.62416 9.58004 3.46225 9.20206ZM10.0358 4.9423C9.42018 5.13611 8.75205 5.40184 8.05014 5.74698C6.61265 6.45384 5.33887 7.34291 4.37175 8.24373C4.55213 8.73829 4.78227 9.2401 5.06511 9.73722C5.33995 10.2202 5.64271 10.6614 5.96355 11.0575C6.5793 10.8637 7.24782 10.5987 7.94988 10.2535C9.38732 9.54667 10.6605 8.65688 11.6276 7.7561C11.4473 7.26173 11.2176 6.76019 10.9349 6.26326C10.66 5.78001 10.3568 5.33855 10.0358 4.9423ZM7.74675 3.00219C6.60759 2.41015 5.67698 2.42644 5.05405 2.79126C4.42548 3.15953 3.93866 3.98199 3.87371 5.29191C3.84822 5.80668 3.89236 6.36967 4.00978 6.95922C4.91091 6.19088 5.9923 5.45862 7.17905 4.84269L7.52084 4.67016C8.07056 4.39986 8.6096 4.17089 9.12957 3.98266C8.67568 3.57138 8.20757 3.24172 7.74675 3.00219ZM12.3522 4.53344C12.0433 4.53086 11.6918 4.56177 11.3047 4.6285C11.5425 4.95566 11.7689 5.3029 11.9779 5.67016C12.1897 6.04255 12.3753 6.41999 12.5371 6.79777C12.8481 6.41965 13.0818 6.06635 13.2376 5.75154C13.4564 5.30973 13.4804 5.03352 13.4616 4.90193C13.451 4.82831 13.4337 4.7859 13.3294 4.7242C13.1817 4.63684 12.8753 4.53787 12.3522 4.53344Z" />}
                        {mode === 'fly' && <path d="M12 1.33337C13.4727 1.33337 14.6666 2.52728 14.6666 4.00004C14.6666 5.4728 13.4727 6.66671 12 6.66671C11.4931 6.66671 11.0194 6.52491 10.6159 6.27934L10.2721 6.62374C10.0345 6.86142 9.90102 7.18411 9.90102 7.52022V8.47986C9.90102 8.81597 10.0345 9.13866 10.2721 9.37634L10.6159 9.72009C11.0193 9.47463 11.4932 9.33337 12 9.33337C13.4727 9.33337 14.6666 10.5273 14.6666 12C14.6666 13.4728 13.4727 14.6667 12 14.6667C10.5272 14.6667 9.33331 13.4728 9.33331 12C9.33331 11.4932 9.47457 11.0194 9.72003 10.6159L9.37628 10.2722C9.1386 10.0345 8.81591 9.90108 8.4798 9.90108H7.52016C7.18405 9.90108 6.86136 10.0345 6.62368 10.2722L6.27928 10.6159C6.52485 11.0195 6.66665 11.4931 6.66665 12C6.66665 13.4728 5.47274 14.6667 3.99998 14.6667C2.52722 14.6667 1.33331 13.4728 1.33331 12C1.33331 10.5273 2.52722 9.33337 3.99998 9.33337C4.50658 9.33337 4.98008 9.47481 5.38344 9.72009L5.72784 9.37634C5.9655 9.13866 6.09894 8.81597 6.09894 8.47986V7.52022C6.09894 7.18411 5.9655 6.86142 5.72784 6.62374L5.38344 6.27934C4.98001 6.52473 4.5067 6.66671 3.99998 6.66671C2.52722 6.66671 1.33331 5.4728 1.33331 4.00004C1.33331 2.52728 2.52722 1.33337 3.99998 1.33337C5.47274 1.33337 6.66665 2.52728 6.66665 4.00004C6.66665 4.50676 6.52467 4.98008 6.27928 5.3835L6.62368 5.72791C6.86136 5.96556 7.18405 6.099 7.52016 6.099H8.4798C8.81591 6.099 9.1386 5.96556 9.37628 5.72791L9.72003 5.3835C9.47475 4.98014 9.33331 4.50664 9.33331 4.00004C9.33331 2.52728 10.5272 1.33337 12 1.33337ZM3.99998 10.3998C3.11632 10.3998 2.39972 11.1164 2.39972 12C2.39972 12.8837 3.11632 13.6003 3.99998 13.6003C4.88364 13.6003 5.60024 12.8837 5.60024 12C5.60024 11.7911 5.55917 11.5919 5.48631 11.4089L4.41469 12.4812C4.16723 12.7284 3.76625 12.7286 3.51886 12.4812C3.27147 12.2338 3.27158 11.8328 3.51886 11.5853L4.59047 10.5131C4.40769 10.4404 4.20862 10.3998 3.99998 10.3998ZM12 10.3998C11.7911 10.3998 11.5918 10.4403 11.4088 10.5131L12.4811 11.5853C12.7284 11.8328 12.7285 12.2338 12.4811 12.4812C12.2337 12.7286 11.8327 12.7284 11.5853 12.4812L10.513 11.4089C10.4402 11.5918 10.3997 11.7912 10.3997 12C10.3997 12.8837 11.1163 13.6003 12 13.6003C12.8836 13.6003 13.6002 12.8837 13.6002 12C13.6002 11.1164 12.8836 10.3998 12 10.3998ZM3.99998 2.39978C3.11632 2.39978 2.39972 3.11639 2.39972 4.00004C2.39972 4.8837 3.11632 5.6003 3.99998 5.6003C4.20871 5.6003 4.40763 5.55909 4.59047 5.48637L3.51886 4.41475C3.27158 4.16729 3.27147 3.76631 3.51886 3.51892C3.76625 3.27153 4.16723 3.27164 4.41469 3.51892L5.48631 4.59054C5.55903 4.40769 5.60024 4.20877 5.60024 4.00004C5.60024 3.11639 4.88364 2.39978 3.99998 2.39978ZM12 2.39978C11.1163 2.39978 10.3997 3.11639 10.3997 4.00004C10.3997 4.20868 10.4403 4.40775 10.513 4.59054L11.5853 3.51892C11.8327 3.27164 12.2337 3.27153 12.4811 3.51892C12.7285 3.76631 12.7284 4.16729 12.4811 4.41475L11.4088 5.48637C11.5918 5.55923 11.791 5.6003 12 5.6003C12.8836 5.6003 13.6002 4.8837 13.6002 4.00004C13.6002 3.11639 12.8836 2.39978 12 2.39978Z" />}
                        {mode === 'walk' && <path d="M9.75 2a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 0 1 3.5 0zM5.25 4.75h5.5v4.5h-.5v5h-2v-5h-.5v5h-2v-5h-.5z" />}
                      </svg>
                    </button>
                  );
                })}
                {/* ★ 2026-10-31 速度控制（三模式共用）：官方 walk/fly 是 4 m/s 定值，
                    orbit 由输入增量缩放；0.25~4 倍，默认 1。竖排滑条与按钮同列不占宽度。 */}
                <div style={{
                  display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4,
                  padding: '6px 0 2px', pointerEvents: 'auto',
                }}>
                  <input
                    type="range" min={0.25} max={4} step={0.25} value={camSpeed}
                    onChange={(e) => setCamSpeed(Number(e.target.value))}
                    aria-label={tf('移动速度')}
                    title={`移动速度 ${camSpeed}×`}
                    style={{
                      writingMode: 'vertical-lr', direction: 'rtl',
                      width: 18, height: 92, accentColor: '#ff8a00', cursor: 'pointer',
                      background: 'transparent',
                    }}
                  />
                  <span style={{
                    fontSize: 10, lineHeight: 1, color: 'rgba(255,255,255,0.85)',
                    textShadow: '0 1px 2px rgba(0,0,0,0.6)', userSelect: 'none',
                  }}>{camSpeed}×</span>
                </div>
              </div>
            );
          })()}
        </div>
      ) : null /* 静态 canvas 模型的 3D 由父级常驻 static-layer 渲染（单实例复用，零重载） */}

      {/* ★ 渐进加载阶段指示（仅 Spark 内核 onStage 触发；iframe 引擎不触发 → 不显示，海报/精度条照常） */}
      {!is3DReady && !engineError && stage !== 'idle' && (
        <div
          style={{
            position: 'absolute', top: 56, left: '50%', transform: 'translateX(-50%)',
            display: 'flex', gap: 8, zIndex: 40, pointerEvents: 'none',
          }}
        >
          {(['parsing', 'skeleton', 'filling', 'ready'] as const).map((s) => {
            const order = { idle: 0, parsing: 1, skeleton: 2, filling: 3, ready: 4 } as const;
            const reached = stage === s;
            const active = order[stage] >= order[s];
            const label = s === 'parsing' ? '解析' : s === 'skeleton' ? '骨架剪影' : s === 'filling' ? '写实填充' : '完成';
            return (
              <span
                key={s}
                style={{
                  padding: '4px 11px', borderRadius: 999, fontSize: 12, fontWeight: 600,
                  background: reached ? 'rgba(64,156,255,0.92)' : active ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.06)',
                  color: active ? '#fff' : 'rgba(255,255,255,0.5)',
                  border: '1px solid rgba(255,255,255,0.14)', transition: 'all .25s',
                }}
              >
                {label}
              </span>
            );
          })}
        </div>
      )}

      {/* 底部元数据栏 */}
      <div className="sg-modal-footer" onClick={(e) => e.stopPropagation()}>
        <span className="sg-modal-footer-item">
          📦 {resolveActualFormat(item)} · {sizeBadgeText}
        </span>
        {item.isStreaming && (
          <span className="sg-modal-footer-item">
            <span className="showcase-stream-dot" /> {t.showcase.streamPlayback}
          </span>
        )}
        {lodNotice && (
          <span
            className="sg-modal-footer-item"
            title={lodNotice === 'no-webgpu'
              ? '当前设备/浏览器没有可用的 WebGPU：分级流式（LOD）本应走 WebGPU，画面可能只显示局部瓦片。'
              : '已按 LOD 格式请求 WebGPU，但引擎实际回落到 WebGL2（本机实测：Dawn 的 D3D12 后端起不来，dxil.dll 打不开）。分级流式在 WebGL2 上只能吃 CPU 排序，移动帧率约 30–40fps，且图案/特效类 WGSL 注入不可用。'}
          >
            ⚠️ {lodNotice === 'no-webgpu' ? '无 WebGPU' : 'WebGL2 兼容渲染'}
          </span>
        )}
        {item.category && <span className="sg-modal-footer-item">🏷️ {labelCategory(item.category, modalLang)}</span>}
        {item.engineHint && (
          <span className="sg-modal-footer-item">
            🎯 {t.showcase.recommendEngine} {ENGINE_OPTIONS.find((e) => e.id === item.engineHint)?.label || item.engineHint}
          </span>
        )}
        <span className="sg-modal-footer-item sg-modal-footer-engine">
          {t.showcase.currentEngine}: {ENGINE_OPTIONS.find((e) => e.id === engine)?.icon} {engine.toUpperCase()}
        </span>
        {/* ★ 第 22 轮：分享按钮（与 Gallery 对齐） */}
        <button
          className="sg-share-btn"
          onClick={() => setShareOpen(true)}
          title={modalLang === 'zh-CN' ? '分享作品' : 'Share'}
        >
          🔗 {modalLang === 'zh-CN' ? '分享' : 'Share'}
        </button>
      </div>

      {/* ★ 分享弹窗 */}
      {shareOpen && (
        <ShareModal
          modelName={item.name}
          modelId={item.id}
          onClose={() => setShareOpen(false)}
          isZh={modalLang === 'zh-CN'}
          published={!!(item as any).published}
        />
      )}
    </>
  );
}

// ─── 主页面 ───
interface ShowcasePageProps {
  /** ★ v3.1: 实验模式 — 'sog-lab' 时显示全屏 iframe + 模型切换列表（内嵌，不跳转） */
  mode?: string;
  /**
   * ★ v3.4: 后台 nav_menu.config 完整透传，控制 SOG 实验室的整页布局属性：
   *   gallery_layout : 网格列数（grid-3x2 / grid-4x2 ...）
   *   card_height    : 卡片高度 px（默认 260）
   *   show_poster    : 是否显示海报模糊占位（默认 true）
   *   hover_load     : 悬浮才加载 iframe（默认 true，避免多 WebGL 同开卡死）
   *   hover_preview  : 悬浮自动预览（默认 true）
   */
  labConfig?: Record<string, any>;
  /** 菜单级引擎版本选配（LegacyPage.menuEngine），驱动后台版本生效 */
  menuEngine?: NavEngineConfig | null;
  /** 菜单 id：L1-L4 特效档案的菜单级覆盖解析 */
  menuId?: string;
  /** 后台页面配置透传（默认网格模式下读取 gallery_layout / card_height / gap 等） */
  pageConfig?: Record<string, any>;
}

// ★ SOG 实验模型列表（与 streamed-sog/index.html 的 <select> 保持一致）
type SogLabModelItem = { id: string; name: string; content: string; isStreamed: boolean; thumbnail?: string; fileSize?: number };
const SOG_LAB_MODELS: SogLabModelItem[] = [
  { id: '22602c8d', name: '大模型 · 1000万点 (单级SOG)', content: '/supersplat-models/22602c8d/meta.json', isStreamed: false },
  { id: '651571cf', name: '鲲鹏展翅 · 884万点 (单级SOG)', content: '/supersplat-models/651571cf/meta.json', isStreamed: false },
  { id: '8c77631c', name: '石头绿植园 · 500万点 (单级SOG)', content: '/supersplat-models/8c77631c/meta.json', isStreamed: false },
  { id: '30269d18', name: '官方同款悟空 · 192万点 (单级SOG)', content: '/supersplat-models/30269d18/meta.json', isStreamed: false },
  { id: '05f8e1af', name: 'Streamed SOG · 28万点 (octree流式)', content: '/supersplat-models/05f8e1af/lod-meta.json', isStreamed: true },
];

// ★ 每个模型的相机参数（来自数据库 camera_params，避免加载期 bbox fit 导致跳变）
const SOG_LAB_CAMERAS: Record<string, any> = {
  '22602c8d': { position: [19.398344811696028, 4.892571172606158, -14.881895506925174], angles: [-5.783126588452269, 146.78665775519949, 0], distance: 17.754803193366033, fov: 75, mode: 'fly' },
  '651571cf': { position: [-0.16484865434028234, 1.7534319361860145, 1.2378178733578302], angles: [-5.013844985444825, -3.6901316052305932, 0], distance: 2.4667242048224347, fov: 75, mode: 'orbit' },
  '8c77631c': { position: [6.443031814060959, 6.751208708556345, -11.36827005211412], angles: [-23.804522082813257, 151.93321074470285, 0], distance: 18.67713108924179, fov: 75, mode: 'fly' },
  '30269d18': { position: [1.82, 0.17, 1.76], target: [0.017, -0.732, -0.043], fov: 55 },
  '05f8e1af': { position: [4.495922484148284, 4.209067179094752, 3.7249490378211], angles: [-19.57076194783875, 48.23999633789061, 0], distance: 6.002812168653186, fov: 75, mode: 'orbit' },
};

export function ShowcasePage({ mode, labConfig, menuEngine = null, menuId = '', pageConfig }: ShowcasePageProps) {
  const { t, language } = useTranslation();
  // ★ SOG 实验模式：独立全屏 iframe 渲染（不加载模型网格）
  if (mode === 'sog-lab') {
    return <SogLabView config={labConfig} menuEngine={menuEngine} />;
  }
  const [models, setModels] = useState<CardItem[]>([]);
  // ★★ 2026-10-13：库内 199 条（approved 189），而后端 page_size 上限 100 ⇒ 单次请求取不全
  //   （页面"共 100 个"是上限截断）。改滚动分页：PC 24/页、移动 12/页，滚动到底再取下一页。
  const [modelsTotal, setModelsTotal] = useState(0);
  const [modelsHasMore, setModelsHasMore] = useState(true);
  const [modelsLoadingMore, setModelsLoadingMore] = useState(false);
  const modelsPageRef = useRef(1);
  const gridSentinelRef = useRef<HTMLDivElement | null>(null);
  const [loading, setLoading] = useState(true);
  const [modelsLoadError, setModelsLoadError] = useState(false);   // 连续重试仍失败 ⇒ 显示手动重试
  const [previewItem, setPreviewItem] = useState<CardItem | null>(null);
  // ★★ 2026-11-24 静态预览层的海报也取最新（与弹框同源，不改 iframe URL）
  const [previewPosterUrl, setPreviewPosterUrl] = useState<string | undefined>(undefined);
  // ★★ 2026-11-24：开启时先取快照再挂 iframe —— streaming 模型在瓦片重建后会重新应用 URL 里的机位，
  //   后补的 restore-camera 会被覆盖（实测 dFresh=1.5）⇒ 必须让 URL 本身带最新值。
  const [previewCamReady, setPreviewCamReady] = useState(true);
  const openSeqRef = useRef(0);
  const handlePosterRefreshed = useCallback((url: string) => setPreviewPosterUrl(url), []);
  // ★ 每次打开弹窗递增的 nonce：作为 ModelPreviewModal 的 key，强制完整重挂载。
  //   否则同模型二次打开若复用上次 React 子树，海报状态残留为「已揭开(false)」→ 重加载期间无海报黑屏。
  const [openNonce, setOpenNonce] = useState(0);
  // ── 静态模型共享单实例（悬停预加载 + createPortal 复用，与 Gallery 一致）──
  const [previewEngine, setPreviewEngine] = useState<EngineType>('iframe');
  const gridSlotRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const modalSlotRef = useRef<HTMLDivElement>(null);
  const sharedViewerRefs = useRef<Map<string, ShowcaseStaticViewerHandle>>(new Map());
  const [preloadIds, setPreloadIds] = useState<Set<string>>(new Set());
  const [staticLoad, setStaticLoad] = useState<Record<string, { progress: number; ready: boolean; error: string | null }>>({});
  // ★ 记录哪些预加载的静态模型已经真正 ready，hover 时 thumbnail 保持到 ready 后再淡出，避免黑屏
  const [readyItemIds, setReadyItemIds] = useState<Set<string>>(new Set());
  // ★ 渐进加载阶段（Spark 内核 onStage 经 ShowcaseStaticViewer.onStageChange 上报；iframe 引擎不触发 → 不显示 chips）
  const [stage, setStage] = useState<ProgressiveStage>('idle');

  // ★ 根据后台 pageConfig.gallery_layout 计算网格列数（grid-NxM → repeat(N, 1fr)）
  const gridStyle = useMemo(() => {
    const layoutKey = pageConfig?.gallery_layout;
    if (typeof layoutKey !== 'string' || !layoutKey.startsWith('grid-')) return undefined;
    const match = layoutKey.match(/^grid-(\d+)x\d+$/);
    const columns = match ? parseInt(match[1], 10) : 0;
    if (!columns || columns < 1) return undefined;
    return {
      gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
      gap: pageConfig?.gap != null ? `${pageConfig.gap}px` : undefined,
    } as React.CSSProperties;
  }, [pageConfig?.gallery_layout, pageConfig?.gap]);

  const cardPreviewHeight = pageConfig?.card_height ? `${pageConfig.card_height}px` : undefined;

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
  // Spark GLB 的 ready 事件可能漏 ⇒ 静态非 iframe 海报 1.8s 自动退场，避免盖住 canvas/拦截拖拽。
  const [staticPosterRetired, setStaticPosterRetired] = useState(false);
  useEffect(() => {
    setStaticPosterRetired(false);
    if (!openStaticId) return;
    const model = models.find((m) => m.id === openStaticId);
    if (!model || model.isStreaming || previewEngine === 'iframe') return;
    const t = window.setTimeout(() => setStaticPosterRetired(true), 1800);
    return () => window.clearTimeout(t);
  }, [openStaticId, previewEngine, models]);
  const showStaticLayer = !!previewItem && !previewItem.isStreaming && previewEngine !== 'iframe';
  const [category, setCategory] = useState('all');
  const [categories, setCategories] = useState<string[]>(['all']);
  const [deviceTier, setDeviceTier] = useState<DeviceTier>('medium');
  const [preferredEngine, setPreferredEngine] = useState<EngineType>('iframe');
  // ★ 留空动态绑定：挂载时解析后台全局 stable 引擎，作为 selectShowcaseEngine 第 5 步默认来源
  const [globalEngine, setGlobalEngine] = useState<EngineType | null>(null);

  // ★ 首页标签过滤状态
  const [selectedTagName, setSelectedTagName] = useState<string | null>(null);

  // ─── 设备检测 + 引擎选择 ───
  useEffect(() => {
    const tier = detectDeviceTier();
    setDeviceTier(tier);
    const engines = getEnginesForDevice(tier);
    if (engines.length > 0) {
      setPreferredEngine(engines[0].id);
    }
  }, []);

  // ★ 留空动态绑定：挂载即解析后台全局 stable 引擎（render_engines 表），
  //   结果写入 globalEngine，供 selectShowcaseEngine 第 5 步跟随后台策略。
  //   同时预热 resolveViewer 内部缓存，与 iframe 路径（resolveViewer）保持同一真源。
  useEffect(() => {
    let alive = true;
    resolveViewer({ relativePath: true })
      .then((res) => {
        if (alive) setGlobalEngine(mapEngineKindToEngineType(res.engineType));
      })
      .catch(() => { /* 离线/后端缺数据：保持 null，回落硬编码默认 */ });
    return () => { alive = false; };
  }, []);

  // ─── 获取模型数据（★ 2026-10-13：滚动分页，page_size=100 上限会截断库内 199 条）───
  // ★ 2026-10-30 连续失败计数：失败时 hasMore 保持 true，而补页 effect 的 onScroll()
  //   在列表不满一屏时**立即**再取下一页 ⇒ 首页一失败就无限自增页码（实测刷到 page=1047
  //   全 502，页面恒显示「暂无模型」）。连错 3 次收敛，别再自己把自己打死。
  const gridFailRef = useRef(0);
  const loadModelsPage = useCallback(async (pageNo: number, append: boolean) => {
    (async () => {
      try {
        // ★ 2026-11-21 首屏失败重试：服务刚启动/代理冷启时首个请求可能失败，
        //   旧实现只 warn + loading=false ⇒ 页面停在「0 个」且永不恢复。
        if (!append) { setLoading(true); setModelsLoadError(false); }
        if (append) setModelsLoadingMore(true);
        const resp = await fetch(`/api/v1/models/public?page=${pageNo}&page_size=${GRID_PAGE_SIZE}`);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = await resp.json();
        const items: any[] = data?.data || [];
        gridFailRef.current = 0;

        const cats = new Set<string>(['all']);
        items.forEach((m: any) => m.category && cats.add(m.category));
        setCategories([...cats]);

        const mapped: CardItem[] = items.map((m: any) => {
          const streamUrl = m.stream_url || '';
          const modelUrl = m.model_url || '';
          // ★ 2026-11-22 原生 SOG 对照（?rawpref=1）：LOD 包比 raw 大、raw 为 .sog 时
          //   用 raw quad 直出（同机位更清晰、总流量更小）。默认关，避免改变既有 LOD 路线。
          const rawPref = /[?&]rawpref=1\b/.test(location.search);
          const rawFallback = String(m.model_url_fallback || '');
          const useRaw = rawPref && /\.sog$/i.test(rawFallback);
          const resolvedUrl = useRaw ? rawFallback : resolveModelUrl(streamUrl, modelUrl);
          const effectiveStreamUrl = useRaw ? '' : streamUrl;
          const fmt = detectModelFormat(resolvedUrl, m.format);
          const size = m.file_size;
            // ★ 流式检测：has_streaming 标志 或 streamUrl 指向 meta.json
            const hasStreamingFlag = !!m.has_streaming;
            const isStreaming = useRaw ? false : (hasStreamingFlag || !!streamUrl);
            // ★ 相机参数（上次保存的视角）
            const cameraParams = cameraParamString(m.camera_params) || undefined;
            // ★ 模型方向校正（来自 metadata_json.renderConfig.modelTransform）
            //   ★ 2026-09-23 修复倒立根因之一：原实现假设 metadata_json 是**对象**且键名固定
            //   camelCase——后端常见**字符串 JSON**（及 snake 双键）时静默丢失 transform，
            //   viewer26 拿不到参数 → 落回硬编码 180° 翻转 → 倒立（同模型 gallery 正常）。
            //   现在对齐 Gallery 的宽容语义：字符串解析 + renderConfig/render_config 双键 +
            //   modelTransform/model_transform 双键 + scale 标量→三元组。
            const meta: Record<string, any> = (() => {
              const raw = m.metadata_json;
              if (typeof raw === 'string') {
                try { return JSON.parse(raw) || {}; } catch { return {}; }
              }
              return raw && typeof raw === 'object' ? raw : {};
            })();
            const renderConfig = (meta.renderConfig || meta.render_config || {}) as RenderConfig;
            const rcMt: any = (renderConfig as any).modelTransform ?? (renderConfig as any).model_transform;
            const modelTransform: ModelTransformParams | undefined = (() => {
              if (!rcMt || typeof rcMt !== 'object') return undefined;
              const pos = Array.isArray(rcMt.position) && rcMt.position.length === 3
                ? (rcMt.position.map(Number) as [number, number, number]) : undefined;
              const rot = Array.isArray(rcMt.rotation) && rcMt.rotation.length === 3
                ? (rcMt.rotation.map(Number) as [number, number, number]) : undefined;
              let scale: [number, number, number] | undefined;
              if (typeof rcMt.scale === 'number' && Number.isFinite(rcMt.scale)) {
                scale = [rcMt.scale, rcMt.scale, rcMt.scale];
              } else if (Array.isArray(rcMt.scale) && rcMt.scale.length === 3) {
                scale = rcMt.scale.map(Number) as [number, number, number];
              }
              if (!pos && !rot && !scale) return undefined;
              return { position: pos, rotation: rot, scale } as ModelTransformParams;
            })();
            // ★ 产品标签（优先 product_tags 字段，回退 metadata_json.products）
            const rawTags = m.product_tags || meta.products || [];
            const products = Array.isArray(rawTags) ? rawTags.map((t: any) => ({
              nameZh: t.nameZh || t.name_zh || t.name || '',
              nameEn: t.nameEn || t.name_en || '',
              color: t.color || '#22c55e',
            })).filter((p: any) => p.nameZh.trim() > 0) : [];  // ★ 过滤掉空名称标签

            // ★ LOD 标志：后端 stream_format 列优先，回退 metadata_json.stream_format；
            //    has_lod 由列表端点稳定返回（无需后端重新发布），作为 LOD 通道主信号。
            const streamFormat = (m.stream_format ?? meta.stream_format) as string | undefined;
            const hasLod = !!m.has_lod;

            return {
              id: m.id,
              name: m.name || m.display_name || 'unnamed',
              modelUrl: resolvedUrl,
              streamUrl: effectiveStreamUrl,
              format: fmt,
              formatLabel: getFormatLabel(fmt),
              thumbnailUrl: m.thumbnail_url,
              category: m.category,
              fileSize: size,
              lodSizeBytes: m.lod_size_bytes || undefined,
              engineHint: selectShowcaseEngine(
                { id: m.id, isStreaming, streamUrl: effectiveStreamUrl, format: fmt, fileSize: size, streamFormat, hasLod } as CardItem,
                preferredEngine,
                deviceTier,
                menuEngine,
                globalEngine
              ),
              isStreaming,
              hasStreamingFlag,
              streamFormat,
              hasLod,
              description: m.description,
              createdAt: m.created_at,
              cameraParams,
              modelTransform,
              // ★ 碰撞体（行走模式）：后端仅在磁盘上真有 scene.voxel.json/.bin 时才下发
              collisionUrl: m.collision_url || undefined,
              collisionWalkOk: (m as any)?.collision_meta?.walk_ok ?? undefined,
              products,
            };
        });

        // ★ 分页合并按 id 去重：后端在翻页间隙有增删/排序变动时，同一模型可能出现在
        //   相邻两页 ⇒ React 重复 key 警告 + 卡片重复渲染（控制台 "same key" 报错根因）。
        setModels((prev) => {
          if (!append) return mapped;
          const seen = new Set(prev.map((m) => m.id));
          return [...prev, ...mapped.filter((m) => !seen.has(m.id))];
        });
        // ★ 真实总数（后端 total）：页面"共 N 个"用真实库内数量，而非本批长度
        const totalN = Number(data?.total || 0);
        if (totalN) setModelsTotal(totalN);
        setModelsHasMore(!totalN || pageNo * GRID_PAGE_SIZE < totalN);
      } catch (e) {
        const n = ++gridFailRef.current;
        if (n < 5) {
          // 0.6s / 1.2s / 2.4s / 4s：覆盖后端冷启动（uvicorn 预热 + 首查）
          const delay = Math.min(4000, 600 * Math.pow(2, n - 1));
          console.warn('[Showcase] 获取模型失败，' + delay + 'ms 后重试（' + n + '/5）:', e);
          window.setTimeout(() => { try { loadModelsPage(pageNo, append); } catch { /* ignore */ } }, delay);
          setLoading(!append ? true : false);
          setModelsLoadingMore(false);
          return;
        }
        console.warn('[Showcase] 获取模型连续失败 5 次，停止自动重试（显示手动重试）:', e);
        setModelsHasMore(false);
        setModelsLoadError(true);
      } finally {
        setLoading(false);
        setModelsLoadingMore(false);
      }
    })();
  }, [deviceTier, preferredEngine, menuEngine]);

  // 首屏
  useEffect(() => {
    modelsPageRef.current = 1;
    setModelsHasMore(true);
    loadModelsPage(1, false);
  }, [loadModelsPage]);

  // ★ 滚动分页：监听滚动（页面滚动容器是 .app-main，不是 body ⇒ window 滚动监听不够），
  //   距底 800px 即预取下一页；首屏若一屏放不满（大屏/小卡片）自动补页，避免"看着没了却不加载"。
  useEffect(() => {
    if (!modelsHasMore || modelsLoadingMore) return;
    const loadNext = () => {
      const next = modelsPageRef.current + 1;
      modelsPageRef.current = next;
      loadModelsPage(next, true);
    };
    const onScroll = () => {
      const main = document.querySelector('.app-main') as HTMLElement | null;
      const el = main || (document.scrollingElement as HTMLElement | null) || document.documentElement;
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - 800) loadNext();
    };
    const main = document.querySelector('.app-main');
    window.addEventListener('scroll', onScroll, { passive: true });
    main?.addEventListener('scroll', onScroll, { passive: true });
    onScroll();                       // 首屏即时判别（大屏一次补满首屏可见区）
    return () => {
      window.removeEventListener('scroll', onScroll);
      main?.removeEventListener('scroll', onScroll);
    };
  }, [modelsHasMore, modelsLoadingMore, loadModelsPage]);

  // ★ 流式 + 静态分类统计（总数取后端 total：真实库内数量，而非已加载条数）
  const stats = useMemo(() => {
    const streaming = models.filter((m) => m.isStreaming).length;
    const static_ = models.length - streaming;
    return { total: modelsTotal || models.length, streaming, static: static_, loaded: models.length };
  }, [models, modelsTotal]);

  // ★ 从所有模型中提取唯一产品标签（用于首页筛选栏）
  const allProductTags = useMemo(() => {
    const tagMap = new Map<string, { nameZh: string; color: string; count: number }>();
    models.forEach((m) => {
      (m.products || []).forEach((p) => {
        if (p.nameZh) {
          const existing = tagMap.get(p.nameZh);
          if (existing) { existing.count++; }
          else { tagMap.set(p.nameZh, { nameZh: p.nameZh, color: p.color || '#22c55e', count: 1 }); }
        }
      });
    });
    // 按使用频次降序排列
    return [...tagMap.values()].sort((a, b) => b.count - a.count);
  }, [models]);

  const filtered = useMemo(() => {
    let base = category === 'all'
      ? models
      : category === 'streaming'
        ? models.filter((m) => m.isStreaming)
        : category === 'static'
          ? models.filter((m) => !m.isStreaming)
          : models.filter((m) => m.category === category);
    // ★ 标签过滤：若选中了标签，只显示包含该标签的模型
    if (selectedTagName) {
      base = base.filter((m) =>
        (m.products || []).some((p) => p.nameZh === selectedTagName)
      );
    }
    return base;
  }, [models, category, selectedTagName]);

  // ★ 模态框打开/关闭
  const handleOpen = useCallback((item: CardItem) => {
    setPreviewItem(item);
    // ★ 先不显示列表旧海报（避免闪一下旧图）；快照 350ms 内未回来再回退到列表值
    setPreviewPosterUrl(undefined);
    window.setTimeout(() => { setPreviewPosterUrl((cur) => cur ?? item.thumbnailUrl); }, 350);
    // ★★ 最新机位先取快照（≤600ms），期间不挂 iframe；取到就写进 previewItem.cameraParams ⇒ URL 即最新
    const seq = ++openSeqRef.current;
    setPreviewCamReady(false);
    const compiler = () => { if (seq === openSeqRef.current) setPreviewCamReady(true); };
    const cap = window.setTimeout(compiler, 600);
    fetch(`/api/v1/models/${encodeURIComponent(item.id)}/snapshot`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((sn) => {
        if (seq !== openSeqRef.current || !sn) return;
        const fresh = typeof sn.camera_params === 'string' ? sn.camera_params : '';
        if (fresh && fresh !== item.cameraParams) {
          setPreviewItem((prev) => (prev && prev.id === item.id ? { ...prev, cameraParams: fresh } : prev));
          // 回写列表（不依赖后定义的 handleCamRefreshed，避免 TDZ）
          setModels((prev) => prev.map((m) => {
            if (m.id !== item.id) return m;
            const next = { ...m, cameraParams: fresh } as typeof m;
            const th = typeof sn.thumbnail_url === 'string' ? sn.thumbnail_url : '';
            if (th) {
              next.thumbnailUrl = th + (th.includes('?') ? '&' : '?') + 't=' + Date.now();
              next.thumbnailVersion = (m.thumbnailVersion || 0) + 1;
            }
            return next;
          }));
        }
      })
      .catch(() => { /* 快照不可用 ⇒ 用列表值（零回归） */ })
      .finally(() => { window.clearTimeout(cap); compiler(); });
    setOpenNonce((n) => n + 1);
    setPreviewEngine(selectShowcaseEngine(item, preferredEngine, deviceTier, menuEngine, globalEngine));
    document.body.style.overflow = 'hidden';
  }, [preferredEngine, deviceTier, menuEngine]);

  const handleClose = useCallback(() => {
    setPreviewItem(null);
    setPreviewPosterUrl(undefined);
    // ★ 重置引擎状态：关闭弹窗后 previewEngine 必须清空，
    //   否则下次打开其他模型时会错误继承上次模型的引擎选择（如 SPZ→spark 残留到 PLY）
    setPreviewEngine('iframe');
    document.body.style.overflow = '';
    // ★ 关闭时清空全局加载进度，避免下次打开别的模型时残留旧值
    try { (window as any).__lastViewerProgress = 0; } catch {}
  }, []);

  // ★ modal 截图成功 → 立即更新列表卡片的海报 + 同步记录相机参数
  //    下次再打开同一模型时，modal 会用这个 cameraParams 还原到拍摄时的镜头
  // ★★ 2026-11-24：快照取到比列表更新的机位 ⇒ 回写列表（下次打开/其它入口用最新值；
  //   当前打开由 postMessage 推给引擎，不改 previewItem ⇒ 不触发 iframe 重载）
  const handleCamRefreshed = useCallback((id: string, cameraParams: string, thumbUrl?: string | null) => {
    setModels((prev) =>
      prev.map((m) => {
        if (m.id !== id) return m;
        const next = { ...m, cameraParams } as typeof m;
        if (thumbUrl) setPreviewPosterUrl(thumbUrl + (thumbUrl.includes('?') ? '&' : '?') + 't=' + Date.now());
        if (thumbUrl) {
          next.thumbnailUrl = thumbUrl + (thumbUrl.includes('?') ? '&' : '?') + 't=' + Date.now();
          next.thumbnailVersion = (m.thumbnailVersion || 0) + 1;
        }
        return next;
      })
    );
  }, []);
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
          <span className="showcase-stream-count">📡 {stats.streaming} {t.showcase.topbarStreaming}</span>
          <span className="showcase-topbar-divider">·</span>
          <span>📦 {stats.static} {t.showcase.topbarStatic}</span>
          <span className="showcase-topbar-divider">·</span>
          <span>{formatMessage(t.showcase.topbarTotal, { count: stats.total })}</span>
        </div>

        <div className="showcase-topbar-cats">
          <button
            className={`showcase-cat-btn ${category === 'all' ? 'active' : ''}`}
            onClick={() => setCategory('all')}
          >
            {t.showcase.catAll} ({stats.total})
          </button>
          <button
            className={`showcase-cat-btn showcase-cat-streaming ${category === 'streaming' ? 'active' : ''}`}
            onClick={() => setCategory('streaming')}
          >
            📡 {t.showcase.catStreaming} ({stats.streaming})
          </button>
          <button
            className={`showcase-cat-btn ${category === 'static' ? 'active' : ''}`}
            onClick={() => setCategory('static')}
          >
            📦 {t.showcase.catStatic} ({stats.static})
          </button>
          <div className="showcase-cat-divider" />
          {categories.filter((c) => c !== 'all').map((cat) => (
            <button
              key={cat}
              className={`showcase-cat-btn ${category === cat ? 'active' : ''}`}
              onClick={() => setCategory(cat)}
            >
              {labelCategory(cat, language)}
            </button>
          ))}
        </div>
      </div>

      {/* ★ 产品标签筛选栏（点击标签过滤模型，再次点击取消） */}
      {allProductTags.length > 0 && (
        <div className="showcase-tag-bar" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 16px 0', flexWrap: 'wrap' }}>
          <span style={{ fontSize: 12, color: '#999', fontWeight: 500 }}>🏷️ 标签：</span>
          <button
            className={`showcase-cat-btn ${!selectedTagName ? 'active' : ''}`}
            style={{ fontSize: 12, padding: '2px 10px', borderRadius: 12 }}
            onClick={() => setSelectedTagName(null)}
          >
            全部
          </button>
          {allProductTags.map((tag) => (
            <button
              key={tag.nameZh}
              className={`showcase-cat-btn ${selectedTagName === tag.nameZh ? 'active' : ''}`}
              style={{
                fontSize: 12, padding: '2px 10px', borderRadius: 12,
                borderColor: selectedTagName === tag.nameZh ? (tag.color || '#22c55e') : undefined,
                ...(selectedTagName === tag.nameZh ? { color: tag.color || '#22c55e', fontWeight: 600 } : {}),
              }}
              onClick={() => setSelectedTagName(selectedTagName === tag.nameZh ? null : tag.nameZh)}
              title={`${tag.nameZh} (${tag.count}个模型)`}
            >
              <span
                style={{
                  display: 'inline-block',
                  width: 8, height: 8,
                  borderRadius: '50%',
                  background: tag.color || '#22c55e',
                  marginRight: 4,
                }}
              />
              {tag.nameZh} ({tag.count})
            </button>
          ))}
        </div>
      )}
      {loading && models.length === 0 ? (
        <div className="showcase-grid" style={gridStyle}>
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={'skel-' + i} className="showcase-card showcase-card--skeleton" aria-hidden="true" />
          ))}
        </div>
      ) : modelsLoadError && models.length === 0 ? (
        <div className="showcase-loading-text">
          {t.showcase.loadFailed}
          <button
            className="showcase-loading-retry"
            onClick={() => { gridFailRef.current = 0; setModelsLoadError(false); loadModelsPage(1, false); }}
          >
            {t.showcase.retry}
          </button>
        </div>
      ) : loading ? (
        <div className="showcase-loading-text">{t.showcase.loadingList}</div>
      ) : filtered.length === 0 ? (
        <div className="showcase-loading-text">{t.showcase.emptyModels}</div>
      ) : (
        <div className="showcase-grid" style={gridStyle}>
          {filtered.map((item) => (
            <ModelCard
              key={item.id}
              item={item}
              previewHeight={cardPreviewHeight}
              onPreview={() => handleOpen(item)}
              registerSlot={registerSlot}
              onHoverStart={(id) => handleHover(id, true)}
              onHoverEnd={(id) => handleHover(id, false)}
              isPreloaded={!item.isStreaming && effectivePreload.has(item.id) && openStaticId !== item.id}
              isReady={readyItemIds.has(item.id)}
              onTagClick={(tagName) => setSelectedTagName(selectedTagName === tagName ? null : tagName)}
            />
          ))}
          {/* ★ 滚动分页哨兵（距底 600px 预取下一页）+ 加载态提示 */}
          <div ref={gridSentinelRef} style={{ gridColumn: '1 / -1', height: 1 }} />
          <div style={{
            gridColumn: '1 / -1', textAlign: 'center', color: '#64748b', fontSize: 12, padding: '12px 0 28px',
          }}>
            {modelsLoadingMore
              ? '加载中…'
              : (modelsHasMore
                ? `已加载 ${models.length} / ${modelsTotal || '…'} 个（继续滚动加载更多）`
                : `✓ 已全部加载（共 ${models.length} 个）`)}
          </div>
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
            {!openStaticLoad?.ready && !openStaticLoad?.error && !staticPosterRetired && (
              <div className="sg-modal-poster">
                {previewPosterUrl ? (
                  <>
                    <div className="poster-blurfill" style={{ backgroundImage: `url("${previewPosterUrl}")` }} aria-hidden />
                    <img src={previewPosterUrl} alt={previewItem.name} className="sg-modal-poster-img" />
                  </>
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
                <div className="sg-modal-loading-card">
                  <span className="sg-modal-loading-percent">{t.showcase.loading}</span>
                  <div className="sg-modal-loading-bar sg-modal-loading-bar--indeterminate">
                    <div className="sg-modal-loading-progress sg-modal-loading-progress--indeterminate" />
                  </div>
                </div>
              </div>
            )}
            {openStaticLoad?.error && (
              <div className="sg-modal-error">
                <span className="sg-modal-error-icon">⚠️</span>
                <span className="sg-modal-error-text">{openStaticLoad.error}</span>
                <span className="sg-modal-error-hint">{t.showcase.switchEngineHint}</span>
              </div>
            )}
          </>
        )}
      </div>

      {/* ─── 模态框预览 ─── */}
      {previewItem && (
        <ModelPreviewModal
          key={`${previewItem.id}-${openNonce}`}
          item={previewItem}
          deviceTier={deviceTier}
          engine={previewEngine}
          onEngineChange={setPreviewEngine}
          onClose={handleClose}
          onThumbnailSaved={handleThumbnailSaved}
          onCamRefreshed={handleCamRefreshed}
          onPosterRefreshed={handlePosterRefreshed}
          deferLoad={!previewCamReady}
          initialCameraParams={previewItem.cameraParams}
          staticLoad={staticLoad}
          stage={stage}
          onStageChange={setStage}
          sharedViewerRefs={sharedViewerRefs}
          menuEngine={menuEngine}
          menuId={menuId}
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
          : selectShowcaseEngine(model, preferredEngine, deviceTier, menuEngine, globalEngine);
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
            menuEngine={menuEngine}
            onStageChange={setStage}
            onStatus={(status, msg) => {
              setStaticLoad((p) => {
                const cur = p[id] || { progress: 0, ready: false, error: null };
                if (status === 'ready') {
                  // ★ 标记该模型已真正 ready，hover 时 thumbnail 可以淡出，避免黑屏闪烁
                  setReadyItemIds((prev) => new Set(prev).add(id));
                  return { ...p, [id]: { progress: 100, ready: true, error: null } };
                }
                if (status === 'error') {
                  setReadyItemIds((prev) => {
                    const next = new Set(prev);
                    next.delete(id);
                    return next;
                  });
                  return { ...p, [id]: { ...cur, ready: false, error: msg || t.showcase.renderFailed } };
                }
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

// ─── SOG 实验模式视图（mode='sog-lab'）────────────────────────────
/**
 * SogLabView — 3D-SOG 实验模式网格视图
 *
 * ★ 设计原则：
 *   - 官网统一窗口内嵌渲染（不跳转独立窗口）
 *   - 块状网格卡片展示（复用 SuperSplatGalleryPage 的 sg-grid-webp / sg-card-webp CSS）
 *   - iframe 只读对接官方引擎 supersplat-viewer26/index.html（零侵入）
 *   - 复刻 streamed-sog 实验界面核心能力：
 *     · poster 渐进预览（单级SOG用官方预览图模糊→去模糊）
 *     · 进度 overlay 层（监听 viewer:progress postMessage）
 *     · 相机第一帧固化（已在引擎层解决）
 *   - 数据格式与官方一致（settings.json / Annotation 类型兼容）
 *   - 支持后台 Gallery 布局配置（grid-3x2 等）
 */

/** 单个 SOG 模型卡片（支持后台整页布局属性：高度/海报/悬浮加载/悬浮预览） */

/** ★ SOG 卡片加载 spinner（纯 CSS，对齐 Showcase ModelPreviewModal 的加载指示器；动画 @keyframes sog-spin 见 ShowcasePage.css） */
function SogCardSpinner() {
  return (
    <div style={{
      width: 28, height: 28, borderRadius: '50%',
      border: '2.5px solid rgba(255,255,255,0.15)',
      borderTopColor: '#a5b4fc',
      animation: 'sog-spin 0.7s linear infinite',
    }} />
  );
}

function SogLabCard({ model, cardConfig, isExpanded, onExpand, lruActive, onHoverActivate, menuEngine = null }: {
  model: typeof SOG_LAB_MODELS[0] & { camera?: any; thumbnail?: string };
  cardConfig?: { cardHeight: number; showPoster: boolean; hoverLoad: boolean; hoverPreview: boolean };
  isExpanded: boolean;
  onExpand: () => void;
  /** 是否在父级 LRU 活跃列表中（false 表示被 LRU 弹出，需销毁 iframe 释放 WebGL） */
  lruActive?: boolean;
  /** hover 进入时通知父级记入 LRU */
  onHoverActivate?: () => void;
  /** 菜单级引擎版本选配（OK 渲染引擎插件化方案 §3.9.6）：驱动 SOG 实验视图也走统一版本层 */
  menuEngine?: NavEngineConfig | null;
}) {
  const { t } = useTranslation();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [progress, setProgress] = useState(0);
  const [isLoaded, setIsLoaded] = useState(false);
  // ★ viewer 已渲染出首帧（收到 viewer:first-frame / viewer:ready）→ 此时才隐藏海报层，实现无缝衔接
  const [viewerReady, setViewerReady] = useState(false);
  // ★ 用 ref 同步（监听器内访问，避免依赖闭包导致陈旧值）
  const isLoadedRef = useRef(false);
  const viewerReadyRef = useRef(false);
  useEffect(() => { isLoadedRef.current = isLoaded; }, [isLoaded]);
  useEffect(() => { viewerReadyRef.current = viewerReady; }, [viewerReady]);

  // ★ 加载保障机制（对齐 Showcase ModelPreviewModal）：
  //   engineError / loadTimedOut: 错误状态 + 超时兜底
  const [engineError, setEngineError] = useState<string | null>(null);
  const [loadTimedOut, setLoadTimedOut] = useState(false);

  /**
   * ★ 2026-09-23 黑屏修复 A：揭海报 settle 时间统一。
   *   原实现两条路径不一致：first-frame 走「流式 1800ms + 体积加成」，而 progress==1 只等 **600ms**
   *   → 流式大模型数据下完但 WebGL 还没合成出亮像素就揭海报 = **黑卡**（用户实测「网格加载黑屏」）。
   *   现在两条路径共用本函数（流式 1800ms / 静态 600ms + 每 500MB 加 1s，上限 12s）。
   */
  const settleMsFor = useCallback(() => {
    const isStream = (model as any).isStreamed ?? false;
    // ★ 单级 SOG（非流式）也要给足：38MB 的 SOG 在 600ms 内往往还没合成出亮像素
    const baseSettle = isStream ? 1800 : 1200;
    const sizeMb = ((model as any).fileSize || 0) / (1024 * 1024);
    // ★ 线性体积加成（每 MB ≈ 25ms，上限 6s）：原 500MB 粒度导致 82MB 与 38MB 都拿 0 加成、
    //   却和几 MB 的小模型同一档 → 大模型仍会提前揭海报露黑帧。
    const sizeExtra = Math.min(Math.round(sizeMb * 25), 6000);
    return Math.min(baseSettle + sizeExtra, 12000);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [(model as any).isStreamed, (model as any).fileSize]);

  /**
   * ★ 2026-09-23 黑屏修复 B：封面可用性预检。
   *   海报层用 CSS background-image，**加载失败是静默的** → 卡片只剩暗色兜底底（看着就是"黑卡"）。
   *   这里用 Image() 预检：失败则标记 posterFailed，渲染层退化为「品牌渐变 + 🎬 + 名称」占位，
   *   绝不出现"无封面的黑洞"。
   */
  const [posterFailed, setPosterFailed] = useState(false);
  const posterCandidate = (model as any).thumbnail as string | undefined;
  useEffect(() => {
    setPosterFailed(false);
    if (!posterCandidate) return;
    let alive = true;
    const im = new Image();
    im.onload = () => { if (alive) setPosterFailed(false); };
    im.onerror = () => { if (alive) setPosterFailed(true); };
    im.src = posterCandidate;
    return () => { alive = false; };
  }, [posterCandidate]);
  /** 真正可用的封面（URL 存在且预检通过） */
  const hasPoster = !!posterCandidate && !posterFailed;

  const [isHovering, setIsHovering] = useState(false);
  const [active, setActive] = useState(false); // 是否已触发加载（悬浮或点击/曾全屏）

  // ★ 超时兜底（对齐 ModelPreviewModal POSTER_FORCE_REMOVE_MS=30s）：
  //   30s 无首帧/progress 完成 → 标记超时 + 错误（由下方 loading overlay 显示重试按钮；
  //   不再把 viewerReady 置 true，否则会误判为"已就绪"而隐藏重试层 → 黑卡死）
  useEffect(() => {
    if (!active || viewerReady || isLoaded) return;
    const tm = setTimeout(() => {
      if (!viewerReadyRef.current && !isLoadedRef.current) {
        setLoadTimedOut(true);
        setEngineError(t.showcase.loadTimeout ?? '加载超时');
      }
    }, 30000);
    return () => clearTimeout(tm);
  }, [active, viewerReady, isLoaded]);

  const c = cardConfig || { cardHeight: 260, showPoster: true, hoverLoad: true, hoverPreview: true };

  // ★ 阶段 7：消费模板级引擎（来自 context.templateEngine），优先级低于菜单级 menuEngine
  const templateEngine = usePageContext()?.templateEngine ?? null;

  // ★ 统一版本解析层（§3.9.4）：首屏兜底 viewer26，解析完成后升级到菜单/全局 stable 指定版本。
  //    SOG 实验视图此前硬编码 viewer26 前缀，绕过 resolveViewer（C3 偏离），本期修复。
  //    ★ 阶段 7：同时透传 templateEngine（模板级引擎），resolveViewer 优先级链处理 菜单 > 模板 > 全局。
  //
  // ★ 关键(2026-08-05)：iframe src 必须用相对路径，resolveViewer 新增 relativePath:true 返回相对路径，
  //   ★ 同时真正使用解析结果 setViewerBase（不再只是记日志）。
  //   → 当后台给本菜单绑定 sog 引擎（/app/supersplat-sog/index.html）时，SOG 实验界面即用它；
  //     sog 是独立目录（从 viewer26 复制），改实验引擎不影响官网 viewer26 → 实现实验/生产物理隔离。
  //   → 未绑定 sog 时，resolveViewer 回退全局 stable（iframe → viewer26），行为与原来一致。
  const [viewerBase, setViewerBase] = useState<string>(VIEWER_HTML);
  const [, setResolvedVersion] = useState<string>('');
  const meKey = menuEngine?.engine_key ?? '';
  const meVer = menuEngine?.version ?? '';
  const mePath = menuEngine?.viewer_path ?? '';
  const tplKey = templateEngine?.engine_key ?? '';
  const tplVer = templateEngine?.version ?? '';
  useEffect(() => {
    let cancelled = false;
    resolveViewer({ engineType: 'iframe', menuEngine, templateEngine: tplKey ? { engine_key: tplKey, version: tplVer || undefined } : null, relativePath: true })
      .then((res) => {
        if (!cancelled) {
          setResolvedVersion(res.version || '');
          // ★ 真正采用解析出的相对路径（sog 引擎时 = /app/supersplat-sog/index.html，未绑定时回退 viewer26）
          const resolved = res.viewerPath || VIEWER_HTML;
          if (resolved !== viewerBase) {
            console.log('[SogLabView] 引擎解析:', res.version, '→', resolved, '(相对路径)');
            setViewerBase(resolved);
          }
        }
      })
      .catch(() => { /* 解析失败保持兜底 */ });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meKey, meVer, mePath, tplKey, tplVer]);

  // ★★ 2026-10-17 修复「网格卡片黑屏/萎缩一团」（用户截图实锤，同型缺陷第三处）：
  //   ① **删除 bbox 兜底相机**（旧 computeFrameCamera 预取已移除）：其按 means.min/max 算，
  //     被飞点撑爆（艺术展 halfLen 124 vs 密集 16.5 → d=268）⇒ 卡片内模型缩成一簇 ≈ 黑卡。
  //     引擎无 ?camera= 时用 sceneBound 紧凑盒自动取景（d≈24.86 填满卡片，正确）。
  //   ② **src 稳定性铁律**：旧 fallbackCamera 是异步迟到的 state ⇒ adaptedCamera 变化 ⇒
  //     src 中途变化 ⇒ iframe 重载，而 viewerReady 仅在「首次激活」时重置（:3156 effect）⇒
  //     海报层不回盖 ⇒ 重载期整卡纯黑 = 「海报退出后没有无缝衔接模型渲染」。
  //     现在 adaptedCamera 只依赖 model.camera（随模型数据一次性到位），src 全程稳定不重载。
  //   ③ 用户保存镜头仍最高优先（model.camera 原样透传，仅做格式适配）。

  // ★ camera 格式适配：model.camera 可能是 {position,target,fov}（FrameCamera 格式），
  //   而 viewer26 引擎期望 {position,angles,distance,fov,mode}（OrbitControls/FlyControls 原生格式）。
  //   SOG_LAB_CAMERAS 硬编码全部用后者格式，说明 viewer26 只识别 angles/distance 而非 target。
  //   此函数在 src 构建时将 FrameCamera → Viewer26Camera，避免"萎缩一团"。
  const adaptedCamera = useMemo(() => {
    const raw = model.camera;
    if (!raw) return undefined;
    // 已是 viewer26 原生格式（有 angles 字段）→ 直接使用
    if ('angles' in raw && Array.isArray((raw as any).angles)) return raw;
    // FrameCamera 格式 {position, target, fov} → 转换为 viewer26 格式
    if ('target' in raw && Array.isArray((raw as any).target)) {
      const pos = (raw as any).position as number[];
      const tgt = (raw as any).target as number[];
      const dx = pos[0] - tgt[0], dy = pos[1] - tgt[1], dz = pos[2] - tgt[2];
      const dist = Math.hypot(dx, dy, dz);
      const yaw = Math.atan2(dx, dz) * 180 / Math.PI;
      const pitch = Math.asin(-dy / dist) * 180 / Math.PI;
      // ★★ 2026-10-01：与上方兜底分支同修——**不写死 mode:'fly'**，交还引擎默认 orbit，
      //   保住「双击 = 飞行导航」的原生交互（根因链见 :830 注释）。
      return { position: pos, angles: [pitch, yaw, 0], distance: dist, fov: raw.fov || 60 };
    }
    return raw;
  }, [model.camera]);

  // ★ 构建 iframe src（每次模型切换都重建，确保显示正确模型）
  //   ★ 仅前缀来自 resolveViewer，content/webgl/noui/poster/camera 为 SOG 专用参数，保持原格式不变
  const src = useMemo(() => {
    let s = `${viewerBase}?content=${encodeURIComponent(model.content)}&webgl`;
    // ★ noui=1: 隐藏 viewer26 内部 NavCursor（相机指引的蓝色圈，干扰视觉）
    s += '&noui=1';
    // ★ noanim=1: 关闭 viewer26 内部相机自动 fit 动画（对齐 Showcase iframeSrc）
    //   否则首帧用默认视角、加载完后相机飞到正确位 → 视觉"萎缩一团→突然放大"
    s += '&noanim=1';
    // 海报：优先用数据库 thumbnail_url（流式/单级都支持）；单级 SOG 无 DB 海报时回退原 previews 路径
    const poster = model.thumbnail;
    if (poster) s += `&poster=${encodeURIComponent(poster)}`;
    // ★ camera：仅用户保存镜头（已适配为 viewer26 原生格式）；无保存镜头 ⇒ 不传 ⇒
    //   引擎 sceneBound 自动取景（禁撑爆 bbox 兜底，见 adaptedCamera 上方铁律注释）
    if (adaptedCamera) s += `&camera=${encodeURIComponent(JSON.stringify(adaptedCamera))}`;
    // ★ modelTransform：坐标系校正透传（Showcase 有但此前 SOG 缺失）
    //   从模型 metadata_json.renderConfig.modelTransform 提取，修正 Y 轴翻转/偏移
    const mt = (model as any).modelTransform;
    if (mt) s += `&modelTransform=${encodeURIComponent(JSON.stringify(mt))}`;
    return s;
  }, [model.id, model.content, model.isStreamed, viewerBase, adaptedCamera, (model as any).modelTransform]);

  // ★ 加载激活策略：
  //   - 一旦触发（hover / expanded / 关闭悬浮加载）就激活并永久保留 iframe
  //   → 已加载模型之后悬浮/进出全屏都不重新加载、不再出现进度条
  //   - 但受父级 LRU 约束：若被 LRU 弹出（lruActive=false）则强制销毁 iframe 释放 WebGL
  //     （避免同源 WebGL 上下文超限，最多保留 MAX_ACTIVE_IFRAMES 个）
  //   - ★ 仅在首次激活(active false→true)时重置 viewerReady；hover/expand 不再重复 reset，
  //     避免已加载模型被海报重新盖住导致"全屏又加载一次"的感觉。
  const prevActiveRef = useRef(false);
  useEffect(() => {
    const isFirstActivation = active && !prevActiveRef.current;
    prevActiveRef.current = active;

    if (!c.hoverLoad) {
      setActive(true);
      if (isFirstActivation) { setViewerReady(false); setProgress(0); setEngineError(null); setLoadTimedOut(false); }
      return;
    }
    // 任一触发 → 永久 active（不回退）
    if (isHovering || isExpanded) {
      setActive(true);
      if (isFirstActivation) { setViewerReady(false); setProgress(0); setEngineError(null); setLoadTimedOut(false); }
    }
  }, [c.hoverLoad, isHovering, isExpanded]);

  // ★ LRU 弹出：active 但不在 LRU 列表 → 强制销毁 iframe（active=false）
  //   ★ 同时重置 viewerReady/isLoaded：iframe 已从 DOM 移除，下次重新激活是全新加载，
  //     不重置会导致 viewerReady 残留为 true → 海报层不显示 → 新 iframe 加载期间黑屏
  useEffect(() => {
    if (c.hoverLoad && lruActive === false && !isExpanded) {
      setActive(false);
      setViewerReady(false);
      setIsLoaded(false);
    }
  }, [lruActive, c.hoverLoad, isExpanded]);

  // ★ 监听 postMessage 进度
  // ★ 关键：一旦本卡片加载完成(isLoaded=true) → 忽略后续 progress 消息，
  //   避免全屏/退出全屏时 viewer 重新触发进度上报 → 进度条重复出现
  //
  // ★ 2026-08-29 修复黑屏 v3：
  //   [时序] 移除 if(!active)return 守卫——改为始终注册监听器（handler 内部用 source 过滤）。
  //   原因：React batch 更新导致 active effect 延迟到 iframe 挂载之后才执行，
  //   若 viewer 加载极快（缓存命中），first-frame 消息可能在监听器注册前发出 → 永久丢失 → viewerReady 永远 false。
  //   现在监听器在组件首次渲染时就注册，iframeRef.current?.contentWindow === e.source 保证只响应本卡片消息。
  //
  //   [settle] 对齐 Showcase 动态 settle：流式模型 1800ms+sizeExtra，静态 600ms+sizeExtra（最大 12s 兜底）。
  //   原 300ms 对流式/大模型太短——WebGL 还在合成像素就揭海报 → 黑屏闪烁。
  useEffect(() => {
    let pendingTimer: ReturnType<typeof setTimeout> | undefined;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    const handler = (e: MessageEvent) => {
      // ★ source 过滤：只响应本卡片 iframe 发出的消息
      if (iframeRef.current?.contentWindow !== e.source) return;
      // ★ viewer26 字符串消息：viewer-loaded(初始化)/viewer:first-frame(首帧)/viewer:ready(终态)
      if (typeof e.data === 'string') {
        if ((e.data === 'viewer:first-frame' || e.data === 'viewer:ready')) {
          if (!viewerReadyRef.current) {
            // ★ 动态 settle（对齐 Showcase ModelPreviewModal :678-682）：
            //   流式/大模型需要更长时间让 WebGL 稳定输出像素，
            //   小模型可快速揭开。避免"进度条一闪没、海报还盖着等模型出来"的断层感。
            const settleMs = settleMsFor();
            settleTimer = setTimeout(() => {
              if (!viewerReadyRef.current) {
                setViewerReady(true);
                if (!isLoadedRef.current) setIsLoaded(true);
              }
            }, settleMs);
          }
          return;
        }
      }
      if (e.data?.type === 'viewer:progress') {
        if (isLoadedRef.current) return;
        setProgress(e.data.progress ?? 0);
        if ((e.data.progress ?? 1) >= 1) {
          // ★ 2026-09-23 黑屏修复 C：**进度满 ≠ 画面有了**。
          //   原实现在 progress==1 后固定 600ms 就揭海报 → 大模型此时 WebGL 常还是黑帧 → 黑卡。
          //   现在改为「等首帧信号（viewer:first-frame / viewer:ready）」由上面分支揭海报，
          //   这里只保留 spinning 停止 + **兜底揭海报**（settle + 4s 仍未收到首帧才揭，避免永久盖住）。
          if (!isLoadedRef.current) setIsLoaded(true);
          pendingTimer = setTimeout(() => {
            if (!viewerReadyRef.current) setViewerReady(true);
          }, settleMsFor() + 4000);
        }
      }
    };
    window.addEventListener('message', handler);
    return () => { window.removeEventListener('message', handler); if (pendingTimer) clearTimeout(pendingTimer); if (settleTimer) clearTimeout(settleTimer); };
    // ★ 监听器始终注册（不依赖 active），仅当模型流式属性/文件大小变化时重建（影响 settle 时间计算）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model.isStreamed, (model as any).fileSize]);

  // ★ 2026-10-15：isStreamed=true 的实验模型内容是 lod-meta.json（分级流式）⇒ 标 LOD，
  //   单层 SOG 保持 SOG（与 resolveActualFormat 口径一致）。
  const formatBadge = model.isStreamed ? 'LOD' : 'SOG';
  const formatColor = model.isStreamed ? '#10b981' : '#8b5cf6';

  return (
    <div
      className={`sg-card-webp ${isExpanded ? 'sg-card-webp-expanded' : ''}`}
      onMouseEnter={() => { setIsHovering(true); onHoverActivate?.(); }}
      onMouseLeave={() => setIsHovering(false)}
      data-model-id={model.id}
      style={{ minHeight: c.cardHeight }}
    >
      {/* ── 卡片 iframe 区域 ──
          ★ 不移动 DOM：全屏时通过 CSS 让该容器变 fixed 铺满全屏（详见 SogLabView 注入的全局 style）
            viewer 内部 DOM 不变 → 不会重新初始化 → 模型不重新加载 → 进度条不再出现 */}
      <div className="sg-card-iframe" style={{ position: 'relative', width: '100%', height: isExpanded ? '100%' : c.cardHeight, overflow: 'hidden', borderRadius: isExpanded ? 0 : '12px', background: '#000' }}>
        {/* ★ 悬浮才加载：active 后才挂 iframe（key 绑定 model.id 确保切换重建） */}
        {active && (
          <iframe key={model.id} ref={iframeRef} src={src}
            allow="autoplay; fullscreen; cross-origin-isolated"
            style={{ width: '100%', height: '100%', border: 'none', display: 'block', position: 'absolute', inset: 0, zIndex: 2 }}
            title={model.name}
          />
        )}

        {/* ★ 海报占位层：始终渲染（不用条件卸载），通过 opacity+transition 实现渐变淡出。
            — viewerReady=false：opacity=1 显示海报（覆盖 iframe 黑屏间隙）
            — viewerReady=true：opacity 经 0.6s 渐变至 0（海报平滑消失，模型自然露出）
            — 始终 pointerEvents:none 不拦截 iframe 交互
            ★ 这是"闭环加载无缝衔接"的最终方案：不再有突兀的 DOM 卸载黑屏闪烁
            ★ 2026-09-23 修（zIndex 1 → 3）：海报层原先在 iframe(zIndex:2) **下面** —— 注释说"覆盖 iframe
              黑屏间隙"，实际根本盖不住，加载期看到的就是 iframe 的黑色画布（用户实测「网格加载黑屏」）。
              现在 3 > iframe 2，海报真正盖住加载期；加载指示器 overlay 仍在其上（zIndex 4）。 */}
        <div
          style={{
            position: 'absolute', inset: 0,
            width: '100%', height: '100%',
            backgroundImage: hasPoster
              ? `url(${posterCandidate})`
              : (model.id && !posterFailed ? `url(/static/previews/${model.id}.webp)` : 'none'),
            backgroundColor: '#0f172a',
            backgroundSize: 'cover', backgroundPosition: 'center',
            zIndex: 3,
            pointerEvents: 'none',
            opacity: viewerReady ? 0 : 1,
            transition: 'opacity 0.6s ease',
          }}
        >
            <div style={{
              position: 'absolute', inset: 0,
              background: hasPoster
                ? 'linear-gradient(transparent 40%, rgba(0,0,0,0.65))'
                : 'linear-gradient(135deg, #1a2332 0%, #0f1724 50%, #1e3a5f 100%)',
            }} />
            {/* ★ 无封面 / 封面加载失败 → 品牌渐变占位（绝不露黑洞）：图标 + 名称 + 状态提示 */}
            {!hasPoster && (
              <div style={{
                position: 'absolute', inset: 0,
                display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 8,
              }}>
                <span style={{ fontSize: 32, opacity: 0.5 }}>🎬</span>
                <span style={{
                  color: '#94a3b8', fontSize: 12, fontWeight: 500, textAlign: 'center',
                  padding: '0 12px', textOverflow: 'ellipsis', overflow: 'hidden', maxWidth: '90%',
                  whiteSpace: 'nowrap',
                }}>{model.name}</span>
                <span style={{ color: '#64748b', fontSize: 10 }}>
                  {posterFailed ? '封面加载失败 · 悬停可查看' : t.showcase.posterHoverLoad}
                </span>
              </div>
            )}
          </div>

        {/* ★ 加载指示器 overlay（独立于海报层，zIndex:4 > poster:1 > iframe:2）：
            active 且 viewer 尚未就绪时，spinner+进度条浮在 iframe 正在渲染的内容之上（对齐 Showcase 截图3效果）。
            viewerReady/isLoaded 后隐藏；超时/错误时显示原因+重试按钮。 */}
        {active && !isLoaded && (
          <div style={{
            position: 'absolute', inset: 0,
            display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 8,
            zIndex: 4, pointerEvents: 'none',
          }}>
            {!loadTimedOut && !engineError && (
              <>
                <SogCardSpinner />
                {progress > 0 && progress < 1 && (
                  <div style={{ width: 100, height: 3, borderRadius: 2, background: 'rgba(255,255,255,0.15)', overflow: 'hidden' }}>
                    <div style={{ width: `${Math.round(progress * 100)}%`, height: '100%', borderRadius: 2, background: 'linear-gradient(90deg,#6366f1,#8b5cf6)', transition: 'width 0.3s ease-out' }} />
                  </div>
                )}
                <span style={{ color: 'rgba(255,255,255,0.7)', fontSize: 10, textShadow: '0 1px 3px rgba(0,0,0,0.8)' }}>{t.showcase.posterLoading}</span>
              </>
            )}
            {(loadTimedOut || engineError) && (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, pointerEvents: 'auto' }}>
                <span style={{ color: '#fca5a5', fontSize: 11, textShadow: '0 1px 3px rgba(0,0,0,0.9)' }}>{engineError || t.showcase.loadError || '加载失败'}</span>
                <button
                  onClick={(e) => { e.stopPropagation(); setEngineError(null); setLoadTimedOut(false); setProgress(0); setIsLoaded(false); setViewerReady(false); setActive(false); }}
                  style={{ padding: '4px 16px', borderRadius: 6, fontSize: 10, fontWeight: 600, color: '#fff', background: 'rgba(99,102,241,0.75)', border: '1px solid rgba(255,255,255,0.15)', cursor: 'pointer', backdropFilter: 'blur(4px)' }}
                >
                  ↻ {t.showcase.retryLoad ?? '重试'}
                </button>
              </div>
            )}
          </div>
        )}

        {/* 格式徽章 */}
        <span style={{
          position: 'absolute', top: 8, right: 8, zIndex: 5,
          padding: '2px 7px', borderRadius: '4px',
          fontSize: '10px', fontWeight: 700, letterSpacing: '0.05em',
          color: '#fff', background: formatColor,
          pointerEvents: 'none',
        }}>{formatBadge}</span>
      </div>

      {/* ── 卡片底部信息栏 ──
          ★ hoverPreview 控制悬浮时的"全屏预览"按钮是否显示：
             true（默认）= 悬浮显示按钮；false = 隐藏按钮（仅点击卡片打开）
          ★ 关键修复：overlay 整体 pointerEvents:none，不拦截 iframe 鼠标交互（否则悬浮加载的模型无法旋转/拖动）；
            仅底部标题栏和按钮恢复 pointerEvents:auto，点击事件仍可触发全屏预览 */}
      <div className="sg-card-overlay" onClick={!isExpanded ? onExpand : undefined}
        style={{ pointerEvents: 'none' }}>
        <div className="sg-card-overlay-title" style={{ fontSize: '13px', fontWeight: 500, pointerEvents: 'auto', cursor: !isExpanded ? 'pointer' : 'default' }}>{model.name}</div>
        {isHovering && !isExpanded && c.hoverPreview && (
          <button className="sg-card-detail-btn" style={{ pointerEvents: 'auto' }} onClick={(e) => { e.stopPropagation(); onExpand(); }}>
            🔍 {t.showcase.fullscreenPreview}
          </button>
        )}
      </div>
    </div>
  );
}

/** SOG 实验模式主视图：块状网格 + 全屏预览 + 右侧模型切换栏 */
function SogLabView({ config, menuEngine = null }: { config?: Record<string, any>; menuEngine?: NavEngineConfig | null }) {
  const { t } = useTranslation();
  const [expandedModelId, setExpandedModelId] = useState<string | null>(null);
  // ★ 2026-11-22 模型切换轨道折叠：后台 model_switcher_collapsed/auto_collapse 此前在
  //   SOG 全屏被 ModelRail 吞掉（永远展开 148px 盖住模型）。这里按配置实现：
  //   默认收起成 36px 细条，hover 展开，离开 1.5s 自动收起。
  const railDefaultCollapsed = config?.model_switcher_collapsed === true;
  const railAutoCollapse = config?.model_switcher_auto_collapse === true;
  const [railCollapsed, setRailCollapsed] = useState(railDefaultCollapsed);
  const railHoverRef = useRef(false);
  const railCollapseTimer = useRef<number | null>(null);
  // 窄屏走底部横条（Gallery 响应式），不做竖条折叠
  const [railNarrow, setRailNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 900px)').matches);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(max-width: 900px)');
    const on = () => setRailNarrow(mq.matches);
    on();
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);
  const railWasExpandedRef = useRef(false);
  useEffect(() => {
    // 仅“打开全屏”这一刻回到配置初始态；切换模型时保持当前展开/收起，避免刚点完就缩回
    const now = !!expandedModelId;
    if (now && !railWasExpandedRef.current) setRailCollapsed(railDefaultCollapsed);
    railWasExpandedRef.current = now;
    return () => { if (railCollapseTimer.current) { clearTimeout(railCollapseTimer.current); railCollapseTimer.current = null; } };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expandedModelId]);
  const expandRail = () => {
    if (railCollapseTimer.current) { clearTimeout(railCollapseTimer.current); railCollapseTimer.current = null; }
    setRailCollapsed(false);
  };
  const scheduleRailCollapse = () => {
    if (!railAutoCollapse || !railDefaultCollapsed) return;
    if (railCollapseTimer.current) clearTimeout(railCollapseTimer.current);
    railCollapseTimer.current = window.setTimeout(() => {
      if (!railHoverRef.current) setRailCollapsed(true);
    }, 1500);
  };

  // ★ 打通数据库模型（2026-08-04）：从 /api/v1/models/public 拉取 SOG/流式模型，替换硬编码。
  //   硬编码 SOG_LAB_MODELS / SOG_LAB_CAMERAS 保留为 fetch 失败时的兜底。
  // ★ 2026-08-04 修复：切换模板(config 变化)时重新拉取，确保列表数据接通。
  const [sogModels, setSogModels] = useState<typeof SOG_LAB_MODELS>(SOG_LAB_MODELS);
  const [sogCameras, setSogCameras] = useState<Record<string, any>>(SOG_LAB_CAMERAS);
  const [modelsLoading, setModelsLoading] = useState(true);
  const [, setModelsError] = useState(false);
  const [sogHasMore, setSogHasMore] = useState(true);
  const [sogTotal, setSogTotal] = useState(0);   // 后端返回的真实总数（库内模型数）
  const [sogLoadingMore, setSogLoadingMore] = useState(false);
  const sogPageRef = useRef(1);
  const gridSentinelRef = useRef<HTMLDivElement | null>(null);

  // ★ 滚动哨兵：距底部 600px 就预取下一页（提前一屏，用户无感等待）
  useEffect(() => {
    const el = gridSentinelRef.current;
    if (!el || !sogHasMore || sogLoadingMore || modelsLoading) return;
    const io = new IntersectionObserver((entries) => {
      if (!entries[0]?.isIntersecting) return;
      const next = sogPageRef.current + 1;
      sogPageRef.current = next;
      setSogLoadingMore(true);
      loadSogPageRef.current(next, true);
    }, { rootMargin: '600px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [sogHasMore, sogLoadingMore, modelsLoading]);
  useEffect(() => { if (!modelsLoading) setSogLoadingMore(false); }, [modelsLoading]);

  // ★ 模板 key：labConfig 变化时触发重新拉取（避免切换模板后列表仍为旧数据/硬编码兜底）
  const configKey = config ? JSON.stringify(config) : '';

  // ★ 2026-10-13：网格列表同样改分页懒加载（原 page_size=100 会截断库内 199 条）。
  //   加载函数挂 ref，滚动哨兵直接调用追加下一页。
  const loadSogPageRef = useRef<(p: number, append: boolean) => void>(() => {});
  useEffect(() => {
    let cancelled = false;
    setModelsLoading(true);
    const load = async (pageNo: number, append: boolean) => {
      try {
        if (append) setModelsLoading(true);
        // 后端 page_size 上限为 100，超过会返回 422 导致 fetch 失败回退硬编码
        const resp = await fetch(`/api/v1/models/public?page=${pageNo}&page_size=${GRID_PAGE_SIZE}`);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = await resp.json();
        const items: any[] = data?.data || [];
        const totalN = Number(data?.total || 0);
        if (totalN) setSogTotal(totalN);
        setSogHasMore(!totalN || pageNo * GRID_PAGE_SIZE < totalN);
        // 仅保留 SOG 单级或流式(octree)模型
        const sogItems = items.filter(
          (m: any) => (m.format === 'sog' || m.format === 'streaming' || !!m.stream_url)
        );
        if (!cancelled && sogItems.length > 0) {
          const mapped = sogItems.map((m: any) => {
            const streamUrl = m.stream_url || '';
            const modelUrl = m.model_url || '';
            const isStreamed = !!streamUrl;
            // content: 流式用 stream_url(meta.json/lod-meta.json)，否则用 model_url
            const content = isStreamed ? streamUrl : modelUrl;
            return {
              id: m.id,
              name: m.name || m.display_name || 'unnamed',
              content,
              isStreamed,
              // 海报优先取数据库 thumbnail_url（/app/covers/{id}_thumb.jpg），缺失回退原 previews 路径
              thumbnail: m.thumbnail_url || (isStreamed ? '' : `/static/previews/${m.id}.webp`),
              // ★ 2026-09-23：带上文件体积 —— 揭海报的 settle 时长需要按体积放大（否则大模型提前揭=黑卡）
              fileSize: m.file_size || m.fileSize || 0,
            };
          });
          // 相机参数优先取数据库 camera_params，缺失回退硬编码表
          const camMap: Record<string, any> = {};
          sogItems.forEach((m: any) => {
            if (m.camera_params) {
              try { camMap[m.id] = typeof m.camera_params === 'string' ? JSON.parse(m.camera_params) : m.camera_params; } catch { /* ignore */ }
            } else if (SOG_LAB_CAMERAS[m.id]) {
              camMap[m.id] = SOG_LAB_CAMERAS[m.id];
            }
          });
          // ★ 追加而非替换（按 id 去重，防重复 key）
          setSogModels((prev) => {
            const merged = append ? [...prev, ...mapped] : mapped;
            const seen = new Set<string>();
            return merged.filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)));
          });
          setSogCameras((prev) => (append ? { ...prev, ...camMap } : camMap));
          if (!cancelled) { setModelsLoading(false); setModelsError(false); }
        } else if (!cancelled) {
          // 数据库无 SOG 模型：保持硬编码兜底
          if (!cancelled) { setModelsLoading(false); setModelsError(false); }
        }
      } catch {
        // fetch 失败：保持硬编码兜底
        if (!cancelled) { setModelsLoading(false); setModelsError(true); }
      }
    };
    loadSogPageRef.current = load;
    load(1, false);
    return () => { cancelled = true; };
  }, [configKey]);

  const expandedModel = useMemo(() => sogModels.find(m => m.id === expandedModelId), [expandedModelId, sogModels]);

  // ★ 全局 LRU：控制同时存在的活跃 iframe 数量（避免同源 WebGL 上下文超限，浏览器约 6-8 个）
  //   被加载过(hover/展开)的模型 id 列表，最新在末尾，最多 MAX_ACTIVE_IFRAMES 个；
  //   超出的最旧 iframe 被销毁 → 释放 WebGL 上下文，保证不超限
  const MAX_ACTIVE_IFRAMES = 5;
  const lruActiveIdsRef = useRef<string[]>([]);
  const [lruTick, setLruTick] = useState(0);

  const requestActive = useCallback((id: string) => {
    const list = lruActiveIdsRef.current;
    const idx = list.indexOf(id);
    if (idx >= 0) list.splice(idx, 1);
    list.push(id); // 移到末尾（最近使用）
    while (list.length > MAX_ACTIVE_IFRAMES) list.shift(); // 弹出最旧
    setLruTick((t) => t + 1);
  }, []);

  // 某个 id 是否应保持活跃（若被 LRU 弹出则返回 false，由卡片强制销毁 iframe）
  const isLruActive = useCallback((id: string) => {
    return lruActiveIdsRef.current.includes(id);
  }, [lruTick]);

  // ★ ESC 键退出全屏预览
  useEffect(() => {
    if (!expandedModelId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.fullscreenElement) document.exitFullscreen?.();
        setExpandedModelId(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [expandedModelId]);

  // ★ 后台整页布局属性（默认安全值：3 列、高 260、显示海报、悬浮加载）
  const cfg = config || {};
  const layoutColumns = useMemo(() => {
    const map: Record<string, number> = {
      'grid-1x6': 1, 'grid-2x2': 2, 'grid-2x3': 2, 'grid-3x2': 3,
      'grid-4x2': 4, 'grid-6x1': 6,
    };
    return (cfg.gallery_layout && map[cfg.gallery_layout]) ? map[cfg.gallery_layout] : 3;
  }, [cfg.gallery_layout]);

  const cardConfig = {
    cardHeight: typeof cfg.card_height === 'number' ? cfg.card_height : 260,
    // ★ 2026-08-06 修复：card_width 此前未消费，后台配置没生效。现在透传到 grid 模板（>0 时按 px 等分；<=0 走 1fr 等分）
    cardWidth: typeof cfg.card_width === 'number' ? cfg.card_width : 0,
    showPoster: cfg.show_poster !== false,        // 默认 true
    hoverLoad: cfg.hover_load !== false,          // 默认 true（悬浮才加载，避免多 WebGL 同开卡死）
    hoverPreview: cfg.hover_preview !== false,    // 默认 true（悬浮自动预览）
  };

  // ★ 滚动懒加载（v1）：基于 IntersectionObserver。
  //   - 默认开启：列数 >= 3 时（容易出现「总行数超过可视区域」）→ 避免一次性加载 100+ iframe 把 WebGL 卡死
  //   - 默认关闭：列数 <= 2 时（可视区域基本能容下所有卡片）→ 一次性加载体验更好
  //   - 可通过后台 cfg.lazy_load 显式控制（true/false），未设置时按列数自动判断
  const lazyLoadEnabled = useMemo(() => {
    if (typeof cfg.lazy_load === 'boolean') return cfg.lazy_load;
    return layoutColumns >= 3;  // 默认行为：3+ 列时开启懒加载
  }, [cfg.lazy_load, layoutColumns]);

  // ★ 强制全部加载：用户主动点击「全部加载」按钮 → 跳过 IntersectionObserver，全部激活
  const [forceAll, setForceAll] = useState(false);

  // ★ IntersectionObserver：监听所有 sg-card-webp 元素，进入视口 → requestActive
  const gridRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!lazyLoadEnabled || forceAll) return;
    const grid = gridRef.current;
    if (!grid) return;

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          const id = (entry.target as HTMLElement).dataset.modelId;
          if (id) requestActive(id);
        });
      },
      {
        // ★ 提前 200px 触发（rootMargin），让用户滚动到一半时已经开始加载，体验更顺滑
        rootMargin: '0px 0px 200px 0px',
        threshold: 0.01,
      }
    );

    const cards = grid.querySelectorAll<HTMLElement>('.sg-card-webp');
    cards.forEach((c) => observer.observe(c));

    return () => observer.disconnect();
  }, [lazyLoadEnabled, forceAll, sogModels, requestActive]);

  // ★ 首屏可见行数强制加载：页面挂载时立即激活可视区域内的卡片（不等 IntersectionObserver）
  useEffect(() => {
    if (!lazyLoadEnabled || forceAll) return;
    const grid = gridRef.current;
    if (!grid) return;
    const rect = grid.getBoundingClientRect();
    const cardH = (cardConfig.cardHeight || 260) + 16; // +gap
    const visibleRows = Math.max(1, Math.ceil((window.innerHeight - rect.top) / cardH));
    const visibleCount = visibleRows * layoutColumns;
    // 立即激活前 visibleCount 张
    sogModels.slice(0, visibleCount).forEach((m) => requestActive(m.id));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lazyLoadEnabled, forceAll, sogModels, layoutColumns, cardConfig.cardHeight]);

  // ★ 模型切换面板配置（后台控制）
  const switcherSide = (cfg.model_switcher_side === 'left' ? 'left' : 'right') as 'left' | 'right';
  const showSwitcher = cfg.show_model_switcher !== false;  // 默认显示
  // ★ 模型切换面板 X/Y 偏移（后台 config.model_switcher_x/y）：与 GalleryPage 保持一致语义
  const switcherOffsetX = typeof cfg.model_switcher_x === 'number' ? cfg.model_switcher_x : 0;
  const switcherOffsetY = typeof cfg.model_switcher_y === 'number' ? cfg.model_switcher_y : 0;

  return (
    // ★ 不要在此处 overflowY:auto + height calc：父级 .app-main 已经有 overflow:auto（App.css:47），
    //   再嵌套一层滚动容器会造成「双滚动条」（页面滚 + 内层网格滚）。
    //   仅保留 position:relative 让 portal 全屏遮罩可定位即可。
    <div className="supersplat-gallery-page" style={{ position: 'relative', minHeight: 'calc(100vh - var(--nav-height, 56px))' }}>
      {/* 顶栏已移除：模型数量统计和提示文字影响美观，网格直接展示模型卡片 */}

      {/* ★ 懒加载控制条：开启懒加载时显示「全部加载」按钮，点击后强制全部激活所有卡片 */}
      {lazyLoadEnabled && !forceAll && sogModels.length > MAX_ACTIVE_IFRAMES && (
        <div style={{
          position: 'absolute', top: 12, right: 16, zIndex: 50,
          background: 'rgba(15,23,42,0.85)', backdropFilter: 'blur(8px)',
          border: '1px solid rgba(99,145,255,0.3)', borderRadius: 8,
          padding: '6px 12px', display: 'flex', alignItems: 'center', gap: 8,
          color: '#cbd5e1', fontSize: 12,
        }}>
          <span style={{ opacity: 0.85 }}>当前已激活 {lruActiveIdsRef.current.length} / {sogModels.length}（滚动自动加载）</span>
          <button
            className="sog-loadall-btn"
            onClick={() => {
              setForceAll(true);
              // 立即激活所有卡片
              sogModels.forEach((m) => requestActive(m.id));
            }}
          >
            全部加载
          </button>
        </div>
      )}
      {lazyLoadEnabled && forceAll && (
        <div style={{
          position: 'absolute', top: 12, right: 16, zIndex: 50,
          background: 'rgba(15,23,42,0.85)', backdropFilter: 'blur(8px)',
          border: '1px solid rgba(34,197,94,0.3)', borderRadius: 8,
          padding: '6px 12px', color: '#86efac', fontSize: 12,
        }}>
          ✓ 已全部加载（共 {sogModels.length} 个）
        </div>
      )}

      {/* ★ 全屏模式样式：当前卡片 iframe 容器变 fixed 铺满全屏（不移动 DOM，避免 viewer 重新初始化）
          用全局 style 标签通过 attribute 选择器精确控制，避免影响网格布局 */}
      {expandedModelId && (
        <style>{`
          .sg-grid-webp.sg-grid-fullscreen {
            position: fixed !important; inset: 0 !important; z-index: 9990 !important;
            background: #000 !important; padding: 0 !important; margin: 0 !important;
          }
          .sg-grid-webp.sg-grid-fullscreen > .sg-card-webp:not(.sg-card-webp-expanded) {
            visibility: hidden !important;
          }
          .sg-card-webp-expanded > .sg-card-iframe {
            position: fixed !important; inset: 0 !important;
            width: 100vw !important; height: 100vh !important;
            z-index: 9995 !important;
            border-radius: 0 !important;
          }
          .sg-card-webp-expanded > .sg-card-iframe iframe {
            width: 100% !important; height: 100% !important;
          }
          .sg-card-webp-expanded > .sg-card-overlay {
            display: none !important;
          }
          /* 模型切换轨道：外层已 fixed 定位并给定 148px 宽，轨道本体改为填满外层，
             避免 gallery 弹框里的 absolute top/right 偏移在全屏入口错位 */
          .sg-rail-host .gallery-modal-rail {
            position: static !important;
            width: 100% !important; height: 100% !important;
            top: auto !important; right: auto !important; bottom: auto !important; left: auto !important;
            animation: none !important;
          }
          /* 窄屏（含系统 125%/150% 缩放）：Gallery 的响应式会把轨道改成底部横条，
             这里同步把外层外壳改成底部通栏，否则轨道会被 148px 竖槽裁成左上角一小块 */
          @media (max-width: 900px) {
            .sg-rail-host {
              top: auto !important; bottom: 12px !important;
              left: 12px !important; right: 12px !important;
              width: auto !important; height: 96px !important;
              margin-top: 0 !important;
            }
            .sg-rail-host .gallery-modal-rail {
              position: static !important;
              width: 100% !important; height: 100% !important;
              max-height: none !important;
              top: auto !important; right: auto !important; bottom: auto !important; left: auto !important;
            }
          }
        `}</style>
      )}

      {/* ── 网格卡片区域（复用 SuperSplatGalleryPage 的 sg-grid-webp 布局；列数受后台 layoutKey 控制）
          ★ 全屏模式下整个网格变 fixed 黑色背景，让当前卡片的 iframe 容器"飞"到全屏显示（不移动 DOM） */}
      <div
        ref={gridRef}
        className={`sg-grid-webp ${expandedModelId ? 'sg-grid-fullscreen' : ''}`}
        style={{
          display: 'grid',
          // ★ 2026-08-06：card_width > 0 时按固定像素等分（每列 Npx）；否则按 layoutColumns 1fr 等分
          gridTemplateColumns: cardConfig.cardWidth && cardConfig.cardWidth > 0
            ? `repeat(${layoutColumns}, ${cardConfig.cardWidth}px)`
            : layoutColumns === 1
              ? '1fr'
              : `repeat(${layoutColumns}, minmax(0, 1fr))`,
          gap: '16px',
          padding: '16px',
        }}
      >
        {sogModels.map(model => (
          <SogLabCard key={model.id} model={{ ...model, camera: sogCameras[model.id] }} cardConfig={cardConfig} menuEngine={menuEngine}
            isExpanded={expandedModelId === model.id}
            lruActive={isLruActive(model.id)}
            onExpand={() => {
              setExpandedModelId(model.id);
              requestActive(model.id); // 展开也记入 LRU，确保保留
            }}
            onHoverActivate={() => requestActive(model.id)}
          />
        ))}
        {!modelsLoading && sogModels.length === 0 && (
          <div style={{ gridColumn: '1 / -1', textAlign: 'center', color: '#94a3b8', padding: '40px' }}>
            {t.showcase.emptySog}
          </div>
        )}
        {/* ★ 滚动分页哨兵：距底部 600px 即预取下一页（懒加载，缩略图本身 loading="lazy"） */}
        <div ref={gridSentinelRef} style={{ gridColumn: '1 / -1', height: 1 }} />
        <div style={{
          gridColumn: '1 / -1', textAlign: 'center', color: '#64748b', fontSize: 12, padding: '10px 0 24px',
        }}>
          {modelsLoading
            ? '加载中…'
            : (sogHasMore
              ? `已加载 ${sogModels.length} / ${sogTotal || '…'} 个（继续滚动加载更多）`
              : `✓ 已全部加载（共 ${sogModels.length} 个）`)}
        </div>
      </div>

      {/* ── 全屏预览 UI 覆盖层（仅按钮/ModelRail 用 Portal 到 body，iframe 留在原 DOM 不移动）── */}
      {expandedModel && createPortal(
        <>
          {/* ★ 复用 Gallery 的 ModelRail：右侧/左侧模型切换面板
                X/Y 偏移（model_switcher_x/y）应用到外层 div，与 GalleryPage 的 ModelSwitcherSidebar 语义一致 */}
          {showSwitcher && (
            <div className="sg-rail-host" style={{
              position: 'fixed',
              top: 60, bottom: 16,
              [switcherSide]: `calc(14px + ${switcherOffsetX}px)`,
              marginTop: switcherOffsetY,
              width: (railCollapsed && !railNarrow) ? 36 : 148, zIndex: 10005,
              transition: 'width 180ms ease',
            }}>
              {(railCollapsed && !railNarrow) ? (
                <div
                  title="展开模型列表"
                  onClick={() => { railHoverRef.current = true; expandRail(); }}
                  onMouseEnter={() => { railHoverRef.current = true; expandRail(); }}
                  onMouseLeave={() => { railHoverRef.current = false; scheduleRailCollapse(); }}
                  style={{
                    width: '100%', height: '100%', cursor: 'pointer', userSelect: 'none',
                    display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12,
                    background: 'rgba(8,14,26,0.88)', backdropFilter: 'blur(12px)',
                    border: '1px solid rgba(120,160,255,0.18)', borderRadius: 10,
                    color: '#9fb2d6', boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
                  }}
                >
                  <div style={{ writingMode: 'vertical-rl', textOrientation: 'mixed', fontSize: 12, letterSpacing: 2 }}>模型列表</div>
                  <div style={{ fontSize: 16, lineHeight: 1 }}>{switcherSide === 'right' ? '◀' : '▶'}</div>
                </div>
              ) : (
                <div
                  style={{ width: '100%', height: '100%' }}
                  onMouseEnter={() => { railHoverRef.current = true; if (railCollapseTimer.current) { clearTimeout(railCollapseTimer.current); railCollapseTimer.current = null; } }}
                  onMouseLeave={() => { railHoverRef.current = false; scheduleRailCollapse(); }}
                >
                  <ModelRail
                    models={sogModels.map(m => ({
                      id: m.id, name: m.name,
                      thumbnail_url: m.thumbnail || (m.isStreamed ? '' : `/static/previews/${m.id}.webp`),
                      fallback: '🎬',
                    }))}
                    activeId={expandedModelId ?? undefined}
                    onSelect={(m) => {
                      const sogModel = sogModels.find(x => x.id === m.id);
                      if (sogModel) setExpandedModelId(sogModel.id);
                    }}
                  />
                </div>
              )}
            </div>
          )}

          {/* ★ 单个浮层关闭按钮 */}
          <button
            onClick={() => setExpandedModelId(null)}
            title={t.showcase.closePreview}
            style={{
              position: 'fixed', top: 12, left: 12, zIndex: 10010,
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              width: 36, height: 36, borderRadius: '50%', cursor: 'pointer',
              background: 'rgba(15,23,42,0.75)', color: '#fff',
              border: '1px solid rgba(255,255,255,0.25)', fontSize: 16, fontWeight: 700,
              boxShadow: '0 2px 10px rgba(0,0,0,0.5)', backdropFilter: 'blur(8px)',
            }}
          >
            ✕
          </button>
        </>,
        document.body
      )}
    </div>
  );
}
