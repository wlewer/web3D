/* ===== M08 导航交互与输入设备 =====
 * 物理拆分模块 (M08)
 * 原始范围: index.js 第 85297~86470 行  (源: index - 副本.js)
 * 加载方式: 经典 <script> 顺序加载，与相邻模块共享全局作用域
 * 改动约定: 可直接编辑本文件；自研改动标 ★ 并同步 CUSTOM_PATCHES.md
 *
 * ██████ ⚠️ 高危区：本文件承载【单击聚焦 / 双击飞近】的事件检测层 ⚠️ ██████
 * 单击=两次 click<300ms（~396 行 dblclick 手动检测）；双击行为随 cameraMode 翻转：
 *   orbit → 切 fly 飞行导航（用户预期）；fly → 只挪环绕中心（观感"没反应"）。
 * 拾取走 m12 doPick（__wbPickAt）——若拾取返回 null，这里会静默返回＝"点击失效"。
 * 排查顺序：先看本文件 [m08] 日志确认事件到达 → 再查 m12 拾取（见 m12 头部横幅）。
 * 改完必须 bump index.html 的 ?_cb= 并同步 ShowcasePage.tsx 的 VIEWER_VERSION。
 */
class InputModeTracker {
    _global = null;
    _onPointer = (event) => {
        if (this._global) {
            this._global.state.inputMode = event.pointerType === 'touch' ? 'touch' : 'desktop';
        }
    };
    attach(global) {
        this._global = global;
        window.addEventListener('pointerdown', this._onPointer);
        window.addEventListener('pointermove', this._onPointer);
    }
    detach() {
        window.removeEventListener('pointerdown', this._onPointer);
        window.removeEventListener('pointermove', this._onPointer);
        this._global = null;
    }
}

const isCaptureMode$1 = (mode) => mode === 'walk' || mode === 'fly';
const isWasdKey = (event) => (event.code === 'KeyW' ||
    event.code === 'KeyA' ||
    event.code === 'KeyS' ||
    event.code === 'KeyD');
/**
 * Keyboard shortcuts that switch camera mode and toggle UI affordances.
 * Listens on `window` so the user can press 1/2/3, V, G, H, F, R, Space,
 * or Escape regardless of which element has focus.
 */
class ModeShortcuts {
    _global = null;
    _pointerLock = null;
    _onKeyDown = (event) => {
        const global = this._global;
        if (!global)
            return;
        const { state, events } = global;
        if (event.key === 'Escape') {
            if (this._pointerLock?.recentlyExitedCapture) ;
            else if (isCaptureMode$1(state.cameraMode) && state.gamingControls && state.inputMode === 'desktop') {
                state.gamingControls = false;
            }
            else if (state.cameraMode === 'walk') {
                events.fire('inputEvent', 'exitWalk', event);
            }
            else {
                events.fire('inputEvent', 'cancel', event);
            }
            return;
        }
        if (event.ctrlKey || event.altKey || event.metaKey) {
            return;
        }
        switch (event.key) {
            case '1':
                state.cameraMode = 'orbit';
                break;
            case '2':
                state.cameraMode = 'fly';
                break;
            case '3':
                events.fire('inputEvent', 'toggleWalk');
                break;
            case 'v':
                if (state.hasCollisionOverlay) {
                    state.collisionOverlayEnabled = !state.collisionOverlayEnabled;
                }
                break;
            case 'g':
                state.gamingControls = !state.gamingControls;
                break;
            case 'h':
                events.fire('inputEvent', 'toggleHelp');
                break;
            case 'r':
                events.fire('inputEvent', 'reset', event);
                break;
            default:
                if (isWasdKey(event) && state.inputMode === 'desktop') {
                    if (!isCaptureMode$1(state.cameraMode)) {
                        state.cameraMode = 'fly';
                    }
                    // ★ 2026-10-31 嵌入（iframe）时不抢 gaming 开关。官方语义是「按 WASD ⇒ 进入
                    //   游戏操控（指针锁转向）」，但本项目的父页按钮 + 指针锁禁用补丁（见本文件
                    //   PointerLockManager._activate 的 2026-10-29 早退）让锁式转向永远拿不到；
                    //   而 gamingControls=true 又会关掉 m08 的单击走动/单击对焦门禁，于是用户
                    //   「走两步 WASD 之后再点地面就再也不走」。嵌入时保持非游戏操控：拖拽转向
                    //   （KeyboardMouseDevice.update 的 mouse→rotate 通道不受 gaming 影响）+
                    //   单击走动 + WASD 全可用。独立打开本页仍走官方自动进 gaming。
                    if (!state.gamingControls && window.parent === window) {
                        state.gamingControls = true;
                    }
                }
                break;
        }
        if (state.cameraMode !== 'walk') {
            switch (event.key) {
                case 'f':
                    events.fire('inputEvent', 'frame', event);
                    break;
                case ' ':
                    events.fire('inputEvent', 'playPause', event);
                    break;
            }
        }
    };
    attach(global, pointerLock) {
        this._global = global;
        this._pointerLock = pointerLock;
        window.addEventListener('keydown', this._onKeyDown);
    }
    detach() {
        window.removeEventListener('keydown', this._onKeyDown);
        this._global = null;
        this._pointerLock = null;
    }
}

/**
 * Displacement-based inputs (mouse, touch, wheel, pinch) return accumulated
 * pixel offsets that already scale with frame time. This factor converts
 * rate-based speed constants (tuned for degrees-per-second) to work with
 * per-frame displacements, making them frame-rate-independent.
 */
const DISPLACEMENT_SCALE = 1 / 60;
/** Maximum accumulated touch movement (px) to still count as a tap. */
const TAP_EPSILON = 15;
const tmpHalfSize = new Vec3();
/**
 * Converts screen-space pixel deltas to a world-space pan vector at the
 * given depth.
 *
 * @param camera - The camera component.
 * @param dx - Horizontal pixel delta.
 * @param dy - Vertical pixel delta.
 * @param dz - Depth (world-space) at which to project the delta.
 * @param out - Optional output vector.
 * @returns The pan vector in world space.
 */
const screenToWorld = (camera, dx, dy, dz, out = new Vec3()) => {
    const { system, fov, aspectRatio, horizontalFov, projection, orthoHeight } = camera;
    const { width, height } = system.app.graphicsDevice.clientRect;
    out.set(-(dx / width) * 2, (dy / height) * 2, 0);
    const halfSize = tmpHalfSize.set(0, 0, 0);
    if (projection === PROJECTION_PERSPECTIVE) {
        const halfSlice = dz * Math.tan(0.5 * fov * math.DEG_TO_RAD);
        if (horizontalFov) {
            halfSize.set(halfSlice, halfSlice / aspectRatio, 0);
        }
        else {
            halfSize.set(halfSlice * aspectRatio, halfSlice, 0);
        }
    }
    else {
        halfSize.set(orthoHeight * aspectRatio, orthoHeight, 0);
    }
    out.mul(halfSize);
    return out;
};
/**
 * The orbit camera and the fly camera disagree on the sign of the z-axis
 * for forward motion. Apply this when emitting a forward/back z-component
 * so the same wheel-style delta drives both cameras correctly.
 *
 * @param mode - The current camera mode.
 * @param z - The raw forward/back z-component.
 * @returns The z-component flipped for orbit mode, unchanged otherwise.
 */
const flipZForOrbit = (mode, z) => (mode === 'orbit' ? -z : z);

const tmpV$4 = new Vec3();
const canTargetFly = (global) => (global.state.cameraMode === 'fly' &&
    !(global.state.inputMode === 'desktop' && global.state.gamingControls));
// Mirror gaming-controls speed modifiers: shift = run/boost, ctrl = crawl/slow.
// Multipliers match keyboard-mouse.ts so click-nav and held-key movement feel the same.
const computeClickSpeedMul = (event, mode) => {
    if (!event)
        return 1;
    if (mode === 'walk') {
        if (event.shiftKey)
            return 2;
        if (event.ctrlKey)
            return 0.5;
    }
    else if (mode === 'fly') {
        if (event.shiftKey)
            return 4;
        if (event.ctrlKey)
            return 0.25;
    }
    return 1;
};
/**
 * Click-to-walk / click-to-fly / click-to-focus (desktop), tap equivalents
 * on mobile, and double-click-to-pick fallback. Uses collision first and
 * rendered-scene picking when collision is unavailable.
 */
class NavInteraction {
    collision = null;
    _picker;
    _global = null;
    _canvas = null;
    _lastPointerOffsetX = 0;
    _lastPointerOffsetY = 0;
    _mouseClickTracking = false;
    _mouseClickDelta = 0;
    _suppressClick = false;
    _targetPickRequest = 0;
    _lastTap = { time: 0, x: 0, y: 0 };
    constructor(picker) {
        this._picker = picker;
    }
    _updateCursor = () => {
        const global = this._global;
        const canvas = this._canvas;
        if (!global || !canvas)
            return;
        const { state } = global;
        const canClickTarget = state.inputMode === 'desktop' && ((state.cameraMode === 'walk' && !state.gamingControls) ||
            canTargetFly(global) ||
            state.cameraMode === 'orbit');
        if (canClickTarget) {
            canvas.style.cursor = this._mouseClickTracking ? 'default' : 'pointer';
        }
        else {
            canvas.style.cursor = '';
        }
    };
    _onCameraModeChanged = () => {
        this._targetPickRequest++;
        this._updateCursor();
    };
    _pickCollision(offsetX, offsetY) {
        if (!this.collision || !this._global)
            return null;
        // ★ 2026-11-06：按需渲染下相机实体世界矩阵可能滞后 ⇒ 射线算错（聚焦落到错误点）。
        //   拾取前与当前机位同步（与 m12 doPick 同一入口）。
        try { this._global.syncCamera?.(); } catch (_e) { /* 忽略 */ }
        const camera = this._global.camera;
        const cameraPos = camera.getPosition();
        camera.camera.screenToWorld(offsetX, offsetY, 1.0, tmpV$4);
        tmpV$4.sub(cameraPos).normalize();
        const hit = this.collision.queryRay(cameraPos.x, cameraPos.y, cameraPos.z, tmpV$4.x, tmpV$4.y, tmpV$4.z, camera.camera.farClip);
        if (!hit)
            return null;
        const sn = this.collision.querySurfaceNormal(hit.x, hit.y, hit.z, tmpV$4.x, tmpV$4.y, tmpV$4.z);
        return {
            position: new Vec3(hit.x, hit.y, hit.z),
            normal: new Vec3(sn.nx, sn.ny, sn.nz)
        };
    }
    async _pickSceneTarget(offsetX, offsetY, fast) {
        // ★ 2026-10-16 fast 通道：单击 focus / 双击 fly 是镜头导航，AABB 级目标点足够，
        //   跳过 splat 拾取（pickSurface 首调建树秒级阻塞 + 1.2s 竞速等待 ⇒ 点击迟缓）。
        //   传 fast=true 时 __wbPickAt 内部直达降级链，且不再回退原生 pickSurface。
        const global = this._global;
        const canvas = this._canvas;
        if (!global || !canvas)
            return null;
        const collisionTarget = this._pickCollision(offsetX, offsetY);
        if (collisionTarget) {
            return collisionTarget;
        }
        // ★★ 2026-10-07 改走 m12 的统一拾取链（__wbPickAt = doPick）：
        //   三级降级 splat 表面(1.2s 竞速) → collision → sceneBound AABB。
        //   【为什么必须竞速】超大模型（1.8 亿点）的 picker.pickSurface 首调要为全部
        //   splat 建拾取树，实测阻塞主线程 11.3s ⇒ 原生「单击对焦/双击飞」会卡死十几秒。
        //   竞速超时后落 AABB 级结果（镜头先动起来）；建树在后台完成，后续点击恢复精准。
        //   doPick(clientX, clientY) 内部自减 rect ⇒ 这里把 canvas 局部偏移还原成视口坐标。
        if (typeof window !== 'undefined' && typeof window.__wbPickAt === 'function') {
            try {
                const rect = canvas.getBoundingClientRect();
                const hit = await window.__wbPickAt(rect.left + offsetX, rect.top + offsetY, fast);
                if (hit && hit.position) {
                    return hit;
                }
            }
            catch (e) { /* m12 未就绪/异常 ⇒ 落回原生直调 */ }
        }
        // ★ fast 模式到此为止（绝不回退原生 pickSurface——那会触发建拾取树阻塞）
        if (fast)
            return null;
        const result = await this._picker.pickSurface(offsetX / canvas.clientWidth, offsetY / canvas.clientHeight);
        if (result) {
            return result;
        }
        return null;
    }
    async _flyToPickedPosition(offsetX, offsetY, event) {
        const global = this._global;
        if (!global || !canTargetFly(global))
            return;
        const request = ++this._targetPickRequest;
        const target = await this._pickSceneTarget(offsetX, offsetY, true); // ★ 双击=镜头导航 ⇒ fast
        if (target && request === this._targetPickRequest && this._global && canTargetFly(this._global)) {
            const speedMul = computeClickSpeedMul(event, this._global.state.cameraMode);
            this._global.events.fire('navigateTo', target.position, target.normal, speedMul);
        }
    }
    async _focusPickedPosition(offsetX, offsetY) {
        // ★ 2026-11-19：__wbFocusPending 覆盖"延迟 230ms + 拾取 1.2s"整段，
        //   截图流程据此等待——否则用户"点一下立刻拍"会拍到旧姿态（海报/机位不同源）。
        try {
            const global = this._global;
            if (!global || global.state.cameraMode !== 'orbit') {
                console.debug('[m08] focus 跳过（mode!=orbit）', global?.state?.cameraMode);
                return;
            }
            console.debug('[m08] focus 拾取中', offsetX, offsetY);
            const request = ++this._targetPickRequest;
            const target = await this._pickSceneTarget(offsetX, offsetY, true); // ★ 单击聚焦=镜头导航 ⇒ fast
            console.debug('[m08] focus 拾取结果', target ? ('命中 normal=' + (target.normal ? '有' : 'null')) : '未命中', 'req有效=', request === this._targetPickRequest);
            if (target && request === this._targetPickRequest && this._global?.state.cameraMode === 'orbit') {
                const { events } = this._global;
                events.fire('orbitTarget:set', target.position, target.normal);
                events.fire('pick', target.position);
                console.debug('[m08] 已 fire orbitTarget:set + pick ⇒', target.position.x.toFixed(2), target.position.y.toFixed(2), target.position.z.toFixed(2));
            }
        } finally {
            try { window.__wbFocusPending = false; } catch (_e) { /* ignore */ }
        }
    }
    _onPointerDown = (event) => {
        const global = this._global;
        if (!global)
            return;
        const { events } = global;
        // record offsets for click/tap target picking
        this._lastPointerOffsetX = event.offsetX;
        this._lastPointerOffsetY = event.offsetY;
        // start desktop click target tracking
        if (event.pointerType !== 'touch' && event.button === 0) {
            this._mouseClickTracking = true;
            this._mouseClickDelta = 0;
            this._updateCursor();
        }
        // Manual double-click/tap detection for platforms that do not emit
        // reliable native dblclick events on the canvas.
        const now = Date.now();
        const delay = Math.max(0, now - this._lastTap.time);
        if (delay < 300 &&
            Math.abs(event.clientX - this._lastTap.x) < 8 &&
            Math.abs(event.clientY - this._lastTap.y) < 8) {
            this._suppressClick = true;
            events.fire('inputEvent', 'dblclick', event);
            this._lastTap.time = 0;
        }
        else {
            this._lastTap.time = now;
            this._lastTap.x = event.clientX;
            this._lastTap.y = event.clientY;
        }
    };
    _onPointerMove = (event) => {
        const global = this._global;
        if (!global)
            return;
        const { state, events } = global;
        if (this._mouseClickTracking && event.pointerType !== 'touch') {
            const prev = this._mouseClickDelta;
            this._mouseClickDelta += Math.abs(event.movementX) + Math.abs(event.movementY);
            if (prev < TAP_EPSILON && this._mouseClickDelta >= TAP_EPSILON) {
                if ((state.cameraMode === 'walk' && !state.gamingControls) || canTargetFly(global)) {
                    events.fire('navigateCancel');
                }
            }
        }
    };
    _onPointerUp = (event) => {
        const global = this._global;
        if (!global)
            return;
        const { state, events } = global;
        console.debug('[m08] pointerup button=', event.button, 'tracking=', this._mouseClickTracking, 'suppress=', this._suppressClick, 'delta=', Math.round(this._mouseClickDelta), 'mode=', state.cameraMode);
        if (this._mouseClickTracking && event.pointerType !== 'touch' && event.button === 0) {
            this._mouseClickTracking = false;
            this._updateCursor();
            if (this._suppressClick) {
                this._suppressClick = false;
                return;
            }
            if (this._mouseClickDelta < TAP_EPSILON) {
                if (state.cameraMode === 'walk' && !state.gamingControls) {
                    const result = this._pickCollision(this._lastPointerOffsetX, this._lastPointerOffsetY);
                    if (result) {
                        const speedMul = computeClickSpeedMul(event, state.cameraMode);
                        events.fire('navigateTo', result.position, result.normal, speedMul);
                    }
                }
                else if (state.cameraMode === 'fly') {
                    this._flyToPickedPosition(this._lastPointerOffsetX, this._lastPointerOffsetY, event);
                }
                else if (state.cameraMode === 'orbit') {
                    // ★ 2026-11-19：延迟 230ms 再对焦——双击会先来两次 pointerup，
                    //   若立即执行"单击推进"就会先 zoom 两次再飞。dblclick 会取消这个挂起任务。
                    const _ox = this._lastPointerOffsetX, _oy = this._lastPointerOffsetY;
                    clearTimeout(this._orbitClickTimer);
                    try { window.__wbFocusPending = true; } catch (_e) { /* ignore */ }
                    this._orbitClickTimer = setTimeout(() => this._focusPickedPosition(_ox, _oy), 230);
                }
            }
        }
    };
    _onInputEvent = async (eventName, event) => {
        const global = this._global;
        const canvas = this._canvas;
        if (!global || !canvas)
            return;
        if (eventName !== 'dblclick')
            return;
        console.debug('[m08] dblclick 事件到达 mode=', global.state.cameraMode);
        if (!(event instanceof MouseEvent))
            return;
        const { events, state } = global;
        // ★ 2026-11-19（产品口径，用户实锤）：环绕模式下双击**不换工具**——仍以点位为
        //   环绕中心（与单击同语义）；只有飞行模式双击才切回环绕（pick 内部置 orbit）。
        //   官方 bundle 的 _onInputEvent 是「orbit ⇒ 切 fly 飞过去」，但真机交互上
        //   用户明确要求环绕态双击保持环绕工具（walk 仍保留官方"切 fly 走过去"）。
        //   同时取消挂起的单击对焦，避免双击先对焦两次。
        clearTimeout(this._orbitClickTimer);
        try { window.__wbFocusPending = false; } catch (_e) { /* ignore */ }
        const request = ++this._targetPickRequest;
        const target = await this._pickSceneTarget(event.offsetX, event.offsetY, true);
        if (!target || request !== this._targetPickRequest)
            return;
        const currentMode = this._global?.state.cameraMode;
        if (currentMode === 'fly') {
            // 飞行模式双击 ⇒ 切回环绕并对准点位（pick 的 handler 置 cameraMode='orbit'）
            events.fire('pick', target.position);
            events.fire('orbitTarget:set', target.position, target.normal);
        }
        else if (currentMode === 'walk') {
            // 步行模式保留官方：切飞行并走过去（walk 有碰撞，不会穿墙）
            if (!state.gamingControls) {
                state.cameraMode = 'fly';
                events.fire('navigateTo', target.position, target.normal, computeClickSpeedMul(event, 'fly'));
            }
        }
        else {
            // 环绕模式双击 ⇒ 仍用环绕工具：把枢轴放到点击点上并推进到该点（不换模式）
            events.fire('orbitTarget:set', target.position, target.normal);
            events.fire('pick', target.position);
        }
    };
    _onMobileTap = () => {
        const global = this._global;
        if (!global)
            return;
        const { state, events } = global;
        if (this._suppressClick) {
            this._suppressClick = false;
            return;
        }
        if (state.cameraMode === 'walk' && !state.gamingControls) {
            const result = this._pickCollision(this._lastPointerOffsetX, this._lastPointerOffsetY);
            if (result) {
                events.fire('navigateTo', result.position, result.normal);
            }
        }
        else if (state.cameraMode === 'fly') {
            this._flyToPickedPosition(this._lastPointerOffsetX, this._lastPointerOffsetY);
        }
        else if (state.cameraMode === 'orbit') {
            this._focusPickedPosition(this._lastPointerOffsetX, this._lastPointerOffsetY);
        }
    };
    attach(canvas, global) {
        this._canvas = canvas;
        this._global = global;
        const { events } = global;
        canvas.addEventListener('pointerdown', this._onPointerDown);
        canvas.addEventListener('pointermove', this._onPointerMove);
        canvas.addEventListener('pointerup', this._onPointerUp);
        // double-click/tap fallback -> fly target or orbit focus (skipped in walk mode)
        events.on('inputEvent', this._onInputEvent);
        // mobile tap (no movement) → walk/fly target or orbit focus
        events.on('mobileTap', this._onMobileTap);
        // refresh cursor on mode / gaming-controls change
        events.on('cameraMode:changed', this._onCameraModeChanged);
        events.on('inputMode:changed', this._updateCursor);
        events.on('gamingControls:changed', this._updateCursor);
    }
    detach() {
        if (this._canvas) {
            this._canvas.removeEventListener('pointerdown', this._onPointerDown);
            this._canvas.removeEventListener('pointermove', this._onPointerMove);
            this._canvas.removeEventListener('pointerup', this._onPointerUp);
        }
        if (this._global) {
            const { events } = this._global;
            events.off('inputEvent', this._onInputEvent);
            events.off('mobileTap', this._onMobileTap);
            events.off('cameraMode:changed', this._onCameraModeChanged);
            events.off('inputMode:changed', this._updateCursor);
            events.off('gamingControls:changed', this._updateCursor);
        }
        this._canvas = null;
        this._global = null;
    }
}

const isCaptureMode = (mode) => mode === 'walk' || mode === 'fly';
const hasUserActivation = () => (navigator.userActivation?.isActive === true);
/**
 * Manages the browser's pointer-lock API for first-person gaming controls
 * on desktop. Toggles in response to camera mode, input mode, and
 * gaming-controls changes, and reverts state if the lock is exited or rejected.
 *
 * Also exposes `recentlyExitedCapture` so the keyboard-shortcut handler can
 * de-duplicate the Escape keydown that triggered the lock exit.
 */
class PointerLockManager {
    _global = null;
    _canvas = null;
    _keyboardMouse = null;
    _recentlyExitedCapture = false;
    _onPointerLockChange = () => {
        const global = this._global;
        if (!global)
            return;
        const { state, events } = global;
        if (!document.pointerLockElement && isCaptureMode(state.cameraMode) && state.gamingControls) {
            this._recentlyExitedCapture = true;
            requestAnimationFrame(() => {
                this._recentlyExitedCapture = false;
            });
            if (state.inputMode === 'desktop') {
                state.gamingControls = false;
            }
            else if (state.cameraMode === 'walk') {
                events.fire('inputEvent', 'exitWalk');
            }
        }
    };
    _onPointerLockError = () => {
        // Pointer lock request rejected (no user gesture, document hidden,
        // etc). Revert state so we don't end up stuck in walk mode without
        // mouse capture.
        if (this._keyboardMouse) {
            this._keyboardMouse.source._pointerLock = false;
        }
        const global = this._global;
        if (!global)
            return;
        const { state, events } = global;
        if (state.inputMode === 'desktop' && isCaptureMode(state.cameraMode)) {
            state.gamingControls = false;
        }
        else if (state.cameraMode === 'walk') {
            events.fire('inputEvent', 'exitWalk');
        }
    };
    _onCameraModeChanged = (value, prev) => {
        const state = this._global?.state;
        if (!state)
            return;
        if (isCaptureMode(value) && state.inputMode === 'desktop' && state.gamingControls) {
            this._activate();
        }
        else if (isCaptureMode(prev)) {
            this._deactivate();
        }
    };
    _onGamingControlsChanged = (value) => {
        const state = this._global?.state;
        if (!state)
            return;
        if (isCaptureMode(state.cameraMode) && state.inputMode === 'desktop') {
            if (value) {
                this._activate();
            }
            else {
                this._deactivate();
            }
        }
    };
    _onInputModeChanged = (value) => {
        const state = this._global?.state;
        if (!state || !isCaptureMode(state.cameraMode) || !state.gamingControls) {
            return;
        }
        if (value === 'desktop' && hasUserActivation()) {
            this._activate();
        }
        else if (value !== 'desktop') {
            this._deactivate();
        }
    };
    _onPointerDown = () => {
        const state = this._global?.state;
        if (state && state.inputMode === 'desktop' && isCaptureMode(state.cameraMode) && state.gamingControls) {
            this._activate();
        }
    };
    _activate() {
        // ★ 2026-10-29 嵌入（iframe）模式禁止夺指针锁：本项目 Showcase 的模式按钮/特效面板
        //   在父页、画布在 iframe 内 —— 一旦画布 requestPointerLock，浏览器把后续所有点击
        //   都投递给锁定的画布，父页按钮彻底点不动（实测：按 W 切 fly 后点「环绕」零响应，
        //   用户被困在飞行模式）。嵌入时 fly/walk 的鼠标观察改走拖拽（非锁路径，m01
        //   movementState），键盘/滚轮/按钮全部照常；独立打开本页（无父窗口）仍走官方锁。
        if (window.parent !== window) {
            return;
        }
        if (this._keyboardMouse) {
            this._keyboardMouse.source._pointerLock = true;
        }
        if (document.pointerLockElement !== this._canvas) {
            this._canvas?.requestPointerLock();
        }
    }
    _deactivate() {
        if (this._keyboardMouse) {
            this._keyboardMouse.source._pointerLock = false;
        }
        if (document.pointerLockElement === this._canvas) {
            document.exitPointerLock();
        }
    }
    get recentlyExitedCapture() {
        return this._recentlyExitedCapture;
    }
    attach(canvas, global, keyboardMouse) {
        this._canvas = canvas;
        this._global = global;
        this._keyboardMouse = keyboardMouse;
        const { events } = global;
        events.on('cameraMode:changed', this._onCameraModeChanged);
        events.on('gamingControls:changed', this._onGamingControlsChanged);
        events.on('inputMode:changed', this._onInputModeChanged);
        canvas.addEventListener('pointerdown', this._onPointerDown);
        document.addEventListener('pointerlockchange', this._onPointerLockChange);
        document.addEventListener('pointerlockerror', this._onPointerLockError);
    }
    detach() {
        if (this._global) {
            const { events } = this._global;
            events.off('cameraMode:changed', this._onCameraModeChanged);
            events.off('gamingControls:changed', this._onGamingControlsChanged);
            events.off('inputMode:changed', this._onInputModeChanged);
        }
        this._canvas?.removeEventListener('pointerdown', this._onPointerDown);
        document.removeEventListener('pointerlockchange', this._onPointerLockChange);
        document.removeEventListener('pointerlockerror', this._onPointerLockError);
        this._canvas = null;
        this._global = null;
        this._keyboardMouse = null;
    }
}

const tmpV$3 = new Vec3();
const stickMove = new Vec3();
const stickRotate = new Vec3();
class GamepadDevice {
    moveSpeed = 4;
    orbitSpeed = 18;
    gamepadRotateSensitivity = 1.0;
    _source = new GamepadSource();
    _global = null;
    attach(_canvas, global) {
        this._global = global;
        // GamepadSource polls navigator.getGamepads() — no DOM attach needed.
    }
    detach() {
        this._global = null;
    }
    update(ctx, frame) {
        const { dt, cameraComponent, isFly, isFirstPerson } = ctx;
        const { leftStick, rightStick } = this._source.read();
        const orbitFactor = isFirstPerson ? cameraComponent.fov / 120 : 1;
        const { deltas } = frame;
        if (isFly && (leftStick[0] !== 0 || leftStick[1] !== 0 || rightStick[0] !== 0 || rightStick[1] !== 0)) {
            this._global?.events.fire('navigateCancel');
        }
        const v = tmpV$3.set(0, 0, 0);
        stickMove.set(leftStick[0], 0, -leftStick[1]);
        v.add(stickMove.mulScalar(this.moveSpeed * dt));
        deltas.move.append([v.x, v.y, v.z]);
        v.set(0, 0, 0);
        stickRotate.set(rightStick[0], rightStick[1], 0);
        v.add(stickRotate.mulScalar(this.orbitSpeed * orbitFactor * this.gamepadRotateSensitivity * dt));
        deltas.rotate.append([v.x, v.y, v.z]);
    }
}

const tmpV1 = new Vec3();
const tmpV2 = new Vec3();
const keyMove = new Vec3();
const flyKeyVelocity = new Vec3();
const panMove = new Vec3();
const mouseRotate = new Vec3();
const wheelMove = new Vec3();
// Patch keydown / keyup so meta-key combinations don't leave keys stuck on
// macOS (the OS swallows keyup for any key released while Cmd is held).
const patchKeyboardMeta = (desktopInput) => {
    const origOnKeyDown = desktopInput._onKeyDown;
    desktopInput._onKeyDown = (event) => {
        if (event.key === 'Meta') {
            desktopInput._keyNow.fill(0);
        }
        else if (!event.metaKey) {
            origOnKeyDown(event);
        }
    };
    const origOnKeyUp = desktopInput._onKeyUp;
    desktopInput._onKeyUp = (event) => {
        if (event.key === 'Meta') {
            desktopInput._keyNow.fill(0);
        }
        else if (!event.metaKey) {
            origOnKeyUp(event);
        }
    };
};
class KeyboardMouseDevice {
    moveSpeed = 4;
    walkMoveSpeed = 4; // ★ 第 22 轮：独立步行速度（后台引擎属性页签 walkSpeed）
    orbitSpeed = 18;
    wheelSpeed = 0.06;
    mouseRotateSensitivity = 0.5;
    flyMoveAccelerationDamping = 0.992;
    flyMoveDecelerationDamping = 0.993;
    _source = new KeyboardMouseSource();
    _global = null;
    /** Running WASD/QE/arrow direction (sum of key states). */
    _axis = new Vec3();
    /** Running button-held state per index: [LMB, MMB, RMB]. */
    _buttons = [0, 0, 0];
    _shift = 0;
    _ctrl = 0;
    _jump = 0;
    _flyKeyVelocity = new Vec3();
    /**
     * Get the underlying source so other code (PointerLockManager) can
     * toggle its private pointer-lock flag, which gates how it consumes
     * mouse-delta events.
     *
     * @returns The PlayCanvas KeyboardMouseSource backing this device.
     */
    get source() {
        return this._source;
    }
    attach(canvas, global) {
        this._global = global;
        patchKeyboardMeta(this._source);
        this._source.attach(canvas);
    }
    detach() {
        // KeyboardMouseSource does not expose a detach; nothing to undo for
        // its DOM listeners here.
    }
    update(ctx, frame) {
        const { keyCode } = KeyboardMouseSource;
        const { key, button, mouse, wheel } = this._source.read();
        const { events } = this._global;
        // accumulate running input state
        this._axis.add(tmpV1.set((key[keyCode.D] - key[keyCode.A]) + (key[keyCode.RIGHT] - key[keyCode.LEFT]), (key[keyCode.E] - key[keyCode.Q]), (key[keyCode.W] - key[keyCode.S]) + (key[keyCode.UP] - key[keyCode.DOWN])));
        this._jump += key[keyCode.SPACE];
        this._shift += key[keyCode.SHIFT];
        this._ctrl += key[keyCode.CTRL];
        const n = Math.min(button.length, this._buttons.length);
        for (let i = 0; i < n; i++) {
            this._buttons[i] += button[i];
        }
        const { isFly, isWalk, isFirstPerson, gamingControls, dt, distance, cameraComponent, mode, touchCount } = ctx;
        const pan = this._buttons[2] || +(button[2] === -1) || +(touchCount > 1);
        // auto-move cancellation and requestFirstPerson events (driven by keyboard axes)
        if (isWalk && (this._axis.x !== 0 || this._axis.z !== 0)) {
            events.fire('navigateCancel');
        }
        if (isFly && (this._axis.x !== 0 || this._axis.y !== 0 || this._axis.z !== 0)) {
            events.fire('navigateCancel');
        }
        if (isFly && wheel[0] !== 0) {
            events.fire('navigateCancel');
        }
        if (isFly && (gamingControls || pan) && (mouse[0] !== 0 || mouse[1] !== 0)) {
            events.fire('navigateCancel');
        }
        if (!isFirstPerson && this._axis.length() > 0) {
            events.fire('inputEvent', 'requestFirstPerson');
        }
        const orbitFactor = isFirstPerson ? cameraComponent.fov / 120 : 1;
        const { deltas } = frame;
        // move (WASD + mouse-drag pan + wheel)
        const v = tmpV1.set(0, 0, 0);
        keyMove.copy(this._axis);
        if (isWalk) {
            // In walk mode normalize only horizontal axes so jump doesn't
            // reduce horizontal speed.
            keyMove.y = 0;
        }
        keyMove.normalize();
        const shiftMul = isWalk ? 2 : 4;
        const ctrlMul = isWalk ? 0.5 : 0.25;
        // ★ 第 22 轮：步行模式用独立 walkMoveSpeed（后台 walkSpeed），飞行模式用 moveSpeed（flySpeed）
        const baseSpeed = isWalk ? (this.walkMoveSpeed ?? this.moveSpeed) : this.moveSpeed;
        const speed = baseSpeed * (this._shift ? shiftMul : this._ctrl ? ctrlMul : 1);
        keyMove.mulScalar(speed);
        if (isFly) {
            flyKeyVelocity.copy(keyMove);
            const damping = flyKeyVelocity.lengthSq() > this._flyKeyVelocity.lengthSq() ?
                this.flyMoveAccelerationDamping :
                this.flyMoveDecelerationDamping;
            this._flyKeyVelocity.lerp(this._flyKeyVelocity, flyKeyVelocity, damp(damping, dt));
            if (flyKeyVelocity.lengthSq() === 0 && this._flyKeyVelocity.lengthSq() < 1e-4) {
                this._flyKeyVelocity.set(0, 0, 0);
            }
            keyMove.copy(this._flyKeyVelocity);
        }
        else {
            this._flyKeyVelocity.set(0, 0, 0);
        }
        v.add(tmpV2.copy(keyMove).mulScalar((isFirstPerson ? 1 : 0) * dt));
        if (isWalk) {
            // Pass jump signal as raw Y; WalkController uses move[1] > 0 as
            // a boolean trigger.
            v.y = this._jump > 0 ? 1 : 0;
        }
        screenToWorld(cameraComponent, mouse[0], mouse[1], distance, panMove);
        v.add(panMove.mulScalar(pan));
        wheelMove.set(0, 0, -wheel[0]);
        v.add(wheelMove.mulScalar(this.wheelSpeed * DISPLACEMENT_SCALE));
        deltas.move.append([v.x, v.y, flipZForOrbit(mode, v.z)]);
        // rotate (mouse-drag, masked when in pan mode)
        v.set(0, 0, 0);
        mouseRotate.set(mouse[0], mouse[1], 0);
        v.add(mouseRotate.mulScalar((1 - pan) * this.orbitSpeed * orbitFactor * this.mouseRotateSensitivity * DISPLACEMENT_SCALE));
        deltas.rotate.append([v.x, v.y, v.z]);
    }
}

const tmpV$2 = new Vec3();
const orbitMove = new Vec3();
const flyMoveTmp = new Vec3();
const pinchMoveTmp = new Vec3();
const orbitRotate = new Vec3();
const flyRotate = new Vec3();
class TouchDevice {
    orbitSpeed = 18;
    moveSpeed = 4;
    pinchSpeed = 0.4;
    touchRotateSensitivity = 1.5;
    _source = new MultiTouchSource();
    _global = null;
    /** Touches currently active (running count from .read() deltas). */
    _touchCount = 0;
    /** UI joystick value [x, y], -1..1. */
    _joystick = [0, 0];
    /** Tap-detection state — touch count, max touches, and accumulated movement. */
    _tapTouches = 0;
    _tapMaxTouches = 0;
    _tapDelta = 0;
    /** True for one frame after a tap is detected during gaming controls. */
    _tapJump = false;
    _onJoystickInput = (value) => {
        this._joystick[0] = value.x;
        this._joystick[1] = value.y;
    };
    get touchCount() {
        return this._touchCount;
    }
    attach(canvas, global) {
        this._global = global;
        this._source.attach(canvas);
        global.events.on('joystickInput', this._onJoystickInput);
    }
    detach() {
        // MultiTouchSource doesn't expose a detach.
        if (this._global) {
            this._global.events.off('joystickInput', this._onJoystickInput);
            this._global = null;
        }
    }
    update(ctx, frame) {
        const { touch, pinch, count } = this._source.read();
        const { isFly, isWalk, isFirstPerson, isOrbit, gamingControls, dt, distance, cameraComponent } = ctx;
        // running touch count
        this._touchCount += count[0];
        if (isFly && gamingControls && (this._joystick[0] !== 0 || this._joystick[1] !== 0)) {
            this._global.events.fire('navigateCancel');
        }
        // tap detection for click/tap target and focus modes
        if (isWalk || isFly || isOrbit) {
            const prevTaps = this._tapTouches;
            this._tapTouches = Math.max(0, this._tapTouches + count[0]);
            if (prevTaps === 0 && this._tapTouches > 0) {
                this._tapDelta = 0;
            }
            if (this._tapTouches > 0) {
                this._tapMaxTouches = Math.max(this._tapMaxTouches, this._tapTouches);
            }
            if (this._tapTouches > 0) {
                const prevDelta = this._tapDelta;
                this._tapDelta += Math.abs(touch[0]) + Math.abs(touch[1]) + Math.abs(pinch[0]);
                if (prevDelta < TAP_EPSILON && this._tapDelta >= TAP_EPSILON) {
                    if ((isWalk && !gamingControls) || isFly) {
                        this._global.events.fire('navigateCancel');
                    }
                }
            }
            if (prevTaps > 0 && this._tapTouches === 0) {
                if (this._tapDelta < TAP_EPSILON && this._tapMaxTouches === 1) {
                    if (isWalk && !gamingControls) {
                        // Walk-interaction listens for this and fires navigateTo
                        // after picking.
                        this._global.events.fire('mobileTap');
                    }
                    else if (isWalk) {
                        this._tapJump = true;
                    }
                    else if (isFly && !gamingControls) {
                        // Walk-interaction listens for this and fires navigateTo
                        // after picking.
                        this._global.events.fire('mobileTap');
                    }
                    else if (isOrbit) {
                        // Walk-interaction listens for this and sets orbit focus
                        // after picking.
                        this._global.events.fire('mobileTap');
                    }
                }
                this._tapMaxTouches = 0;
            }
        }
        else {
            this._tapTouches = 0;
            this._tapMaxTouches = 0;
        }
        const orbit = isOrbit ? 1 : 0;
        const fly = isFirstPerson ? 1 : 0;
        const double = this._touchCount > 1 ? 1 : 0;
        const orbitFactor = isFirstPerson ? cameraComponent.fov / 120 : 1;
        const dragInvert = (isFirstPerson && !gamingControls) ? -1 : 1;
        // First-person modes (fly and walk) opt into the direct two-finger
        // model only outside gaming controls (gaming uses the joystick).
        const directFirstPerson = fly * (gamingControls ? 0 : 1);
        const { deltas } = frame;
        // move
        const v = tmpV$2.set(0, 0, 0);
        // Two-finger pan: orbit pans the target; fly strafes/rises in the
        // camera basis; walk strafes along the ground plane. Identical 1:1
        // screen-space mapping in every mode so dragging feels the same —
        // what your fingers move, the camera moves. Walk zeros y because
        // WalkController treats any nonzero move[1] as a jump trigger.
        screenToWorld(cameraComponent, touch[0], touch[1], distance, orbitMove);
        if (isWalk) {
            orbitMove.y = 0;
        }
        v.add(orbitMove.mulScalar((orbit + directFirstPerson) * double));
        if (gamingControls) {
            // joystick UI drives strafe + forward/back in fly/walk
            flyMoveTmp.set(this._joystick[0], 0, -this._joystick[1]);
            v.add(flyMoveTmp.mulScalar(fly * this.moveSpeed * dt));
        }
        // Two-finger pinch z: orbit interprets +z as "farther from target"
        // (close-pinch = +pinch[0] = zoom out). First-person modes interpret
        // +z as "forward", so spreading (pinch[0] < 0) should move forward —
        // flip the sign there.
        pinchMoveTmp.set(0, 0, (orbit - directFirstPerson) * pinch[0]);
        v.add(pinchMoveTmp.mulScalar(double * this.pinchSpeed * DISPLACEMENT_SCALE));
        // tap-to-jump in walk + gaming controls
        if (isWalk && this._tapJump) {
            v.y = 1;
            this._tapJump = false;
        }
        deltas.move.append([v.x, v.y, v.z]);
        // rotate
        v.set(0, 0, 0);
        // single-touch orbit rotate (masked when there are 2+ touches)
        orbitRotate.set(touch[0], touch[1], 0);
        v.add(orbitRotate.mulScalar(orbit * (1 - double) * this.orbitSpeed * this.touchRotateSensitivity * DISPLACEMENT_SCALE));
        // single-touch fly look (inverted in non-gaming first-person)
        flyRotate.set(touch[0] * dragInvert, touch[1] * dragInvert, 0);
        v.add(flyRotate.mulScalar(fly * (1 - double) * this.orbitSpeed * orbitFactor * this.touchRotateSensitivity * DISPLACEMENT_SCALE));
        deltas.rotate.append([v.x, v.y, v.z]);
    }
}

const tmpV$1 = new Vec3();
class TrackpadDevice {
    orbitSpeed = 18;
    wheelSpeed = 0.06;
    trackpadOrbitSensitivity = 0.75;
    trackpadPanSensitivity = 1.0;
    trackpadZoomSensitivity = 2.0;
    _global = null;
    _orbit = [0, 0];
    _pan = [0, 0];
    _zoom = 0;
    // Tracks physical Ctrl key state so we can distinguish macOS-synthesized
    // pinch events (wheel + ctrlKey, no physical Ctrl) from a user holding
    // Ctrl while spinning a mouse wheel. The synthetic-Ctrl signal is the
    // one reliable trackpad indicator the platform gives us — every other
    // per-event heuristic has been tried (wheelDelta % 120, deltaMode,
    // fractional/diagonal deltas) and misfires on hi-res mice or in
    // momentum tails. Modifier-key state we can trust 100%.
    _ctrlDown = false;
    _onKeyDown = (event) => {
        if (event.key === 'Control') {
            this._ctrlDown = true;
        }
    };
    _onKeyUp = (event) => {
        if (event.key === 'Control') {
            this._ctrlDown = false;
        }
    };
    // Window blur (alt-tab, focus another app) drops keyup events, so
    // clear Ctrl state defensively to avoid getting stuck.
    _onBlur = () => {
        this._ctrlDown = false;
    };
    _onWheel = (event) => {
        const mode = this._global.state.cameraMode;
        // Synthetic Ctrl (macOS pinch-to-zoom, Magic Mouse pinch): ctrlKey
        // is true on the event but the user isn't physically holding Ctrl.
        // Routes to trackpad-tuned zoom.
        const isPinch = event.ctrlKey && !this._ctrlDown;
        // Physical Ctrl + wheel/swipe: rotate. In orbit mode rotates around
        // the target; in fly/walk mode looks around. Applies to both mouse
        // wheel and trackpad swipe — we can't distinguish them, and the
        // modifier signals intent either way.
        // Corner case: user physically holds Ctrl AND pinches at the same
        // time — both flags are true, the gesture lands here as rotate
        // rather than pinch. Intentional: physical Ctrl is the explicit
        // signal, so it wins over the synthetic-Ctrl pinch heuristic.
        const isCtrlRotate = event.ctrlKey && this._ctrlDown;
        // Shift + wheel/swipe: pan (= strafe + vertical) in all modes. The
        // downstream camera controllers translate the screen-space pan
        // vector appropriately (orbit pans around the target plane; fly
        // strafes sideways and translates vertically; walk strafes).
        const isShiftPan = event.shiftKey;
        if (!isPinch && !isCtrlRotate && !isShiftPan) {
            // Bare wheel (mouse or trackpad swipe), unmodified fly/walk
            // wheels — all fall through to KeyboardMouseDevice for
            // standard forward/back motion (which dollys toward the orbit
            // target in orbit mode via flipZForOrbit, giving the universal
            // bare-scroll-zooms behavior).
            return;
        }
        event.preventDefault();
        // stopImmediatePropagation() blocks KeyboardMouseSource's wheel
        // handler (also attached to this canvas) so the wheel delta
        // doesn't double-up on the existing forward/back path. It also
        // blocks the canvas-level interrupt listener registered elsewhere,
        // so fire interrupt explicitly to keep parity with mouse-wheel.
        event.stopImmediatePropagation();
        this._global.events.fire('inputEvent', 'interrupt', event);
        if (mode === 'fly') {
            this._global.events.fire('navigateCancel');
        }
        const { deltaX, deltaY } = event;
        if (isPinch) {
            this._zoom += deltaY;
        }
        else if (isCtrlRotate) {
            this._orbit[0] += deltaX;
            this._orbit[1] += deltaY;
        }
        else {
            this._pan[0] += deltaX;
            this._pan[1] += deltaY;
        }
    };
    _canvas = null;
    /**
     * Trackpad must attach BEFORE KeyboardMouseSource so its
     * `stopImmediatePropagation()` blocks the mouse-source wheel handler
     * for trackpad bursts. The coordinator enforces this by attaching
     * trackpad before keyboard-mouse.
     *
     * Keyboard listeners attach on `window` (not the canvas) so we still
     * see Ctrl keydown/keyup when focus is on a UI overlay.
     *
     * @param canvas - The canvas element to listen to.
     * @param global - The global app context (state, events, etc.).
     */
    attach(canvas, global) {
        this._canvas = canvas;
        this._global = global;
        canvas.addEventListener('wheel', this._onWheel, { passive: false });
        window.addEventListener('keydown', this._onKeyDown);
        window.addEventListener('keyup', this._onKeyUp);
        window.addEventListener('blur', this._onBlur);
    }
    detach() {
        if (this._canvas) {
            this._canvas.removeEventListener('wheel', this._onWheel);
            this._canvas = null;
        }
        window.removeEventListener('keydown', this._onKeyDown);
        window.removeEventListener('keyup', this._onKeyUp);
        window.removeEventListener('blur', this._onBlur);
        this._global = null;
        this._ctrlDown = false;
        this._orbit[0] = this._orbit[1] = 0;
        this._pan[0] = this._pan[1] = 0;
        this._zoom = 0;
    }
    update(ctx, frame) {
        const { isOrbit, isFirstPerson, distance, cameraComponent } = ctx;
        const orbitFactor = isFirstPerson ? cameraComponent.fov / 120 : 1;
        const { deltas } = frame;
        if (isOrbit) {
            // Ctrl + scroll → orbit rotate
            const v = tmpV$1.set(this._orbit[0], this._orbit[1], 0);
            v.mulScalar(this.orbitSpeed * this.trackpadOrbitSensitivity * DISPLACEMENT_SCALE);
            deltas.rotate.append([v.x, v.y, 0]);
            // shift + scroll → pan in world space (matches desktop pan path); reuse tmpV after rotate append
            screenToWorld(cameraComponent, this._pan[0], this._pan[1], distance, tmpV$1);
            tmpV$1.mulScalar(this.trackpadPanSensitivity);
            deltas.move.append([tmpV$1.x, tmpV$1.y, 0]);
            // synthetic-Ctrl pinch → zoom along z; positive deltaY (scroll-down / pinch-in) → zoom out → +z for orbit
            const zoomZ = this._zoom * this.wheelSpeed * this.trackpadZoomSensitivity * DISPLACEMENT_SCALE;
            deltas.move.append([0, 0, zoomZ]);
        }
        else if (isFirstPerson) {
            // Ctrl + scroll → look around in fly/walk
            const v = tmpV$1.set(this._orbit[0], this._orbit[1], 0);
            v.mulScalar(this.orbitSpeed * orbitFactor * this.trackpadOrbitSensitivity * DISPLACEMENT_SCALE);
            deltas.rotate.append([v.x, v.y, 0]);
            // shift + scroll → strafe (X) + vertical (Y) via the same
            // screen-space pan pipeline as orbit mode; the fly/walk
            // controllers translate this into sideways/vertical motion
            screenToWorld(cameraComponent, this._pan[0], this._pan[1], distance, tmpV$1);
            tmpV$1.mulScalar(this.trackpadPanSensitivity);
            deltas.move.append([tmpV$1.x, tmpV$1.y, 0]);
            // synthetic-Ctrl pinch → forward/back along z (same sign as the
            // bare-wheel path in KeyboardMouseDevice, so pinch and scroll
            // produce identical motion in fly/walk modes)
            const moveZ = -this._zoom * this.wheelSpeed * this.trackpadZoomSensitivity * DISPLACEMENT_SCALE;
            deltas.move.append([0, 0, moveZ]);
        }
        this._orbit[0] = this._orbit[1] = 0;
        this._pan[0] = this._pan[1] = 0;
        this._zoom = 0;
    }
}

/**
 * Coordinator that wires together input devices (keyboard-mouse, touch,
 * trackpad, gamepad) and app-level UX helpers (mode shortcuts, nav
 * interaction, pointer lock, input-mode tracker), and exposes the
 * resulting per-frame `InputFrame` for the camera manager to consume.
 */
class InputController {
    frame = new InputFrame({
        move: [0, 0, 0],
        rotate: [0, 0, 0]
    });
    _global;
    _trackpad = new TrackpadDevice();
    _keyboardMouse = new KeyboardMouseDevice();
    _touch = new TouchDevice();
    _gamepad = new GamepadDevice();
    _navInteraction;
    _pointerLock = new PointerLockManager();
    _modeShortcuts = new ModeShortcuts();
    _inputModeTracker = new InputModeTracker();
    set collision(value) {
        this._navInteraction.collision = value;
    }
    get collision() {
        return this._navInteraction.collision;
    }
    constructor(global, picker) {
        this._global = global;
        this._navInteraction = new NavInteraction(picker);
        const { app, events } = global;
        const canvas = app.graphicsDevice.canvas;
        // Trackpad MUST attach before KeyboardMouseDevice so its wheel
        // handler runs first; otherwise stopImmediatePropagation can't
        // block KeyboardMouseSource from also accumulating the wheel delta.
        this._trackpad.attach(canvas, global);
        this._keyboardMouse.attach(canvas, global);
        this._touch.attach(canvas, global);
        this._gamepad.attach(canvas, global);
        this._navInteraction.attach(canvas, global);
        this._pointerLock.attach(canvas, global, this._keyboardMouse);
        this._modeShortcuts.attach(global, this._pointerLock);
        this._inputModeTracker.attach(global);
        // ★ 第 22 轮：从 sseConfig（URL query）应用后台引擎属性页签配置的操控参数
        const cfg = global.config;
        if (cfg) {
            // 键盘/鼠标设备速度与灵敏度
            if (cfg.flySpeed != null) this._keyboardMouse.moveSpeed = cfg.flySpeed;
            if (cfg.walkSpeed != null) this._keyboardMouse.walkMoveSpeed = cfg.walkSpeed; // ★ 第 22 轮：独立步行速度
            if (cfg.rotateSpeed != null) this._keyboardMouse.mouseRotateSensitivity = cfg.rotateSpeed;
            if (cfg.zoomSpeed != null) this._keyboardMouse.wheelSpeed = cfg.zoomSpeed;
            // 触控设备（touch/gamepad 仅单一 moveSpeed，步行速度复用 flySpeed，walkMoveSpeed 仅键盘路径生效）
            if (cfg.flySpeed != null) this._touch.moveSpeed = cfg.flySpeed;
            if (cfg.rotateSpeed != null) this._touch.touchRotateSensitivity = cfg.rotateSpeed;
            if (cfg.zoomSpeed != null) this._touch.pinchSpeed = cfg.zoomSpeed;
            // 游戏手柄
            if (cfg.flySpeed != null) this._gamepad.moveSpeed = cfg.flySpeed;
            if (cfg.rotateSpeed != null) this._gamepad.gamepadRotateSensitivity = cfg.rotateSpeed;
            // 触控板
            if (cfg.rotateSpeed != null) this._trackpad.trackpadOrbitSensitivity = cfg.rotateSpeed * 0.75;
            if (cfg.zoomSpeed != null) this._trackpad.trackpadZoomSensitivity = cfg.zoomSpeed * 2.0;
            // 注：rollSpeed / autoRotateSpeed / showCameraToolbar 仅 Spark/Base3DViewer 引擎支持；
            //     viewer26 无 roll 概念（Q/E 是上下移动）、AnimController 不消费 autoRotateSpeed、无相机工具栏 UI，
            //     故此处忽略，避免误导（后台属性页签在绑定 viewer26 时不应对其生效抱期待）。
            // 键盘快捷键开关（默认开启；设为 false 禁用 1/2/3 模式切换 + WASD 触发）
            if (cfg.enableKeyboard === false) {
                // ★ 修复：ModeShortcuts 无 disable() 方法，调用会抛 TypeError → InputController 构造崩溃 → viewer 黑屏；
                //   改用 detach() 移除 keydown 监听（含 WASD 触发 + 1/2/3 等全部快捷键）。
                this._modeShortcuts.detach();
                console.log('[InputControl] ⌨️ 键盘快捷键已禁用（后台属性页签配置）');
            }
            console.log('[InputControl] ✅ 操控参数已应用:', {
                moveSpeed: this._keyboardMouse.moveSpeed,
                walkMoveSpeed: this._keyboardMouse.walkMoveSpeed,
                mouseRotateSensitivity: this._keyboardMouse.mouseRotateSensitivity,
                wheelSpeed: this._keyboardMouse.wheelSpeed,
                enableKeyboard: cfg.enableKeyboard !== false,
            });
        }
        // canvas-level signals: anything that interrupts an animation /
        // closes the settings panel / dismisses the walk hint
        ['wheel', 'pointerdown', 'contextmenu', 'keydown'].forEach((eventName) => {
            canvas.addEventListener(eventName, (event) => {
                events.fire('inputEvent', 'interrupt', event);
            });
        });
        canvas.addEventListener('pointermove', (event) => {
            events.fire('inputEvent', 'interact', event);
        });
    }
    update(dt, distance) {
        const { state } = this._global;
        const cameraComponent = this._global.camera.camera;
        const isOrbit = state.cameraMode === 'orbit';
        const isFly = state.cameraMode === 'fly';
        const isWalk = state.cameraMode === 'walk';
        const isFirstPerson = isFly || isWalk;
        const ctx = {
            dt,
            distance,
            cameraComponent,
            mode: state.cameraMode,
            isOrbit,
            isFly,
            isWalk,
            isFirstPerson,
            gamingControls: state.gamingControls,
            // Touch must update first so the count is current; the running
            // count is also used by the keyboard-mouse pan flag.
            touchCount: this._touch.touchCount
        };
        // order: touch first (so touchCount in ctx reflects this frame's
        // count delta), then everyone else.
        this._touch.update(ctx, this.frame);
        ctx.touchCount = this._touch.touchCount;
        this._keyboardMouse.update(ctx, this.frame);
        this._trackpad.update(ctx, this.frame);
        this._gamepad.update(ctx, this.frame);
    }
}

// Single-layer overlay rendered after the gaussians, three passes on a fresh
// depth buffer:
//
//   1. Surface depth pre-pass: color writes masked off, depth test/write on.
//      Stamps the front-most surface depth into the depth buffer.
//   2. Surface color pass: depthFunc EQUAL, depth write off, vertex-color
//      tinted via StandardMaterial. Only the front-most fragment from pass 1
//      survives so a single layer of semi-transparent surface color blends
//      onto the camera target.
//   3. Wireframe pass: opaque-looking black lines (RENDERSTYLE_WIREFRAME),
//      depth-tested against the surface depth so back-facing edges are
//      hidden.
//
// All three passes use BLEND_NORMAL so they share the layer's *transparent*
// render action. PlayCanvas creates separate opaque and transparent render
// actions per layer and `clearDepthBuffer` clears the depth buffer for each
// of them — if the depth pre-pass were opaque, the transparent action would
// wipe the depth before pass 2 and FUNC_EQUAL would always fail.
// Linear gray levels picked by dominant face axis, plus the surface alpha.
// These values are what we want the framebuffer to actually contain — pre-
// encoding below makes that true regardless of the gamma path taken.
