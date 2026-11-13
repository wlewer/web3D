/**
 * 内容层命中后的「画布点击重焦」抑制（面板层 / 展签层共用）。
 *
 * Base3DViewer 在画布上另有一条 250ms 防抖的 `click` 重焦：把相机沿视线往命中点
 * 飞一段（Fly 分支还带 +y 偏移）。内容层（面板/展签）命中时若不拦，点一下展签
 * 镜头就会被拽走，实测点「飞到航点」误差 1m+。
 *
 * ★ 只能拦 `click`，**不能拦 `pointerup`**：拦了 OrbitControls 的手势就收不了尾
 *   （base3dviewer 的拖拽态也复位不了），实测镜头被残余旋转带偏 0.47m。
 */
export interface SceneClickGuard {
  /** 内容层命中后调用：吞掉紧随的这一次 click（600ms 内有效，防误吞后续点击） */
  swallow(): void;
  dispose(): void;
}

/**
 * 「下一次 click 要吞掉」的**跨组件**信号（按容器元素共享）。
 * ★ 为什么需要共享而不是各持一个布尔：拖视频进度条时 pointerup 的监听顺序取决于
 *   effect 重注册次序（面板层依赖 panels、每轮取数可能重注册）。实测出现过
 *   「拖拽收尾先跑 → 面板层看到 scrubbing 已清空 → 误判成点面板 → 镜头飞近」，
 *   所以拖拽收尾必须由 useVideoScrub 直接向这个弱表登记，与注册顺序无关。
 */
const armedAt = new WeakMap<EventTarget, number>();
const SUPERSEDE_MS = 600;

export function armSceneClickSuppression(el: EventTarget): void {
  armedAt.set(el, performance.now());
}

export function createSceneClickGuard(el: HTMLElement): SceneClickGuard {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const onClick = (ev: MouseEvent) => {
    const at = armedAt.get(el);
    if (!at || performance.now() - at > SUPERSEDE_MS) return;
    armedAt.delete(el);
    if (timer) { clearTimeout(timer); timer = null; }
    ev.stopPropagation();
  };
  el.addEventListener('click', onClick, true);
  return {
    swallow() {
      armSceneClickSuppression(el);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { armedAt.delete(el); timer = null; }, SUPERSEDE_MS);
    },
    dispose() {
      el.removeEventListener('click', onClick, true);
      if (timer) { clearTimeout(timer); timer = null; }
    },
  };
}
