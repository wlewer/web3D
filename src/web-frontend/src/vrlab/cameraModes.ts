/**
 * VRLab · 相机三模式（环绕 / 行走 / 飞行）
 * ---------------------------------------------------------------------------
 * 来源：**移植自仓库内的开源上游编辑器**（`vendors/editor/src/editor/viewport/camera/`）：
 *   - `camera-fly.ts`：WASD/方向键前后左右、Q/PageDown 下降、E/PageUp 上升、Shift 加速（7 → 25 m/s 量级）
 *   - `camera-look-around.ts`：按住右键拖拽转视角，pitch 限位 ±89.99°
 *   - `camera-orbit.ts`：环绕（我们用 three 的 OrbitControls，语义一致）
 * 只做"引擎适配"（PlayCanvas Vec3 → three.js Vector3）与"尺度自适应"（速度按模型对角线缩放），
 * 不重新发明交互。
 *
 * 设计约束：
 *   1. 三种模式**互斥**：切到 walk/fly 时关闭 OrbitControls，交回时恢复；
 *   2. walk 是"定高"模式（相机高度锁在地面之上 eyeHeight），fly 不锁高度；
 *   3. 输入不抢焦点：焦点在 input/textarea 时忽略键盘（与上游一致）。
 */

import * as THREE from 'three';

export type CameraMode = 'orbit' | 'walk' | 'fly';

export interface CameraModesOptions {
  camera: THREE.PerspectiveCamera;
  /** 环绕控制器（three OrbitControls 实例；只为开关 enabled） */
  orbit: { enabled: boolean };
  dom: HTMLElement;
  /** 模型对角线（用于把速度/步伐按场景尺度缩放） */
  getScale: () => number;
  /** 行走模式的地面高度与眼高（世界单位） */
  getGroundY?: () => number;
  eyeHeight?: number;
}

export interface CameraModes {
  mode: CameraMode;
  setMode(m: CameraMode): void;
  /** 每帧推进（dt 秒） */
  update(dt: number): void;
  dispose(): void;
  /** 当前按键状态（HUD/测试可读） */
  keys(): Record<string, boolean>;
  /** 外部按下/抬起某个动作（HUD 方向键用；触摸设备没有键盘也能移动） */
  press(action: 'forward' | 'left' | 'back' | 'right' | 'up' | 'down', on: boolean): void;
}

const KEY_MAP: Record<string, 'forward' | 'left' | 'back' | 'right' | 'up' | 'down'> = {
  ArrowUp: 'forward',
  ArrowLeft: 'left',
  ArrowDown: 'back',
  ArrowRight: 'right',
  KeyW: 'forward',
  KeyA: 'left',
  KeyS: 'back',
  KeyD: 'right',
  KeyE: 'up',
  PageUp: 'up',
  KeyQ: 'down',
  PageDown: 'down',
};

const isTyping = (t: EventTarget | null): boolean => /input|textarea/i.test((t as HTMLElement | null)?.tagName ?? '');

export function createCameraModes(opts: CameraModesOptions): CameraModes {
  const { camera, orbit, dom } = opts;
  const eyeHeightDefault = opts.eyeHeight ?? 0.15;

  const keys: Record<string, boolean> = { forward: false, left: false, back: false, right: false, up: false, down: false };
  let mode: CameraMode = 'orbit';
  let shift = false;
  // 视角（fly/walk 用；orbit 模式下不用）
  const euler = new THREE.Euler(0, 0, 0, 'YXZ');
  let pitch = 0;
  let yaw = 0;
  let looking = false;
  let lastX = 0;
  let lastY = 0;

  const onKeyDown = (e: KeyboardEvent) => {
    if (isTyping(e.target)) return;
    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') shift = true;
    const action = KEY_MAP[e.code];
    if (action && mode !== 'orbit') {
      keys[action] = true;
      e.preventDefault();
    }
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') shift = false;
    const action = KEY_MAP[e.code];
    if (action) keys[action] = false;
  };
  const onBlur = () => {
    shift = false;
    for (const k of Object.keys(keys)) keys[k] = false;
  };

  /**
   * ★ 视角拖拽用 **Pointer Events**：鼠标、触屏、手写笔统一处理。
   *   之前只监听 mousedown/mousemove，**触摸设备在 walk/fly 下完全没法转视角**（用户实测反馈）。
   */
  let lookPointer: number | null = null;
  const onPointerDown = (e: PointerEvent) => {
    if (mode === 'orbit') return;
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 2) return;
    looking = true;
    lookPointer = e.pointerId;
    lastX = e.clientX;
    lastY = e.clientY;
    try {
      dom.setPointerCapture?.(e.pointerId);
    } catch {
      /* 某些环境不支持 capture，忽略 */
    }
    e.preventDefault();
  };
  const onPointerMove = (e: PointerEvent) => {
    if (!looking || mode === 'orbit') return;
    if (lookPointer != null && e.pointerId !== lookPointer) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    const sens = e.pointerType === 'touch' ? 0.32 : 0.2; // 触摸略灵敏（手指行程短）
    yaw -= dx * sens * 0.01;
    pitch -= dy * sens * 0.01;
    pitch = Math.max(-Math.PI / 2 + 0.0001, Math.min(Math.PI / 2 - 0.0001, pitch)); // 上游限位 ±89.99°
    euler.set(pitch, yaw, 0, 'YXZ');
    camera.quaternion.setFromEuler(euler);
  };
  const onPointerUp = (e: PointerEvent) => {
    if (lookPointer != null && e.pointerId !== lookPointer) return;
    looking = false;
    lookPointer = null;
  };
  const onContext = (e: Event) => {
    if (mode !== 'orbit') e.preventDefault();
  };

  const syncAnglesFromCamera = () => {
    euler.setFromQuaternion(camera.quaternion, 'YXZ');
    pitch = euler.x;
    yaw = euler.y;
  };

  const setMode = (m: CameraMode) => {
    if (m === mode) return;
    mode = m;
    for (const k of Object.keys(keys)) keys[k] = false;
    looking = false;
    orbit.enabled = m === 'orbit';
    if (m !== 'orbit') {
      syncAnglesFromCamera();
      if (m === 'walk') {
        const ground = opts.getGroundY?.() ?? 0;
        camera.position.y = ground + (opts.eyeHeight ?? eyeHeightDefault);
      }
    }
  };

  const forward = new THREE.Vector3();
  const right = new THREE.Vector3();
  const move = new THREE.Vector3();

  const update = (dt: number) => {
    if (mode === 'orbit') return;
    const scale = Math.max(0.05, opts.getScale() || 1);
    // 上游：flySpeed 7 / fast 25（相对场景单位）；我们按模型对角线缩放
    // ★ 室内实测反馈：按 2.2×对角线太快（10m 房间≈25m/s，半秒冲出天花板）⇒ 调慢到 walk 0.35 / fly 0.7
    const base = (mode === 'walk' ? scale * 0.35 : scale * 0.7) * (shift ? 3 : 1);
    const step = base * Math.min(0.1, dt);

    camera.getWorldDirection(forward);
    right.crossVectors(forward, camera.up).normalize();
    move.set(0, 0, 0);
    if (keys.forward) move.add(forward);
    if (keys.back) move.sub(forward);
    if (keys.right) move.add(right);
    if (keys.left) move.sub(right);
    if (mode === 'fly') {
      if (keys.up) move.y += 1;
      if (keys.down) move.y -= 1;
    }
    if (move.lengthSq() > 0) {
      move.normalize().multiplyScalar(step);
      camera.position.add(move);
    }
    if (mode === 'walk') {
      const ground = opts.getGroundY?.() ?? 0;
      camera.position.y = ground + (opts.eyeHeight ?? eyeHeightDefault);
    }
  };

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);
  dom.addEventListener('pointerdown', onPointerDown, { passive: false });
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);
  dom.addEventListener('contextmenu', onContext);
  // 触摸时禁止浏览器默认滚动/缩放，否则拖拽会被当成页面滚动
  dom.style.touchAction = 'none';

  return {
    get mode() {
      return mode;
    },
    press: (action, on) => {
      if (mode === 'orbit') return;
      keys[action] = on;
    },
    setMode,
    update,
    keys: () => ({ ...keys, shift }),
    dispose: () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      dom.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      dom.removeEventListener('contextmenu', onContext);
    },
  } as CameraModes;
}

