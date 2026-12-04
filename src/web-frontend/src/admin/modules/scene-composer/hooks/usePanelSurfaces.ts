/**
 * usePanelSurfaces —— 编辑器画布「真 3D 数据面板」挂载（S1.5）
 * ============================================================================
 * 目标（融合方案 §11.4 第 4 条）：编辑器画布与展厅**共用同一个渲染器**
 * （`showroom/panelSurfaceRenderer`），做到所见即所得，同时消除「编辑器画布看不到面板」的遗留。
 *
 * 与展厅层（ScenePanelSurfaceLayer）的差异：
 *   · 编辑态只渲染**示意视图**（字段标签 + 占位值 + 「编辑态」胶囊），不发起取数 —— 数据归展厅页；
 *   · 锚点走 `transformMath.anchorWorldOf` 全链（摆放 ∘ 资产基准 ∘ 枢轴），与发布口径同构；
 *   · 拖动实例高频更新时只调 `setAnchor`（零纹理开销），结构变化（尺寸/组件/标题/字段）才重建贴片。
 *
 * @date 2026-09-19
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import * as THREE from 'three';
import type { Base3DViewerRef } from '@/components/3d/Base3DViewer';
import { cameraPoseKey, subscribe } from '@/overlay/ticker';
import { PanelSurfaceRenderer, type PanelComponent } from '@/showroom/panelSurfaceRenderer';
import { useVideoScrub } from '@/showroom/useVideoScrub';
import { panelNormalOfYaw, panelWorldAnchor, type SceneInstance, type ScenePanel } from '../types';

/** 编辑器缺省面板宽度（米）：size.w 非法时的兜底（≈24 寸屏，与原型 0.66m 同档） */
const DEFAULT_PANEL_W_M = 0.66;

/** 「视频屏正在出画」的持续渲染事件键（与实例自转键 useInstanceMotion 同一机制，互不覆盖） */
const VIDEO_CONTINUOUS_KEY = 'panel-video';

/**
 * size.w 合法性判定：接受 [0.05, 1000] 米。
 * 下限防历史/脏数据把像素值（如 320）当米用；上限 1000m（2026-09-22 用户定稿
 * 「宽度无限制——大外景需要大屏」），只防手滑不设业务限制；
 * 非法值静默回退默认宽度（渲染层自身也有同域限幅兜底）。
 */
function resolveWidthM(size: ScenePanel['size'] | undefined): number {
  const w = size?.w;
  return typeof w === 'number' && w >= 0.05 && w <= 1000 ? w : DEFAULT_PANEL_W_M;
}

export interface UsePanelSurfacesOptions {
  viewerRef: React.RefObject<Base3DViewerRef | null> | React.RefObject<Base3DViewerRef>;
  /** Base3DViewer 就绪（scene 可用）后才创建渲染器 */
  ready: boolean;
  panels: ScenePanel[];
  /** 实例数组（查 instanceId 对应变换，算世界锚点用） */
  instances: SceneInstance[];
  /** ★ 看板距离剔除阈值（米；0=不剔除）——场景数据 `doc.panelCullM`，编辑器/展厅同源 */
  cullM?: number;
  /**
   * ★ 画布容器（2026-10-01 可选）：提供后启用「视频屏 hover 进度条」——
   *   指针悬停在视频贴片上时渲染层画出进度条（所见即所得）。
   */
  containerRef?: React.RefObject<HTMLElement | null>;
  /**
   * ★ 视频进度条可拖拽（2026-10-01 用户定稿「进度条显示了那就是进度条拖拽可执行」）：
   *   指针按在进度条热区 → 进入拖拽 seek（capture 阶段拦截，先于选中/Gizmo/画布点选），
   *   热区外行为零变化。编辑器视频是首帧预览，拖拽验证的是交互链路；真实可拖在展厅。
   */
  enableVideoScrub?: boolean;
  /**
   * ★ 2026-11-26 操控性能：正在被 Gizmo 拖拽的面板 id。
   *   拖拽期文档预览是**降频**的（网格才是视觉真源），若这里仍按滞后锚点 setAnchor，
   *   会把被拖的网格往回拽（和手柄打架）⇒ 跳过它；松手后（ref 清空）再按终态对齐。
   */
  skipAnchorIdRef?: React.RefObject<string | null>;
}

/** 拾取接口：画布 select 模式优先拾取面板（真 3D 贴片可能挡在商品前） */
export interface PanelSurfacePickApi {
  pickPanel: (raycaster: THREE.Raycaster) => { id: string; instanceId?: string | null } | null;
  /** ★ 取面板真实网格（S3.9）：供 TransformControls 直接挂载（与商品同构，消除代理间接层） */
  getPanelObject: (id: string) => THREE.Object3D | null;
}

/**
 * 挂载数据面板真 3D 渲染（编辑器画布），并暴露拾取接口供画布点选面板。
 * 面板数量/纹理预算若需展示，在需要时另行通过渲染器实例读取（当前暂无消费方，不做 YAGNI 预留）。
 */
export function usePanelSurfaces({ viewerRef, ready, panels, instances, cullM, containerRef, enableVideoScrub, skipAnchorIdRef }: UsePanelSurfacesOptions): PanelSurfacePickApi {
  const rendererRef = useRef<PanelSurfaceRenderer | null>(null);
  /** 每面板的同步签名：structural=结构（尺寸/组件/标题/字段），anchor=世界锚点 */
  const sigRef = useRef<Map<string, { structural: string; anchor: string }>>(new Map());
  /** 场景代际：Base3DViewer 重建 THREE.Scene（切底模/配置）时递增，驱动渲染器与面板整体重挂 */
  const [sceneEpoch, setSceneEpoch] = useState(0);
  /** ★ 软影地面是否已按底模包围盒标定（一次；换底模经 sceneEpoch 重置） */
  const floorCalibratedRef = useRef(false);
  /**
   * 贴片同步唤醒位（审查项 #9）：循环改为相机键门控后，「相机没动但贴片本身变了」
   * （新增/删除面板、拖动实例改锚点）不会改相机键——由同步 effect 置位，
   * 让下一 tick 必跑一次 update()（可见性/LOD/朝向按新锚点重算）。
   */
  const wakePaintRef = useRef(false);

  // 渲染器生命周期：跟随 scene 就绪创建；随卸载 / 场景重建 dispose
  useEffect(() => {
    if (!ready) return;
    const scene = viewerRef.current?.getScene();
    if (!scene) return;
    const renderer = new PanelSurfaceRenderer({ scene });
    rendererRef.current = renderer;
    sigRef.current.clear();
    floorCalibratedRef.current = false;   // ★ 新场景 = 新地板，软影标定重来
    return () => {
      renderer.dispose();
      rendererRef.current = null;
      sigRef.current.clear();
    };
  }, [ready, viewerRef, sceneEpoch]);

  // ★ 软影地面标定（S3.20b）：3DGS 房间地板不一定在 y=0（实测茶馆≈-3m）——
  //   用底模包围盒最低点注入渲染器；包围盒退化（高斯族常见）时保持 y=0，下次同步再试。
  useEffect(() => {
    if (!ready || floorCalibratedRef.current) return;
    const renderer = rendererRef.current;
    const model = viewerRef.current?.getModel?.();
    if (!renderer || !model) return;
    try {
      const box = new THREE.Box3().setFromObject(model);
      if (Number.isFinite(box.min.y) && box.max.y - box.min.y > 0.5) {
        renderer.setFloorY(box.min.y);
        floorCalibratedRef.current = true;
      }
    } catch { /* 高斯族包围盒可能不可用：保持 y=0，下次面板同步再试 */ }
  }, [ready, viewerRef, panels, sceneEpoch]);

  // ★ 看板剔除阈值 → 渲染器（场景数据驱动；0=不剔除；渲染器内部再钳 [1,500]/Infinity）
  useEffect(() => {
    rendererRef.current?.setCullDistance(cullM ?? 30);
  }, [cullM, ready, sceneEpoch]);

  // 面板同步：结构变化 → 重建贴片；仅锚点变化 → setAnchor（拖动实例高频路径零纹理开销）
  //  依赖 sceneEpoch：场景重建后渲染器是新实例，必须整体重挂
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !ready) return;
    const seen = new Set<string>();
    for (const p of panels) {
      seen.add(p.id);
      // ★ 网页面板（component='web'）：由 DOM 浮层画 iframe，贴片层必须让位 ——
      //   否则同一块面板会被画两遍（纹理一份 + iframe 一份），点击还会被贴片挡住。
      if (p.component === 'web') {
        if (sigRef.current.has(p.id)) {
          renderer.removePanel(p.id);
          sigRef.current.delete(p.id);
        }
        continue;
      }
      // 锚点 → 世界坐标：单一真源（与 SceneCanvas 的 Gizmo、展厅预览、发布快照同口径）
      const worldAnchor = panelWorldAnchor(p, instances);
      const worldW = resolveWidthM(p.size);
      const worldH = typeof p.size?.h === 'number' && p.size.h >= 0.02 && p.size.h <= 600 ? p.size.h : undefined;
      const yaw = p.rotationY ?? 0;
      const mediaUrl = p.binding?.resource ?? '';
      const fieldLabels = (p.binding?.fields ?? []).map((f) => f.label);
      // 结构签名含朝向/媒体地址/展签正文：这些都在 addPanel 时定死 → 任一变化等价于结构变化（重建贴片）
      const structural = JSON.stringify([p.component, p.title ?? '', worldW, worldH ?? null, p.instanceId ?? '', yaw, mediaUrl, p.text ?? '', fieldLabels, p.layout ?? null]);
      const anchorKey = worldAnchor.join(',');
      const prev = sigRef.current.get(p.id);

      if (!prev || prev.structural !== structural) {
        renderer.removePanel(p.id);   // 结构变化：先移除再重建（addPanel 对已存在 id 是幂等忽略）
        renderer.addPanel({
          id: p.id,
          title: p.title ?? undefined,
          component: (p.component ?? 'kpi') as PanelComponent,
          worldW,
          worldH,
          orientation: 'surface',
          normal: new THREE.Vector3(...panelNormalOfYaw(yaw)),
          anchor: new THREE.Vector3(...worldAnchor),
          text: p.text,
          // ★ 2026-11-10 版式令牌：与模板预览/展厅同一份（配色/圆角/对齐/显示项）
          layout: p.layout, 
          mediaUrl: mediaUrl || undefined,
          // ★ 视频编辑器也真实播放（2026-10-01 用户反馈「预览巡航时视频怎么停了」）：
          //   原 lazyMedia 定格首帧被用户误读为坏；现与展厅同策略——渲染层的
          //   videoPlayDist 距离门限内真播（近处看到动态、远处定格不解码），
          //   所见即所得且不吃性能（多屏同帧解码已被门限压制）。
          audioMode: p.audioMode,
          instanceId: p.instanceId ?? undefined,
        });
        // 编辑态示意视图：字段标签 + 占位值（真实取数归展厅层，这里只做所见即所得）
        renderer.updateFrame(p.id, {
          state: 'live',
          stateText: p.component === 'video' ? '近场自动播放 · 走近即开播' : '编辑态',
          values: fieldLabels.map((label) => ({ label, value: '—' })),
        });
        sigRef.current.set(p.id, { structural, anchor: anchorKey });
      } else if (prev.anchor !== anchorKey) {
        // ★ Gizmo 拖拽期间：网格由手柄驱动、文档预览降频 ⇒ 不按滞后锚点回拽
        if (p.id !== (skipAnchorIdRef?.current ?? null)) {
          renderer.setAnchor(p.id, new THREE.Vector3(...worldAnchor));
          prev.anchor = anchorKey;
        }
      }
    }
    // 删除已从文档中移除的面板（含实例被删后重建文档的情形）
    for (const id of [...sigRef.current.keys()]) {
      if (!seen.has(id)) {
        renderer.removePanel(id);
        sigRef.current.delete(id);
      }
    }
    wakePaintRef.current = true;   // 贴片集合/锚点可能已变：唤醒门控循环（见 wakePaintRef）
  }, [panels, instances, ready, sceneEpoch]);

  // 每帧：LOD 档位 + 离屏剔除；并自愈「场景已重建」——Base3DViewer 切底模会 clear()+null
  //   旧 THREE.Scene，若渲染器仍挂在旧场景上，面板会连旧场景一起从画面消失。
  // ★ 审查项 #9：不再是无条件 60fps 的独立 rAF —— 挂进全页共享 ticker（30fps 上限），
  //   且只有「相机键变化 / 视频出画中 / 贴片同步过」才跑 renderer.update(cam)，
  //   闸门口径与 useHotspotProjection.ts:52-77 同款。
  useEffect(() => {
    if (!ready) return;
    let lastCamKey = '';
    const h = subscribe((self) => {
      const viewer = viewerRef.current;
      const cam = viewer?.getCamera();
      const renderer = rendererRef.current;
      if (cam && renderer) {
        const key = cameraPoseKey(cam);
        if (key !== lastCamKey || wakePaintRef.current || renderer.needsVideoPaint()) {
          lastCamKey = key;
          wakePaintRef.current = false;
          renderer.update(cam);
        }
      }
      // ★ 2026-10-29 按需渲染门修正：视频屏只有「本帧真在出画」时才要每帧重绘整场景。
      //   旧口径是宿主写死 hasAnimatedContent =「文档里存在 video 面板」⇒ 哪怕镜头在房间另一头、
      //   那块屏早被 12m 播放门限暂停，800 万高斯仍然 60fps 全量重绘（白烧）。
      //   现在交给 setContinuousRender 事件键：随 update() 内的播放判定开合（幂等，开启即唤醒主循环）。
      if (renderer && viewer?.setContinuousRender) {
        viewer.setContinuousRender(VIDEO_CONTINUOUS_KEY, renderer.needsVideoPaint());
      }
      const sceneNow = viewerRef.current?.getScene();
      if (renderer && sceneNow && sceneNow !== renderer.mountedScene) {
        renderer.dispose();
        rendererRef.current = null;
        sigRef.current.clear();
        setSceneEpoch((v) => v + 1);   // 触发创建 effect + 面板同步 effect 重挂
      }
      self.markDirty();
    }, { maxFps: 30 });
    return () => {
      h.stop();
      // 卸载/换底模必须把键还回去，否则主循环被一个已经不存在的视频屏永久按住（永不 idle）
      viewerRef.current?.setContinuousRender?.(VIDEO_CONTINUOUS_KEY, false);
    };
  }, [ready, viewerRef]);

  // ★ 视频屏 hover 进度条 + 拖拽 seek（2026-10-01 抽离到 useVideoScrub，编辑器/展厅共用）：
  //   命中条带热区 capture 阶段拦截，先于选中/Gizmo，避免与 XYZ 移动冲突；热区外零变化。
  // ★ 2026-11-26 操控性能：场景里没有视频屏时整条 hover 拾取不必存在。
  //   实测（CPU profile）无视频场景每次悬停移动仍做一次 pickDetail + 读容器矩形（~10ms 累计）。
  const hasVideoPanel = useMemo(() => panels.some((p) => p.component === 'video'), [panels]);
  useVideoScrub({
    ready,
    containerRef,
    viewerRef,
    rendererRef,
    // ★ 严格等价原语义：未显式开启（undefined/false）即禁用拖拽，仅 true 启用
    //   （Hook 内 enabled 默认 true，必须这里把 undefined 归一成 false，否则会误启用）
    enabled: enableVideoScrub === true && hasVideoPanel,
  });

  // 画布拾取（select 模式优先于实例拾取）：引用稳定，无重渲染负担
  const pickPanel = useCallback(
    (raycaster: THREE.Raycaster) => rendererRef.current?.pick(raycaster) ?? null,
    [],
  );

  // ★ 面板真实网格（S3.9）：Gizmo 直接挂它 —— 与「商品挂真实对象」同构
  const getPanelObject = useCallback(
    (id: string) => rendererRef.current?.getPanelObject(id) ?? null,
    [],
  );

  return { pickPanel, getPanelObject };
}
