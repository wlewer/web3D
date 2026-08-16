/**
 * 相机同步 hook
 * 支持三种模式：
 * - outbound：把 PlayCanvas 相机位置通过 postMessage 发送给父窗口
 * - inbound：监听父窗口 postMessage 并更新相机
 * - bidirectional：双向同步
 */
import { useEffect, useRef, useCallback } from 'react';
import { Vec3, Entity, Application } from 'playcanvas';
import type { TwinCameraState, CameraSyncDirection } from '../types/twin.types';

const MESSAGE_TYPE = 'twin:camera-sync';

export interface UseCameraSyncOptions {
  app: Application | null;
  cameraEntity: Entity | null;
  direction?: CameraSyncDirection;
  /** 发送节流间隔（ms） */
  throttleMs?: number;
  /** 外部相机更新回调 */
  onCameraUpdate?: (state: TwinCameraState) => void;
}

export function useCameraSync(options: UseCameraSyncOptions): {
  /** 手动把当前相机状态广播出去 */
  broadcastCamera: () => void;
  /** 根据外部状态设置相机 */
  applyCameraState: (state: TwinCameraState) => void;
} {
  const { app, cameraEntity, direction = 'outbound', throttleMs = 100, onCameraUpdate } = options;
  const lastSendRef = useRef<number>(0);
  const pendingRef = useRef<TwinCameraState | null>(null);

  const readCameraState = useCallback((): TwinCameraState | null => {
    if (!cameraEntity) return null;
    const pos = cameraEntity.getPosition();
    const rot = cameraEntity.getRotation();
    // target = position + forward(rotation)
    const forward = new Vec3(0, 0, -1);
    rot.transformVector(forward, forward);
    const target = new Vec3().add2(pos, forward);
    const up = new Vec3(0, 1, 0);
    rot.transformVector(up, up);
    const fov = (cameraEntity.camera as any)?.fov ?? 45;
    return {
      position: [pos.x, pos.y, pos.z],
      target: [target.x, target.y, target.z],
      up: [up.x, up.y, up.z],
      fov,
      timestamp: Date.now(),
    };
  }, [cameraEntity]);

  const applyCameraState = useCallback((state: TwinCameraState) => {
    if (!cameraEntity) return;
    const [px, py, pz] = state.position;
    const [tx, ty, tz] = state.target;
    const [ux, uy, uz] = state.up;
    cameraEntity.setPosition(px, py, pz);
    cameraEntity.lookAt(new Vec3(tx, ty, tz), new Vec3(ux, uy, uz));
    if (state.fov && cameraEntity.camera) {
      (cameraEntity.camera as any).fov = state.fov;
    }
  }, [cameraEntity]);

  const sendState = useCallback((state: TwinCameraState) => {
    try {
      window.parent.postMessage({ type: MESSAGE_TYPE, payload: state }, '*');
      onCameraUpdate?.(state);
    } catch {
      // ignore cross-origin restrictions
    }
  }, [onCameraUpdate]);

  const broadcastCamera = useCallback(() => {
    const state = readCameraState();
    if (state) sendState(state);
  }, [readCameraState, sendState]);

  // outbound / bidirectional：监听 PlayCanvas 更新事件并 postMessage
  useEffect(() => {
    if (!app || !cameraEntity) return;
    if (direction !== 'outbound' && direction !== 'bidirectional') return;

    const handler = () => {
      const now = Date.now();
      if (now - lastSendRef.current < throttleMs) {
        if (!pendingRef.current) {
          pendingRef.current = readCameraState();
          setTimeout(() => {
            if (pendingRef.current) {
              sendState(pendingRef.current);
              pendingRef.current = null;
              lastSendRef.current = Date.now();
            }
          }, throttleMs - (now - lastSendRef.current));
        }
        return;
      }
      const state = readCameraState();
      if (state) {
        sendState(state);
        lastSendRef.current = now;
      }
    };

    app.on('update', handler);
    return () => {
      app.off('update', handler);
    };
  }, [app, cameraEntity, direction, throttleMs, readCameraState, sendState]);

  // inbound / bidirectional：监听父窗口 postMessage
  useEffect(() => {
    if (direction !== 'inbound' && direction !== 'bidirectional') return;

    const handler = (event: MessageEvent) => {
      if (event.data?.type !== MESSAGE_TYPE) return;
      const payload: TwinCameraState | undefined = event.data?.payload;
      if (!payload) return;
      applyCameraState(payload);
      onCameraUpdate?.(payload);
    };

    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, [direction, applyCameraState, onCameraUpdate]);

  return { broadcastCamera, applyCameraState };
}
