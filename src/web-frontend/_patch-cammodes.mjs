import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/cameraModes.ts";
let s = readFileSync(p, "utf8");

// 1) 暴露 press()：给 HUD 上的方向按钮（触摸设备没有键盘也能走）
s = s.replace(
`  /** 当前按键状态（HUD/测试可读） */
  keys(): Record<string, boolean>;`,
`  /** 当前按键状态（HUD/测试可读） */
  keys(): Record<string, boolean>;
  /** 外部按下/抬起某个动作（HUD 方向键用；触摸设备没有键盘也能移动） */
  press(action: 'forward' | 'left' | 'back' | 'right' | 'up' | 'down', on: boolean): void;`
);

// 2) 鼠标事件 → 指针事件（鼠标/触摸/笔统一）
s = s.replace(
`  const onMouseDown = (e: MouseEvent) => {
    if (mode === 'orbit') return;
    if (e.button !== 0 && e.button !== 2) return;
    looking = true;
    lastX = e.clientX;
    lastY = e.clientY;
    // 不用 pointer capture（鼠标事件没有 pointerId）：靠 window 上的 mousemove 追踪即可
  };
  const onMouseMove = (e: MouseEvent) => {
    if (!looking || mode === 'orbit') return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    const sens = 0.2; // 与上游 camera-look-around 一致的灵敏度量级
    yaw -= dx * sens * 0.01;
    pitch -= dy * sens * 0.01;
    pitch = Math.max(-Math.PI / 2 + 0.0001, Math.min(Math.PI / 2 - 0.0001, pitch)); // 上游限位 ±89.99°
    euler.set(pitch, yaw, 0, 'YXZ');
    camera.quaternion.setFromEuler(euler);
  };
  const onMouseUp = () => {
    looking = false;
  };`,
`  /**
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
  };`
);

// 3) 事件注册/注销改指针
s = s.replace(
`  dom.addEventListener('mousedown', onMouseDown);
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', onMouseUp);
  dom.addEventListener('contextmenu', onContext);`,
`  dom.addEventListener('pointerdown', onPointerDown, { passive: false });
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);
  dom.addEventListener('contextmenu', onContext);
  // 触摸时禁止浏览器默认滚动/缩放，否则拖拽会被当成页面滚动
  dom.style.touchAction = 'none';`
);
s = s.replace(
`      dom.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      dom.removeEventListener('contextmenu', onContext);`,
`      dom.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      dom.removeEventListener('contextmenu', onContext);`
);

// 4) press() 实现
s = s.replace(
`  return {
    get mode() {
      return mode;
    },`,
`  return {
    get mode() {
      return mode;
    },
    press: (action, on) => {
      if (mode === 'orbit') return;
      keys[action] = on;
    },`
);
writeFileSync(p, s);
console.log("cameraModes patched");
