/**
 * IframeCameraProxy —— 交棒后的「透明事件代理层」
 *
 * ★ 解决什么问题（2026-09-30 方案 C）：
 *   四层渐进由父页面 overlay 渲染，但**终态必须由引擎渲染**（引擎原生 gsplat 含 shN 高阶
 *   球谐 + 原生 splat 光栅化 = 最高清）。而引擎侧鼠标链路（PlayCanvas Mouse → 相机控制器）
 *   无法从外部验证/修复 ⇒ 交棒后用户会失去交互。
 *
 * ★ 解法：渲染与交互解耦 ——
 *     · 渲染：引擎（最高清）
 *     · 交互：本代理层（透明 div 吃事件）→ 自己算轨道相机 → 用引擎**已确认协议**
 *       `restore-camera {position, target}` 推给引擎（m12-entry.js:919 → camera.look + snap）
 *   这样引擎鼠标坏不坏都不影响：相机由我们驱动。
 *
 * ★ 生命周期：预览期 pointer-events:none（事件归 overlay 的 OrbitControls，粒子可直接转）；
 *   交棒后 enable(相机状态) → 接管拖拽/滚轮/平移。
 */

import * as THREE from 'three';

type Pose = { position: [number, number, number]; target: [number, number, number] };

/**
 * ★ 2026-10-06 定稿「点按定位」语义（用户实测拍板）：
 *   · 单击画布 = **对焦点击点**（m12 pickAt 拾取 → 转向，320ms 延时与双击区分）；
 *   · 双击画布 = **飞向点击点**（拾取点前方 35% 距离，~450ms 缓动）；
 *   · 单击/双击均不再绑定"复位初始机位"（旧行为会把镜头拽回原位，被用户当 bug 报修）。
 *   逃生口（默认关，开启后替代对应定位行为）：
 *     · `?wbscreset=1`    单击 → 320ms 后复位初始机位；
 *     · `?wbscdblreset=1` 双击 → 复位初始机位。
 *   铁律回归闸门：node scripts/verify-camera-fx.mjs（单击对焦 view 变 / 双击 camPos 飞 /
 *   导航后拖拽不回跳 / 图案面板点击不触发导航）。
 */
const urlHas = (k: string): boolean =>
  typeof location !== 'undefined' && new RegExp('[#?&]' + k + '=1').test(location.href);
const SINGLE_TAP_RESET = urlHas('wbscreset');
const DBL_TAP_RESET = urlHas('wbscdblreset');

export class IframeCameraProxy {
  private el: HTMLElement;
  private getIframe: () => HTMLIFrameElement | null;
  private position = new THREE.Vector3();
  private target = new THREE.Vector3();
  private spherical = new THREE.Spherical();
  private active = false;

  // 拖拽状态
  private dragMode: 'none' | 'orbit' | 'pan' = 'none';
  private lastX = 0;
  private lastY = 0;
  private pointerId = -1;
  // ★ P1-8 自管双击：dblclick 事件在「拖拽末尾」会被浏览器合成触发，且拖拽本身
  //   会先产生两次 pointerdown/up —— 故在 onUp 里自行判定（位移 <4px + 间隔 <300ms）。
  private downX = 0;
  private downY = 0;
  private moved = false;
  private initialPose: Pose | null = null;

  // ★★ 2026-10-05：单击复位用的延时器（320ms 内来了第二下 ⇒ 取消，改走双击分支）
  private singleTapTimer = 0;
  // ★ 2026-10-06 射线导航缓动 rAF + 帧率兜底落位定时器
  /** ★ 2026-10-05：首次交互已通知引擎释放 L1 hold（一次性，见 armHoldRelease） */
  private holdReleased = false;
  // ★ 2026-10-06 引擎原生飞行窗口截止时间（performance.now 墙钟）——
  //   期间忽略 camera:state 回灌（低帧率下广播滞后会抵消 flyTo），见 rayNavigate。
  private navUntil = 0;

  // 推送节流（每帧最多一次）
  private needPush = false;
  private rafId = 0;

  /**
   * ★★ 2026-10-04 晚（确定性兜底）：实测 Chromium 对 evenodd 多环 clip-path 的
   *   **命中测试存在点位级失效**（同一矩形洞内，col1/col3 穿透、col2 被代理层拦截——
   *   showcae 弹窗 ring 图标真点击 0 次到达，elementsFromPoint 与几何复算均判「在洞内」）。
   *   clip 洞只当快速路径，不再作为唯一机制：事件到达本层时，若点位落在 m24 面板/
   *   弹窗矩形内 ⇒ 直接**转发合成事件进 iframe**（同源 elementFromPoint 找真实目标），
   *   m24 全部 click 驱动且不校验 isTrusted ⇒ 转发必定生效。
   */
  private panelRects(): { x0: number; y0: number; x1: number; y1: number }[] {
    const out: { x0: number; y0: number; x1: number; y1: number }[] = [];
    try {
      const w = this.getIframe();
      const doc = (w && w.contentDocument) || null;
      if (!doc || !w) return out;
      const fr = w.getBoundingClientRect();
      const pad = 6;
      const ids = ['wb-fx-panel', 'wb-fx-pop'];
      for (const id of ids) {
        const el = doc.getElementById(id);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 4 || r.height < 4) continue;   // 收起的弹窗=0 尺寸，跳过
        out.push({
          x0: fr.left + r.left - pad, x1: fr.left + r.right + pad,
          y0: fr.top + r.top - pad, y1: fr.top + r.bottom + pad,
        });
      }
    } catch { /* 同源不可达 ⇒ 无面板区 */ }
    return out;
  }

  /** 事件点（父页面视口坐标）是否落在 m24 交互区内 */
  private inPanelZone(cx: number, cy: number): boolean {
    const rects = this.panelRects();
    return rects.some((r) => cx >= r.x0 && cx <= r.x1 && cy >= r.y0 && cy <= r.y1);
  }

  /**
   * 把被本层拦下的面板事件转发进 iframe（同源派发，m24 按原生 click 处理）。
   * ★ 2026-10-06：**只保留 m24 面板的 click 转发**——画布单击/双击已改走 pickAt
   *   主动拾取（见 onUp/onEngineMessage），不再向引擎转发 pointerdown/up：
   *   引擎 m08 原生 dblclick 会把相机切成 fly 模式，且 navigateTo tween 会被
   *   第二击自带的 interrupt 取消（实测竞态死结），故绕开。
   */
  private forwardIntoIframe(e: MouseEvent | WheelEvent, kind: 'click' | 'wheel'): void {
    try {
      const w = this.getIframe();
      const doc = (w && w.contentDocument) || null;
      const win = (w && w.contentWindow) || null;
      if (!doc || !win) return;
      const fr = (w as HTMLIFrameElement).getBoundingClientRect();
      const lx = e.clientX - fr.left;
      const ly = e.clientY - fr.top;
      const target = doc.elementFromPoint(lx, ly) as HTMLElement | null;
      if (!target) return;
      if (kind === 'click') {
        target.dispatchEvent(new MouseEvent('click', {
          bubbles: true, cancelable: true, view: win,
          clientX: e.clientX, clientY: e.clientY,
          button: 0, detail: 1,
        }));
      } else {
        const we = e as WheelEvent;
        target.dispatchEvent(new WheelEvent('wheel', {
          bubbles: true, cancelable: true, view: win,
          clientX: e.clientX, clientY: e.clientY,
          deltaX: we.deltaX, deltaY: we.deltaY, deltaZ: we.deltaZ, deltaMode: we.deltaMode,
        }));
      }
    } catch { /* 转发失败静默（下一事件重试） */ }
  }

  /**
   * ★★ 2026-10-06 定稿「单击对焦 / 双击飞向点击方向」——**射线定向，本地同步计算**：
   *   【为什么不用引擎拾取】实测（超大流式模型 1.8 亿点）：viewer.picker.pickSurface
   *   首次调用在主线程同步建拾取结构，**阻塞 ~2.7s**（点击后页面卡死、第二击被推迟），
   *   预热也无法救（miss/挂起）；且 AABB 降级对该模型 miss（pick:error no surface hit）。
   *   ⇒ 拾取链路整体不可用且有害，弃用（m12 的 pickAt/预热代码保留但不被本层触发）。
   *   【射线方案】用最近一次引擎广播的 view/proj 把点击点反投影成世界射线：
   *   · focus（单击）：轨道中心挪到「camPos + 射线方向 × 当前视距」→ 视线转向点击方向；
   *   · fly（双击）：沿点击射线推进 65% 视距 → 朝点击处飞过去。
   *   同步零阻塞、任何模型秒响应；未来 picker 建树问题解决后可再接表面精准拾取。
   */
  /**
   * ★★ 2026-10-06 定稿「点按定位」：单击 = 对焦点击方向（focus）、双击 = 飞向点击方向（fly）。
   *   【走引擎原生，不在父页做 tween】只发**一条** `fly-to` 消息（m12 用 pc.screenToWorld
   *   反投影点击射线 → m06 flyTo 原生 transition 缓动 320ms）。
   *   为什么必须交给引擎：超大流式场景渲染帧率可能 <3fps，父页 rAF tween 会半途饿死
   *   （实测 27 帧只发出 1~2 条 push、双击只推进 22%），落位兜底也被 rAF 队列吞掉，
   *   再叠加 camera:state 广播 adopt 回写 ⇒ 飞行中途弹回。引擎 transition 由渲染循环
   *   驱动，不受父页帧率影响、无消息竞态、缓动顺滑。
   */
  private rayNavigate(kind: 'focus' | 'fly', clientX: number, clientY: number): void {
    if (!this.active || this.dragMode !== 'none') {
      console.debug('[iframeCameraProxy] rayNavigate 放弃:', kind, 'active=', this.active, 'drag=', this.dragMode);
      return;
    }
    const w = this.getIframe();
    const fr = w?.getBoundingClientRect();
    if (!w?.contentWindow || !fr || fr.width < 2 || fr.height < 2) return;
    const lx = clientX - fr.left;
    const ly = clientY - fr.top;
    const cwin = w.contentWindow as (Window & { __wbFlyTo?: (k: string, x: number, y: number) => void }) | null;
    try {
      // 同源直调优先（window.__wbFlyTo 由 m12 暴露）；postMessage 兜底（跨源/旧版本）
      if (cwin && typeof cwin.__wbFlyTo === 'function') cwin.__wbFlyTo(kind, lx, ly);
      else cwin?.postMessage({ type: 'fly-to', content: { kind, x: lx, y: ly } }, '*');
    } catch { return; }
    // ★★ 引擎飞行窗口：flyTo 由渲染循环驱动、缓动 320ms；窗口内**暂停 adopt**。
    //   低帧率（超大流式场景 <1fps）下 camera:state 广播严重滞后，adopt 会把**旧位姿**
    //   回灌 → flushPush 的 restore-camera 覆盖掉刚生效的 flyTo（实测 angles 被拉回 0）。
    //   窗口按墙钟 1.4s（>320ms 缓动 + 余量）；用户拖拽/滚轮立即让位（见 onDown/onWheel）。
    this.navUntil = performance.now() + 1400;
    console.debug('[iframeCameraProxy] rayNavigate ⇒ fly-to', kind, Math.round(lx), Math.round(ly));
  }

  private readonly onDown = (e: PointerEvent): void => {
    if (!this.active) return;
    this.armHoldRelease();
    // ★ 面板/弹窗区：只转发 click 给 m24，绝不当作相机操作、也**不给引擎发 pointer**
    //   （否则面板下的场景会被引擎拾取导航，点图案会误触发镜头飞行）
    if (this.inPanelZone(e.clientX, e.clientY)) {
      this.forwardIntoIframe(e, 'click');
      return;
    }
    // ★ 2026-10-06：用户接管 ⇒ 立即结束引擎飞行窗口（恢复 adopt，拖拽是最高优先级）
    this.navUntil = 0;
    this.dragMode = (e.shiftKey || e.button === 2 || e.button === 1) ? 'pan' : 'orbit';
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    this.downX = e.clientX;
    this.downY = e.clientY;
    this.moved = false;
    this.pointerId = e.pointerId;
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    e.preventDefault();
  };

  private readonly onMove = (e: PointerEvent): void => {
    if (!this.active || this.dragMode === 'none' || e.pointerId !== this.pointerId) return;
    const dx = e.clientX - this.lastX;
    const dy = e.clientY - this.lastY;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    // ★ P1-8：累计位移超过 4px 即视为拖拽（本次按下不再是「点按」）
    if (Math.abs(e.clientX - this.downX) + Math.abs(e.clientY - this.downY) > 4) this.moved = true;

    const h = Math.max(1, this.el.clientHeight || 600);
    if (this.dragMode === 'orbit') {
      // 轨道：dx→方位角、dy→仰角（与常见 3D 查看器手感一致）
      this.spherical.setFromVector3(this.offset());
      this.spherical.theta -= (dx / h) * Math.PI * 2;
      this.spherical.phi -= (dy / h) * Math.PI;
      const minPhi = 0.05;
      this.spherical.phi = Math.max(minPhi, Math.min(Math.PI - minPhi, this.spherical.phi));
      this.position.copy(this.target).add(new THREE.Vector3().setFromSpherical(this.spherical));
    } else {
      // 平移：按屏幕比例沿相机右/上方向移动 target 与 position
      const dist = this.position.distanceTo(this.target);
      const right = new THREE.Vector3().subVectors(this.position, this.target).cross(new THREE.Vector3(0, 1, 0)).normalize();
      const up = new THREE.Vector3().crossVectors(right, new THREE.Vector3().subVectors(this.position, this.target)).normalize();
      const k = dist / h;
      const move = right.multiplyScalar(-dx * k).add(up.multiplyScalar(-dy * k));
      this.target.add(move);
      this.position.add(move);
    }
    this.schedulePush();
    e.preventDefault();
  };

  private readonly onUp = (e: PointerEvent): void => {
    if (this.pointerId === e.pointerId) {
      this.dragMode = 'none';
      this.pointerId = -1;
      // ★★ 2026-10-06 定稿：未移动的点按 = 「定位到点击位置」——
      //   单击 → 320ms 后 rayNavigate('focus')：视线转向点击方向；
      //   双击 → 原生 dblclick（onDblClick）→ rayNavigate('fly')：沿方向推进飞行。
      //   ★ 双击判定**必须用浏览器原生 dblclick**（event.timeStamp 差值不受主线程卡顿
      //     影响）——自管 performance.now() 判定在引擎渲染洪峰卡顿下会把 60ms 间隔算成
      //     4.5s（实测），双击永远识别失败。
      if (!this.moved) {
        if (SINGLE_TAP_RESET && this.active && !this.isAtInitialPose()) {
          // 逃生口（默认关）：`?wbscreset=1` = 单击 320ms 后复位初始机位（替代对焦）
          if (this.singleTapTimer) window.clearTimeout(this.singleTapTimer);
          this.singleTapTimer = window.setTimeout(() => {
            this.singleTapTimer = 0;
            this.resetToInitial();
          }, 320);
        } else {
          // 默认：单击 = 对焦点击方向（320ms 延时与双击区分，dblclick 会清掉本定时器）
          if (this.singleTapTimer) window.clearTimeout(this.singleTapTimer);
          this.singleTapTimer = window.setTimeout(() => {
            this.singleTapTimer = 0;
            this.rayNavigate('focus', e.clientX, e.clientY);
          }, 320);
        }
      }
    }
  };

  /**
   * ★ 2026-10-06 双击 = 飞向点击方向（原生 dblclick 判定，见 onUp 注释）。
   *   浏览器在两次快速 click 后派发 dblclick；timeStamp 差值基于事件真实生成时刻，
   *   主线程卡顿不干扰判定。click 序列里每击都会先走 onUp（安排 focus 定时器），
   *   dblclick 到达时清掉定时器、改走 fly。
   */
  private readonly onDblClick = (e: MouseEvent): void => {
    if (!this.active) return;
    // ★ 面板/弹窗区双击 ≠ 相机飞行：dblclick 是覆盖层元素级监听，面板按钮的连续点击
    //   也会冒泡到这里（图案按钮快速点两次 = 双击），若不拦截会把镜头带走，
    //   表现为「点图案时画面突然在动 / 图案看起来没反应」。面板区只走 m24 click 转发。
    if (this.inPanelZone(e.clientX, e.clientY)) return;
    if (this.singleTapTimer) {
      window.clearTimeout(this.singleTapTimer);
      this.singleTapTimer = 0;
    }
    if (DBL_TAP_RESET) {
      // 逃生口（默认关）：`?wbscdblreset=1` = 双击复位初始机位（替代飞行）
      this.resetToInitial();
      console.debug('[iframeCameraProxy] 裸双击 ⇒ 复位初始视角（wbscdblreset=1）');
      return;
    }
    console.debug('[iframeCameraProxy] dblclick ⇒ rayNavigate(fly)');
    this.rayNavigate('fly', e.clientX, e.clientY);
  };

  /** 当前机位是否仍在接管时刻的初始位（容差随视距缩放，避免大场景误判为"已偏离"） */
  private isAtInitialPose(): boolean {
    const ip = this.initialPose;
    if (!ip) return false;
    const dp = this.position.distanceTo(new THREE.Vector3(ip.position[0], ip.position[1], ip.position[2]));
    const dt = this.target.distanceTo(new THREE.Vector3(ip.target[0], ip.target[1], ip.target[2]));
    const tol = Math.max(1e-4, this.position.distanceTo(this.target) * 2e-3);
    return dp <= tol && dt <= tol;
  }

  /** 复位到接管时刻的初始机位 */
  private resetToInitial(): void {
    if (!this.active || !this.initialPose) return;
    this.position.set(this.initialPose.position[0], this.initialPose.position[1], this.initialPose.position[2]);
    this.target.set(this.initialPose.target[0], this.initialPose.target[1], this.initialPose.target[2]);
    this.schedulePush();
    // ★★ 2026-10-05：复位是**一次性用户动作**，不该被 rAF 节流拖住。
    //   软渲染/低端机下 rAF 会被渲染循环饿死（实测 1.36M 点约 0.1FPS ⇒ 一帧 10s 量级），
    //   ⇒ 用户双击复位后画面**纹丝不动**，又变回"双击没反应"。
    //   ⇒ 这里立即推一次（幂等：rAF 那趟若还跑，推的也是同一个机位，无害）；
    //     高频的拖拽/滚轮继续走 schedulePush 节流，避免 postMessage 淹没引擎消息循环。
    this.flushPush();
  }

  private readonly onWheel = (e: WheelEvent): void => {
    if (!this.active) return;
    this.armHoldRelease();
    // ★ 面板/弹窗区：滚轮转发进 iframe（引擎原生缩放链路），本层不吞
    if (this.inPanelZone(e.clientX, e.clientY)) {
      this.forwardIntoIframe(e, 'wheel');
      e.preventDefault();
      return;
    }
    const r = this.position.distanceTo(this.target);
    const next = r * Math.exp(e.deltaY * 0.0012);
    const dist = Math.max(r * 0.05, Math.min(r * 20, next));
    const dir = new THREE.Vector3().subVectors(this.position, this.target).normalize();
    this.position.copy(this.target).add(dir.multiplyScalar(dist));
    this.navUntil = 0;   // ★ 用户滚轮 ⇒ 让位（结束引擎飞行窗口）
    this.schedulePush();
    e.preventDefault();
  };

  // ★ P1-8：contextmenu 提为成员（匿名箭头无法 removeEventListener ⇒ dispose 泄漏监听，
  //   代理层在切模型时反复重建，监听会在同一 DOM 上层层叠加）。
  private readonly onContextMenu = (e: MouseEvent): void => {
    if (this.active) e.preventDefault();
  };

  private readonly onResize = (): void => {
    if (this.active) this.syncPanelHole();
  };

  /**
   * ★★ 2026-10-06「单击/双击定位」配套：采纳引擎实时机位（camera:state 每帧广播）。
   *   转发的引擎原生导航（对焦/飞向点击点）由**引擎自己**动画移动相机，本层若不同步，
   *   内部 position/target 就成了陈旧值——用户随后一拖拽，restore-camera 会把镜头
   *   **打回导航前**（正是"镜头被拽回原位"的同款病灶）。
   *   广播已由 ShowcasePage 订阅开启（enable 时本层再发一次幂等订阅，双保险）。
   *   · camPos → position（权威）；
   *   · target ≈ camPos + view 第三行反向 × 当前距离（view 上 3x3 第三行 = 相机世界 +Z
   *     后向；轨道中心是近似值，相机位置精确即可，拖拽轨道手感连续）。
   *   · 拖拽中不采纳（dragMode≠none）：用户主导时我们的推送是权威，避免广播回显打架。
   */
  private readonly onEngineMessage = (ev: MessageEvent): void => {
    const d = ev.data as { type?: string; camPos?: unknown; view?: unknown; proj?: unknown; position?: unknown; message?: unknown } | null;
    if (!d || typeof d.type !== 'string' || !this.active) return;
    // ★ pickAt 拾取链路已弃用（超大模型 pickSurface 主线程建树阻塞 ~2.7s，见 rayNavigate
    //   注释）；pick:result/pick:error 消息若将来接回，在 rayNavigate 处恢复消费。
    //   ★★ 引擎 flyTo 飞行窗口内**不 adopt**（navUntil 未到）：低帧率下广播滞后，
    //   回灌旧位姿会经 restore-camera 抵消刚生效的 flyTo（实测 angles 被拉回 0）。
    if (d.type !== 'camera:state' || this.dragMode !== 'none') return;
    if (performance.now() < this.navUntil) return;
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

  /**
   * ★★ 2026-10-04 修「引擎页特效面板两按钮点了没反应」：
   *   本代理层 pe=auto 时**整面盖住 iframe**（含 m24 特效/时长面板——面板在 iframe 文档内，
   *   父层任意覆盖都压它一头，z-index 无法穿透文档边界）⇒ 面板按钮永远收不到真实点击。
   *   解法：clip-path「evenodd 多环」在本层上给面板矩形挖洞——**命中测试跟随 clip-path**，
   *   洞内事件自然落到 iframe（按钮可点、洞内滚轮归引擎原生链路）。
   *   ★★ 2026-10-04 晚补充（用户实测「弹窗图标点了没反应」）：洞最初只挖给圆钮列，
   *     但形状弹窗 `#wb-fx-pop` 展开在圆钮**左侧**，不在洞内 ⇒ showcase 里弹窗图标
   *     全被代理层吃掉（直开引擎页无代理层所以探针测不出）。修：洞 = 圆钮列 ∪ 弹窗
   *     （可见时），并加 400ms 轮询跟随弹窗开合（同源 DOM 读两次，开销可忽略）。
   */
  private syncPanelHole(): void {
    try {
      const w = this.getIframe();
      const doc = (w && w.contentDocument) || null;
      const panel = doc ? doc.getElementById('wb-fx-panel') : null;
      const pop = doc ? doc.getElementById('wb-fx-pop') : null;
      const W = this.el.clientWidth;
      const H = this.el.clientHeight;
      const pad = 6;   // 命中区外扩：tooltip/焦点环也点得到
      const rects: DOMRect[] = [];
      const pr = panel ? panel.getBoundingClientRect() : null;
      if (pr && pr.width >= 4) rects.push(pr);
      // 弹窗只在展开态（.wb-fx-open ⇒ display:grid）时挖洞；收起时尺寸为 0 不用判
      const popR = pop ? pop.getBoundingClientRect() : null;
      if (popR && popR.width >= 4 && popR.height >= 4) rects.push(popR);
      if (!rects.length || !W || !H) { this.el.style.clipPath = ''; return; }
      const p = (x: number, y: number): string => `${x.toFixed(1)}px ${y.toFixed(1)}px`;
      // 外圈=全幅（顺时针），内圈=每个洞（evenodd 不看方向，交叉两次 ⇒ 洞内不填充=不拦截）
      let path = `polygon(evenodd, ${p(0, 0)}, ${p(W, 0)}, ${p(W, H)}, ${p(0, H)}, ${p(0, 0)}`;
      for (const r of rects) {
        const x0 = Math.max(0, r.left - pad);
        const x1 = Math.min(W, r.right + pad);
        const y0 = Math.max(0, r.top - pad);
        const y1 = Math.min(H, r.bottom + pad);
        path += `, ${p(x0, y0)}, ${p(x1, y0)}, ${p(x1, y1)}, ${p(x0, y1)}, ${p(x0, y0)}`;
      }
      this.el.style.clipPath = path + ')';
    } catch { /* 同源不可达/面板未挂 ⇒ 不挖洞（保持原行为） */ }
  }

  /** ★ 弹窗开合没有跨文档事件 ⇒ 激活期 400ms 轮询洞形状（读两个 rect，开销可忽略） */
  private holeTimer: ReturnType<typeof setInterval> | null = null;

  private startHolePoll(): void {
    if (this.holeTimer) return;
    this.holeTimer = setInterval(() => {
      if (this.active) this.syncPanelHole();
    }, 400);
  }

  private stopHolePoll(): void {
    if (this.holeTimer) { clearInterval(this.holeTimer); this.holeTimer = null; }
  }

  constructor(el: HTMLElement, getIframe: () => HTMLIFrameElement | null) {
    this.el = el;
    this.getIframe = getIframe;
    el.style.pointerEvents = 'none';
    el.addEventListener('pointerdown', this.onDown);
    el.addEventListener('pointermove', this.onMove);
    el.addEventListener('pointerup', this.onUp);
    el.addEventListener('pointercancel', this.onUp);
    el.addEventListener('contextmenu', this.onContextMenu);
    el.addEventListener('dblclick', this.onDblClick);
    el.addEventListener('wheel', this.onWheel, { passive: false });
    window.addEventListener('resize', this.onResize);
    window.addEventListener('message', this.onEngineMessage);
  }

  /**
   * 接管交互（传入当前机位：通常来自 overlay 的 getCameraState）。
   *
   * ★★ 2026-10-05：pose 改为**可选**——父页可能一处机位都拿不到（无 DB 相机 + overlay 未挂载
   *   的流式包，实测 79.9MB PLY 就是这个路径）。这种情形下**绝不能跳过 enable**
   *   （跳过 ⇒ `active` 恒 false、`pe` 恒 none ⇒ 事件只能落引擎原生 ⇒ 用户侧"鼠标没反应"），
   *   而应显式退让：保持 pe=none，事件原样落引擎（m08 自管链路），代理层状态保持干净。
   */
  enable(pose?: Pose | null): void {
    // ★ 2026-09-30 用户反馈「每层镜头被拉回原坐标」：enable 若在用户已拖拽后被重调
    //   （revealPoster 的 1.1s 定时器/消息重放），会把机位拽回初始值。已激活 ⇒ 忽略重入。
    if (this.active) return;
    if (!pose) {
      console.debug('[iframeCameraProxy] 父页未提供任何机位 ⇒ 退让，事件交回引擎原生交互');
      this.disable();
      return;
    }
    // ★★ 2026-10-05 修「鼠标拖不动 / 滚不动」：初始机位一旦**退化**（position == target，
    //   offset 长度为 0，实测这个模型拿到的是 (0,0,0)），轨道半径恒为 0 ⇒
    //     · onMove：`spherical.setFromVector3(0向量)` ⇒ radius=0，之后 `position = target +
    //       Vector3().setFromSpherical(spherical)` 恒等于 target ⇒ **拖到天亮相机也不动**；
    //     · onWheel：`r = 0 ⇒ dist = clamp(0)` ⇒ **滚轮同样被卡死**。
    //    ⇒ 这种机位下接管只会让事件被本层吃掉（preventDefault），比不接管还糟（引擎原生
    //      链路能正常转）。故**拒绝接管**：保持 pe=none，事件落回引擎（m08 自管轨道相机）。
    const p0 = new THREE.Vector3(pose.position[0], pose.position[1], pose.position[2]);
    const t0 = new THREE.Vector3(pose.target[0], pose.target[1], pose.target[2]);
    if (p0.distanceTo(t0) < 1e-6) {
      console.debug('[iframeCameraProxy] 初始机位退化（position==target）⇒ 拒绝接管，交回引擎原生交互');
      this.disable();
      return;
    }
    this.position.copy(p0);
    this.target.copy(t0);
    // ★ P2-8：显式三元组（不依赖 TS 可变元组推断）；重置拖拽态防上次会话残留
    this.initialPose = {
      position: [pose.position[0], pose.position[1], pose.position[2]],
      target: [pose.target[0], pose.target[1], pose.target[2]],
    };
    this.dragMode = 'none';
    this.pointerId = -1;
    this.active = true;
    this.el.style.pointerEvents = 'auto';
    this.el.style.cursor = 'grab';
    this.syncPanelHole();   // ★ 面板洞：启用后立即按面板实测矩形挖孔
    this.startHolePoll();   // ★ 弹窗开合跟随轮询
    // ★ 2026-10-06：确保引擎相机广播开启（导航后同步机位的依赖；
    //   ShowcasePage 已订阅，此处幂等重发兜底 iframe 重载竞态）
    try {
      this.getIframe()?.contentWindow?.postMessage({ type: 'camera:subscribe', enable: true }, '*');
    } catch { /* 忽略竞态 */ }
  }

  /** 交出交互（预览期 / 切模型 / 卸载） */
  disable(): void {
    this.active = false;
    this.dragMode = 'none';
    this.pointerId = -1;
    if (this.singleTapTimer) {
      window.clearTimeout(this.singleTapTimer);
      this.singleTapTimer = 0;
    }
    this.el.style.pointerEvents = 'none';
    this.el.style.cursor = '';
    this.el.style.clipPath = '';   // ★ 洞随代理层一起撤（未启用=整面穿透）
    this.stopHolePoll();           // ★ 洞轮询一并停（切模型/卸载不留活动定时器）
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  dispose(): void {
    this.disable();
    this.stopHolePoll();
    this.el.removeEventListener('pointerdown', this.onDown);
    this.el.removeEventListener('pointermove', this.onMove);
    this.el.removeEventListener('pointerup', this.onUp);
    this.el.removeEventListener('pointercancel', this.onUp);
    this.el.removeEventListener('contextmenu', this.onContextMenu);
    this.el.removeEventListener('dblclick', this.onDblClick);
    this.el.removeEventListener('wheel', this.onWheel);
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('message', this.onEngineMessage);
  }

  private offset(): THREE.Vector3 {
    return new THREE.Vector3().subVectors(this.position, this.target);
  }

  /** 每帧最多推一次，避免高频 postMessage 淹没引擎消息循环 */
  private schedulePush(): void {
    this.needPush = true;
    if (this.rafId) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = 0;
      this.flushPush();
    });
  }

  /**
   * ★★ 2026-10-05：用户**首次交互**即通知引擎提前释放 L1 hold。
   *   引擎侧 m15 的放行条件要求 count 连续 800ms 无增长 ⇒ 超大流式模型（1.9GB PLY）几乎
   *   永不成立 ⇒ 一路 hold 到 12s 上限，画面长时间停在 L1 灰微尘（用户实测"海报到 L1 要 10 秒"）。
   *   用户已经开始拖/滚/点 = 他想看内容了，继续 hold 没有意义 ⇒ 幂等通知一次即可。
   *   （退让路径下事件本来就落在 iframe 里，由 m12 自己的 window 监听兜底，两条路径都幂等。）
   */
  private armHoldRelease(): void {
    if (this.holdReleased) return;
    this.holdReleased = true;
    const iframe = this.getIframe();
    try {
      iframe?.contentWindow?.postMessage({ type: 'wb:release-hold' }, '*');
      console.debug('[iframeCameraProxy] 首次交互 ⇒ 通知引擎提前释放 L1 hold');
    } catch { /* 忽略竞态 */ }
  }

  /** 真正发机位（供 rAF 节流路径 + 一次性动作立即刷新共用） */
  private flushPush(): void {
    if (!this.needPush || !this.active) return;
    this.needPush = false;
    const iframe = this.getIframe();
    if (!iframe?.contentWindow) return;
    try {
      iframe.contentWindow.postMessage({
        type: 'restore-camera',
        content: {
          position: [this.position.x, this.position.y, this.position.z],
          target: [this.target.x, this.target.y, this.target.z],
        },
      }, '*');
    } catch { /* 忽略竞态 */ }
  }
}
