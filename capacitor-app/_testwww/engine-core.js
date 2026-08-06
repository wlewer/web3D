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

  const ENGINE_FOR_TIER = {
    [GPUTier.ULTRA]: 'aholo',     // Aholo Viewer — 10亿点云能力
    [GPUTier.HIGH]: 'supersplat', // SuperSplat — WebGPU 后端
    [GPUTier.MEDIUM]: 'spark',    // Spark — WebGL2 LoD 流式
    [GPUTier.LOW]: 'threepipe',   // Threepipe — 通用回退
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
    ply: 'PLY', spz: 'SPZ', splat: 'Splat', ksplat: 'KSPLAT', rad: 'RAD',
    glb: 'GLB', gltf: 'GLTF', obj: 'OBJ', stl: 'STL', unknown: '未知',
  };
  function getFormatLabel(fmt) { return FORMAT_LABELS[fmt] || '未知'; }

  const FORMAT_COLORS = {
    ply: 'rgba(59,130,246,0.9)', spz: 'rgba(168,85,247,0.9)', splat: 'rgba(236,72,153,0.9)',
    ksplat: 'rgba(34,211,238,0.9)', rad: 'rgba(16,185,129,0.9)',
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

  function selectBestEngine(fmt, fileSize, deviceTier) {
    if (fmt === 'ksplat' || fmt === 'rad') return 'mkkellogg';
    if (fmt === 'spz' || fmt === 'splat') return 'playcanvas';
    if (fmt === 'ply') {
      if (fileSize && fileSize > ENGINE_STRATEGY.HUGE_FILE_THRESHOLD) return 'iframe';
      if (fileSize && fileSize > ENGINE_STRATEGY.LARGE_FILE_THRESHOLD) return 'playcanvas';
      if (deviceTier === 'high') return 'spark';
      if (deviceTier === 'low') return 'iframe';
      return 'spark';
    }
    if (['glb', 'gltf', 'obj', 'stl'].includes(fmt)) {
      if (deviceTier === 'low') return 'iframe';
      return 'threepipe';
    }
    return 'iframe';
  }

  const ENGINE_OPTIONS = [
    { id: 'spark', label: 'Spark', icon: '⚡', desc: '流式 LOD + 后处理', formats: ['PLY', 'GLB', 'OBJ', 'STL', 'GLTF'], recommended: ['ply'], tier: ['high', 'medium'] },
    { id: 'playcanvas', label: 'PlayCanvas', icon: '🎮', desc: 'SuperSplat 高画质', formats: ['PLY', 'SPZ', 'Splat'], recommended: ['ply', 'spz', 'splat'], tier: ['high', 'medium', 'low'] },
    { id: 'mkkellogg', label: 'MKelloGG', icon: '🧊', desc: 'KSPLAT/RAD 压缩', formats: ['KSPLAT', 'RAD'], recommended: ['ksplat', 'rad'], tier: ['high', 'medium'] },
    { id: 'threepipe', label: 'Threepipe', icon: '🔧', desc: '多格式通用引擎', formats: ['GLB', 'OBJ', 'STL', 'PLY', 'Splat'], recommended: ['glb', 'gltf', 'obj', 'stl'], tier: ['high', 'medium'] },
    { id: 'iframe', label: 'iframe', icon: '🖼️', desc: '独立 Viewer（兼容最好）', formats: ['PLY', 'SPZ', 'Splat', 'GLB', 'OBJ'], recommended: [], tier: ['low', 'medium', 'high'] },
  ];
  function getEngineInfo(id) { return ENGINE_OPTIONS.find((e) => e.id === id); }

  // ───────────────────────── 离线查看器路由（项目引擎 → App 内置 viewer） ─────────────────────────
  // 项目引擎名保留用于展示；实际离线渲染路由到两个内置 viewer：
  //   - 3DGS（spz/splat/ply/ksplat/rad）→ viewer.html（SuperSplat，即项目 iframe 引擎）
  //   - 网格（glb/gltf/obj/stl）→ mesh-viewer.html（Three.js，对应项目 threepipe）
  function pickOfflineViewer(fmt) {
    if (['glb', 'gltf', 'obj', 'stl'].includes(fmt)) return 'mesh-viewer.html';
    return 'viewer.html'; // 3DGS 与各压缩格式统一走 SuperSplat
  }

  const EngineCore = {
    GPUTier, ENGINE_FOR_TIER, TIER_LABELS,
    detectGPU,
    detectModelFormat, getFormatLabel, getFormatColor, isValidModelUrl, resolveModelUrl,
    selectBestEngine, ENGINE_OPTIONS, getEngineInfo,
    pickOfflineViewer,
  };

  global.EngineCore = EngineCore;
  if (typeof module !== 'undefined' && module.exports) module.exports = EngineCore;
})(typeof window !== 'undefined' ? window : globalThis);
