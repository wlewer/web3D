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
    return /\.(ply|spz|splat|ksplat|rad|glb|gltf|obj|stl)(\?.*)?$/i.test(lower);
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
    // 其余（spz/splat/ksplat/rad/ply/glb/gltf/obj/stl）→ Spark / mesh 由 pickOfflineViewer 决定
    // 这里统一返回 spark 作为"非 iframe"标记（实际文件由 pickOfflineViewer 按后缀映射）
    return 'spark';
  }

  // ★ 仅保留手机端真实部署的引擎选项（2026-08-02 清理：删除未部署的 aholo/threepipe/mkkellogg）
  const ENGINE_OPTIONS = [
    { id: 'spark', label: 'Spark', icon: '⚡', desc: '流式 LOD + 后处理', formats: ['PLY', 'GLB', 'OBJ', 'STL', 'GLTF', 'SPZ', 'Splat', 'KSPLAT', 'RAD'], recommended: ['ply'], tier: ['high', 'medium'] },
    { id: 'iframe', label: 'Viewer26', icon: '🖼️', desc: 'SuperSplat 独立查看器（兼容最稳，流式/超大模型）', formats: ['PLY', 'SPZ', 'Splat', 'GLB', 'OBJ', 'KSPLAT', 'RAD'], recommended: [], tier: ['low', 'medium', 'high'] },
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

  function pickOfflineViewer(fmt, opts) {
    opts = opts || {};
    if (MESH_FORMATS.includes(fmt)) return 'mesh-viewer.html';
    if (opts.engine === 'spark' && SPARK_CAPABLE.includes(fmt)) return 'spark-viewer.html';
    return 'viewer.html';
  }

  /**
   * 由模型对象直接得出查看器（画廊列表用）。
   * @param {{streaming?:boolean, format?:string, path?:string, engine?:string}} model
   */
  function pickViewerForModel(model) {
    model = model || {};
    if (model.streaming) return 'viewer.html';
    const fmt = detectModelFormat(model.path || '', model.format || '');
    return pickOfflineViewer(fmt, { engine: (model.engine || '').toLowerCase() === 'spark' ? 'spark' : undefined });
  }

  const EngineCore = {
    GPUTier, ENGINE_FOR_TIER, TIER_LABELS,
    detectGPU,
    detectModelFormat, getFormatLabel, getFormatColor, isValidModelUrl, resolveModelUrl,
    selectBestEngine, ENGINE_OPTIONS, getEngineInfo,
    pickOfflineViewer, pickViewerForModel,
  };

  global.EngineCore = EngineCore;
  if (typeof module !== 'undefined' && module.exports) module.exports = EngineCore;
})(typeof window !== 'undefined' ? window : globalThis);
