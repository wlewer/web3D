/**
 * useInstanceMotion — 实例动效驱动（2026-09-24 · P1：以自身为中心 360° 自转）
 * ============================================================================
 * 双端唯一真源：编辑器画布（SceneCanvas）与展厅前台（ShowroomPage）都用本 hook 驱动，
 * 保证「编辑所见 = 发布所得」。
 *
 * 三条硬约束（都有实证依据，改动前请先读）：
 *  ① **动画是偏移，绝不写文档**：每帧按 `文档 rotation（度·XYZ）+ 累计角度` 重算四元数。
 *     文档/检查器/TransformControls 始终是唯一真源 —— 若把动画值写回文档，会与文档同步、
 *     撤销栈、Gizmo 回读互相覆盖（历史上摊铺过同类坑）。
 *  ② **必须「按住」主循环**：Base3DViewer 空闲即自停（省 GPU），外部逐帧改对象若不加
 *     `setContinuousRender(key, true)`，画面根本不会刷新（动效"不生效/半途停住"）。
 *  ③ **性能护栏**：maxFps 节流 + 页面隐藏暂停 + 可选离屏暂停（IntersectionObserver）。
 *     3DGS 场景持续渲染代价真实存在，护栏不是可选优化。
 *
 * 旋转中心：实例 wrapper 原点 = **视觉底面中心**（枢轴归一，2026-09-16）→ y 轴即"绕自身
 * 中轴自转"；x/z 轴会绕底面中心翻滚。
 */

import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import type { Base3DViewerRef } from '@/components/3d/Base3DViewer';
import { particleProgressAt, spinAngleDeg, spinDurationMs, type SceneInstance } from '../types';
import { createParticleBurst, type ParticleBurstHandle } from '@/components/3d/effects/instanceParticleBurst';

/** 复用同一个 Euler：每帧每实例 new 一个会造成持续 GC 压力（多实例时明显） */
const scratchEuler = new THREE.Euler(0, 0, 0, 'XYZ');
const DEG = THREE.MathUtils.degToRad;

/**
 * 写回「文档朝向」：用于**未触发的点击态实例**保持静止。
 * 为什么必须显式写：配置从常转改成点击、或播放结束后重配参数时，对象上会残留上一次的
 * 动画角度 —— 不写回就表现为"明明关着却歪着"。
 */
const writeDocRotation = (obj: THREE.Object3D, inst: SceneInstance): void => {
  const [rx, ry, rz] = inst.transform.rotation;
  scratchEuler.set(DEG(rx), DEG(ry), DEG(rz), 'XYZ');
  obj.quaternion.setFromEuler(scratchEuler);
};

/** 唯一写入点：文档基准角 + 动画偏移 → 四元数（逐轴加后整体转，避免乘算序问题） */
const writeSpinRotation = (
  obj: THREE.Object3D,
  inst: SceneInstance,
  spin: NonNullable<SceneInstance['motion']>['spin'],
  angleDeg: number,
): void => {
  const [rx, ry, rz] = inst.transform.rotation;
  scratchEuler.set(DEG(rx), DEG(ry), DEG(rz), 'XYZ');
  const delta = DEG(angleDeg);
  if (spin?.axis === 'x') scratchEuler.x += delta;
  else if (spin?.axis === 'z') scratchEuler.z += delta;
  else scratchEuler.y += delta;
  obj.quaternion.setFromEuler(scratchEuler);
};

/** 持续渲染请求的 key（多个消费方共存时互不干扰） */
const CONTINUOUS_RENDER_KEY = 'instance-motion';

/** instanceId → 稳定数值 seed（同模型特效形态可复现） */
const hashId = (s: string): number => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
};

export interface UseInstanceMotionOptions {
  viewerRef: React.RefObject<Base3DViewerRef | null>;
  /** 渲染器就绪（scene 可用）后才开始驱动 */
  ready: boolean;
  /** 实例列表（读取 motion.spin 与 transform.rotation 基准角） */
  instances: SceneInstance[];
  /** 取实例挂载对象（来自 useSceneInstances） */
  getObject3D: (instanceId: string) => THREE.Object3D | null;
  /** 帧率上限：编辑器建议 30（省电），展厅 60。缺省 60；低于 15 会被钳到 15 */
  maxFps?: number;
  /** 离屏暂停：传入画布容器元素，滚出视口即暂停动效（不传则只做页面隐藏暂停） */
  containerRef?: React.RefObject<HTMLElement | null>;
  /** 总开关（false = 完全不动，例如编辑器关掉「动效预览」） */
  enabled?: boolean;
  /** 临时暂停（例如正在用 Gizmo 拖拽该实例/面板，避免与拖拽写入打架） */
  paused?: boolean;
  /**
   * 临时暂停（ref 版）：拖拽等高频状态通常存 ref、不触发重渲染，
   * 逐帧读取即可 —— 编辑器 Gizmo 拖拽期间用它（拖拽会写 wrapper 四元数，必须让位）。
   */
  pausedRef?: React.RefObject<boolean>;
  /**
   * ★ 点击播放令牌（2026-09-24）：`{ instanceId: 计数 }`。
   *   `trigger: 'click'` 的实例默认静止，令牌**递增**即从头播放一次
   *   （仅增量比较，不读值本身 —— 便于"再点一次重播"）。
   */
  playTokens?: Record<string, number>;
}

export function useInstanceMotion({
  viewerRef,
  ready,
  instances,
  getObject3D,
  maxFps = 60,
  containerRef,
  enabled = true,
  paused = false,
  pausedRef: pausedRefExternal,
  playTokens,
}: UseInstanceMotionOptions): void {
  /** 最新实例列表（帧回调内读取，避免把 instances 放进 effect 依赖导致循环重建） */
  const instancesRef = useRef(instances);
  instancesRef.current = instances;
  /** 取对象函数（同上，存 ref） */
  const getObject3DRef = useRef(getObject3D);
  getObject3DRef.current = getObject3D;

  // ── 颗粒化特效（P2a）与自转累计制（特效接力）状态 ──
  /** 粒子句柄（instanceId → { handle, objectId, cfgKey }）：对象/配置变化时自动重建 */
  const particleHandlesRef = useRef<Map<string, { handle: ParticleBurstHandle; objectId: THREE.Object3D; cfgKey: string }>>(new Map());
  /** 自转累计时间（毫秒）：带粒子的实例用累计制——粒子激活期间冻结，特效后自转"接力"无跳变 */
  const spinAccumRef = useRef<Map<string, number>>(new Map());
  /** 点击自转的累计起点（累计时间轴上的时刻） */
  const spinClickStartRef = useRef<Map<string, number>>(new Map());
  /** 粒子已消费令牌 / 起始时间 */
  const particleSeenRef = useRef<Map<string, number>>(new Map());
  const particleStartRef = useRef<Map<string, number>>(new Map());
  /** 上一帧时间戳：dt 每帧结算（含被节流跳过的帧），丢帧 = 转速漂移 */
  const lastTRef = useRef<number | null>(null);
  /** 自转曾开启标记：关闭时写回文档朝向（对象不能停在最后一次动画角度） */
  const spinWasOnRef = useRef<Map<string, boolean>>(new Map());

  // ── 点击播放（trigger:'click'）令牌 ──
  /** 最新播放令牌（帧内比较增量，用 ref 避免进 effect 依赖） */
  const playTokensRef = useRef(playTokens);
  playTokensRef.current = playTokens;
  /** 已消费的令牌值（instanceId → 已见过的计数）：只有递增才重播 */
  const playSeenRef = useRef<Map<string, number>>(new Map());
  /** 点击播放的起始时间（instanceId → rAF 时间戳 t） */
  const playStartRef = useRef<Map<string, number>>(new Map());

  /** 时间基准：首次驱动时刻（performance.now()）。延迟/相位都相对它计算，双端一致 */
  const startMsRef = useRef<number | null>(null);
  /** 当前是否存在正在自转（且拿到对象）的实例 —— 决定是否按住主循环 */
  const anySpinningRef = useRef(false);
  /** 主循环是否已被本 hook 按住（幂等同步用，避免每帧调用） */
  const heldRef = useRef(false);

  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const dialogHiddenRef = useRef(typeof document !== 'undefined' ? document.hidden : false);
  const offscreenRef = useRef(false);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  /** 是否处于临时暂停（prop 或外部 ref 二者任一为真；ref 供拖拽等高频状态） */
  const isPaused = () => pausedRef.current || pausedRefExternal?.current === true;

  /** 与主循环同步「持续渲染」诉求：仅在状态翻转时调用（幂等 + 省唤醒） */
  const syncContinuousRender = () => {
    const viewer = viewerRef.current;
    if (!viewer?.setContinuousRender) return;
    const want = enabledRef.current
      && anySpinningRef.current
      && !isPaused()
      && !dialogHiddenRef.current
      && !offscreenRef.current;
    if (want === heldRef.current) return;
    heldRef.current = want;
    viewer.setContinuousRender(CONTINUOUS_RENDER_KEY, want);
  };

  // ── 页面隐藏 / 离屏暂停 ──
  useEffect(() => {
    const onVisibility = () => {
      dialogHiddenRef.current = document.hidden;
      syncContinuousRender();
    };
    document.addEventListener('visibilitychange', onVisibility);
    let io: IntersectionObserver | undefined;
    const el = containerRef?.current;
    if (el && typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver((entries) => {
        const e = entries[0];
        offscreenRef.current = !e?.isIntersecting;
        syncContinuousRender();
      }, { threshold: 0.01 });
      io.observe(el);
    }
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      io?.disconnect();
    };
    // containerRef 在挂载后才有 current；ready 变化时重新绑定
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, containerRef]);

  // ── 主驱动循环 ──
  useEffect(() => {
    if (!ready || !enabled) {
      // 关闭：确保释放主循环（否则渲染永不停机）
      anySpinningRef.current = false;
      syncContinuousRender();
      return;
    }
    // ★ viewer 实例可能被替换（场景切换/渲染器重挂）：重置本地持有的标记，
    //   让首个 tick 重新向**当前** viewer 声明持续渲染（否则新循环不被按住 → 动效看着冻住）。
    heldRef.current = false;

    const minInterval = 1000 / Math.max(15, Math.min(120, maxFps));
    let raf = 0;
    // ★ last 初值 -Infinity、基准先于节流赋值（2026-09-24 单测抓出的真缺陷）：
    //   原实现 `last = 0` + 先节流后取基准 → 首帧既被吞掉、基准又被推迟到第二个 rAF，
    //   表现为启动晚约一帧；在低帧率/暂停恢复路径上误差会被放大。
    let last = -Infinity;

    const tick = (t: number) => {
      raf = requestAnimationFrame(tick);
      // ★ 拖拽让位：Gizmo 拖拽会逐帧写 wrapper 四元数，此处必须停手（否则两边打架）
      if (isPaused()) {
        if (anySpinningRef.current) { anySpinningRef.current = false; syncContinuousRender(); }
        return;
      }
      if (startMsRef.current === null) startMsRef.current = t;
      // ★ dt 每帧结算（含被节流跳过的帧）：累计制时间依赖真实 dt，丢帧 = 转速漂移
      const dt = Math.max(0, Math.min(250, t - (lastTRef.current ?? t)));
      lastTRef.current = t;

      const elapsed = t - startMsRef.current;
      const tokens = playTokensRef.current;
      const updates: Array<() => void> = [];
      let any = false;

      for (const inst of instancesRef.current) {
        const obj = getObject3DRef.current(inst.instanceId);
        const spin = inst.motion?.spin;
        const particles = inst.motion?.particles;
        const spinOn = spin?.enabled === true;

        // ── 粒子时间线（P2a）：进度推进每帧结算，写入随节流 ──
        let particleActive = false;
        if (particles?.enabled) {
          const cfgKey = `${particles.trigger ?? 'load'}|${particles.durationMs ?? 2400}|${particles.particleCount ?? 12000}|${particles.scatterScale ?? 1.2}`;
          let entry = particleHandlesRef.current.get(inst.instanceId);
          if (obj && (!entry || entry.objectId !== obj || entry.cfgKey !== cfgKey)) {
            entry?.handle.dispose();
            const handle = createParticleBurst({
              object: obj,
              particleCount: particles.particleCount ?? 12000,
              scatterScale: particles.scatterScale ?? 1.2,
              seed: hashId(inst.instanceId),
            });
            if (handle) {
              entry = { handle, objectId: obj, cfgKey };
              particleHandlesRef.current.set(inst.instanceId, entry);
            } else {
              particleHandlesRef.current.delete(inst.instanceId);
              entry = undefined;
            }
          }
          if (entry && obj) {
            const ptrigger = particles.trigger ?? 'load';
            const pseen = particleSeenRef.current.get(inst.instanceId);
            const token = tokens?.[inst.instanceId];
            if (ptrigger === 'click') {
              if (typeof token === 'number' && token !== pseen) {
                particleSeenRef.current.set(inst.instanceId, token);
                particleStartRef.current.set(inst.instanceId, t);
              }
            } else if (particleStartRef.current.get(inst.instanceId) === undefined) {
              particleStartRef.current.set(inst.instanceId, t);   // load/loop：首帧起播
            }
            const startedAt = particleStartRef.current.get(inst.instanceId);
            if (startedAt !== undefined) {
              const cycle = particles.durationMs ?? 2400;
              const raw = t - startedAt;
              const u = ptrigger === 'loop'
                ? (((raw % cycle) + cycle) % cycle) / cycle
                : Math.min(1, Math.max(0, raw / cycle));
              const progress = particleProgressAt(u);
              const done = ptrigger !== 'loop' && raw >= cycle;
              particleActive = !done && progress > 0.015;
              if (particleActive) any = true;   // ★ 粒子接管期间同样要按住主循环
              const p = done ? 0 : progress;
              const timeSec = t / 1000;         // ★ 湍流相位需要时间 uniform（GPU 侧气流动画）
              updates.push(() => entry!.handle.setProgress(p, timeSec));
            }
          }
        } else if (particleHandlesRef.current.has(inst.instanceId)) {
          // 配置关闭/移除：清特效并恢复原模型可见性
          particleHandlesRef.current.get(inst.instanceId)?.handle.dispose();
          particleHandlesRef.current.delete(inst.instanceId);
        }

        // ── 自转 ──
        if (!spinOn || !obj) {
          // 曾开启 → 关闭时写回文档朝向（对象不能停在最后一次动画角度）
          if (spinWasOnRef.current.get(inst.instanceId) === true) {
            spinWasOnRef.current.set(inst.instanceId, false);
            if (obj) updates.push(() => writeDocRotation(obj, inst));
          }
          continue;
        }
        spinWasOnRef.current.set(inst.instanceId, true);

        const trigger = spin.trigger ?? 'always';
        let instanceElapsed: number;
        if (particles?.enabled) {
          // 累计制：粒子激活期间自转时间冻结（特效结束后"接力"继续，无角度跳变）
          const prev = spinAccumRef.current.get(inst.instanceId) ?? 0;
          if (!particleActive) spinAccumRef.current.set(inst.instanceId, prev + dt);
          instanceElapsed = spinAccumRef.current.get(inst.instanceId) ?? 0;
        } else {
          instanceElapsed = elapsed;
        }

        if (trigger === 'click') {
          const token = tokens?.[inst.instanceId];
          const seen = playSeenRef.current.get(inst.instanceId);
          if (typeof token === 'number' && token !== seen) {
            playSeenRef.current.set(inst.instanceId, token);
            if (particles?.enabled) {
              // 累计制：点击起点记在"累计时间轴"上（粒子期间自转冻结，播完接力）
              spinClickStartRef.current.set(inst.instanceId, spinAccumRef.current.get(inst.instanceId) ?? 0);
            } else {
              playStartRef.current.set(inst.instanceId, t);
            }
          }
          if (particles?.enabled) {
            const st = spinClickStartRef.current.get(inst.instanceId);
            if (st === undefined) {
              updates.push(() => writeDocRotation(obj, inst));
              continue;
            }
            instanceElapsed = (spinAccumRef.current.get(inst.instanceId) ?? 0) - st;
          } else {
            const startedAt = playStartRef.current.get(inst.instanceId);
            if (startedAt === undefined) {
              updates.push(() => writeDocRotation(obj, inst));
              continue;
            }
            instanceElapsed = t - startedAt;
          }
        }

        const delay = spin.startDelayMs ?? 0;
        if (instanceElapsed < delay) continue;
        // ★ 点击播放（不循环）播完即停机：写回文档朝向（整圈 ≡ 基准角）并退出 any
        if (trigger === 'click' && spin.loop !== true
          && instanceElapsed >= delay + spinDurationMs(spin)) {
          updates.push(() => writeDocRotation(obj, inst));
          continue;
        }

        any = true;
        const angleDeg = spinAngleDeg(spin, instanceElapsed);
        updates.push(() => writeSpinRotation(obj, inst, spin, angleDeg));
      }

      const changed = any !== anySpinningRef.current;
      anySpinningRef.current = any;
      if (changed) syncContinuousRender();

      // 应用（受 maxFps 节流；时间推进/状态机不受节流影响，丢帧不漂移）
      if (t - last < minInterval) return;
      last = t;
      for (const fn of updates) fn();
    };

    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      anySpinningRef.current = false;
      syncContinuousRender();
      // ★ 粒子句柄随场景/驱动销毁：摘除粒子并恢复原模型可见性
      particleHandlesRef.current.forEach((e) => e.handle.dispose());
      particleHandlesRef.current.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, enabled, maxFps]);

  // ── 卸载兜底：绝不把主循环按死 ──
  useEffect(() => () => {
    anySpinningRef.current = false;
    if (heldRef.current) {
      heldRef.current = false;
      try { viewerRef.current?.setContinuousRender?.(CONTINUOUS_RENDER_KEY, false); } catch { /* 已销毁 */ }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── paused / enabled 变化时立即同步（不等下一帧） ──
  useEffect(() => {
    syncContinuousRender();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paused, enabled]);
}
