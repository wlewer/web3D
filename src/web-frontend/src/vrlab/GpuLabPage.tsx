/**
 * VRLab · GPU 渲染路径页（研发界面内使用，实验）
 * ---------------------------------------------------------------------------
 * 路由：`/gpu-lab?wgTiles=…`（分块+按需选层）或 `/gpu-lab?bundle=…bin`（单文件全量）
 * 角色：只做"宿主"——把 URL 参数变成渲染计划，把 renderer 的输出变成 HUD 与调试接口。
 * 真正的渲染在 `gpu/splatRenderer.ts`，数据在 `gpu/bundle.ts`，着色器在 `gpu/wgsl.ts`。
 */

import { useEffect, useRef, useState } from 'react';
import {
  parseBundle, planTiles, concatInto, type SplatData, type TileManifest,
} from './gpu/bundle';
import { createSplatRenderer, makeCameraFrame, type SplatGpuRenderer } from './gpu/splatRenderer';


/**
 * 设备档位 → GPU 路径参数预设。
 * 依据 §15.1z-24 的归因：填充占 74%，所以低端机先砍像素量（dpr）和每颗 splat 的覆盖面积（σ/半径上限）。
 */
const GPU_TIER_PRESETS: Record<string, { dpr: number; sigmaMul: number; maxPx: number; lah: number; lal: number }> = {
  desktop: { dpr: 1, sigmaMul: 1.4, maxPx: 32, lah: 420, lal: 140 },
  mobileHigh: { dpr: 1, sigmaMul: 1.4, maxPx: 28, lah: 360, lal: 120 },
  mobileMid: { dpr: 0.75, sigmaMul: 1.3, maxPx: 24, lah: 260, lal: 90 },
  mobileLow: { dpr: 0.6, sigmaMul: 1.2, maxPx: 20, lah: 180, lal: 64 },
};

const DEFAULT_SAVED_CAM: Record<string, { cam: number[]; fov: number }> = {
  '/vrlab-assets/euro-living/webgpu-bundle.bin': { cam: [1.35, 1.51, 4.59, 4.49, 1.51, -1.72], fov: 75 },
};

export default function GpuLabPage() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [hud, setHud] = useState('初始化…');
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const q = new URLSearchParams(window.location.search);
    const wgTiles = q.get('wgTiles');
    const bundleUrl = q.get('bundle');
    // 设备档位：?devtier=desktop|mobileHigh|mobileMid|mobileLow（缺省=desktop）
    const tier = q.get('devtier') || 'desktop';
    const preset = GPU_TIER_PRESETS[tier] ?? GPU_TIER_PRESETS.desktop;
    const lah = Number(q.get('lah') || preset.lah);
    const lal = Number(q.get('lal') || preset.lal);
    const camQ = q.get('cam');
    const fovQ = Number(q.get('fov') || 0);
    const saved = bundleUrl ? DEFAULT_SAVED_CAM[bundleUrl] : undefined;
    let camSpec = camQ
      ? (() => { const v = camQ.split(',').map(Number); return v.length === 6 && v.every(Number.isFinite) ? { cam: v, fov: fovQ || 75 } : null; })()
      : saved ?? null;

    const opts = {
      ewa: q.get('ewa') !== '0',
      sigmaMul: Number(q.get('sigmul') || preset.sigmaMul), // 默认按设备档位（见 §15.1z-25）
      maxPx: Number(q.get('maxr') || preset.maxPx), // 近处巨型 splat 的填充成本上限
      antialias: q.get('aa') !== '0',
      filterPx2: Number(q.get('filter') || 0.3),
      minPx: Number(q.get('minr') || 1),
      sh: q.get('sh') === '1',
      shApply: q.get('shapply') !== '0',
      shDebug: q.get('shdbg') === '1', // 默认关（SH 通道映射待修，见方案 §15.1z-16）
    };

    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block';
    host.appendChild(canvas);
    // ★ DPR 可配（默认 1）：3DGS 是填充瓶颈，DPR 2 ⇒ 像素 ×4，帧率直接掉一半以上
    const dpr = Math.max(0.5, Math.min(Number(q.get('dpr') || preset.dpr), 2));
    const resize = () => {
      canvas.width = Math.max(1, Math.floor(canvas.clientWidth * dpr));
      canvas.height = Math.max(1, Math.floor(canvas.clientHeight * dpr));
      renderer?.resize();
    };

    let renderer: SplatGpuRenderer | null = null;
    let raf = 0;
    let disposed = false;

    (async () => {
      const capacity = 800000;
      {
        const w0 = window as unknown as Record<string, unknown>;
        w0.__opts = opts;
        w0.__wgslHead = (await import('./gpu/wgsl')).buildRenderShader(opts).split('\n').slice(0, 12);
      }
      renderer = await createSplatRenderer(canvas, opts, capacity);
      if (!renderer) {
        setErr('WebGPU 不可用（需要 Chrome/Edge 113+ 且未禁用硬件加速）');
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
      if (bundleUrl) {
        const data = parseBundle(await (await fetch(bundleUrl)).arrayBuffer());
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
        const cache = new Map<string, SplatData>();
        const eye = (camSpec?.cam.slice(0, 3) ?? [0, 0, 8]) as [number, number, number];
        const tgt = (camSpec?.cam.slice(3, 6) ?? [0, 0, 0]) as [number, number, number];
        const frame = makeCameraFrame(eye, tgt, canvas.width / canvas.height, camSpec?.fov ?? 75, canvas.height);
        const plan = planTiles(mf, { eye, fwd: frame.fwd, focal: frame.focal }, { lah, lal });

        const dst = {
          pos: new Float32Array(capacity * 4),
          col: new Float32Array(capacity * 4),
          scl: new Float32Array(capacity * 4),
          qtn: new Float32Array(capacity * 4),
          sh1: new Float32Array(capacity * 9),
        };
        /** 按给定相机重新选块/选层并上传（供热切换与门禁复用） */
        const applyCamera = async (cam: { eye: number[]; fwd: number[]; focal: number }) => {
          const pl = planTiles(mf, { eye: cam.eye, fwd: cam.fwd, focal: cam.focal }, { lah, lal });
          let off2 = 0;
          const dist: Record<string, number> = {};
          for (const p of pl) {
            const url = new URL(p.level.url, mfUrl).href;
            if (!cache.has(url)) cache.set(url, parseBundle(await (await fetch(url)).arrayBuffer()));
            off2 += concatInto(dst, cache.get(url) as SplatData, off2, capacity);
            dist[String(p.level.ratio)] = (dist[String(p.level.ratio)] ?? 0) + 1;
          }
          renderer!.setSplats({
            count: off2, pos: dst.pos, col: dst.col, scl: dst.scl, qtn: dst.qtn, sh1: dst.sh1, bounds: mf.bounds ?? null,
          });
          wgStats = { tiles: pl.length, totalTiles: mf.tiles.length, splats: off2, levelDist: dist, bytesMB: +((off2 * 92) / 1048576).toFixed(1) };
          (window as unknown as Record<string, unknown>).__wgStats = wgStats;
          return wgStats;
        };
        const off = plan.length; // 首次加载沿用下面的逻辑
        const levelDist: Record<string, number> = {};
        for (const p of plan) {
          const url = new URL(p.level.url, mfUrl).href;
          if (!cache.has(url)) cache.set(url, parseBundle(await (await fetch(url)).arrayBuffer()));
          levelDist[String(p.level.ratio)] = (levelDist[String(p.level.ratio)] ?? 0) + 1;
        }
        {
          let off2 = 0;
          for (const p of plan) {
            const url = new URL(p.level.url, mfUrl).href;
            off2 += concatInto(dst, cache.get(url) as SplatData, off2, capacity);
          }
          renderer.setSplats({
            count: off2, pos: dst.pos, col: dst.col, scl: dst.scl, qtn: dst.qtn, sh1: dst.sh1, bounds: mf.bounds ?? null,
          });
          wgStats = { tiles: plan.length, totalTiles: mf.tiles.length, splats: off2, levelDist, bytesMB: +((off2 * 92) / 1048576).toFixed(1) };
        }
        void off;
        wgApply = applyCamera;
      } else {
        setErr('缺少 ?wgTiles= 或 ?bundle= 参数');
        return;
      }

      const camFrame = makeCameraFrame(
        (camSpec?.cam.slice(0, 3) ?? [0, 0, 8]) as [number, number, number],
        (camSpec?.cam.slice(3, 6) ?? [0, 0, 0]) as [number, number, number],
        canvas.width / canvas.height,
        camSpec?.fov ?? 75,
        canvas.height,
      );

      // ── 渲染循环 ──
      const frameLoop = () => {
        if (disposed || !renderer) return;
        renderer.renderFrame(camFrame);
        if (renderer.stats.frames % 30 === 0) {
          setHud(
            `N=${renderer.stats.splats.toLocaleString()} · fps ${renderer.stats.fps} · 排序 ${renderer.stats.sortMs}ms\n` +
            `块 ${wgStats?.tiles ?? 0}/${wgStats?.totalTiles ?? 0} · 档位 ${JSON.stringify(wgStats?.levelDist ?? {})} · ${wgStats?.bytesMB ?? 0}MB\n` +
            `EWA=${opts.ewa ? 'on' : 'off'}(${opts.sigmaMul}σ/${opts.maxPx}px) · AA=${opts.antialias ? 'on' : 'off'} · SH=${opts.sh ? 'on' : 'off'} · 档位 ${tier} (dpr ${dpr})`,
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
      w.__wgApply = wgApply ?? undefined;
    })().catch((e: unknown) => {
      setErr(e instanceof Error ? e.message : String(e));
      (window as unknown as Record<string, unknown>).__splatDemo = { ok: false, why: String(e) };
    });

    window.addEventListener('resize', resize);
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      canvas.remove();
    };
  }, []);

  return (
    <div ref={hostRef} style={{ position: 'fixed', inset: 0, background: '#0b0f16', overflow: 'hidden' }}>
      <div style={{
        position: 'absolute', left: 12, top: 12, zIndex: 2, padding: '10px 12px',
        background: 'rgba(10,16,26,.72)', border: '1px solid rgba(120,160,220,.3)',
        borderRadius: 8, color: '#dfe6f2', font: '13px/1.5 system-ui, sans-serif', whiteSpace: 'pre',
      }}>
        {err ? `✗ ${err}` : hud}
      </div>
    </div>
  );
}
