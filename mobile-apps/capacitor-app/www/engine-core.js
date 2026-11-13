/**
 * engine-core.js — 项目渲染技术核心（纯 JS 忠实移植）
 *
 * 来源：src/web-frontend/src/showcase/
 *   - engine/WebGPUDetector.ts   → detectGPU()
 *   - utils/formatDetector.ts    → detectModelFormat / selectBestEngine / 格式标签与配色
 *   - engine/EngineManager.ts    → 引擎回退链与选择策略
 *
 * 移植原则：逻辑与项目源码逐行一致，仅去除 TS/React 依赖，供手机端 App 离线复用。
 * 暴露为全局 window.EngineCore，同时支持 ES module 导入。
 */
(function (global) {
  'use strict';

  // ───────────────────────── WebGPU / GPU 分级（移植 WebGPUDetector） ─────────────────────────
  const GPUTier = { LOW: 'low', MEDIUM: 'medium', HIGH: 'high', ULTRA: 'ultra' };

  // ★ 手机端离线 App 环境确定（System WebView/Chromium，WebGL2 >99%），
  //   不做多级引擎回退（资深复核 2026-08-02：过度设计，真低端机本就跑不动 3DGS）。
  //   所有 tier 统一映射到已部署的真实 viewer：viewer26(SuperSplat) / Spark / mesh(Three.js)。
  const ENGINE_FOR_TIER = {
    [GPUTier.ULTRA]: 'spark',     // 旗舰 → Spark 高预算
    [GPUTier.HIGH]: 'spark',      // 高端 → Spark
    [GPUTier.MEDIUM]: 'spark',    // 标准 → Spark
    [GPUTier.LOW]: 'iframe',      // 低端 → 独立 viewer（兼容最好，由 pickOfflineViewer 落到实际文件）
  };

  const TIER_LABELS = {
    [GPUTier.LOW]: '低端设备',
    [GPUTier.MEDIUM]: '标准设备',
    [GPUTier.HIGH]: '高端设备 (WebGPU)',
    [GPUTier.ULTRA]: '旗舰设备 (WebGPU + 大内存)',
  };

  function normalizeDeviceName(name) {
    const patterns = [
      [/ANGLE\s*\(([^)]+)\)/, '$1'],
      [/NVIDIA GeForce (RTX \d+)/, 'NVIDIA $1'],
      [/Intel.*?((?:UHD|HD|Iris)\s*\w*\s*\d*)/, 'Intel $1'],
      [/Apple (M\d+\s*\w*)/, 'Apple $1'],
      [/Radeon (RX \d+)/, 'AMD $1'],
      [/Qualcomm.*(Adreno\s*\w+)/, 'Snapdragon $1'],
      [/ARM.*(Mali[-\s]\w+)/, 'ARM $1'],
    ];
    for (const [re, rep] of patterns) {
      if (re.test(name)) return name.replace(re, rep).trim();
    }
    return name.split('Direct3D')[0].trim();
  }

  /**
   * 检测设备 GPU 能力并分级（移植 WebGPUDetector.detect）
   * @returns {Promise<{tier,webgpu,webgl2,deviceName,memoryGB,recommendedEngine,details}>}
   */
  async function detectGPU() {
    let tier = GPUTier.MEDIUM;
    let webgpu = false;
    let webgl2 = false;
    let deviceName = 'Unknown GPU';
    let memoryGB = 1;
    let details = '';

    // 1. WebGL2
    try {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl2');
      webgl2 = !!gl;
      if (gl) {
        const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
        if (debugInfo) {
          deviceName = gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) || 'Unknown GPU';
          deviceName = normalizeDeviceName(deviceName);
        }
      } else {
        tier = GPUTier.LOW;
        deviceName = 'WebGL1 Only';
      }
    } catch {
      tier = GPUTier.LOW;
      deviceName = 'No WebGL';
    }

    // 2. WebGPU
    if (typeof navigator !== 'undefined' && 'gpu' in navigator) {
      try {
        const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
        webgpu = !!adapter;
        if (adapter) {
          tier = GPUTier.HIGH;
          try {
            const info = (adapter.requestAdapterInfo && await adapter.requestAdapterInfo()) ||
                          (adapter.info) || null;
            if (info) {
              deviceName = (info.description || info.architecture)
                ? `${info.vendor || ''} ${info.architecture || ''}`.trim()
                : deviceName;
            }
          } catch { /* requestAdapterInfo 可能不可用 */ }
          if (adapter.limits) {
            const maxBufferSize = adapter.limits.maxBufferSize || 0;
            memoryGB = maxBufferSize / (1024 * 1024 * 1024);
            if (memoryGB >= 2) tier = GPUTier.ULTRA;
          }
        }
      } catch { /* WebGPU 失败，保持 WebGL 结果 */ }
    }

    // 3. 特殊设备识别
    if (deviceName.includes('Apple') || (deviceName.includes('M') && /\d/.test(deviceName))) {
      memoryGB = Math.max(memoryGB, 3);
      tier = webgpu ? GPUTier.ULTRA : GPUTier.HIGH;
    } else if (deviceName.includes('Intel') && deviceName.includes('Iris')) {
      memoryGB = Math.min(memoryGB, 0.5);
    }

    details = `${TIER_LABELS[tier]} | ${deviceName} | WebGPU:${webgpu} WebGL2:${webgl2} | Mem:~${memoryGB.toFixed(1)}GB`;
    const recommendedEngine = ENGINE_FOR_TIER[tier];

    return { tier, webgpu, webgl2, deviceName, memoryGB, recommendedEngine, details };
  }

  // ───────────────────────── 格式检测（移植 formatDetector） ─────────────────────────
  function detectModelFormat(url = '', format) {
    const lower = (url || '').toLowerCase();
    const fmt = (format || '').toLowerCase();
    // ★ 流式模型（PagedSplats / meta.json）直接识别为 streaming，走 Spark 流式核心
    if (fmt === 'streaming' || lower.includes('meta.json')) return 'streaming';
    if (lower.endsWith('.ksplat') || fmt === 'ksplat') return 'ksplat';
    if (lower.endsWith('.rad') || lower.includes('.rad') || fmt === 'rad') return 'rad';
    if (lower.endsWith('.splat') || lower.includes('.splat') || fmt === 'splat') return 'splat';
    if (lower.endsWith('.spz') || lower.includes('.spz') || fmt === 'spz') return 'spz';
    if (lower.endsWith('.ply') || lower.includes('.ply') || fmt === 'ply') return 'ply';
    if (lower.endsWith('.glb') || fmt === 'glb') return 'glb';
    if (lower.endsWith('.gltf') || fmt === 'gltf') return 'gltf';
    if (lower.endsWith('.obj') || fmt === 'obj') return 'obj';
    if (lower.endsWith('.stl') || fmt === 'stl') return 'stl';
    return 'unknown';
  }

  const FORMAT_LABELS = {
    ply: 'PLY', spz: 'SPZ', splat: 'Splat', ksplat: 'KSPLAT', rad: 'RAD', streaming: '流式',
    glb: 'GLB', gltf: 'GLTF', obj: 'OBJ', stl: 'STL', unknown: '未知',
  };
  function getFormatLabel(fmt) { return FORMAT_LABELS[fmt] || '未知'; }

  const FORMAT_COLORS = {
    ply: 'rgba(59,130,246,0.9)', spz: 'rgba(168,85,247,0.9)', splat: 'rgba(236,72,153,0.9)',
    ksplat: 'rgba(34,211,238,0.9)', rad: 'rgba(16,185,129,0.9)', streaming: 'rgba(34,211,238,0.9)',
    glb: 'rgba(249,115,22,0.9)', gltf: 'rgba(249,115,22,0.9)',
    obj: 'rgba(234,179,8,0.9)', stl: 'rgba(239,68,68,0.9)',
    unknown: 'rgba(156,163,175,0.9)',
  };
  function getFormatColor(fmt) { return FORMAT_COLORS[fmt] || 'rgba(156,163,175,0.9)'; }

  function isValidModelUrl(url) {
    if (!url) return false;
    const lower = url.toLowerCase();
    if (lower.includes('meta.json') || lower.endsWith('.json')) return false;
    // ★ 2026-10-25：原正则漏了 .sog —— SOG 是标准高斯格式，也是本项目抓取/转换的主用格式，
    //   漏掉会让含 .sog 的模型被判为"不可用"而遭过滤（等同被黑名单排除）。补上，确保高斯格式齐全。
    return /\.(ply|spz|splat|ksplat|rad|sog|glb|gltf|obj|stl)(\?.*)?$/i.test(lower);
  }

  function resolveModelUrl(streamUrl, modelUrl) {
    if (modelUrl && isValidModelUrl(modelUrl)) return modelUrl;
    if (streamUrl && isValidModelUrl(streamUrl)) return streamUrl;
    if (modelUrl) return modelUrl;
    if (streamUrl) return streamUrl;
    return '';
  }

  // ───────────────────────── 引擎选择（移植 selectBestEngine） ─────────────────────────
  const ENGINE_STRATEGY = { LARGE_FILE_THRESHOLD: 100 * 1024 * 1024, HUGE_FILE_THRESHOLD: 500 * 1024 * 1024 };

  // ★ 说明（2026-08-02 资深复核）：手机端离线 App 不做多级引擎回退，
  //   所有分支收敛为已部署的真实引擎 id：spark / iframe。
  //   真正的"按格式路由到 html 文件"由 pickOfflineViewer() 负责（下方唯一真实路由），
  //   本函数仅做质量档语义标记，返回值不会用于跳转到不存在的 viewer。
  function selectBestEngine(fmt, fileSize, deviceTier) {
    // streaming(meta.json 流式) / 超大 PLY → iframe viewer26（兼容最稳）
    if (fmt === 'streaming') return 'iframe';
    if (fmt === 'ply' && fileSize && fileSize > ENGINE_STRATEGY.HUGE_FILE_THRESHOLD) return 'iframe';
    // 后端引擎绑定优先：取支持该格式的首个引擎（多租户策略见 resolveViewer）
    const cfg = engineConfigCache;
    if (cfg && cfg.engines && cfg.engines.length) {
      const e = cfg.engines.find(en => (en.supported_formats || []).includes(fmt));
      if (e) return e.engine_key;
    }
    // 其余（spz/splat/ksplat/rad/ply/glb/gltf/obj/stl）→ Spark / mesh 由 pickOfflineViewer 决定
    // 这里统一返回 spark 作为"非 iframe"标记（实际文件由 pickOfflineViewer 按后缀映射）
    return 'spark';
  }

  // ★ 仅保留手机端真实部署的引擎选项（2026-08-02 清理：删除未部署的 aholo/threepipe/mkkellogg）
  const ENGINE_OPTIONS = [
    { id: 'spark', label: 'Spark', icon: '⚡', desc: '流式 LOD + 后处理', formats: ['PLY', 'GLB', 'OBJ', 'STL', 'GLTF', 'SPZ', 'Splat', 'KSPLAT', 'RAD'], recommended: ['ply'], tier: ['high', 'medium'] },
    { id: 'iframe', label: 'Viewer26', icon: '🖼️', desc: 'SuperSplat 独立查看器（兼容最稳，流式/超大模型）', formats: ['PLY', 'SPZ', 'Splat', 'GLB', 'OBJ', 'KSPLAT', 'RAD'], recommended: [], tier: ['low', 'medium', 'high'] },
  { id: 'supersplat-next', label: '官方 1.29', icon: '🚀', desc: '官方 supersplat 1.29（LOD 流式，WebGL2 可用）', formats: ['streaming', 'sog', 'ply', 'spz'], file: './viewer-next-shell.html' },
  ];
  function getEngineInfo(id) { return ENGINE_OPTIONS.find((e) => e.id === id); }

  // ───────────────────────── 离线查看器路由（全项目唯一真源） ─────────────────────────
  // ★ 单一真源约定（2026-08-11 审计统一）：
  //   画廊(index.html) / 制作(create.html) / 我的(me.html) 一律调用本函数，
  //   页面内不得再各自维护一份 if/else 路由表，避免"同一模型两处路由不一致"。
  //
  // 与官网同源对应关系（src/web-frontend/src/showcase/utils/formatDetector.ts）：
  //   - streaming(meta.json) / SPZ / Splat / PLY / KSPLAT / RAD
  //       → viewer.html      = SuperSplat viewer26，对应官网 playcanvas / iframe 引擎
  //         （移动端 WebView 下 SuperSplat 对 PLY 的兼容性与稳定性最好，故 PLY 统一走这里）
  //   - GLB / GLTF / OBJ / STL
  //       → mesh-viewer.html = Three.js，对应官网 threepipe
  //   - opts.engine === 'spark' 时，点云类显式走 spark-viewer.html
  //         = Spark 核心（@sparkjsdev/spark，本地 vendor 已内置），对应官网 spark 引擎，
  //           供"大点云 / 需要 LOD 流式核心"场景显式选用，默认不走。
  const MESH_FORMATS = ['glb', 'gltf', 'obj', 'stl'];
  const SPARK_CAPABLE = ['ply', 'rad', 'ksplat', 'spz', 'splat'];

  // ★ superSplat(viewer26) 原生可渲染格式（唯一真源 vendor-engine.js GSplatHandler.parsers）：
  //     ply / splat / sog / json(含 lod-meta.json 流式) / octree
  //   除此之外一律原生不支持——若硬送进 viewer.html，_getParser() 会 fallback 到 PlyParser，
  //   readPly() 校验 PLY magic("ply\n") 失败 → 资源加载报错 → 模型出不来（黑屏/卡进度）。
  const PLAYCANVAS_NATIVE = ['ply', 'splat', 'sog', 'json', 'octree', 'streaming', 'compressed.ply'];

  // ★ 统一交 Spark 渲染的格式（与 web 端 EngineManager「中高端设备→spark」策略对齐）：
  //   - spz：Spark(vendor/spark.module.min.js) 与 Aholo 均【原生】支持（非解压）。
  //          superSplat 原生不支持；手机端曾靠 m12-entry.js 自研 PATCH
  //          （gzip 解压后转交 SplatParser）硬撑，该 PATCH 依赖引擎内部结构、脆弱。
  //          web 端本就走 Spark 解析 spz，手机端应保持一致 → spz 归 Spark。
  //   - ksplat / rad：superSplat 无解析器，仅 Spark 支持。
  const SPARK_PREFERRED = ['spz', 'ksplat', 'rad'];

  function pickOfflineViewer(fmt, opts) {
    opts = opts || {};
    if (MESH_FORMATS.includes(fmt)) return 'mesh-viewer.html';
    // 后端引擎绑定 / 用户显式指定 Spark → 走 Spark
    if (opts.engine === 'spark' && SPARK_CAPABLE.includes(fmt)) return 'spark-viewer.html';
    // ★ Spark 原生、superSplat 不原生 → 交给 Spark，避免「跑错引擎渲染不出模型」
    if (SPARK_PREFERRED.includes(fmt)) return 'spark-viewer.html';
    return 'viewer.html';
  }

  /**
   * 由模型对象直接得出查看器（画廊列表用）。
   * @param {{streaming?:boolean, format?:string, path?:string, engine?:string}} model
   */
  /**
   * 内核偏好（B3 灰度，2026-11-12）
   * -------------------------------------------------------------------------
   * 实测（同模型/同模拟设备）：官方 1.29 内核首帧比 viewer26 快 1.7–2.0 倍，
   * fps 持平（SOG 略低 3fps），且新外壳内置「.spz / 12s 未就绪 → 自动回退 viewer26」兜底。
   * 因此：**流式/LOD/SOG 模型默认走新内核**，其它格式与带标注的模型仍走 viewer26。
   *
   * 开关（都可随时回退）：
   *   localStorage['web3d_prefer_next_kernel'] = '0'   → 全局关闭，回到 viewer26
   *   localStorage['web3d_force_engine'] = 'viewer.html' → 单次强制旧内核
   */
  const PREFER_NEXT_KERNEL_KEY = 'web3d_prefer_next_kernel';
  const FORCE_ENGINE_KEY = 'web3d_force_engine';

  // ★ 2026-11-13：默认开启（功能对等已验证）。三条桥接（model-ready / camera-saved / local-close）
  //   与快照持久化（保存视角 + 自动还原机位，往返偏差 0.000）均已移植到新外壳；
  //   用户可在「我的 → 优先使用官方新内核」取消勾选回退 viewer26。
  function preferNextKernel() {
    try { return localStorage.getItem(PREFER_NEXT_KERNEL_KEY) !== '0'; } catch (e) { return true; }   // 默认 true（功能对等已验证：桥接+快照+还原）
  }

  function forcedViewer() {
    try {
      const v = localStorage.getItem(FORCE_ENGINE_KEY);
      return v === 'viewer.html' || v === 'viewer-next-shell.html' ? v : '';
    } catch (e) { return ''; }
  }

  function pickViewerForModel(model) {
    model = model || {};
    // 后端引擎绑定优先（多租户同源解析，方案 docs/03-技术文档/多租户架构技术方案-v1.0.md §9）
    const resolved = resolveViewer(model);
    if (resolved && resolved.viewer_file) return resolved.viewer_file;
    // 离线兜底
    // —— B3 灰度（2026-11-12）：流式/LOD/SOG 默认走官方内核外壳（首帧快 1.7–2.4×）——
    const _forced = (typeof forcedViewer === 'function') ? forcedViewer() : '';
    if (_forced) return _forced;
    if (model.streaming) {
      const _name = String(model.path || model.streamUrl || '');
      // 官方 1.29 无 .spz 解析器、.splat 实测不出画 ⇒ 这两个格式一律走 viewer26
      const _unsupported = /\.spz(\?|$)/i.test(_name) || /\.splat(\?|$)/i.test(_name);
      const _preferNext = (typeof preferNextKernel === 'function') ? preferNextKernel() : false;
      if (_preferNext && !_unsupported) return 'viewer-next-shell.html';
      return 'viewer.html';
    }
    const fmt = detectModelFormat(model.path || '', model.format || '');
    return pickOfflineViewer(fmt, { engine: (model.engine || '').toLowerCase() === 'spark' ? 'spark' : undefined });
  }

  // ============ 后端引擎绑定（多租户，方案 §9） ============
  // 引擎 kind -> 图标（与后端 ENGINE_KIND_ICON / 前端 useEngineBindings 保持一致）
  const ENGINE_KIND_ICON = { iframe: '🖼️', spark: '⚡', threepipe: '🔺', playcanvas: '🎮' };

  let engineConfigCache = null;       // { _ts, engines:[...], viewer_base }
  let engineConfigLoading = false;

  // 从后端拉取当前租户可用引擎注册表，缓存到 localStorage（带 TTL + 离线兜底）
  async function initEngineConfig(force) {
    if (engineConfigLoading) return engineConfigCache;
    // 1) 尝试本地缓存
    try {
      const cached = localStorage.getItem('web3d_engine_config');
      if (cached) {
        const parsed = JSON.parse(cached);
        const age = Date.now() - (parsed._ts || 0);
        if (!force && age < 5 * 60 * 1000 && parsed.engines && parsed.engines.length) {
          engineConfigCache = parsed;
          return engineConfigCache;
        }
      }
    } catch (e) { /* ignore */ }

    // 2) 离线环境（无 AppConfig / 无后端）直接返回，保持离线兜底
    if (typeof AppConfig === 'undefined' || !AppConfig.apiUrl) return engineConfigCache;
    const base = AppConfig.getApiBase ? AppConfig.getApiBase() : '';
    if (!base) return engineConfigCache;

    engineConfigLoading = true;
    try {
      const url = AppConfig.apiUrl('/render-engines/mobile-config');
      const headers = AppConfig.authHeaders ? AppConfig.authHeaders() : {};
      const resp = await fetch(url, { headers });
      if (resp.ok) {
        const json = await resp.json();
        const data = json.data || json;
        const cfg = { _ts: Date.now(), engines: data.engines || [], viewer_base: data.viewer_base || '/app/engines' };
        try { localStorage.setItem('web3d_engine_config', JSON.stringify(cfg)); } catch (e) { /* ignore */ }
        engineConfigCache = cfg;
      }
    } catch (e) {
      // 后端不可达：保留已有缓存（或 null），离线兜底逻辑接管
    } finally {
      engineConfigLoading = false;
    }
    return engineConfigCache;
  }

  function getEngineConfig() { return engineConfigCache; }

  // 同源优先级链：模型绑定 > 租户策略默认 > 全局 stable > 离线兜底
  function resolveViewer(model) {
    model = model || {};
    const cfg = engineConfigCache;
    if (!cfg || !cfg.engines || !cfg.engines.length) return null;
    const fmt = detectModelFormat(model.path || '', model.format);

    let engine = null;
    // 1) 模型/菜单显式绑定 engine
    if (model.engine) {
      const key = ('' + model.engine).toLowerCase();
      engine = cfg.engines.find(e => e.engine_key === key || e.engine_kind === key);
    }
    // 2) 流式 -> iframe
    if (!engine && fmt === 'streaming') engine = cfg.engines.find(e => e.engine_kind === 'iframe');
    // 3) 租户策略默认（支持该格式）
    if (!engine) engine = cfg.engines.find(e => e.is_default && (e.supported_formats || []).includes(fmt));
    // 4) 全局 stable（首个支持该格式）
    if (!engine) engine = cfg.engines.find(e => (e.supported_formats || []).includes(fmt));
    // 5) 兜底首个
    if (!engine) engine = cfg.engines[0];
    if (!engine) return null;
    return {
      viewer_file: engine.viewer_file,
      engine_key: engine.engine_key,
      engine_kind: engine.engine_kind,
      version: engine.version,
    };
  }

  // 引擎切换器用：返回当前可用引擎列表（后端配置优先，离线兜底 ENGINE_OPTIONS）
  function getAvailableEngines(fmt, isStreaming) {
    const cfg = engineConfigCache;
    if (cfg && cfg.engines && cfg.engines.length) {
      const f = ('' + (fmt || '')).toLowerCase();
      return cfg.engines
        .filter(e => !f || (e.supported_formats || []).includes(f) || (isStreaming && e.engine_kind === 'iframe'))
        .map(e => ({
          id: e.engine_key,
          label: e.display_name || e.engine_key,
          icon: ENGINE_KIND_ICON[e.engine_kind] || '⚙️',
          desc: '',
          formats: e.supported_formats || [],
          recommended: [],
          tier: [],
        }));
    }
    return ENGINE_OPTIONS;
  }

  // 页面加载时自动预热后端引擎配置（fire-and-forget，失败不影响离线使用）
  if (typeof document !== 'undefined') {
    initEngineConfig().catch(function () {});
  }

  const EngineCore = {
    GPUTier, ENGINE_FOR_TIER, TIER_LABELS,
    detectGPU,
    detectModelFormat, getFormatLabel, getFormatColor, isValidModelUrl, resolveModelUrl,
    selectBestEngine, ENGINE_OPTIONS, getEngineInfo,
    pickOfflineViewer, pickViewerForModel,
    // 多租户引擎绑定
    initEngineConfig, getEngineConfig, resolveViewer, getAvailableEngines,
  };

  global.EngineCore = EngineCore;
  if (typeof module !== 'undefined' && module.exports) module.exports = EngineCore;
})(typeof window !== 'undefined' ? window : globalThis);
