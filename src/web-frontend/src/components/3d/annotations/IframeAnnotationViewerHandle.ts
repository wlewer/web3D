import * as THREE from 'three';
import type { AnnotationViewerHandle, PickResult } from './types/ModelAnnotationTypes';

export interface IframeHandleOptions {
  /** viewer26 iframe 元素 */
  iframe: HTMLIFrameElement;
  /**
   * 获取当前标注列表（供 focus(id) 反查局部坐标发给 viewer26）。
   * 编辑器侧传入 editorStore 的 annotations 即可。
   */
  getAnnotations?: () => { id: string; position: [number, number, number] }[];
}

/**
 * iframe(viewer26) 的 AnnotationViewerHandle 实现——路线2「引擎无关标注层」的相机桥接。
 *
 * 核心思想：viewer26 每帧广播 `camera:state`（view / projection / modelWorld 矩阵），
 * 这里用真 three 对象（PerspectiveCamera + Object3D）承接这些矩阵，使引擎无关标注层
 * `AnnotationLayer`（components/3d/annotations/AnnotationLayer）能像对待本地 three 模型一样
 * 做 localToWorld / project / 遮挡 raycast——标注渲染与具体引擎彻底解耦。
 *
 * 收益：SPZ / SOG / GLB / splat 复用同一套标注层，换格式/换引擎零改标注底层代码。
 * 限制（实事求是）：splat 无深度缓冲，遮挡 raycast 对无几何的假 Object3D 返回空 → 无精确遮挡
 *       （与 splat 原生启发式一致，v1 可接受，后续可在 viewer26 内做遮挡回传升级）。
 *
 * 时序约定（避免竞态）：
 *  - `camera:subscribe` 仅在收到 viewer26 的 `viewer:ready` 后补发一次（构造时也先发一次，
 *    若 iframe 已就绪则直接生效），确保订阅消息不被 iframe 未加载前的 window 丢弃。
 *  - 矩阵以普通数组传输（viewer26 用 Array.from 发送），与 THREE 端 Array.isArray 守卫对齐。
 */
export function createIframeAnnotationViewerHandle(
  opts: IframeHandleOptions,
): AnnotationViewerHandle & { destroy: () => void } {
  const threeCamera = new THREE.PerspectiveCamera(50, 1, 0.01, 10000);
  threeCamera.matrixAutoUpdate = false;
  const threeModel = new THREE.Object3D();
  threeModel.matrixAutoUpdate = false;
  let size = { width: 1, height: 1 };
  // ★ 第 17 轮【根治】：缓存 viewer26 持续拾取的点（模型局部坐标）。
  //   未实现 pickPoint 前看板只能漂浮；现通过 pick:enable + pick:hover 链路贴墙。
  let lastPickLocal: [number, number, number] | null = null;
  // ★ 表面法线（模型局部坐标），用于看板贴墙倾斜。缺失则看板 billboard。
  let lastPickNormal: [number, number, number] | null = null;

  const onMessage = (e: MessageEvent) => {
    if (!opts.iframe.contentWindow || e.source !== opts.iframe.contentWindow) return;
    const m = e.data;
    if (!m || typeof m !== 'object') return;
    // 引擎就绪后再订阅相机广播，避免消息在 iframe 未加载前丢失（P2-#7 竞态修复）
    if (m.type === 'viewer:ready') {
      opts.iframe.contentWindow?.postMessage({ type: 'camera:subscribe', enable: true }, '*');
      // ★ 开启持续拾取（hover 模式）：viewer26 鼠标移动时回传 pick:hover（模型局部坐标）
      opts.iframe.contentWindow?.postMessage({ type: 'pick', enable: true }, '*');
      return;
    }
    // ★ 拾取结果：pick:hover（持续）/ pick:result（once）都更新缓存；pick:error 清空
    if ((m.type === 'pick:hover' || m.type === 'pick:result') && Array.isArray(m.position) && m.position.length === 3) {
      lastPickLocal = m.position as [number, number, number];
      // viewer26 在 pick 消息中回传表面法线（模型局部坐标）→ 贴墙倾斜所需
      if (Array.isArray((m as any).normal) && (m as any).normal.length === 3) {
        lastPickNormal = [(m as any).normal[0], (m as any).normal[1], (m as any).normal[2]];
      } else {
        lastPickNormal = null;
      }
    } else if (m.type === 'pick:error') {
      lastPickLocal = null;
      lastPickNormal = null;
    }
    if (m.type !== 'camera:state') return;
    // 矩阵以普通数组传输（viewer26 用 Array.from 发送），兼容 TS 端 Array.isArray 守卫
    if (Array.isArray(m.view) && m.view.length === 16) {
      threeCamera.matrixWorldInverse.fromArray(m.view);
    }
    if (Array.isArray(m.proj) && m.proj.length === 16) {
      threeCamera.projectionMatrix.fromArray(m.proj);
      try {
        threeCamera.projectionMatrixInverse.copy(threeCamera.projectionMatrix).invert();
      } catch {
        /* 奇异矩阵时忽略 */
      }
    }
    // Vector3.project(camera) 只用 matrixWorldInverse + projectionMatrix，
    // 这里同步 matrixWorld 仅作冗余保险（THREE 的 camera.project 依赖 matrixWorldInverse，不依赖 matrixWorld）。
    threeCamera.matrixWorld.copy(threeCamera.matrixWorldInverse).invert();
    threeCamera.matrixWorldNeedsUpdate = false;
    if (Array.isArray(m.camPos) && m.camPos.length === 3) {
      threeCamera.position.fromArray(m.camPos);
    }
    if (Array.isArray(m.modelWorld) && m.modelWorld.length === 16) {
      threeModel.matrixWorld.fromArray(m.modelWorld);
      threeModel.matrixWorld.decompose(threeModel.position, threeModel.quaternion, threeModel.scale);
      threeModel.matrixWorldNeedsUpdate = false;
    }
  };
  window.addEventListener('message', onMessage);

  const updateSize = () => {
    const r = opts.iframe.getBoundingClientRect();
    size = { width: Math.max(1, r.width), height: Math.max(1, r.height) };
  };
  updateSize();
  let ro: ResizeObserver | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(updateSize);
    ro.observe(opts.iframe);
  }

  // 构造时先尝试订阅一次：若 iframe 已就绪则直接生效；否则由 viewer:ready 事件补发（上面 onMessage）
  opts.iframe.contentWindow?.postMessage({ type: 'camera:subscribe', enable: true }, '*');

  const handle: AnnotationViewerHandle & { destroy: () => void } = {
    getModel: () => threeModel,
    getCamera: () => threeCamera,
    getSize: () => size,
    getModelScale: () => 1,
    // 引擎无关标注层自带 rAF 主循环（每帧读 getCamera/getModel 重投影），
    // 本句柄不再起独立 rAF，故 onFrame 仅作接口兼容占位（P1-#5：消除双 rAF 竞争）。
    onFrame: () => () => {},
    // ★ 第 17 轮【根治】：世界坐标拾取（与 Base3DViewer 一致返回世界坐标）。
    //   读取 viewer26 持续拾取的模型表面局部坐标 → localToWorld 转世界坐标 → 看板贴墙。
    pickPoint: (): PickResult | null => {
      if (!lastPickLocal) return null;
      const v = new THREE.Vector3(lastPickLocal[0], lastPickLocal[1], lastPickLocal[2]);
      threeModel.localToWorld(v); // 局部 → 世界
      let normal: THREE.Vector3 | undefined;
      if (lastPickNormal) {
        // 局部法线 → 世界法线（仅旋转/缩放部分，transformDirection 自动归一化）
        normal = new THREE.Vector3(lastPickNormal[0], lastPickNormal[1], lastPickNormal[2])
          .transformDirection(threeModel.matrixWorld);
      }
      return { position: v, normal };
    },
    projectLocalPoint: (local: [number, number, number]) => {
      const { width, height } = size;
      if (width <= 0 || height <= 0) return null;
      const v = new THREE.Vector3(local[0], local[1], local[2]);
      threeModel.localToWorld(v);
      v.project(threeCamera);
      if (v.z < -1 || v.z > 1) return null;
      return {
        x: (v.x * 0.5 + 0.5) * width,
        y: (-v.y * 0.5 + 0.5) * height,
        z: v.z,
      };
    },
    focus: (annotationId: string) => {
      const list = opts.getAnnotations?.() || [];
      const ann = list.find((a) => a.id === annotationId);
      if (ann && opts.iframe.contentWindow) {
        // 下发模型局部坐标，viewer26 内部 localToWorld 飞相机（focus handler 已做坐标转换）
        opts.iframe.contentWindow.postMessage({ type: 'focus', position: ann.position }, '*');
      }
    },
    destroy: () => {
      window.removeEventListener('message', onMessage);
      ro?.disconnect();
      opts.iframe.contentWindow?.postMessage({ type: 'camera:subscribe', enable: false }, '*');
    },
  };
  return handle;
}
