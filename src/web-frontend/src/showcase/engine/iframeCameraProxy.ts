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
 * ★ 2026-10-06 改默认行为：单击 / 双击**均不绑定相机复位**（默认关）。
 *   【为什么】前一轮把"单击复位 + 双击复位初始视角"设为默认，本意是"点击有反馈 / 双击恢复"，
 *     但用户实测反馈「单击、双击都会把镜头拽回原坐标」＝被当成 bug（2026-10-06）。
 *     用户预期是自由浏览：在画布上点一下不应移动相机。
 *   【默认】两者关。逃生口（按需开启，不影响 Alt+双击的引擎原生 fly↔orbit 导航）：
 *     · `?wbscreset=1`    开启「单击复位」（仅在已偏离初始位时 320ms 后回原位）；
 *     · `?wbscdblreset=1` 开启「双击复位初始视角」（恢复机位）。
 *   旧逃生口 `?wbscreset=0` 语义作废（默认已是关闭）。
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
  // ★ P1-8 自管双击：dblclick 事件在「拖拽末尾」会被浏览器合成触发（误复位），且拖拽本身
  //   会先产生两次 pointerdown/up —— 故改为在 onUp 里自行判定（位移 <4px + 间隔 <300ms）。
  private downX = 0;
  private downY = 0;
  private moved = false;
  private lastTapAt = 0;
  /** 双击是否已按「引擎原生语义」转发（避免同一次双击既复位又转发） */
  private tapForwarded = false;
  /** 本次按下是否带引擎原生双击的 modifier（Alt） */
  private tapHasEngineModifier = false;
  private initialPose: Pose | null = null;

  // ★★ 2026-10-05：单击复位用的延时器（320ms 内来了第二下 ⇒ 取消，改走双击分支）
  private singleTapTimer = 0;
  /** ★ 2026-10-05：首次交互已通知引擎释放 L1 hold（一次性，见 armHoldRelease） */
  private holdReleased = false;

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

  /** 把被本层拦下的面板事件转发进 iframe（同源派发，m24 按原生 click/wheel 处理） */
  private forwardIntoIframe(e: MouseEvent | WheelEvent, kind: 'click' | 'wheel' | 'dblclick'): void {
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
      } else if (kind === 'dblclick') {
        // ★ 转发的是 **pointerdown**，不是 dblclick ——
        //   引擎侧 m08-navigation.js **自己做**双击检测：它在 window 上听 `pointerdown`，
        //   用「距上次 <300ms 且坐标偏移 <8px」判定，然后 `events.fire('inputEvent','dblclick')`
        //   （见 m08:286-310、m08:16）。`grep -n detail m08` 零命中 ⇒ 它**不看 event.detail**。
        //   ⇒ 派发 dblclick 事件是**无效的**（没人监听），必须让它收到两次 pointerdown。
        //   pointerup 也要，否则 m08 的 `_onPointerUp`（拾取/导航落地）拿不到事件。
        target.dispatchEvent(new PointerEvent('pointerdown', {
          bubbles: true, cancelable: true, view: win,
          clientX: e.clientX, clientY: e.clientY,
          button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse', isPrimary: true,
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

  private readonly onDown = (e: PointerEvent): void => {
    if (!this.active) return;
    this.armHoldRelease();
    // ★ 面板/弹窗区：转发 click 给 m24，绝不当作相机操作（clip 洞失效点位的确定性兜底）
    if (this.inPanelZone(e.clientX, e.clientY)) {
      this.forwardIntoIframe(e, 'click');
      return;
    }
    this.dragMode = (e.shiftKey || e.button === 2 || e.button === 1) ? 'pan' : 'orbit';
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    this.downX = e.clientX;
    this.downY = e.clientY;
    this.moved = false;
    // ★ 记录本次按下是否带引擎原生双击的 modifier（Alt）。
    //   为什么要记：引擎侧 m08 的 dblclick 有真实语义
    //   （fly↔orbit 模式切换 + 拾取目标导航，见 m08-navigation.js:365-390），
    //   而手势层的自管双击语义是「复位初始机位」——**两者语义不同，不能互相顶替**。
    //   约定：**Alt+双击 = 交给引擎**（原生导航），**裸双击 = 复位机位**（保持既有行为）。
    //   这样既拿到引擎能力，又不破坏已有的复位手感，也不用去抢原生 dblclick。
    this.tapHasEngineModifier = e.altKey;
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
      // ★ P1-8：自管双击 = 两次「未移动的点按」间隔 <300ms ⇒ 复位初始机位（常见查看器惯例）。
      //   单击不绑定任何相机行为（防误触跳变）；拖拽（moved=true）绝不触发复位。
      if (!this.moved) {
        const now = performance.now();
        if (now - this.lastTapAt < 300) {
          this.lastTapAt = 0;
          // ★ 第二下点按来了 ⇒ 取消「单击复位」的待执行定时器（同一次交互只走一条路径）
          if (this.singleTapTimer) {
            window.clearTimeout(this.singleTapTimer);
            this.singleTapTimer = 0;
          }
          // ★★ 2026-10-05：**必须读一次 tapForwarded**——它守卫的是「一次双击只走一条路径」。
          //   原写法只在 Alt 分支写 `tapForwarded = true` 且**从不清零**，于是写完那个标记之后
          //   它就再也没被读过（TS6133 直接暴露了这点：只写不读的死字段）。
          //   后果：① 一次 Alt+双击后标记常驻 true ⇒ 裸双击复位**永久失效**（"双击突然没反应"）；
          //        ② 且没有任何东西阻止同一次双击被二次转发。
          //   修法：把标记真正纳入判定（同一对点按内不重复走任一分支），判定完立即复位。
          if (!this.tapForwarded) {
            if (this.tapHasEngineModifier) {
              // ★ Alt+双击：保留引擎原生 fly↔orbit 导航（高级语义，交给引擎自管）
              this.forwardIntoIframe(e, 'dblclick');
              this.tapForwarded = true;
              console.debug('[iframeCameraProxy] Alt+双击 ⇒ 转发引擎原生 dblclick（fly↔orbit 导航）');
            } else {
              // ★★ 2026-10-06：裸双击默认**不**复位（见 SINGLE_TAP_RESET 注释——用户预期自由浏览）。
              //   仅在 `?wbscdblreset=1` 时，裸双击 = 复位初始视角（恢复机位）。
              //   Alt+双击始终保留引擎原生 fly↔orbit 导航（上面分支转发），不受此开关影响。
              if (DBL_TAP_RESET) {
                this.resetToInitial();
                this.tapForwarded = true;
                console.debug('[iframeCameraProxy] 裸双击 ⇒ 复位初始视角（恢复，wbscdblreset=1）');
              }
            }
          }
        } else {
          this.lastTapAt = now;
          // ★★ 2026-10-05：单击给一个**确定语义** = 复位初始机位（仅在已偏离时有可见效果）。
          //   旧行为是「单击不绑定任何相机行为」（防误触跳变），代价是用户在画布上点一下
          //   **完全没有反馈** ⇒ 被当成"鼠标失灵/点击没效果"（用户本轮反馈）。
          //   现改为：延时 320ms 执行 —— 若 320ms 内来了第二下点按，上面的分支会清掉本定时器
          //   并改走双击语义 ⇒ 绝不会「既复位又转发」。
          if (SINGLE_TAP_RESET && this.active && !this.isAtInitialPose()) {
            if (this.singleTapTimer) window.clearTimeout(this.singleTapTimer);
            this.singleTapTimer = window.setTimeout(() => {
              this.singleTapTimer = 0;
              this.resetToInitial();
            }, 320);
          }
        }
      }
      // ★★ 2026-10-05：本标记**必须每次判定后复位**。原写法只在 Alt 分支置 true 且从不清零
      //   ⇒ 一次 Alt+双击之后 `!this.tapForwarded` 永远为假 ⇒ **裸双击复位永久失效**
      //   （这正是"双击怎么突然没反应了"的根因，现场极易被误判成"引擎坏了"）。
      this.tapForwarded = false;
    }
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
    el.addEventListener('wheel', this.onWheel, { passive: false });
    window.addEventListener('resize', this.onResize);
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
    this.lastTapAt = 0;
    this.active = true;
    this.el.style.pointerEvents = 'auto';
    this.el.style.cursor = 'grab';
    this.syncPanelHole();   // ★ 面板洞：启用后立即按面板实测矩形挖孔
    this.startHolePoll();   // ★ 弹窗开合跟随轮询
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
    this.el.removeEventListener('wheel', this.onWheel);
    window.removeEventListener('resize', this.onResize);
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
