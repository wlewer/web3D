/**
 * 真 3D 面板层（S1 落地）：`ScenePanelLayer` 的替代实现
 * ============================================================================
 * 与旧层的唯一区别：**渲染从 DOM 投影换成世界坐标真 3D 平面**
 *   （CanvasTexture → PlaneGeometry，见 panelSurfaceRenderer.ts）
 * 取数语义完全保留（同一套后端契约）：
 *   · 匿名白名单代理 panel-frame 轮询（间隔 max(2s, binding.refreshMs)）
 *   · 永不白屏：fallback 帧 → 「演示数据」；403/404 永久失败 → 停轮询 + 冻结上一帧
 *   · 断连：PANEL_STALE_AFTER_MS 无续帧 → 「数据已过期 mm:ss」（1s 走字）
 *   · 历史回填：line 面板挂载时一次拉最近 5 分钟
 *   · 离屏暂停取数（相机背面 / 超距）
 * 交互：点击面板 → 定位关联商品（raycast 命中真 3D 平面）
 *
 * 备注：旧 DOM 投影层 `ScenePanelLayer` 已按审查项 #5 删除（其取数工具早已抽进 panelFrameUtils.ts）；
 * 离屏检查与逐帧刷新走共享 ticker（src/overlay/ticker.ts，审查项 #2：全页只允许一条 rAF）。
 * @date 2026-09-19
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';
import * as THREE from 'three';
import type { Base3DViewerRef } from '@/components/3d/Base3DViewer';
import { cameraPoseKey, subscribe } from '@/overlay/ticker';
import type { ManifestPanel } from './manifestClient';
import { panelNormalOfYaw } from '@/admin/modules/scene-composer/types';
import { PanelSurfaceRenderer, type PanelComponent, type PanelFrameView } from './panelSurfaceRenderer';
import { useVideoScrub } from './useVideoScrub';
import { createSceneClickGuard } from './sceneClickGuard';
import {
  PANEL_STALE_AFTER_MS, PanelFrameHTTPError,
  fetchPanelFrame, fetchPanelHistory, formatPanelValue, formatStaleClock, readPath,
  type PanelFramePayload,
} from './panelFrameUtils';

/** 离屏护栏：超过该距离暂停取数（渲染层同样在 30m 外隐藏） */
const MAX_FETCH_DISTANCE_M = 30;


/** 把帧 + 断连状态折算成渲染层视图（渲染层不碰网络/时间语义） */
export function toView(
  panel: ManifestPanel,
  frame: PanelFramePayload | null,
  history: number[],
  lastOkAt: number,
  now: number,
  active: boolean,
): PanelFrameView {
  const isDemo = !!frame?.fallback;
  const isStale = !!frame && !isDemo && now - lastOkAt > PANEL_STALE_AFTER_MS;
  let stateText = '实时';
  // 图片面板不取数：胶囊固定标「图片」，避免显示「实时」暗示有活数据
  if (panel.component === 'image') stateText = '图片';
  let state: PanelFrameView['state'] = 'live';
  if (isDemo) {
    state = 'demo';
    stateText = '演示数据';
  } else if (isStale) {
    state = 'stale';
    stateText = `数据已过期 ${formatStaleClock(now - lastOkAt)}`;
  } else if (frame?.updated_at) {
    const t = new Date(frame.server_ts || frame.updated_at);
    stateText = Number.isNaN(t.getTime()) ? '实时' : `更新 ${t.toLocaleTimeString('zh-CN', { hour12: false })}`;
  }
  const values = (panel.binding?.fields ?? []).map((f) => {
    const mapped = frame?.data ? readPath(frame.data, f.label) : undefined;
    const raw = mapped !== undefined && mapped !== null ? mapped : frame?.raw ? readPath(frame.raw, f.path) : undefined;
    return { label: f.label, value: formatPanelValue(raw, f.unit) };
  });
  return {
    state,
    stateText,
    values,
    series: history.length >= 2 ? history : undefined,
    beatAt: lastOkAt,
    active,
  };
}

interface PanelBridgeProps {
  panel: ManifestPanel;
  sceneId: string;
  viewerRef: React.RefObject<Base3DViewerRef>;
  active: boolean;
  renderer: PanelSurfaceRenderer | null;
  /** 当前所选商品的实体 ID（S3.5 下钻）：仅 entityScope='selected' 的面板消费 */
  selectedEntityId: string | null;
}

/** 单面板桥接：负责取数 + 把状态推给真 3D 渲染层（不产出 DOM） */
function PanelBridge({ panel, sceneId, viewerRef, active, renderer, selectedEntityId }: PanelBridgeProps) {
  const [frame, setFrame] = useState<PanelFramePayload | null>(null);
  const frameRef = useRef<PanelFramePayload | null>(null);
  const [history, setHistory] = useState<number[]>([]);
  const historyRef = useRef<number[]>([]);
  const lastOkAtRef = useRef<number>(Date.now());
  const [nowTick, setNowTick] = useState(Date.now());
  const offscreenRef = useRef(false);
  /** 实体下钻（S3.5）：声明 entityScope='selected' 的面板取数时带当选商品的 entity_id */
  const scoped = panel.binding.entityScope === 'selected';
  const entityRef = useRef<string | null>(null);
  /** 永久失败（403/404）或卸载 → 停止轮询（沿用旧语义） */
  const stoppedRef = useRef(false);

  // 断连走字：每秒刷新本地时钟——但只在「过期计数真的在走字」时推进 state。
  // 活数据/演示态下返回原值让 React bail-out：否则 12 面板 × 1s 的重渲染风暴会照常
  // 触发 updateFrame（审查项 #3：渲染器侧 diff 挡重绘，这里挡的是无谓的 React 轮次）。
  useEffect(() => {
    const t = window.setInterval(() => {
      setNowTick((prev) => {
        const f = frameRef.current;
        const running = !!f && !f.fallback;
        return running && Date.now() - lastOkAtRef.current > PANEL_STALE_AFTER_MS ? Date.now() : prev;
      });
    }, 1000);
    return () => window.clearInterval(t);
  }, []);

  // 注册到渲染层（真 3D 平面）
  useEffect(() => {
    if (!renderer) return;
    renderer.addPanel({
      id: panel.id,
      title: panel.title ?? undefined,
      component: (panel.component ?? 'kpi') as PanelComponent,
      worldW: panel.size?.w,
      worldH: panel.size?.h,
      orientation: 'surface',
      anchor: new THREE.Vector3(panel.worldAnchor[0], panel.worldAnchor[1], panel.worldAnchor[2]),
      // 朝向：后端 build_panels 归一后透传 rotationY（null/缺省 = +Z）
      normal: new THREE.Vector3(...panelNormalOfYaw(panel.rotationY ?? 0)),
      // 展签正文（component='sign'）：清单透传
      text: panel.text ?? undefined,
      // ★ 2026-11-10 自定义版式：清单透传（缺省 = 历史鎏金样式）
      layout: panel.layout ?? undefined,
      // 媒体地址（图片面板）：清单 binding.resource 透传
      mediaUrl: panel.binding?.resource || undefined,
      // ★ 视频声音模式（muted/near/always）：清单透传（缺省 near 近场自动）
      audioMode: (panel.audioMode ?? 'near') as 'muted' | 'near' | 'always',
      instanceId: panel.instanceId ?? undefined,
    });
    return () => renderer.removePanel(panel.id);
  }, [renderer, panel.id, panel.component, panel.size?.w, panel.size?.h, panel.worldAnchor, panel.title, panel.text, panel.instanceId, panel.rotationY, panel.binding?.resource, panel.audioMode, panel.layout]);

  /**
   * 单次取数（轮询与「下钻立即刷新」共用）。
   * entity 从 ref 读 → 轮询定时器不因选中变化重建（不重置节奏、不叠加并发）。
   */
  const pull = useCallback(
    async (signal?: AbortSignal) => {
      if (stoppedRef.current) return;
      try {
        // ★ 预览模式且面板绑了数据源：走草稿取数（公开口只服务已发布快照）
        const f = await fetchPanelFrame(sceneId, panel.id, signal, entityRef.current,
          panel.binding?.datasourceId
            ? { datasourceId: panel.binding.datasourceId, fields: (panel.binding.fields ?? []).map((x) => ({ label: x.label, path: x.path })) }
            : undefined);
        if (stoppedRef.current || !f) return;
        lastOkAtRef.current = Date.now();
        frameRef.current = f;
        setFrame(f);
        if (panel.component === 'line') {
          const first = panel.binding.fields[0];
          const v = f.data ? readPath(f.data, first.label) : undefined;
          const n = typeof v === 'number' ? v : Number(v);
          if (Number.isFinite(n)) {
            historyRef.current = [...historyRef.current, n].slice(-40);
            setHistory(historyRef.current);
          }
        }
      } catch (e) {
        if (e instanceof PanelFrameHTTPError && (e.status === 403 || e.status === 404)) {
          stoppedRef.current = true;   // 永久性失败：面板下架/令牌无效 → 停止无效轮询
          return;
        }
        /* 网络抖动：保留上一帧继续显示 */
      }
    },
    [sceneId, panel.id, panel.component, panel.binding.fields],
  );

  // 取数轮询（离屏暂停；403/404 永久失败即停；卸载即中断在途请求 —— fetch 纪律）
  useEffect(() => {
    if (panel.binding.fields.length === 0) return;
    const ctrl = new AbortController();
    let timer: number | undefined;
    let alive = true;
    const tick = async () => {
      if (!offscreenRef.current) await pull(ctrl.signal);
      if (alive && !stoppedRef.current) {
        timer = window.setTimeout(tick, Math.max(2000, panel.binding.refreshMs));
      }
    };
    void tick();
    return () => {
      alive = false;
      ctrl.abort();
      if (timer) window.clearTimeout(timer);
    };
  }, [pull, panel.binding.fields.length, panel.binding.refreshMs]);

  // ★ 点商品 → 本面板立即刷新（S3.5 下钻闭环，对应验收「点商品 → 面板刷新 ≤2s」）：
  //   ① 跟随所选实体的面板（entityScope='selected'）且实体变化 → 带新 entity_id 立刻重取；
  //   ② 面板正挂在该商品上（active = 选中 == instanceId）→ 刚被选中时立刻重取。
  //   挂载首帧交给轮询 effect（避免瞬间重复请求）。
  const prevRef = useRef<{ entity: string | null; active: boolean } | undefined>(undefined);
  useEffect(() => {
    entityRef.current = scoped ? (selectedEntityId ?? null) : null;
    const prev = prevRef.current;
    prevRef.current = { entity: entityRef.current, active };
    if (prev === undefined || stoppedRef.current) return;
    const entityChanged = scoped && prev.entity !== entityRef.current;
    const justSelected = active && !prev.active;
    if (!entityChanged && !justSelected) return;
    const ctrl = new AbortController();
    void pull(ctrl.signal);
    return () => ctrl.abort();
  }, [scoped, selectedEntityId, active, pull]);

  // 历史回填（line 面板挂载时一次拉齐最近 5 分钟）
  useEffect(() => {
    if (panel.component !== 'line') return;
    const ctrl = new AbortController();
    fetchPanelHistory(sceneId, panel.id, 5, ctrl.signal)
      .then((series) => {
        if (!series?.length) return;
        const primary = panel.binding.fields[0];
        const hit = series.find((s) => s.path === primary?.path) || series[0];
        const vals = (hit.points || []).map((p) => p.value).filter(Number.isFinite).slice(-40);
        if (vals.length >= 2) {
          historyRef.current = vals;
          setHistory(vals);
        }
      })
      .catch(() => { /* 历史不可得则从零攒点 */ });
    return () => ctrl.abort();
  }, [sceneId, panel.id, panel.component, panel.binding.fields]);

  // 离屏判定（相机背面 / 超距 → 暂停取数）
  // ★ 审查项 #2：不再自起 rAF——挂到全页唯一的共享 ticker（30fps 上限，回调自续订常驻轮询）
  useEffect(() => {
    const v = new THREE.Vector3();
    const forward = new THREE.Vector3();
    const panelPos = new THREE.Vector3(panel.worldAnchor[0], panel.worldAnchor[1], panel.worldAnchor[2]);
    const h = subscribe((self) => {
      const cam = viewerRef.current?.getCamera();
      if (cam) {
        const dist = v.copy(panelPos).distanceTo(cam.position);
        forward.set(0, 0, -1).applyQuaternion(cam.quaternion);
        const inFront = v.copy(panelPos).sub(cam.position).dot(forward) > 0;
        offscreenRef.current = !inFront || dist > MAX_FETCH_DISTANCE_M;
      }
      self.markDirty();
    }, { maxFps: 30 });
    return () => h.stop();
  }, [panel.worldAnchor, viewerRef]);

  // 状态 → 渲染层（数据/断连/高亮变化即重绘该面板纹理）
  useEffect(() => {
    if (!renderer) return;
    renderer.updateFrame(panel.id, toView(panel, frame, history, lastOkAtRef.current, nowTick, active));
  }, [renderer, panel, frame, history, nowTick, active]);

  return null;   // 真 3D 路径不产出 DOM
}

export interface ScenePanelSurfaceLayerProps {
  panels: ManifestPanel[];
  sceneId: string;
  viewerRef: React.RefObject<Base3DViewerRef>;
  containerRef: React.RefObject<HTMLElement>;
  selectedKey: string | null;
  onFocusProduct?: (productKey: string) => void;
  /**
   * ★ 点击面板 → 相机到面板正前方（2026-09-23 用户定稿「点海报/视频自动摆正正面对照镜头」）。
   *   传入时优先于 onFocusProduct（面板自身是主角；关联商品定位仍可从右栏走）。
   */
  onFocusPanel?: (panel: ManifestPanel) => void;
  /** 当前所选商品的实体 ID（S3.5 下钻）：声明 entityScope='selected' 的面板据此带 entity_id 取数 */
  selectedEntityId?: string | null;
  /** ★ 看板距离剔除阈值（米；0=不剔除；缺省 30）——场景数据 doc.panelCullM 透传 */
  cullM?: number | null;
  /** ★ 全局音量（0~1）与全局静音（2026-09-23 前台音量按键）——乘在视频屏基础音量上 */
  audioVolume?: number;
  audioMuted?: boolean;
}

/**
 * 真 3D 面板层：创建渲染器（场景就绪后）、每帧驱动 billboard/LOD、点击面板定位商品。
 */
export function ScenePanelSurfaceLayer({
  panels, sceneId, viewerRef, containerRef, selectedKey, onFocusProduct, onFocusPanel, selectedEntityId, cullM,
  audioVolume, audioMuted,
}: ScenePanelSurfaceLayerProps) {
  const rendererRef = useRef<PanelSurfaceRenderer | null>(null);
  const [ready, setReady] = useState(false);

  // 场景就绪后创建渲染器（Base3DViewer 的 scene 是异步就绪的）——共享 ticker 轮询，就绪即退订
  useEffect(() => {
    const h = subscribe((self) => {
      const scene = viewerRef.current?.getScene();
      if (!scene || rendererRef.current) { self.markDirty(); return; }
      rendererRef.current = new PanelSurfaceRenderer({ scene });
      rendererRef.current.setCullDistance(cullM ?? 30);   // ★ 场景剔除阈值（海报/视频不受剔除）
      if (import.meta.env.DEV) {
        // 探针桥（tests/_overlay_perf_probe.mjs）：断言「数据不变时重绘次数=0」（审查项 #3）。
        // total 含视频 rVFC 出画（合法非零）；frame 只计活数据帧视图触发的重绘——断言用后者。
        (window as unknown as Record<string, unknown>).__panelPaintCount = () => ({
          total: rendererRef.current?.paintCount ?? 0,
          frame: rendererRef.current?.framePaintCount ?? 0,
        });
      }
      setReady(true);
      self.stop();
    }, { maxFps: 30 });
    return () => {
      h.stop();
      rendererRef.current?.dispose();
      rendererRef.current = null;
    };
  }, [viewerRef]);

  // ★ 剔除阈值随场景数据实时生效（场景切换/运行时调整都吃得到）
  useEffect(() => {
    rendererRef.current?.setCullDistance(cullM ?? 30);
  }, [cullM, ready]);

  // ★ 全局音量/静音实时生效（前台音量按键 → 下一帧应用到所有视频屏）
  useEffect(() => {
    rendererRef.current?.setAudio(audioMuted ?? false, audioVolume ?? 1);
  }, [audioMuted, audioVolume, ready]);

  // 每帧：billboard 朝向 + LOD 档位 + 离屏剔除
  // ★ 审查项 #2/#3 的门控：整页共享一条 ticker 循环（30fps 上限），且只有
  //   「相机键变化」或「确有视频屏在出画」才跑 renderer.update(cam)——静止时机位
  //   与距离都不变，update 的全部输出（可见性/LOD/朝向）也就都不变。
  useEffect(() => {
    if (!ready) return;
    let lastCamKey = '';
    const h = subscribe((self) => {
      const cam = viewerRef.current?.getCamera();
      const renderer = rendererRef.current;
      if (cam && renderer) {
        const key = cameraPoseKey(cam);
        if (key !== lastCamKey || renderer.needsVideoPaint()) {
          lastCamKey = key;
          renderer.update(cam);
        }
      }
      self.markDirty();
    }, { maxFps: 30 });
    return () => h.stop();
  }, [ready, viewerRef]);

  // ★ 视频屏拖拽状态由 useVideoScrub 统一维护（2026-10-01 抽离消重）。ref 在组件顶部创建，
  //   供下方聚焦 effect 在 capture 阶段先于本 Hook 注册并读取，以抑制「拖完松手误触发聚焦」。
  const scrubbingIdRef = useRef<string | null>(null);

  // 点击面板 → 相机到面板正前方（onFocusPanel 优先）或定位关联商品（旧行为兜底）
  // ★ 拖进度条期间（scrubbingRef 非空）不触发聚焦跳转——松手是"结束拖拽"不是"点面板"
  useEffect(() => {
    if (!ready || (!onFocusProduct && !onFocusPanel)) return;
    const el = containerRef.current;
    if (!el) return;
    const ray = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    // ★ 内容命中后必须吞掉紧随的 click（画布「点击重焦」会把镜头从面板/航点拽走）；
    //   但**不能**拦 pointerup —— 拦了 OrbitControls 收不了尾，实测镜头被残余旋转带偏 0.47m。
    const guard = createSceneClickGuard(el);
    const onUp = (ev: PointerEvent) => {
      const cam = viewerRef.current?.getCamera();
      const r = el.getBoundingClientRect();
      if (!cam || r.width === 0) return;
      ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, cam);
      // ★ 拖进度中松手：只抑制聚焦，收尾归 scrub effect（两个 effect 都在 capture 阶段、
      //   注册序旧的先跑——若在这里 endScrub，而宿主未传聚焦回调时本 effect 不注册，
      //   pointerup 就无人收尾 ⇒ 视频永久暂停。单一职责：这里只让位。）
      if (scrubbingIdRef.current) {
        guard.swallow();
        return;
      }
      const hit = rendererRef.current?.pick(ray);
      if (!hit) return;
      guard.swallow();
      // ★ 点面板/海报/视频 → 正面对照镜头（2026-09-23 用户定稿）；无该回调时才退旧行为
      if (onFocusPanel) {
        const panel = panels.find((p) => p.id === hit.id);
        if (panel) { onFocusPanel(panel); return; }
      }
      if (hit.instanceId && onFocusProduct) onFocusProduct(hit.instanceId);
    };
    el.addEventListener('pointerup', onUp, true);   // capture 阶段：先于场景监听处理
    return () => {
      el.removeEventListener('pointerup', onUp, true);
      guard.dispose();
    };
  }, [ready, onFocusProduct, onFocusPanel, panels, containerRef, viewerRef]);

  // ★ 视频屏 hover 进度条 + 拖拽 seek（2026-10-01 抽离到 useVideoScrub，编辑器/展厅共用）。
  //   放在聚焦 effect 之后调用：保证 capture 阶段「聚焦 onUp 先注册、本 Hook onUpOrCancel 后注册」
  //   的时序（拖完松手先被聚焦 effect 判定为 scrubbing 而抑制跳转，再归本 Hook 收尾 endScrub）。
  useVideoScrub({ ready, containerRef, viewerRef, rendererRef, enabled: true, scrubbingRef: scrubbingIdRef });

  if (panels.length === 0) return null;
  return (
    <>
      {panels.map((p) => (
        <PanelBridge
          key={p.id}
          panel={p}
          sceneId={sceneId}
          viewerRef={viewerRef}
          active={!!p.instanceId && p.instanceId === selectedKey}
          renderer={rendererRef.current}
          selectedEntityId={selectedEntityId ?? null}
        />
      ))}
    </>
  );
}
