/**
 * IframeCameraProxy —— 引擎原生交互的「透明伴生层」
 *
 * ★★ 2026-10-07 定稿（用户要求「检查原生怎么处理的，避免折腾」）：
 *   交互**全权交还引擎原生**（m01 输入源 + m08 导航），本层不再拦截/合成/自算任何
 *   指针、滚轮事件，只做两件纯观察的事：
 *     1) `camera:state` 广播 adopt —— 把引擎实时位姿同步进本层 position/target，
 *        供标注层等消费方作为「当前机位」基准（引擎自己动，我们只跟随）；
 *     2) `camera:subscribe` 幂等兜底 —— 防父页订阅早于 iframe 就绪而丢失。
 *
 * 【引擎原生交互语义（即官方 SuperSplat 手感）】
 *   · 单击（orbit，未移动）= 拾取点击点 → orbitTarget:set + pick ⇒ 相机位置不动、对焦该点；
 *   · 双击 = orbit→fly 切换 + navigateTo 飞向点击点（引擎自动驾驶）；
 *   · 滚轮 = 原生 zoom；拖拽 = 原生轨道/平移；Shift/右键 = 平移。
 *
 * 【为什么放弃代理层接管/转发（历史教训，勿回退）】
 *   1) 合成 pointer 事件的 pointerId 是假的，引擎 pointerdown 里
 *      `setPointerCapture(pointerId)`（m01:315）会抛 NotFoundError 中断 handler
 *      ⇒ 按钮增量丢失 ⇒ 真机单击/拖拽全失效。Playwright 的 pointerId 恰好合法
 *      ⇒ e2e 全绿是假象（曾据此误判"转发可用"）。
 *   2) 自算轨道/滚轮再 push restore-camera，与引擎控制器两套状态互相打架
 *      （镜头回弹/被拽回原位）。
 *   3) 覆盖层 pe=auto 会盖住 iframe 内的 m24 面板 ⇒ 还得挖 clip-path 洞 + 轮询，
 *      且 Chromium 对 evenodd 多环洞的命中测试存在点位级失效。
 *   ⇒ 穿透后以上全部消失：事件自然落 iframe，面板天然可达。
 *
 * 【拾取卡顿】原生单击/双击依赖拾取；超大模型 picker.pickSurface 首调建树实测
 *   阻塞 11.3s ⇒ 已在 m08._pickSceneTarget 接入 m12 统一拾取链（1.2s 竞速 +
 *   sceneBound AABB 降级），详见 m08/m12 注释。
 */

import * as THREE from 'three';

type Pose = { position: [number, number, number]; target: [number, number, number] };

export class IframeCameraProxy {
  private el: HTMLElement;
  private getIframe: () => HTMLIFrameElement | null;
  // 引擎实时位姿（camera:state 广播 adopt 的落点；供 getCameraState/消费方读取）
  private position = new THREE.Vector3();
  private target = new THREE.Vector3();
  private active = false;

  constructor(el: HTMLElement, getIframe: () => HTMLIFrameElement | null) {
    this.el = el;
    this.getIframe = getIframe;
    // ★ 全生命周期穿透：本层不参与命中测试，事件自然落入 iframe（引擎原生处理）。
    el.style.pointerEvents = 'none';
    window.addEventListener('message', this.onEngineMessage);
  }

  /**
   * 交棒（传入当前机位：通常来自 overlay 的 getCameraState / DB 相机）。
   * pose 仅用于初始化 adopt 基准（随后会被引擎广播持续覆盖），不再触发任何事件接管。
   */
  enable(pose?: Pose | null): void {
    if (this.active) return;   // 幂等（revealPoster 的重调/消息重放不会重复初始化）
    if (pose) {
      this.position.set(pose.position[0], pose.position[1], pose.position[2]);
      this.target.set(pose.target[0], pose.target[1], pose.target[2]);
    }
    this.active = true;
    this.el.style.pointerEvents = 'none';
    // ★ 确保引擎相机广播开启（adopt 的数据源；ShowcasePage 已订阅，此处幂等重发
    //   兜底 iframe 重载竞态）
    try {
      this.getIframe()?.contentWindow?.postMessage({ type: 'camera:subscribe', enable: true }, '*');
    } catch { /* 忽略竞态 */ }
  }

  /** 交出（切模型 / 卸载）：停止 adopt，保持穿透 */
  disable(): void {
    this.active = false;
    this.el.style.pointerEvents = 'none';
  }

  dispose(): void {
    this.disable();
    window.removeEventListener('message', this.onEngineMessage);
  }

  /**
   * 采纳引擎实时机位（camera:state 每帧广播）。
   * · camPos → position（权威）；
   * · target ≈ camPos + view 第三行反向 × 当前距离（view 3x3 第三行 = 相机世界 +Z 后向；
   *   轨道中心是近似值，相机位置精确即可）。
   */
  private readonly onEngineMessage = (ev: MessageEvent): void => {
    const d = ev.data as { type?: string; camPos?: unknown; view?: unknown } | null;
    if (!d || d.type !== 'camera:state' || !this.active) return;
    if (!Array.isArray(d.camPos) || d.camPos.length !== 3) return;
    const [x, y, z] = d.camPos as number[];
    if (![x, y, z].every((v) => Number.isFinite(v))) return;
    if (!Array.isArray(d.view) || d.view.length !== 16) return;
    const fwd = new THREE.Vector3(-d.view[2], -d.view[6], -d.view[10]);
    if (!Number.isFinite(fwd.x) || fwd.lengthSq() < 1e-12) return;
    fwd.normalize();
    const dist = this.position.distanceTo(this.target);
    this.position.set(x, y, z);
    this.target.copy(this.position).add(fwd.multiplyScalar(dist));
  };
}
