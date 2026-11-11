/**
 * 引擎详情抽屉 — 技术文档与对接知识库（三引擎细腻对比版）
 * --------------------------------------------------------------------------
 * 点击引擎列表「文档」图标打开，展示：
 *   1. 引擎元数据（来自 DB）
 *   2. 各 engine_kind 的渲染架构、入口文件、URL 参数规范
 *   3. ★ 三引擎逐参数对比：Showcase（主画廊）vs SOG（实验模式）vs 分享页(/view/:id)
 *   4. 已知踩坑记录与修复状态
 *
 * 设计目标：新接入引擎时，只需看此抽屉即可知道需要对接哪些参数和文件。
 * 每一个「看起来一样但实际不一样」的微妙差异都标注出来。
 */

import { useState, useRef } from 'react';
import { Drawer, Descriptions, Tag, Typography, Divider, Alert, Space, Badge, Tabs } from 'antd';
import {
  CodeOutlined, WarningOutlined,
  CheckCircleOutlined, InfoCircleOutlined,
  DatabaseOutlined, ApiOutlined, DiffOutlined, FolderOpenOutlined,
  BugOutlined, ExclamationCircleOutlined,
} from '@ant-design/icons';
import type { RenderEngineRecord } from '../pages/EngineVersionManagement';
import { tf } from '@/i18n/dict';

const { Text, Paragraph, Title } = Typography;

// ─── 页签定义 ────────────────────────────────────────────────
const TAB_ITEMS = [
  { key: 'meta', label: tf('元数据'), icon: <DatabaseOutlined />, anchor: '#drawer-meta' },
  { key: 'arch', label: tf('渲染架构'), icon: <CodeOutlined />, anchor: '#drawer-arch' },
  { key: 'diff', label: tf('三引擎对比'), icon: <DiffOutlined />, anchor: '#drawer-diff' },
  { key: 'entry', label: tf('代码入口'), icon: <FolderOpenOutlined />, anchor: '#drawer-entry' },
  { key: 'gotcha', label: tf('踩坑记录'), icon: <BugOutlined />, anchor: '#drawer-gotcha' },
];

// ─── 各 engine_kind 的技术规格（知识库）────────────────────────────
const ENGINE_KIND_DOCS: Record<string, {
  label: string;
  color: string;
  description: string;
  entryFile: string;
  renderTech: string;
  supportedFormats: string[];
  urlParams: { key: string; desc: string; required?: boolean }[];
  showcaseEntry: string;
  sogEntry: string;
  publishEntry: string;     // ★ 新增：分享页入口
  gotchas: string[];
}> = {
  iframe: {
    label: tf('iframe 嵌入式'),
    color: '#8b5cf6',
    description: tf('通过 <iframe> 嵌入独立 viewer 页面（Viewer26/SuperSplat/Twin 等），viewer 内部自行管理 WebGL 上下文。官网最常用的引擎类型，三种渲染场景（Showcase/SOG/分享页）均使用此类引擎。'),
    entryFile: '/app/{engine_key}/index.html 或 /app/_clones/{engine_key}/index.html',
    renderTech: 'WebGL / WebGPU（viewer 内部实现，如 Three.js / SuperSplat-Viewer）',
    supportedFormats: ['sog', 'ply', 'spz', 'ksplat', 'rad', 'glb', 'gltf'],
    urlParams: [
      { key: 'content', desc: '模型 URL（meta.json / lod-meta.json / .glb 等）。⚠️ 三引擎编码方式不同！', required: true },
      { key: 'camera', desc: '相机参数 JSON。⚠️ 格式必须为 {position,angles,distance,fov,mode}（viewer26原生）。computeFrameCamera 返回 {position,target,fov} 需转换。', required: false },
      { key: 'poster', desc: '缩略图 URL。⚠️ Showcase 带 _v 版本号防缓存，SOG 直接 encodeURIComponent，分享页原样 set。', required: false },
      { key: 'noui', desc: '隐藏 NavCursor 蓝色圈。⚠️ Showcase 用 \'true\'，SOG/分享页用 \'1\'。viewer26 内部判断方式需确认。', required: false },
      { key: 'noanim', desc: '关闭相机自动 fit 动画。⚠️ 同上，值类型不一致。', required: false },
      { key: 'webgl', desc: '强制 WebGL。⚠️ Showcase/分享页用 \'1\'，SOG 用无值标志位 &webgl。', required: false },
      { key: 'modelTransform', desc: '坐标系校正 JSON（rotation/scale/offset）', required: false },
      { key: '_cb', desc: '缓存击穿版本戳。⚠️ 仅分享页有此参数！Showcase/SOG 缺失可能导致部署后用到旧版 viewer JS。', required: false },
      { key: 'settings', desc: '标注 settings API 路径。⚠️ 仅分享页有！用于加载已保存的标注数据。', required: false },
    ],
    showcaseEntry: 'ShowcasePage.tsx → ModelPreviewModal (:480) → iframeSrc useMemo (:622)',
    sogEntry: 'ShowcasePage.tsx → SogLabView (:2012) → SogLabCard (:1697) → src useMemo (:1798)',
    publishEntry: 'PublishedViewerPage.tsx → PublishedModelViewer.tsx → AnnotationLayer (:67) → buildIframeSrc()',
    gotchas: [
      '★ 首帧"萎缩一团"：必须传 &noanim=1 + &camera={bbox固化相机}。camera 格式必须是 {position,angles,distance,fov}（viewer26 原生格式），不能用 computeFrameCamera 返回的 {position,target,fov}——需做格式转换（2026-08-29 第33轮修复）',
      '★ 海报黑屏闪烁：条件渲染 {!viewerReady && (} 导致 DOM 突然卸载。改为 opacity+transition 渐变淡出 + 动态 settle 延迟（流式1800ms+sizeExtra，最大12s兜底）',
      '★ postMessage 时序竞争：监听器不能在 active effect 中注册（if(!active)return），否则缓存命中时 first-frame 消息在注册前发出→永久丢失。改为始终注册+source过滤（2026-08-29 第33轮修复）',
      '★ LRU 重悬浮黑屏：LRU 弹出时必须同步重置 viewerReady/isLoaded/active，否则状态残留导致新 iframe 无海报覆盖',
      '★ 同源限制：同域名下最多 ~6-8 个 WebGL context，需 LRU 管理活跃 iframe 数量（MAX_ACTIVE_IFRAMES=5）',
      '★ 全屏不重新加载：SogLabCard 通过 CSS 让 iframe 容器变 fixed 铺满全屏，viewer 内部 DOM 不变 → 不重新初始化',
      '⚠️ URL 参数值格式不一致（重大隐患）：noui/noanim 在 Showcase 用 "true" 而 SOG/分享页用 "1"；webgl 在 SOG 用无值标志位；content 在 SOG 用了 encodeURIComponent 而其他两处没有。viewer26 内部解析需兼容这些差异。',
      '⚠️ 缓存击穿缺失：仅分享页传 _cb 参数。Showcase/SOG 部署新版本后可能仍用旧版 viewer JS 缓存，导致修复不生效。',
      '⚠️ viewerParams 扩展仅 Showcase 有：后台配置的 18 个操控参数（fov/flySpeed/rotateSpeed 等）只在 Showcase 的 iframeSrc 中拼接，SOG 和分享页完全缺失。',
    ],
  },
  spark: {
    label: tf('Spark 3D（本地引擎）'),
    color: '#10b981',
    description: tf('通过 EngineManager 在当前页面 DOM 中直接挂载 Spark WebGL canvas（非 iframe）。性能最优，无跨域/通信开销。仅 Showcase 静态网格使用，不支持 SOG 和分享页。'),
    entryFile: 'npm 包 (@anthropic-ai/spark 或类似)，无需 viewer_path',
    renderTech: 'WebGL（Spark 自研渲染器，基于 Three.js 定制）',
    supportedFormats: ['glb', 'gltf'],
    urlParams: [
      { key: 'modelUrl', desc: '模型 .glb/.gltf URL', required: true },
      { key: 'modelTransform', desc: '坐标系校正（rotation/scale/offset）', required: false },
    ],
    showcaseEntry: 'ShowcasePage.tsx → ShowcaseStaticViewer (:230) → EngineManager.mount() → em.loadModel()',
    sogEntry: '❌ 不支持 SOG 模式（spark 仅处理 glb/gltf 格式，SOG 主要展示流式点云）',
    publishEntry: '❌ 分享页当前未接入 Spark（走 iframe viewer26）',
    gotchas: [
      '★ 仅支持 glb/gltf：Spark 是通用 3D 引擎，不支持 SOG/PLY/KSPLAT 等点云格式。',
      '★ 首帧延迟：EngineManager.mount() 后需等 ready 事件（加 450ms settle 延迟再报告 onStatus）。',
      '★ poster 由外部 React 层管理：Spark 没有 iframe 内部的 ?poster= 机制，海报完全由 ShowcaseStaticViewer 外层控制。',
      '⚠️ 三引擎覆盖不全：Spark 只在 Showcase 静态网格生效，SOG 和分享页均回退到 iframe 引擎。如果后台全局 stable 设为 spark，SOG/分享页不会跟随。',
    ],
  },
  threepipe: {
    label: tf('ThreePipe（本地引擎）'),
    color: '#3b82f6',
    description: tf('通过 EngineManager 挂载 ThreePipe WebGL canvas（非 iframe）。轻量级 Three.js 封装，适合简单 glb 场景。'),
    entryFile: 'npm 包（three-pipe 或类似），无需 viewer_path',
    renderTech: 'WebGL（基于 Three.js）',
    supportedFormats: ['glb', 'gltf'],
    urlParams: [
      { key: 'modelUrl', desc: '模型 .glb/.gltf URL', required: true },
    ],
    showcaseEntry: 'ShowcasePage.tsx → ShowcaseStaticViewer (:230)（与 Spark 共用同一入口，engine 参数区分）',
    sogEntry: '❌ 不支持 SOG 模式',
    publishEntry: '❌ 分享页未接入',
    gotchas: [
      '★ 与 Spark 共用 ShowcaseStaticViewer 入口：通过 engine 参数（\'spark\' | \'threepipe\'）区分。',
      '★ 功能较基础：无高级后处理/特效，适合预览型场景。',
    ],
  },
  aholo: {
    label: tf('AHolo（全息引擎）'),
    color: '#f59e0b',
    description: tf('实验性全息/体积渲染引擎，用于特殊展示效果。'),
    entryFile: '待定（实验中）',
    renderTech: 'WebGL/WebGPU（实验性）',
    supportedFormats: ['glb', '自定义格式'],
    urlParams: [],
    showcaseEntry: 'ShowcaseStaticViewer（如果集成）',
    sogEntry: '不支持',
    publishEntry: '不支持',
    gotchas: ['★ 实验阶段：API 和参数可能频繁变动。'],
  },
  mkkellogg: {
    label: tf('mkkellogg（点云引擎）'),
    color: '#ef4444',
    description: tf('mkkellogg/gaussian-splatting 点云渲染器，用于高斯 splatting 格式。'),
    entryFile: 'npm 包或 viewer_path',
    renderTech: 'WebGL（Gaussian Splatting）',
    supportedFormats: ['ksplat', 'ply', 'splats'],
    urlParams: [],
    showcaseEntry: 'ShowcaseStaticViewer（如果集成）',
    sogEntry: '有限支持',
    publishEntry: '未测试',
    gotchas: ['★ 主要用于 KSPLAT 格式：与 SuperSplat-Viewer 功能重叠，但实现不同。'],
  },
  playcanvas: {
    label: 'PlayCanvas',
    color: '#06b6d4',
    description: tf('PlayCanvas 引擎，支持官方套件同步和自定义场景。'),
    entryFile: '/app/twin-dashboard/index.html 或 PlayCanvas 官方 CDN',
    renderTech: 'WebGL（PlayCanvas Engine）',
    supportedFormats: ['glb', 'gltf', 'playcanvas 场景'],
    urlParams: [],
    showcaseEntry: 'iframe 路径（作为 iframe 类引擎使用时）',
    sogEntry: '可作为 iframe 类引擎绑定到 SOG',
    publishEntry: '可作为 iframe 类引擎使用',
    gotchas: [
      '★ 双模式：可走 iframe（有 viewer_path）或本地 SDK（无 viewer_path）。',
      '★ 官方套件：后台「官方套件」Tab 可同步 PlayCanvas 官方模板。',
    ],
  },
};

// ══════════════════════════════════════════════════════════════════
// ★ 三引擎细腻对比表（核心知识库）
// ══════════════════════════════════════════════════════════════════
// 数据来源：code-explorer 深度审计 ShowcasePage.tsx / PublishedModelViewer.tsx / AnnotationLayer.tsx
// 每一行都是一个"看起来一样但实际不一样"的真实差异

interface DiffRow {
  aspect: string;
  showcase: string;
  sog: string;
  publish: string;       // ★ 新增第三列
  note: string;
  severity?: 'info' | 'warning' | 'error'; // 差异严重程度
}

const THREE_ENGINE_DIFF: DiffRow[] = [
  // ── A. URL 参数构建 ──
  {
    aspect: 'A1. content 编码方式',
    showcase: 'iframeSrcPath(contentUrl) — http(s):// 开头原样返回，其余原样传入 params.set()',
    sog: 'encodeURIComponent(model.content) — 全量编码，/ 变 %2F',
    publish: 'params.set(\'content\', modelUrl) — resolveGalleryStreamUrl 解析后原样 set',
    note: '⚠️ SOG 用了 encodeURIComponent 可能导致路径解析异常。另外两处都不编码。viewer26 对 %2F 的容忍度未知。',
    severity: 'warning',
  },
  {
    aspect: 'A2. noui 参数值',
    showcase: 'params.set(\'noui\', \'true\') — 字符串 "true"',
    sog: '&noui=1 — 字符串 "1"',
    publish: 'params.set(\'noui\', \'1\') — 字符串 "1"',
    note: '⚠️ Showcase 用 "true"，其他用 "1"。若 viewer26 内部用 === \'true\' 判断则 Showcase 以外的不生效。',
    severity: 'warning',
  },
  {
    aspect: 'A3. noanim 参数值',
    showcase: 'params.set(\'noanim\', \'true\') — 字符串 "true"',
    sog: '&noanim=1 — 字符串 "1"',
    publish: 'params.set(\'noanim\', \'1\') — 字符串 "1"',
    note: '⚠️ 同 A2，值类型不一致。建议统一为 "1" 或统一为 "true"。',
    severity: 'warning',
  },
  {
    aspect: 'A4. webgl 参数格式',
    showcase: 'params.set(\'webgl\', \'1\') — 键值对 ?webgl=1',
    sog: 's += \'&webgl\' — 无值标志位 ?webgl（无 = 号）',
    publish: 'params.set(\'webgl\', \'1\') — 键值对 ?webgl=1',
    note: 'SOG 用无值标志位。viewer26 通常用 has(\'webgl\') 检查所以等效，但不排除某些解析逻辑依赖值。',
    severity: 'info',
  },
  {
    aspect: 'A5. poster URL 处理',
    showcase: '手动拼 sep + _v 版本号防缓存：thumbnailUrl + (&|?) + "_v=" + version',
    sog: 'encodeURIComponent(poster) — 全量编码缩略图 URL',
    publish: 'customPosterUrl 原样 set；或拼接 ${getModelBase()}/static/previews/${id}.webp',
    note: 'Showcase 的 _v 版本号机制最完善（部署新海报后强制刷新）。SOG 缺少此机制可能导致海报缓存不更新。',
    severity: 'info',
  },
  {
    aspect: 'A6. camera 参数来源链路',
    showcase: 'initialCameraParams(DB保存) > fallbackCamera(computeFrameCamera bbox) > 无',
    sog: 'model.camera(DB camera_params) > fallbackCamera(computeFrameCamera) > 无 → adaptedCamera 格式转换',
    publish: 'customCamera prop（PublishedViewerPage 从 metadata_json.camera_params 提取）→ 原样透传',
    note: 'SOG 多了一步 adaptedCamera 格式转换（第33轮修复）。分享页不做格式转换，依赖上游传入正确格式。',
    severity: 'info',
  },
  {
    aspect: 'A7. camera 格式',
    showcase: 'JSON.stringify(原始值) — 直接字符串化，假设已是 viewer26 原生格式',
    sog: 'JSON.stringify(adaptedCamera) — 经 FrameCamera{target} → Viewer26Camera{angles,distance} 转换',
    publish: 'JSON.stringify(customCamera) — 原样透传，未做格式适配',
    note: '⚠️ 如果分享页的 camera_params 存的是 FrameCamera 格式（来自 computeFrameCamera），会像 SOG 一样"萎缩一团"。分享页缺少格式转换。',
    severity: 'error',
  },
  {
    aspect: 'A8. modelTransform 来源',
    showcase: 'item.modelTransform（来自 metadata_json.renderConfig.modelTransform）',
    sog: '(model as any).modelTransform（同上，第33轮补充）',
    publish: 'customModelTransform prop（PublishedViewerPage 提取后传入）',
    note: '三者均已透传 ✅',
  },
  {
    aspect: 'A9. 独有参数',
    showcase: 'viewerParamsToSearchParams(resolvedEntryParams) — 18 个操控参数（fov/flySpeed/rotateSpeed 等）',
    sog: '无额外参数',
    publish: '_cb=版本戳（缓存击穿）+ settings=API路径（标注数据）',
    note: '⚠️ 操控参数仅 Showcase 生效；缓存击穿参数仅分享页有。SOG 两边都不占。',
    severity: 'warning',
  },
  // ── B. 引擎解析 ──
  {
    aspect: 'B1. 引擎路径解析',
    showcase: 'resolveViewer({relativePath:true}) → res.viewerPath + menuEngine/templateEngine',
    sog: 'resolveViewer({relativePath:true}) → 同上 + templateEngine 回退',
    publish: '❌ 硬编码 "/app/supersplat-viewer26/index.html" — 不走 resolveViewer！',
    note: '⚠️ 分享页硬编码 viewer26 路径，切换全局 stable 引擎后分享页不会跟随！这是已知断点。',
    severity: 'error',
  },
  // ── C. 相机/首帧 ──
  {
    aspect: 'C1. fallbackCamera 计算',
    showcase: '✅ computeFrameCamera(contentUrl) — Modal 打开时预取 meta.json 算 bbox',
    sog: '✅ computeFrameCamera(model.content) — 卡片激活时预取（第31轮对齐）',
    publish: '❌ 无 fallbackCamera 机制 — 只有 customCamera 有值才传，否则不传 camera 参数',
    note: '分享页缺少 fallbackCamera：如果用户没保存过镜头，首帧从默认视角开始 → 可能"萎缩一团"。',
    severity: 'warning',
  },
  // ── D. 海报/加载策略 ──
  {
    aspect: 'D1. 海报 DOM 层级',
    showcase: '双层：①viewer内部?poster=(#loadingWrap背景) ②Modal外层 poster div(zIndex 可选)',
    sog: '单层外层：opacity 渐变淡出的 poster div（zIndex:1，iframe zIndex:2）+ spinner overlay(zIndex:4）',
    publish: 'AnnotationLayer 内部管理：posterBg div + loading spinner',
    note: 'Showcase 的双层机制最稳健：viewer 内部 poster 是第一道防线，外部 poster 是保险。',
    severity: 'info',
  },
  {
    aspect: 'D2. 海报显隐策略',
    showcase: 'posterVisible/posterFading 状态机 + 条件渲染（!posterVisible 时卸载）',
    sog: '始终渲染 + opacity 过渡：opacity = viewerReady ? 0 : 1，transition 0.6s ease',
    publish: 'AnnotationLayer 内部 showPoster 状态控制',
    note: 'SOG 第30轮从条件渲染改为 opacity 过渡，消除 DOM 卸载黑屏闪烁。',
    severity: 'info',
  },
  {
    aspect: 'D3. settle 延迟时间',
    showcase: '动态：流式 1800ms + sizeExtra(每500MB+1s,最大6s) / 静态 600ms + sizeExtra，上限 12000ms',
    sog: '✅ 已对齐（第33轮）：同 Showcase 动态计算',
    publish: '固定值（AnnotationLayer 内部，约 300-500ms）',
    note: '分享页 settle 时间较短，大模型可能有黑屏闪烁风险。',
    severity: 'warning',
  },
  {
    aspect: 'D4. 加载指示器',
    showcase: 'Modal 内部 spinner + progress bar（viewer:progress 驱动）',
    sog: '独立 overlay(zIndex:4)：CSS spinner(@keyframes sog-spin) + progress bar + "加载中…"文案',
    publish: 'AnnotationLayer 内置 loading spinner',
    note: 'SOG 的 spinner 最完善（第27轮新增），覆盖无缩略图时的深靛蓝背景+图标+进度条。',
    severity: 'info',
  },
  // ── E. postMessage 监听 ──
  {
    aspect: 'E1. 监听器注册时机',
    showcase: 'useEffect([iframeRef]) — Modal 打开/iframe ref 变化时注册（iframe 始终存在）',
    sog: 'useEffect([model.isStreamed, fileSize]) — 组件首次渲染即注册，**始终活跃**（第33轮修复）',
    publish: 'AnnotationLayer 内部 useEffect — 挂载即注册',
    note: 'SOG 第33轮从"active effect 中注册"改为"始终注册+source过滤"，修复缓存命中时消息丢失。',
    severity: 'info',
  },
  {
    aspect: 'E2. 消息类型处理',
    showcase: 'viewer:first-frame / viewer:ready / viewer:progress 三消息 + settle 延迟揭屏',
    sog: '相同三消息 + 动态 settle + source 过滤(iframeRef.current?.contentWindow === e.source)',
    publish: 'AnnotationLayer 内部处理（含 viewer:loaded 初始化消息）',
    note: 'SOG 多了 source 过滤防止多卡片消息串台。',
    severity: 'info',
  },
  // ── F. LRU 管理 ──
  {
    aspect: 'F1. LRU 是否需要',
    showcase: '❌ 不需要（只有一个全屏 Modal，不存在多 iframe 并存）',
    sog: '✅ 必须（MAX_ACTIVE_IFRAMES=5，网格多卡片同时 hover 可能超限）',
    publish: '❌ 不需要（单模型只读页，只有一个 iframe）',
    note: '同源 WebGL context 上限 ~6-8 个。SOG 网格场景最容易触发超限。',
    severity: 'info',
  },
  {
    aspect: 'F2. LRU 弹出时状态重置',
    showcase: 'N/A',
    sog: 'setActive(false) + setViewerReady(false) + setIsLoaded(false) — 三状态同步清空',
    publish: 'N/A',
    note: 'SOG 第28轮补全 viewerReady/isLoaded 重置，修复 LRU 后重悬浮黑屏。',
    severity: 'info',
  },
  // ── G. 全屏展开 ──
  {
    aspect: 'G1. 全屏实现方式',
    showcase: '本身就是全屏 Modal（Dialog），不需要额外的全屏切换',
    sog: 'CSS fixed 铺满：sg-card-webp-expanded class 让 iframe 容器 position:fixed + inset:0',
    publish: '本身就是全屏页面（/view/:id 路由）',
    note: 'SOG 的 CSS 方案让 iframe DOM 不变、不重新加载 → 已渲染内容直接放大。',
    severity: 'info',
  },
  {
    aspect: 'G2. 全屏是否重新加载',
    showcase: 'N/A（本身全屏）',
    sog: '❌ 不重新加载 — iframe DOM 不变，只是 CSS 容器变大',
    publish: 'N/A（本身全屏）',
    note: 'SOG 全屏体验优于 Showcase：Showcase 关闭 Modal 会销毁 iframe，再次打开需重新加载。',
    severity: 'info',
  },
  // ── H. 错误处理 ──
  {
    aspect: 'H1. 超时兜底',
    showcase: 'POSTER_FORCE_REMOVE_MS 常量控制（约 30s）— 强制揭屏避免永久卡住',
    sog: '✅ 30s 超时 effect（第27轮新增）— setLoadTimedOut(true) + 显示重试按钮',
    publish: 'AnnotationLayer 内部超时（如有）',
    note: 'SOG 的超时+重试机制最完善。',
    severity: 'info',
  },
  {
    aspect: 'H2. 错误恢复',
    showcase: 'engineError 状态 + 可能有重试逻辑',
    sog: '重试按钮 → 重置全部状态(active/viewerReady/isLoaded/progress/engineError/loadTimedOut) + setActive(false)销毁重建',
    publish: '取决于 AnnotationLayer 实现',
    note: 'SOG 重试 = 完全重建 iframe（等同首次加载），最彻底但成本最高。',
    severity: 'info',
  },
  // ── I. 生命周期 ──
  {
    aspect: 'I1. iframe 创建时机',
    showcase: 'Modal open 时创建（visible=true），close 时 destroyOnHidden 销毁',
    sog: 'hover/expanded 触发 active=true 时创建；LRU 弹出 active=false 时销毁；prevActiveRef 防重复创建',
    publish: '组件挂载时创建（PublishedModelViewer mount）',
    note: 'SOG 的生命周期最复杂（受 hover/LRU/expand 三重因素影响）。',
    severity: 'info',
  },
  {
    aspect: 'I2. 首次激活守卫',
    showcase: 'N/A（Modal open 就是首次）',
    sog: 'prevActiveRef 跟踪：仅 active false→true 时 reset 状态；后续 hover/expand 不重复 reset',
    publish: 'N/A',
    note: 'SOG 第28轮新增 prevActiveRef，解决"已加载模型点全屏又看到 spinner"的问题。',
    severity: 'info',
  },
];

interface EngineDetailDrawerProps {
  open: boolean;
  onClose: () => void;
  record: RenderEngineRecord | null;
}

export default function EngineDetailDrawer({ open, onClose, record }: EngineDetailDrawerProps) {
  const [activeTab, setActiveTab] = useState('meta');
  const containerRef = useRef<HTMLDivElement>(null);

  if (!record) return null;

  const doc = ENGINE_KIND_DOCS[record.engine_kind] || ENGINE_KIND_DOCS.iframe;
  const isIframe = record.engine_kind === 'iframe' || !!record.viewer_path;

  // 按严重程度统计
  const errorCount = THREE_ENGINE_DIFF.filter(d => d.severity === 'error').length;
  const warnCount = THREE_ENGINE_DIFF.filter(d => d.severity === 'warning').length;

  return (
    <Drawer
      title={
        <Space wrap>
          <ApiOutlined />
          <span>{tf('引擎技术文档')}</span>
          <Tag color={doc.color}>{doc.label}</Tag>
          <Tag>{record.engine_key}@{record.version}</Tag>
          {isIframe && (
            <Badge count={errorCount} size="small" style={{ backgroundColor: '#f5222d' }}>
              <Tag color="error">{errorCount} 处重大差异</Tag>
            </Badge>
          )}
          {isIframe && warnCount > 0 && (
            <Badge count={warnCount} size="small" style={{ backgroundColor: '#fa8c16' }}>
              <Tag color="warning">{warnCount} 处隐患</Tag>
            </Badge>
          )}
        </Space>
      }
      placement="right"
      width={920}
      open={open}
      onClose={onClose}
      destroyOnHidden
      styles={{ body: { display: 'flex', flexDirection: 'column', overflow: 'hidden', padding: 0 } }}
    >
      {/* ★ 顶部页签栏 */}
      <div style={{
        borderBottom: '1px solid #f0f0f0',
        padding: '0 24px',
        background: '#fff',
        flexShrink: 0,
        zIndex: 10,
      }}>
        <Tabs
          activeKey={activeTab}
          onChange={(key) => {
            setActiveTab(key);
            const target = document.getElementById(`drawer-${key}`);
            if (target && containerRef.current) {
              containerRef.current.scrollTo({ top: target.offsetTop - 60, behavior: 'smooth' });
            }
          }}
          size="small"
          items={TAB_ITEMS.map((t) => ({
            key: t.key,
            label: (
              <Space size={4}>
                {t.icon}
                <span>{t.label}</span>
              </Space>
            ),
          }))}
        />
      </div>

      {/* ★ 内容区域（可滚动） */}
      <div ref={containerRef} style={{ flex: 1, overflowY: 'auto', padding: '16px 24px 24px' }}>

        {/* ═══════════════ Tab 1：元数据 ═══════════════ */}
        <div id="drawer-meta">
          <Title level={4}><DatabaseOutlined /> {tf('引擎元数据')}</Title>
          <Descriptions bordered size="small" column={2}>
            <Descriptions.Item label={tf('引擎标识')} span={1}>{record.engine_key}</Descriptions.Item>
            <Descriptions.Item label={tf('版本')}>
              <Tag color={record.status === 'stable' ? 'green' : record.status === 'beta' ? 'blue' : 'default'}>
                {record.version}
              </Tag>
              <Badge status={record.status === 'stable' ? 'success' : record.status === 'beta' ? 'processing' : 'default'} text={record.status} style={{ marginLeft: 8 }} />
            </Descriptions.Item>
            <Descriptions.Item label={tf('可读名称')}>{(record as any).display_name || '—'}</Descriptions.Item>
            <Descriptions.Item label={tf('别名')}>{(record as any).alias || '—'}</Descriptions.Item>
            <Descriptions.Item label={tf('技术栈')}><Tag color={doc.color}>{record.engine_kind}</Tag></Descriptions.Item>
            <Descriptions.Item label={tf('优先级')}>{record.priority}</Descriptions.Item>
            <Descriptions.Item label={tf('GPU 档位')}>{record.gpu_tier || '—'}</Descriptions.Item>
            <Descriptions.Item label={tf('最大文件大小')}>{record.max_file_size ? `${(record.max_file_size / 1024 / 1024).toFixed(0)} MB` : '—'}</Descriptions.Item>
            <Descriptions.Item label={tf('Viewer 路径')} span={2}>
              {record.viewer_path ? (
                <Paragraph copyable style={{ margin: 0 }}>
                  <Text code style={{ fontSize: 13 }}>{record.viewer_path}</Text>
                </Paragraph>
              ) : (
                <Tag color="green">npm 包渲染（无 viewer_path）</Tag>
              )}
            </Descriptions.Item>
            <Descriptions.Item label={tf('创建时间')} span={2}>{record.created_at ? new Date(record.created_at).toLocaleString() : '—'}</Descriptions.Item>
          </Descriptions>
        </div>

        <Divider />

        {/* ═══════════════ Tab 2：渲染架构 ═══════════════ */}
        <div id="drawer-arch">
          <Title level={4}><CodeOutlined /> {tf('渲染架构')}</Title>
          <Alert type="info" showIcon icon={<InfoCircleOutlined />} message={doc.description} style={{ marginBottom: 16 }} />

          <Descriptions bordered size="small" column={1}>
            <Descriptions.Item label={tf('渲染技术')}>{doc.renderTech}</Descriptions.Item>
            <Descriptions.Item label={tf('入口文件')}>
              <Paragraph copyable={{ text: doc.entryFile }} style={{ margin: 0 }}>
                <Text code>{doc.entryFile}</Text>
              </Paragraph>
            </Descriptions.Item>
            <Descriptions.Item label={tf('支持格式')}>
              <Space wrap>{doc.supportedFormats.map((f) => <Tag key={f}>{f}</Tag>)}</Space>
            </Descriptions.Item>
          </Descriptions>

          {isIframe && doc.urlParams.length > 0 && (
            <>
              <Divider orientation="left" plain><ApiOutlined /> iframe URL 参数规范</Divider>
              <Alert type="warning" showIcon message="⚠️ 以下参数在三引擎中的值格式可能不同！详见「三引擎对比」页签" style={{ marginBottom: 12 }} />
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                <thead>
                  <tr style={{ background: '#fafafa', textAlign: 'left' }}>
                    <th style={{ padding: '8px 12px', borderBottom: '2px solid #e8e8e8' }}>{tf('参数')}</th>
                    <th style={{ padding: '8px 12px', borderBottom: '2px solid #e8e8e8' }}>{tf('说明')}</th>
                    <th style={{ padding: '8px 12px', borderBottom: '2px solid #e8e8e8', width: 70 }}>{tf('必填')}</th>
                  </tr>
                </thead>
                <tbody>
                  {doc.urlParams.map((p) => (
                    <tr key={p.key} style={{ borderBottom: '1px solid #f0f0f0' }}>
                      <td style={{ padding: '8px 12px' }}><Text code copyable>{p.key}</Text></td>
                      <td style={{ padding: '8px 12px', fontSize: 12 }}>{p.desc}</td>
                      <td style={{ padding: '8px 12px' }}>{p.required ? <Tag color="red">{tf('必填')}</Tag> : <Tag>{tf('可选')}</Tag>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </div>

        <Divider />

        {/* ═══════════════ Tab 3：三引擎细腻对比 ═══════════════ */}
        <div id="drawer-diff">
          <Title level={4}><DiffOutlined /> {tf('三引擎细腻对比（Showcase / SOG / 分享页）')}</Title>
          <Alert
            type="error"
            showIcon
            icon={<ExclamationCircleOutlined />}
            message={`共 ${THREE_ENGINE_DIFF.length} 项对比维度 · ${errorCount} 处重大差异(red) · ${warnCount} 处隐患(orange)`}
            style={{ marginBottom: 16 }}
          />
          <Alert
            type="info"
            showIcon
            message={
              <span>
                <strong>Showcase</strong> = /showcase 主画廊（ModelPreviewModal :480）&nbsp;|&nbsp;
                <strong>SOG</strong> = /app/streamed-sog 实验模式（SogLabCard :1697）&nbsp;|&nbsp;
                <strong>{tf('分享页')}</strong> = /view/:id（PublishedModelViewer → AnnotationLayer）
              </span>
            }
            style={{ marginBottom: 16 }}
          />

          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead>
              <tr style={{ background: '#fafafa', textAlign: 'left' }}>
                <th style={{ padding: '8px 10px', borderBottom: '2px solid #e8e8e8', width: 140 }}>{tf('对比维度')}</th>
                <th style={{ padding: '8px 10px', borderBottom: '2px solid #e8e8e8', width: '25%' }}>
                  <Tag color="blue">Showcase</Tag>
                </th>
                <th style={{ padding: '8px 10px', borderBottom: '2px solid #e8e8e8', width: '25%' }}>
                  <Tag color="purple">SOG</Tag>
                </th>
                <th style={{ padding: '8px 10px', borderBottom: '2px solid #e8e8e8', width: '25%' }}>
                  <Tag color="green">{tf('分享页')}</Tag>
                </th>
                <th style={{ padding: '8px 10px', borderBottom: '2px solid #e8e8e8' }}>{tf('备注')}</th>
              </tr>
            </thead>
            <tbody>
              {THREE_ENGINE_DIFF.map((row, i) => (
                <tr
                  key={i}
                  style={{
                    borderBottom: '1px solid #f0f0f0',
                    background: i % 2 === 0 ? '#fff' : '#fafafa',
                    borderLeft: row.severity === 'error' ? '3px solid #ff4d4f' : row.severity === 'warning' ? '3px solid #faad14' : '3px solid transparent',
                  }}
                >
                  <td style={{ padding: '8px 10px', fontWeight: 600, fontSize: 11.5 }}>{row.aspect}</td>
                  <td style={{ padding: '8px 10px' }}>
                    <Paragraph style={{ margin: 0, fontSize: 11.5 }} ellipsis={{ rows: 3, expandable: true, symbol: '更多' }}>
                      {row.showcase.includes('✅') ? <CheckCircleOutlined style={{ color: '#52c41a', marginRight: 4, fontSize: 11 }} /> : null}
                      {row.showcase.includes('❌') ? <WarningOutlined style={{ color: '#ff4d4f', marginRight: 4, fontSize: 11 }} /> : null}
                      {row.showcase}
                    </Paragraph>
                  </td>
                  <td style={{ padding: '8px 10px' }}>
                    <Paragraph style={{ margin: 0, fontSize: 11.5 }} ellipsis={{ rows: 3, expandable: true, symbol: '更多' }}>
                      {row.sog.includes('✅') ? <CheckCircleOutlined style={{ color: '#52c41a', marginRight: 4, fontSize: 11 }} /> : null}
                      {row.sog.includes('❌') ? <WarningOutlined style={{ color: '#ff4d4f', marginRight: 4, fontSize: 11 }} /> : null}
                      {row.sog}
                    </Paragraph>
                  </td>
                  <td style={{ padding: '8px 10px' }}>
                    <Paragraph style={{ margin: 0, fontSize: 11.5 }} ellipsis={{ rows: 3, expandable: true, symbol: '更多' }}>
                      {row.publish.includes('✅') ? <CheckCircleOutlined style={{ color: '#52c41a', marginRight: 4, fontSize: 11 }} /> : null}
                      {row.publish.includes('❌') ? <WarningOutlined style={{ color: '#ff4d4f', marginRight: 4, fontSize: 11 }} /> : null}
                      {row.publish}
                    </Paragraph>
                  </td>
                  <td style={{ padding: '8px 10px', color: '#666', fontSize: 11.5 }}>{row.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <Divider />

        {/* ═══════════════ Tab 4：代码入口索引 ═══════════════ */}
        <div id="drawer-entry">
          <Title level={4}><FolderOpenOutlined /> {tf('代码入口索引')}</Title>
          <Alert type="info" showIcon message="点击路径可复制，方便在 IDE 中快速定位" style={{ marginBottom: 16 }} />

          <Descriptions bordered size="small" column={1}>
            <Descriptions.Item label={tf('Showcase 主视图渲染（Modal）')}>
              <Paragraph copyable style={{ margin: 0 }}>
                <Text code type="success">{doc.showcaseEntry}</Text>
              </Paragraph>
            </Descriptions.Item>
            <Descriptions.Item label={tf('SOG 实验模式渲染（Card）')}>
              <Paragraph copyable style={{ margin: 0 }}>
                <Text code type="warning">{doc.sogEntry}</Text>
              </Paragraph>
            </Descriptions.Item>
            {isIframe && (
              <Descriptions.Item label={tf('分享页渲染（PublishedViewer）')}>
                <Paragraph copyable style={{ margin: 0 }}>
                  <Text code type="warning">{doc.publishEntry}</Text>
                </Paragraph>
              </Descriptions.Item>
            )}
            <Descriptions.Item label={tf('引擎版本解析层')}>
              <Paragraph copyable style={{ margin: 0 }}>
                <Text code>src/core/template/resolveViewer.ts — resolveViewer()</Text>
              </Paragraph>
            </Descriptions.Item>
            <Descriptions.Item label={tf('引擎列表管理页')}>
              <Paragraph copyable style={{ margin: 0 }}>
                <Text code>src/admin/modules/template/pages/EngineVersionManagement.tsx</Text>
              </Paragraph>
            </Descriptions.Item>
            <Descriptions.Item label={tf('菜单→引擎绑定面板')}>
              <Paragraph copyable style={{ margin: 0 }}>
                <Text code>src/admin/core/menu/EngineBindingPanel.tsx</Text>
              </Paragraph>
            </Descriptions.Item>
            <Descriptions.Item label={tf('Viewer 参数表单（18个操控参数）')}>
              <Paragraph copyable style={{ margin: 0 }}>
                <Text code>src/admin/modules/template/components/ViewerParamsForm.tsx</Text>
              </Paragraph>
            </Descriptions.Item>
            <Descriptions.Item label={tf('fallbackCamera 计算（bbox→相机）')}>
              <Paragraph copyable style={{ margin: 0 }}>
                <Text code>src/components/stream/StreamModelCard.ts — computeFrameCamera()</Text>
              </Paragraph>
            </Descriptions.Item>
            <Descriptions.Item label={tf('camera 格式转换（FrameCamera→Viewer26Camera）')}>
              <Paragraph copyable style={{ margin: 0 }}>
                <Text code>ShowcasePage.tsx SogLabCard — adaptedCamera useMemo (:1814-1832)</Text>
              </Paragraph>
            </Descriptions.Item>
            <Descriptions.Item label={tf('viewerParams → URL 参数映射')}>
              <Paragraph copyable style={{ margin: 0 }}>
                <Text code>src/utils/viewerParams.ts — viewerParamsToSearchParams()</Text>
              </Paragraph>
            </Descriptions.Item>
            <Descriptions.Item label={tf('分享页公开模型查询')}>
              <Paragraph copyable style={{ margin: 0 }}>
                <Text code>src/pages/Gallery/gallery.api.ts — fetchPublicModelById()</Text>
              </Paragraph>
            </Descriptions.Item>
            <Descriptions.Item label={tf('类型定义')}>
              <Paragraph copyable style={{ margin: 0 }}>
                <Text code>src/types/template.ts (NavEngineConfig) / src/types/render-config.ts (ViewerParams)</Text>
              </Paragraph>
            </Descriptions.Item>
          </Descriptions>
        </div>

        <Divider />

        {/* ═══════════════ Tab 5：踩坑记录 ═══════════════ */}
        <div id="drawer-gotcha">
          <Title level={4}><BugOutlined /> {tf('对接踩坑记录')}</Title>
          <Alert type="error" showIcon message={`共 ${doc.gotchas.length} 条已知问题（★ 高优先级 / ⚠️ 隐患 / ℹ️ 信息）`} style={{ marginBottom: 16 }} />

          {doc.gotchas.map((gotcha, i) => (
            <Alert
              key={i}
              type={gotcha.startsWith('★') ? 'error' : gotcha.startsWith('⚠️') ? 'warning' : 'info'}
              showIcon
              icon={gotcha.startsWith('★') || gotcha.startsWith('⚠️') ? <WarningOutlined /> : <InfoCircleOutlined />}
              message={gotcha.startsWith('★') ? gotcha.slice(1).trim().split('（')[0] : gotcha.startsWith('⚠️') ? gotcha.slice(2).trim().split('（')[0] : `注意 ${i + 1}`}
              style={{ marginBottom: 8 }}
              description={
                <span style={{ fontSize: 12, color: '#555' }}>
                  {gotcha.includes('（') ? gotcha.slice(gotcha.indexOf('（') + 1) : gotcha}
                </span>
              }
            />
          ))}

          <Divider orientation="left" plain>{tf('修复时间线')}</Divider>
          <Descriptions bordered size="small" column={1}>
            <Descriptions.Item label={tf('第31轮')}>
              <Text type="success">SOG 对齐 Showcase fallbackCamera + noanim</Text>
            </Descriptions.Item>
            <Descriptions.Item label={tf('第32轮')}>
              新增 EngineDetailDrawer 技术文档抽屉
            </Descriptions.Item>
            <Descriptions.Item label={tf('第33轮')}>
              <Text type="warning">camera 格式转换 + postMessage 时序 + 动态 settle + modelTransform</Text>
            </Descriptions.Item>
            <Descriptions.Item label={tf('第34轮')}>
              <Text type="warning">Tabs 页签 + 独立文档列 + 三引擎细腻对比</Text>
            </Descriptions.Item>
          </Descriptions>
        </div>

        <div style={{ height: 40 }} />
      </div>
    </Drawer>
  );
}
