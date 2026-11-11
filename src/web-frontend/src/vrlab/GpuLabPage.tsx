/**
 * VRLab · GPU 渲染路径页（研发界面内使用，实验）
 * ---------------------------------------------------------------------------
 * 路由：`/gpu-lab?wgTiles=…`（分块+按需选层）或 `/gpu-lab?bundle=…bin`（单文件全量）
 * 角色：只做"宿主"——把 URL 参数变成渲染计划，把 renderer 的输出变成 HUD 与调试接口。
 * 真正的渲染在 `gpu/splatRenderer.ts`，数据在 `gpu/bundle.ts`，着色器在 `gpu/wgsl.ts`。
 */

import { useEffect, useRef, useState } from 'react';
import {
  parseBundle, planTilesCulled, concatIntoWithOffset, LevelHysteresis, ResidencyCache, type SplatData, type TileManifest,
} from './gpu/bundle';
import { TileStreamer, twoPhaseRequests } from './gpu/tileStreaming';
import { createSplatRenderer, makeCameraFrame, type SplatGpuRenderer } from './gpu/splatRenderer';
import { tf } from '@/i18n/dict';


/**
 * 设备档位 → GPU 路径参数预设。
 * 依据 §15.1z-24 的归因：填充占 74%，所以低端机先砍像素量（dpr）和每颗 splat 的覆盖面积（σ/半径上限）。
 */
const GPU_TIER_PRESETS: Record<string, { dpr: number; sigmaMul: number; maxPx: number; lah: number; lal: number; maxRatio?: number }> = {
  // 桌面：trunc 1.7σ（画质优先，DRS 负责保帧率）
  // 与产品基线 Spark 的一致性随 σ 提高而改善（实测 PSNR/相关）：
  //   1.2σ: 15.93/0.841 · 1.3σ: 17.41/0.859 · 1.4σ: 18.26/0.870 · 1.5σ: 18.69/0.876
  //   1.6σ: 18.91/0.879 · 1.7σ: 19.04/0.881 · 1.8σ: 14.82/0.663（1.8 起崩，受 maxPx 钳制）
  // 填充成本 ∝ σ²；1.7σ 比 1.4σ 多约 47% 填充，由 DRS 自动降分辨率换回 60fps
  desktop: { dpr: 1, sigmaMul: 1.7, maxPx: 32, lah: 420, lal: 140, maxRatio: 100 },
  // 移动档：lah 加大 ⇒ 更早用粗档（首屏字节是移动端主矛盾；DRS 下限 0.75 保分辨率）
  mobileHigh: { dpr: 1, sigmaMul: 1.6, maxPx: 32, lah: 620, lal: 200, maxRatio: 50 },
  mobileMid: { dpr: 0.75, sigmaMul: 1.5, maxPx: 28, lah: 520, lal: 170, maxRatio: 50 },
  mobileLow: { dpr: 0.6, sigmaMul: 1.4, maxPx: 24, lah: 420, lal: 140, maxRatio: 25 },
};

const DEFAULT_SAVED_CAM: Record<string, { cam: number[]; fov: number }> = {
  '/vrlab-assets/euro-living/webgpu-bundle.bin': { cam: [1.35, 1.51, 4.59, 4.49, 1.51, -1.72], fov: 75 },
};

export default function GpuLabPage() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [hud, setHud] = useState('初始化…');
  const [err, setErr] = useState<string | null>(null);
  /** HUD 折叠：默认折叠成一行，点一下展开；?hud=0 全隐藏（测试/截图用） */
  const [hudCollapsed, setHudCollapsed] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    const h = new URLSearchParams(window.location.search).get('hud');
    return h !== '1'; // ?hud=1 展开；默认折叠
  });
  const [hudHidden, setHudHidden] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('hud') === '0';
  });

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const q = new URLSearchParams(window.location.search);
    const basePath = (import.meta.env.BASE_URL || '/').replace(/\/$/, '');
    /** 把根绝对路径补上部署前缀（dev 的 base 是 '/'，行为不变） */
    const withBase = (u: string | null): string | null => {
      if (!u) return u;
      if (/^https?:/i.test(u) || !u.startsWith('/')) return u;
      return basePath && !u.startsWith(basePath + '/') ? basePath + u : u;
    };
    const wgTiles = withBase(q.get('wgTiles'));
    const bundleUrl = withBase(q.get('bundle'));
    // 设备档位：?devtier=desktop|mobileHigh|mobileMid|mobileLow
    // 缺省时**按设备自动判定**（真机不必手写参数）：移动 UA 按 DPR 分档，非移动走 desktop
    const autoTier = (() => {
      const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
      const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
      const dpr = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
      if (!isMobile) return 'desktop';
      if (dpr >= 2.5) return 'mobileHigh';
      if (dpr >= 1.5) return 'mobileMid';
      return 'mobileLow';
    })();
    const tier = q.get('devtier') || autoTier;
    const qtier = () => (GPU_TIER_PRESETS[tier] ?? GPU_TIER_PRESETS.desktop).sigmaMul;
    const preset = GPU_TIER_PRESETS[tier] ?? GPU_TIER_PRESETS.desktop;
    const maxRatio = Math.max(12, Math.min(100, Number(q.get('maxratio') || preset.maxRatio || 100)));
    const lah = Number(q.get('lah') || preset.lah);
    const lal = Number(q.get('lal') || preset.lal);
    const camQ = q.get('cam');
    const fovQ = Number(q.get('fov') || 0);
    const saved = bundleUrl ? DEFAULT_SAVED_CAM[bundleUrl] : undefined;
    let camSpec = camQ
      ? (() => { const v = camQ.split(',').map(Number); return v.length === 6 && v.every(Number.isFinite) ? { cam: v, fov: fovQ || 75 } : null; })()
      : saved ?? null;

    // ★ σ 截断半径 T：四边形到 Tσ 为止；补偿因子让总能量≈完整高斯（T=3 时几乎为 1）
    const trunc = Number(q.get('trunc') || qtier());
    const acOverride = q.get('ac');
    const alphaComp = acOverride != null ? Number(acOverride) : 1 / (1 - Math.exp(-0.5 * trunc * trunc));
    const opts = {
      ewa: q.get('ewa') !== '0',
      sigmaMul: Number(q.get('sigmul') || trunc), // 截断半径 T（默认按设备档位）
      alphaComp,
      maxPx: Number(q.get('maxr') || preset.maxPx), // 近处巨型 splat 的填充成本上限
      antialias: q.get('aa') !== '0',
      filterPx2: Number(q.get('filter') || 0.3),
      minPx: Number(q.get('minr') || 1),
      sh: q.get('sh') !== '0', // 默认开启 SH1+SH2（视角相关颜色）
      shApply: q.get('shapply') !== '0',
      shDebug: q.get('shdbg') === '1', // 默认关（SH 通道映射待修，见方案 §15.1z-16）
      // ── 以下为诊断/调优开关（2026-11-05 审计：此前这些键从未接上，全为死旋钮）──
      fuseKey: q.get('fuse') !== '0',            // ?fuse=0：keygen 独立成趟（对照）
      seqScatter: q.get('scatter') === 'i',      // ?scatter=i：顺序写 order[]（确定性诊断）
      bins: Number(q.get('bins') || 16384),      // ?bins=N：深度桶数
      softEdge: q.get('soft') === '1',           // ?soft=1：片元边缘软化
      sharpen: Number(q.get('sharp') || 0),      // ?sharp=N：present 锐化强度
      encodeSrgb: q.get('present') === '1',      // ?present=1：present 做 sRGB 编码
      staticSkip: q.get('staticskip') !== '0',   // 静止画面冻结排序（默认开）
      tonemap: q.get('tm') === 'aces',           // ?tm=aces：ACES 色调映射（对齐产品）
      exposure: Number(q.get('exposure') || 1),  // 色调映射前曝光
      vignette: Number(q.get('vig') || 0),       // ?vig=0.15：暗角（对齐产品）
      bloom: Number(q.get('bloom') || 0),        // ?bloom=0.2：Bloom（近似，对齐产品）
    };

    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block';
    host.appendChild(canvas);
    // ★ DPR 可配（默认 1）：3DGS 是填充瓶颈，DPR 2 ⇒ 像素 ×4，帧率直接掉一半以上
    const baseDpr = Math.max(0.5, Math.min(Number(q.get('dpr') || preset.dpr), 2));
    // ── 自适应分辨率（DRS）：3DGS 是填充瓶颈，按实时帧率在 [min,max] 缩放渲染分辨率，
    //    目标是"全屏也稳在 targetFps"。?drs=0 关闭；?fps=60 目标帧率；?drsmin=0.7 下限
    const drsOn = q.get('drs') !== '0';
    const targetFps = Math.max(20, Math.min(144, Number(q.get('fps') || 60)));
    // DRS 下限按档位：移动端屏幕小、放大后更糊 ⇒ 保分辨率、改由更粗档位/更少高斯来省算力
    const isMobileUA = typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
    const drsMinByTier = isMobileUA ? 0.75 : 0.55;
    const drsMin = Math.max(0.4, Math.min(1, Number(q.get('drsmin') || drsMinByTier)));
    let drsScale = drsOn ? 0.85 : 1; // 开 DRS 时初始略低以快速收敛；关闭时必须为 1
    const resize = () => {
      const hostEl = host as HTMLElement;
      const wCss = canvas.clientWidth || hostEl.clientWidth || window.innerWidth;
      const hCss = canvas.clientHeight || hostEl.clientHeight || window.innerHeight;
      // 画布尺寸 = CSS × baseDpr × DRS（浏览器合成器负责放大，比额外全屏 pass 便宜）
      const dpr = baseDpr * drsScale;
      const w = Math.max(2, Math.floor(wCss * dpr));
      const h = Math.max(2, Math.floor(hCss * dpr));
      if (canvas.width === w && canvas.height === h) return;
      canvas.width = w;
      canvas.height = h;
      if (renderer) { renderer.setRenderScale(1); renderer.resize(); }
      console.log('[gpulab] canvas resized', w, 'x', h, '(css', wCss, 'x', hCss, 'dpr', baseDpr, ')');
    };

    /** 选层/重要度用 CSS 像素尺寸：DRS 改变内部渲染分辨率时不会来回抖 */
    const cssW = () => Math.max(2, Math.round(canvas.clientWidth || window.innerWidth));
    const cssH = () => Math.max(2, Math.round(canvas.clientHeight || window.innerHeight));
    let renderer: SplatGpuRenderer | null = null;
    let raf = 0;
    let disposed = false;

    (async () => {
      const capacity = 760000; // 贴近实际 750k，避免多占内存

      // ★ WebGPU 能力探测（真机验证用：iOS Safari 18+ 才支持 WebGPU，旧版本必须给出明确提示）
      const caps: Record<string, unknown> = { hasWebGPU: !!navigator.gpu, ua: navigator.userAgent.slice(0, 140) };
      (window as unknown as Record<string, unknown>).__gpuCaps = caps;
      if (navigator.gpu) {
        try {
          const ad = await navigator.gpu.requestAdapter();
          if (ad) {
            const info = (ad as unknown as { info?: { vendor?: string; architecture?: string; description?: string } }).info;
            caps.adapter = info ? { vendor: info.vendor, architecture: info.architecture, description: info.description } : null;
            caps.features = [...ad.features].slice(0, 20);
            caps.limits = {
              maxStorageBufferBindingSize: ad.limits.maxStorageBufferBindingSize,
              maxBufferSize: ad.limits.maxBufferSize,
              maxStorageBuffersPerShaderStage: ad.limits.maxStorageBuffersPerShaderStage,
              maxComputeWorkgroupStorageSize: ad.limits.maxComputeWorkgroupStorageSize,
            };
            caps.timestampQuery = ad.features.has('timestamp-query' as GPUFeatureName);
          } else {
            caps.adapter = null;
            caps.reason = 'requestAdapter() 返回 null（可能被系统/浏览器禁用）';
          }
        } catch (e) {
          caps.reason = String(e).slice(0, 160);
        }
      } else {
        caps.reason = 'navigator.gpu 不存在：iOS 需 Safari 18+ / iOS 18+；Android 需 Chrome 113+ 且开启硬件加速';
      }
      // 跨档淡入状态（effect 级：rebuild 写、帧循环推进）
      const fadeBufJS = new Float32Array(capacity);
      const fadeFrom = new Float32Array(capacity);
      const fadeTo = new Float32Array(capacity).fill(1);
      let fadeN = 0;
      let fading = false;
      let fadeStart = 0;
      const FADE_MS = Number(q.get('fade') ?? 220);
      // ── 轨道相机（触摸/鼠标拖拽旋转 + 滚轮/双指推拉）──
      let planDirty = false;
      const orbitState = { yaw: 0, pitch: 0, dist: 8, target: [0, 0, 0] as [number, number, number], enabled: true };
      const initOrbit = (eye: [number, number, number], tgt: [number, number, number]) => {
        const dx = eye[0] - tgt[0], dy = eye[1] - tgt[1], dz = eye[2] - tgt[2];
        orbitState.target = tgt;
        orbitState.dist = Math.max(0.3, Math.hypot(dx, dy, dz));
        orbitState.yaw = Math.atan2(dx, dz);
        orbitState.pitch = Math.asin(Math.max(-0.99, Math.min(0.99, dy / orbitState.dist)));
      };
      const orbitEye = (): [number, number, number] => {
        const cp = Math.cos(orbitState.pitch);
        return [
          orbitState.target[0] + Math.sin(orbitState.yaw) * cp * orbitState.dist,
          orbitState.target[1] + Math.sin(orbitState.pitch) * orbitState.dist,
          orbitState.target[2] + Math.cos(orbitState.yaw) * cp * orbitState.dist,
        ];
      };

    // ── 交互：拖拽旋转、滚轮/双指推拉（鼠标与触摸都走 Pointer Events）──
    const inputStats = { down: 0, move: 0, wheel: 0, touch: 0 };
    (window as unknown as Record<string, unknown>).__inputStats = inputStats;
    let dragging = false;
    let lastX = 0, lastY = 0;
    let pinchStart = 0;
    const onPointerDown = (e: PointerEvent) => {
      inputStats.down += 1;
      dragging = true; lastX = e.clientX; lastY = e.clientY;
      (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    };
    const onPointerMove = (e: PointerEvent) => {
      inputStats.move += 1;
      if (!dragging) return;
      const dx = e.clientX - lastX, dy = e.clientY - lastY;
      lastX = e.clientX; lastY = e.clientY;
      orbitState.yaw -= dx * 0.005;
      orbitState.pitch = Math.max(-1.2, Math.min(1.2, orbitState.pitch + dy * 0.004));
      planDirty = true;
    };
    const onPointerUp = () => { dragging = false; };
    const onWheel = (e: WheelEvent) => {
      inputStats.wheel += 1;
      e.preventDefault();
      orbitState.dist = Math.max(0.3, Math.min(200, orbitState.dist * (1 + Math.sign(e.deltaY) * 0.08)));
      planDirty = true;
    };
    const onTouchStart = (e: TouchEvent) => {
      inputStats.touch += 1;
      if (e.touches.length === 2) {
        pinchStart = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
      }
    };
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2 && pinchStart > 0) {
        const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
        orbitState.dist = Math.max(0.3, Math.min(200, orbitState.dist * (pinchStart / Math.max(1, d))));
        pinchStart = d;
        planDirty = true;
      }
    };
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('touchstart', onTouchStart, { passive: true });
    canvas.addEventListener('touchmove', onTouchMove, { passive: true });
      {
        const w0 = window as unknown as Record<string, unknown>;
        w0.__opts = opts;
        w0.__wgslHead = (await import('./gpu/wgsl')).buildRenderShader(opts).split('\n').slice(0, 12);
      }
      // 实测：产品基线（Spark）并不做 sRGB 编码，开了反而偏亮（PSNR 15.4→10.8dB）⇒ 默认关闭，?present=1 可选
      // 需要 present pass 的条件：开了 sRGB 编码，或需要锐化（DRS 放大场景）
      // present（sRGB/锐化）默认关闭：实测全屏 pass 反而更慢且锐化无可测收益；?present=1 / ?sharp>0 可开启
      const needPresent = q.get('present') === '1' || q.get('tm') === 'aces' || Number(q.get('sharp') ?? 0) > 0 || Number(q.get('vig') || 0) > 0 || Number(q.get('bloom') || 0) > 0;
      renderer = await createSplatRenderer(canvas, opts, capacity, false, needPresent);
      if (!renderer) {
        const why = (caps.reason as string) || 'requestAdapter() 失败';
        setErr(`WebGPU 不可用\\n原因：${why}\\n要求：iOS 18+/Safari 18+，或 Chrome/Edge 113+ 且开启硬件加速`);
        return;
      }
      resize();
      // GPU 分段计时（需要 timestamp-query）
      if (q.get('gpuprof') === '1') {
        const ok = renderer.enableGpuProfiling();
        console.log('[gpulab] GPU profiling:', ok ? 'on' : 'unsupported');
      }
      // 成本归因：?skip=proj,sort,render（逗号分隔）
      const skipRaw = q.get('skip') || '';
      if (skipRaw) {
        for (const s of skipRaw.split(',')) {
          if (s === 'proj' || s === 'sort' || s === 'render') renderer.skip.add(s);
        }
      }

      // ── 数据：单文件 bundle 或分块清单 ──
      let wgStats: { tiles: number; totalTiles: number; splats: number; levelDist: Record<string, number>; bytesMB: number } | null = null;
      let wgApply: ((cam: { eye: number[]; fwd: number[]; focal: number }) => Promise<unknown>) | null = null;
      let data0: SplatData | null = null;
      if (bundleUrl) {
        // 同一 bundle 只下载一次（StrictMode 双挂载 / 重复 init 会重复拉整个文件）
        const w = window as unknown as { __bundleInflight?: Map<string, Promise<ArrayBuffer>> };
        w.__bundleInflight = w.__bundleInflight ?? new Map();
        let pr = w.__bundleInflight.get(bundleUrl);
        if (!pr) {
          pr = fetch(bundleUrl).then((r) => r.arrayBuffer());
          w.__bundleInflight.set(bundleUrl, pr);
        }
        const data = parseBundle(await pr);
        data0 = data;
        renderer.setSplats(data);
        {
          const w0 = window as unknown as Record<string, unknown>;
          w0.__sh1Info = {
            stride: data.sh1 ? 'with-sh1' : 'no-sh1',
            len: data.sh1 ? data.sh1.length : 0,
            sample: data.sh1 ? Array.from(data.sh1.slice(0, 9)).map((v) => +v.toFixed(3)) : null,
            col0: Array.from(data.col.slice(0, 4)).map((v) => +v.toFixed(3)),
            scale0: Array.from(data.scl.slice(0, 3)).map((v) => +v.toFixed(4)),
          };
          console.log('[gpulab] sh1 info', JSON.stringify(w0.__sh1Info));
        }
        wgStats = { tiles: 0, totalTiles: 0, splats: data.count, levelDist: { all: 1 }, bytesMB: +((data.count * (data.sh1 ? 23 : 14) * 4) / 1048576).toFixed(1) };
      } else if (wgTiles) {
        const mfUrl = new URL(wgTiles, location.href);
        const mf = (await (await fetch(mfUrl)).json()) as TileManifest;
        // ★ 保存机位：优先 ?cam=，否则读同目录 scene.json（与 /vr-lab 同源，避免降档/缩成一团）
        if (!camSpec) {
          try {
            const sc = await fetch(new URL('scene.json', mfUrl));
            if (sc.ok) {
              const sj = (await sc.json()) as { pose?: number[]; fov?: number };
              if (Array.isArray(sj.pose) && sj.pose.length >= 6) {
                camSpec = { cam: sj.pose.map(Number), fov: Number(sj.fov) || 75 };
              }
            }
          } catch { /* 没有 scene.json 就用默认视点 */ }
        }
        const eye = (camSpec?.cam.slice(0, 3) ?? [0, 0, 8]) as [number, number, number];
        const tgt = (camSpec?.cam.slice(3, 6) ?? [0, 0, 0]) as [number, number, number];
        const frame0 = makeCameraFrame(eye, tgt, canvas.width / canvas.height, camSpec?.fov ?? 75, canvas.height);

        // ── 流式加载：先粗后精 + 并发/取消（地图式体验的核心）──
        const cache = new Map<string, SplatData>();
        const dst = {
          pos: new Float32Array(capacity * 4),
          col: new Float32Array(capacity * 4),
          scl: new Float32Array(capacity * 4),
          qtn: new Float32Array(capacity * 4),
          sh1: new Float32Array(capacity * 9),
          shStride: 9,
        };
        const resolveUrl = (rel: string) => new URL(rel, mfUrl).href;
        /** 把计划里高于 maxRatio 的档位降到允许范围内（移动端因此显著省流量） */
    const clampLevels = (plan: ReturnType<typeof planTilesCulled>) => {
      for (const p2 of plan) {
        const allowed = p2.tile.levels.filter((l) => l.ratio <= maxRatio);
        if (!allowed.length) continue;
        if (allowed.some((l) => l.ratio === p2.level.ratio)) continue;
        const lv = allowed[0]; // 已按 ratio 降序 ⇒ 取允许范围内最精细的
        p2.level = lv;
      }
      return plan;
    };
    let curPlan: ReturnType<typeof planTilesCulled> = [];
        const lastRatio = new Map<number, number>(); // 上一轮每块的档位（交叉淡入用）
        let rebuildPending = false;

        /** 把 cache 里现有的块拼进 GPU（缺的块跳过），实现渐进首屏 */
        // 跨档淡入：切档后的 FADE_MS 内同时渲染旧档（淡出）与新档（淡入）


        const rebuild = () => {
          rebuildPending = false;
          let n = 0;
          let anyCross = false;
          const dist: Record<string, number> = {};
          for (const p2 of curPlan) {
            // ★ 渐进：取该块"已缓存的最精细档"，而不是只认目标档
            //   （否则粗档数据到了也不显示，首屏要等最精细档 ⇒ 实测 TTFF 慢 5×）
            const levelsDesc = [...p2.tile.levels].sort((x, y) => y.ratio - x.ratio);
            let used: { ratio: number; url: string; count?: number } | null = null;
            let data: SplatData | null = null;
            for (const lv of levelsDesc) {
              const d0 = cache.get(resolveUrl(lv.url));
              if (d0) { used = lv; data = d0; break; }
            }
            if (!used || !data) continue;
            const off = (p2.tile.offset ?? [0, 0, 0]) as [number, number, number];
            const prevRatio = lastRatio.get(p2.tile.index);
            const crossing = prevRatio != null && prevRatio !== used.ratio && FADE_MS > 0;
            const nowMs = performance.now();
            if (crossing) { fadeStart = nowMs; anyCross = true; }
            const tNow = crossing ? 0 : 1; // 新档起始 alpha（0 = 从透明淡入）
            const prevLv = crossing ? levelsDesc.find((l) => l.ratio === prevRatio) : null;
            const prevData = prevLv ? cache.get(resolveUrl(prevLv.url)) : null;
            if (prevData && prevLv) {
              const startN = n;
              n += concatIntoWithOffset(dst, prevData, n, capacity, off);
              const cnt = n - startN;
              for (let k = 0; k < cnt; k += 1) fadeBufJS[startN + k] = crossing ? 1 - tNow : 1; // 旧档初始 alpha=1
            }
            const startNew = n;
            n += concatIntoWithOffset(dst, data, n, capacity, off);
            for (let k = startNew; k < n; k += 1) fadeBufJS[k] = crossing ? tNow : 1;
            dist[String(used.ratio)] = (dist[String(used.ratio)] ?? 0) + 1;
            lastRatio.set(p2.tile.index, used.ratio);
            // 常驻预算记账（v3：33B/高斯 + 40B 头）
            residency.touch(resolveUrl(used.url), (used.count ?? 70000) * 33 + 40);
          }
          // LRU 淘汰：超出预算就把最久未用的块从缓存里丢掉（下次需要会重新流式加载）
          for (const k of residency.evictToBudget(budgetMB * 1048576)) cache.delete(k);
          // 记录本轮淡入：from = 当前值（旧档 1、新档 0），to = 全 1
          fadeFrom.set(fadeBufJS.subarray(0, n));
          fadeN = n;
          // 加载期间不淡入：渐进细化会让每次粗→精都算切档，反复上传 fade 数组会拖慢首屏
          const busyLoading = (streamer.stats.inFlight ?? 0) > 0;
          fading = FADE_MS > 0 && anyCross && !busyLoading;
          if (fading) fadeStart = performance.now();
          renderer!.setSplats({
            count: n, pos: dst.pos, col: dst.col, scl: dst.scl, qtn: dst.qtn, sh1: dst.sh1, shStride: 9, bounds: mf.bounds ?? null,
          });
          wgStats = { tiles: Object.values(dist).reduce((a, b) => a + b, 0), totalTiles: mf.tiles.length, splats: n, levelDist: dist, bytesMB: +((n * 33) / 1048576).toFixed(1) };
          (window as unknown as Record<string, unknown>).__wgStats = wgStats;
        };
        const scheduleRebuild = () => {
          if (rebuildPending) return;
          rebuildPending = true;
          requestAnimationFrame(rebuild);
        };

        // ── 档位滞后（防抖）+ 常驻预算（LRU）+ 换档计数（可量化验证）──
        // 滞后系数：?hyst=0 关闭（用于对照实验），默认 0.35（4 档金字塔需要更大余量）
        const hyst = new LevelHysteresis(Number(q.get('hyst') ?? 0.35));
        const residency = new ResidencyCache();
        let levelSwitches = 0;
        const prevRatios = new Map<number, number>();
        const budgetMB = Number(q.get('smb') || 64);
        (window as unknown as Record<string, unknown>).__lodStats = () => ({ switches: levelSwitches, resident: residency.count(), residentMB: +(residency.totalBytes() / 1048576).toFixed(1), hystEntries: hyst.size() });

        const streamer = new TileStreamer({
          concurrency: 4,
          decode: (ab) => parseBundle(ab),
          onTile: (key, data) => {
            cache.set(key, data as SplatData);
            // 缓存上限：只保留当前计划里的块（避免长会话堆膨胀）
            if (cache.size > 48) {
              const keep = new Set(curPlan.map((x) => resolveUrl(x.level.url)));
              for (const k of [...cache.keys()]) if (!keep.has(k) && cache.size > 24) cache.delete(k);
            }
            scheduleRebuild();
          },
        });
        (window as unknown as Record<string, unknown>).__streamStats = () => streamer.stats;

        /** 按新相机重算计划并触发流式加载（先粗后精） */
        const applyCamera = async (cam: { eye: number[]; fwd: number[]; focal: number }) => {
          const eyeV = cam.eye as [number, number, number];
          const fwdV = cam.fwd as [number, number, number];
          const tgtV: [number, number, number] = [eyeV[0] + fwdV[0], eyeV[1] + fwdV[1], eyeV[2] + fwdV[2]];
          const frameNow = makeCameraFrame(eyeV, tgtV, canvas.width / canvas.height, camSpec?.fov ?? 75, canvas.height);
          curPlan = planTilesCulled(
            mf,
            { viewProj: frameNow.view, w: cssW(), h: cssH() },
            { lah, lal, maxTiles: 64, maxSplats: capacity },
          );
          // 套用滞后：抑制阈值附近的抖动
          for (const p2 of curPlan) {
            // 移动端限制最高档（maxRatio）：直接减少首屏与常驻字节
            const allowed = p2.tile.levels.filter((l) => l.ratio <= maxRatio);
            const ratio = hyst.decideAdaptive(p2.tile.index, p2.px, allowed.length ? allowed : p2.tile.levels, lah);
            const lv = p2.tile.levels.find((l) => l.ratio === ratio) ?? allowed[allowed.length - 1];
            if (lv) p2.level = lv;
            const prev = prevRatios.get(p2.tile.index);
            if (prev != null && prev !== ratio) levelSwitches += 1;
            prevRatios.set(p2.tile.index, ratio);
          }
          (window as unknown as Record<string, unknown>).__planDbg = curPlan.slice(0, 12).map((x) => ({ i: x.tile.index, px: +x.px.toFixed(1), ratio: x.level.ratio }));
          streamer.resetClock();
          const { coarse, refine } = twoPhaseRequests(curPlan, resolveUrl);
          // 阶段一：最粗档先铺满（首屏快）；阶段二：目标档（重要度高的先到）
          streamer.setPlan([...coarse, ...refine]);
          return { tiles: curPlan.length, totalTiles: mf.tiles.length };
        };

        // 首次加载
        {
          curPlan = clampLevels(planTilesCulled(
            mf,
            { viewProj: frame0.view, w: cssW(), h: cssH() },
            { lah, lal, maxTiles: 64, maxSplats: capacity },
          ));
          const { coarse, refine } = twoPhaseRequests(curPlan, resolveUrl);
          streamer.resetClock();
          // 阶段 0：只取屏幕占比最大的 4 块（最小首屏字节）
          const top = coarse.slice(0, 4);
          streamer.setPlan(top);
          // 300ms 后补齐其余块（含细化）
          setTimeout(() => streamer.setPlan([...coarse, ...refine]), 300);
        }
        wgApply = applyCamera;
      } else {
        setErr('缺少 ?wgTiles= 或 ?bundle= 参数');
        return;
      }

      initOrbit(
        (camSpec?.cam.slice(0, 3) ?? [0, 0, 8]) as [number, number, number],
        (camSpec?.cam.slice(3, 6) ?? [0, 0, 0]) as [number, number, number],
      );
      let camFrameNow = makeCameraFrame(
        orbitEye(),
        orbitState.target,
        canvas.width / canvas.height,
        camSpec?.fov ?? 75,
        canvas.height,
      );
      let lastPlanAt = 0;
      let drsFrames = 0, drsT0 = performance.now(), drsUpTicks = 0, drsFps = 0;

      // ── 渲染循环 ──
      let lastHud = 0;
      const frameLoop = () => {
        if (disposed || !renderer) return;
        const now = performance.now();
        if (fading && renderer) {
          const t = Math.min(1, (now - fadeStart) / FADE_MS);
          for (let i = 0; i < fadeN; i += 1) fadeBufJS[i] = fadeFrom[i] * (1 - t) + fadeTo[i] * t;
          renderer.setFades(fadeBufJS, fadeN);
          if (t >= 1) fading = false;
        }
        // 轨道相机：按 yaw/pitch/dist 重算视图
        camFrameNow = makeCameraFrame(orbitEye(), orbitState.target, canvas.width / canvas.height, camSpec?.fov ?? 75, canvas.height);
        // 计划刷新节流 250ms（拖动时不每帧重算/重传瓦片）
        if (planDirty && now - lastPlanAt > 250 && wgApply) {
          planDirty = false;
          lastPlanAt = now;
          const e2 = orbitEye();
          const fv: [number, number, number] = [orbitState.target[0] - e2[0], orbitState.target[1] - e2[1], orbitState.target[2] - e2[2]];
          const L2 = Math.hypot(fv[0], fv[1], fv[2]) || 1;
          void wgApply({ eye: e2, fwd: [fv[0] / L2, fv[1] / L2, fv[2] / L2], focal: camFrameNow.focal });
        }
        if (!renderPaused) renderer.renderFrame(camFrameNow);
        // ── DRS 控制：约每秒用实测帧率调整一次渲染分辨率 ──
        if (drsOn) {
          drsFrames += 1;
          if (now - drsT0 >= 600) {
            const fps = (drsFrames * 1000) / (now - drsT0);
            drsFrames = 0;
            drsT0 = now;
            let next = drsScale;
            if (fps < targetFps * 0.92 && drsScale > drsMin + 1e-3) {
              next = Math.max(drsMin, drsScale - 0.1); // 掉帧：降分辨率
              drsUpTicks = 0;
            } else if (fps > targetFps * 1.06 && drsScale < 1 - 1e-3) {
              drsUpTicks += 1;
              if (drsUpTicks >= 2) { next = Math.min(1, drsScale + 0.05); drsUpTicks = 0; } // 富余：缓慢回升
            } else {
              drsUpTicks = 0;
            }
            if (Math.abs(next - drsScale) > 1e-3) {
              drsScale = Math.round(next * 100) / 100;
              resize(); // 画布随 DRS 缩放，交给浏览器合成器放大
              console.log('[drs] renderScale ->', drsScale, 'fps', fps.toFixed(1));
            }
            drsFps = fps;
          }
        }
        // HUD 每 ~600ms 更新一次（每 30 帧刷新会让 React 过于频繁重渲染，造成帧循环抖动）
        if (now - lastHud > 600) {
          lastHud = now;
          setHud(
            `N=${renderer.stats.splats.toLocaleString()} · fps ${renderer.stats.fps} · 排序 ${renderer.stats.sortMs}ms\n` +
            `块 ${wgStats?.tiles ?? 0}/${wgStats?.totalTiles ?? 0} · 档位 ${JSON.stringify(wgStats?.levelDist ?? {})} · ${wgStats?.bytesMB ?? 0}MB\n` +
            `EWA=${opts.ewa ? 'on' : 'off'}(${opts.sigmaMul}σ/${opts.maxPx}px·补偿${opts.alphaComp.toFixed(2)}) · AA=${opts.antialias ? 'on' : 'off'} · SH=${opts.sh ? 'on' : 'off'} · ${tier} · dpr ${(baseDpr * drsScale).toFixed(2)}${drsOn ? ` (drs ${drsScale.toFixed(2)})` : ''} · ${canvas.width}×${canvas.height}`,
          );
        }
        raf = requestAnimationFrame(frameLoop);
      };
      raf = requestAnimationFrame(frameLoop);

      // ── 调试接口（门禁/自动化用）──
      const w = window as unknown as Record<string, unknown>;
      w.__splatReady = true;
      w.__splatDemo = renderer.stats;
      w.__wgStats = wgStats;
      w.__splatCountPixels = (s = 4) => renderer!.countPixels(s);
      w.__splatSharpness = (s = 4) => renderer!.sharpness(s);
      w.__splatReadSh1 = (n = 16) => renderer!.readSh1(n);
      w.__splatProf = () => renderer!.prof;
      w.__splatOverdraw = () => renderer!.overdraw();
      w.__splatReadColor = (i: number) => renderer!.readProjColor(i);
      w.__splatData = () => data0;
      w.__drs = () => ({ on: drsOn, scale: drsScale, fps: +drsFps.toFixed(1), target: targetFps, min: drsMin, canvas: [canvas.width, canvas.height] });
      /** 读取**呈现后**（含锐化/sRGB）的画面统计：亮度与平均梯度 */
      w.__canvasStats = async () => {
        const r = await renderer!.readback(renderer!.isPresentEnabled());
        let sum = 0, grad = 0, n = 0;
        for (let y = 0; y < r.h; y += 2) {
          for (let x = 0; x + 2 < r.w; x += 2) {
            const o = (y * r.w + x) * 4, o2 = (y * r.w + x + 2) * 4;
            const g1 = (r.rgba[o] * 0.299 + r.rgba[o + 1] * 0.587 + r.rgba[o + 2] * 0.114) / 255;
            const g2 = (r.rgba[o2] * 0.299 + r.rgba[o2 + 1] * 0.587 + r.rgba[o2 + 2] * 0.114) / 255;
            sum += g1; grad += Math.abs(g1 - g2); n += 1;
          }
        }
        return { luma: +(sum / n).toFixed(4), grad: +(grad / n).toFixed(5), size: [r.w, r.h] };
      };
      w.__tileStats = async (tile = 16) => renderer!.tileStats(tile);
      w.__buildTileList = async (tile = 16, cap = 1024) => renderer!.buildTileList(tile, cap);
      w.__buildTileListCompact = async (tile = 16, maxPairs = 4000000) => renderer!.buildTileListCompact(tile, maxPairs);
      w.__benchTileBuild = async (tile = 16, n = 20) => renderer!.benchTileBuild(tile, n);
      w.__benchTileLink = async (tile = 16, maxT = 4, n = 20) => renderer!.benchTileLink(tile, maxT, n);
      w.__splatVisible = async () => renderer!.countVisible(renderer!.stats.splats);
      let renderPaused = false;
      w.__pauseRender = (v: boolean) => { renderPaused = v; };
      w.__renderOnce = async () => {
        if (!renderer) return false;
        renderer.renderFrame(camFrameNow);
        await renderer.waitIdle();
        return true;
      };
      w.__hashBufs = async () => renderer!.hashBuffers();
      w.__gpuReadPixels = async () => {
        const r = await renderer!.readback();
        // 直接返回降采样后的亮度数组（避免把整幅原始像素传出去）
        const step = 2; // 2×2 降采样
        const w2 = Math.floor(r.w / step), h2 = Math.floor(r.h / step);
        const lum = new Float32Array(w2 * h2);
        const rgb = [0, 0, 0];
        for (let y = 0; y < h2; y += 1) {
          for (let x = 0; x < w2; x += 1) {
            const o = ((y * step) * r.w + x * step) * 4;
            const R = r.rgba[o] / 255, G = r.rgba[o + 1] / 255, B = r.rgba[o + 2] / 255;
            lum[y * w2 + x] = 0.299 * R + 0.587 * G + 0.114 * B;
            rgb[0] += R; rgb[1] += G; rgb[2] += B;
          }
        }
        const n = w2 * h2;
        return { w: w2, h: h2, lum: Array.from(lum), rgb: rgb.map((v) => +(v / n).toFixed(3)) };
      };
      w.__orbitState = () => ({ yaw: +orbitState.yaw.toFixed(4), pitch: +orbitState.pitch.toFixed(4), dist: +orbitState.dist.toFixed(3) });

      // ★ 真机自测（?selftest=1）：跑 10s 基准并把结果打到页面上
      if (q.get('selftest') === '1') {
        void (async () => {
          // 等渲染循环真正开始（避免拿到 0 帧）
          for (let i = 0; i < 100; i += 1) {
            const f = renderer!.stats.frames;
            await new Promise((r) => setTimeout(r, 100));
            if (renderer!.stats.frames > f + 3) break;
          }
          const samples: number[] = [];
          const t0 = performance.now();
          let first = 0;
          for (let i = 0; i < 10; i += 1) {
            const f1 = renderer!.stats.frames, tt1 = performance.now();
            await new Promise((r) => setTimeout(r, 1000));
            const f2 = renderer!.stats.frames, tt2 = performance.now();
            const px = await renderer!.countPixels(4);
            if (!first && px.ratio > 0.15 && px.meanLuma > 0.05) first = Math.round(tt1 - t0);
            samples.push(+(((f2 - f1) / ((tt2 - tt1) / 1000))).toFixed(1));
          }
          samples.sort((a, b) => a - b);
          const px = await renderer!.countPixels(4);
          const od = await renderer!.overdraw();
          const res = {
            caps: (window as unknown as Record<string, unknown>).__gpuCaps ?? null,
            ua: navigator.userAgent.slice(0, 120),
            screen: [screen.width, screen.height].join('x'),
            dpr: window.devicePixelRatio,
            canvas: [canvas.width, canvas.height].join('x'),
            splats: renderer!.stats.splats,
            fpsBest: samples[samples.length - 1],
            fpsMedian: samples[Math.floor(samples.length / 2)],
            ttffMs: first,
            coverage: +(px.ratio * 100).toFixed(1),
            luma: px.meanLuma,
            overdraw: od.overdraw,
            stream: (window as unknown as Record<string, unknown>).__streamStats ? (window as unknown as { __streamStats: () => unknown }).__streamStats() : null,
            gpu: renderer!.prof,
          };
          (window as unknown as Record<string, unknown>).__selfTestResult = res;
          const box = document.createElement('pre');
          box.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:99;max-width:94vw;max-height:50vh;overflow:auto;background:rgba(0,0,0,.82);color:#9ef;font:11px/1.5 ui-monospace,monospace;padding:8px;border-radius:6px;white-space:pre-wrap';
          box.textContent = '真机自测结果（请截图或复制）\n' + JSON.stringify(res, null, 2);
          document.body.appendChild(box);
          console.log('[selftest]', JSON.stringify(res));
        })();
      }
      w.__wgApply = wgApply ?? undefined;
    })().catch((e: unknown) => {
      setErr(e instanceof Error ? e.message : String(e));
      (window as unknown as Record<string, unknown>).__splatDemo = { ok: false, why: String(e) };
    });

    // ★ 首帧布局可能还没完成（iframe 内 clientWidth=0）⇒ rAF 后再量一次
    requestAnimationFrame(() => resize());
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => resize()) : null;
    ro?.observe(host as HTMLElement);
    window.addEventListener('resize', resize);
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      ro?.disconnect();
      canvas.remove();
    };
  }, []);

  return (
    <div ref={hostRef} style={{ position: 'fixed', inset: 0, background: '#0b0f16', overflow: 'hidden' }}>
      {!hudHidden && (
        <div style={{
          position: 'absolute', left: 12, top: 12, zIndex: 2,
          padding: hudCollapsed ? '4px 8px' : '10px 12px',
          background: 'rgba(10,16,26,.62)', border: '1px solid rgba(120,160,220,.28)',
          borderRadius: 8, color: '#dfe6f2', font: '12px/1.5 ui-monospace, monospace',
          whiteSpace: 'pre', maxWidth: 'min(520px, 60vw)',
          opacity: hudCollapsed ? 0.75 : 1, transition: 'opacity .15s',
        }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <button
              type="button"
              onClick={() => setHudCollapsed((v) => !v)}
              style={{
                cursor: 'pointer', background: 'transparent', color: '#9fd0ff',
                border: '1px solid rgba(120,160,220,.4)', borderRadius: 4,
                font: '11px/1 ui-monospace, monospace', padding: '2px 6px',
              }}
            >
              {hudCollapsed ? '▸ 指标' : '▾ 收起'}
            </button>
            <button
              type="button"
              onClick={() => setHudHidden(true)}
              title={tf('隐藏指标面板（?hud=0 可永久隐藏）')}
              style={{
                cursor: 'pointer', background: 'transparent', color: '#8fa3bd',
                border: '1px solid rgba(120,160,220,.28)', borderRadius: 4,
                font: '11px/1 ui-monospace, monospace', padding: '2px 6px',
              }}
            >
              ×
            </button>
            {hudCollapsed && (
              <span style={{ color: '#9aa8bd' }}>
                {(hud.split('\n')[0] || '…').slice(0, 60)}
              </span>
            )}
          </div>
          {!hudCollapsed && <div style={{ marginTop: 6 }}>{err ? `✗ ${err}` : hud}</div>}
        </div>
      )}
    </div>
  );
}
