/**
 * useHotspotProjection —— 每帧把 3D 热点锚点投影为屏幕坐标
 *
 * 用途：中栏画布上的编号胶囊（01…N）。前台运行态也是同一套算法
 * （规格 §6.1 渲染循环要点：每帧 project(world) 并按相机朝向决定可见性）。
 *
 * 世界坐标 = M_instance × anchor（anchor 存实例局部坐标 → 自动跟随摆放）。
 *
 * @date 2026-09-11
 */
import { useEffect, useRef, useState } from 'react';
import type React from 'react';
import * as THREE from 'three';
import type { Base3DViewerRef } from '@/components/3d/Base3DViewer';
import type { SceneInstance } from '../types';

export interface HotspotScreenPos {
  /** 相对容器左上角的像素坐标 */
  x: number;
  y: number;
  /** 是否在相机前方（否则不渲染） */
  visible: boolean;
}

interface Params {
  viewerRef: React.RefObject<Base3DViewerRef>;
  /** 承载 pin 的容器（提供尺寸基准） */
  containerRef: React.RefObject<HTMLElement>;
  instances: SceneInstance[];
  /**
   * ★ 实例世界矩阵真源（useSceneInstances.getMatrix，含资产基准 modelTransform 校正）。
   *   锚点采集走 worldToLocal（完整矩阵逆变换），投影必须用同一矩阵正变换——
   *   否则带倒立校正等 modelTransform 的模型，标注会明显偏位（2026-09-12 实测翻车）。
   *   未提供时回退按 transform 手算（仅对无 modelTransform 的模型等价）。
   */
  getMatrix?: (instanceId: string) => THREE.Matrix4 | null;
  /** 总开关（切到属性面板等场景可暂停投影省电） */
  enabled?: boolean;
}

export function useHotspotProjection({ viewerRef, containerRef, instances, getMatrix, enabled = true }: Params) {
  const [positions, setPositions] = useState<Record<string, HotspotScreenPos>>({});
  // getMatrix 每次渲染都是新引用 → 存 ref，避免 raf 循环因 effect 重跑而反复重启
  const getMatrixRef = useRef(getMatrix);
  getMatrixRef.current = getMatrix;

  useEffect(() => {
    if (!enabled) return;
    let raf = 0;
    const v = new THREE.Vector3();
    let last: Record<string, HotspotScreenPos> = {};
    // ★ 性能闸（2026-09-30「编排器卡」治理之一）：该循环此前无条件 60fps 跑
    //   getBoundingClientRect（强制 layout）+ 逐实例矩阵投影——空闲时也在烧主线程。
    //   编排器画布同时挂着 4 个 rAF 循环（热点/面板/展签/动效），空闲开销叠加明显。
    //   ① 相机与视口都没变的帧直接跳过；② 有变化时限 ~30fps（DOM 胶囊无需渲染帧率）。
    let lastCamKey = '';
    let lastSizeKey = '';
    let lastRun = 0;

    const tick = () => {
      raf = requestAnimationFrame(tick);
      const viewer = viewerRef.current;
      const el = containerRef.current;
      const cam = viewer?.getCamera();
      if (!viewer || !el || !cam) return;

      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const p = cam.position;
      const q = cam.quaternion;
      const camKey = `${p.x.toFixed(4)},${p.y.toFixed(4)},${p.z.toFixed(4)}|`
        + `${q.x.toFixed(4)},${q.y.toFixed(4)},${q.z.toFixed(4)},${q.w.toFixed(4)}|`
        + `${(cam as THREE.PerspectiveCamera).fov ?? ''}|${(cam as THREE.OrthographicCamera).zoom ?? ''}`;
      const sizeKey = `${rect.width}x${rect.height}`;
      const now = performance.now();
      if (camKey === lastCamKey && sizeKey === lastSizeKey && (now - lastRun < 2000)) return;   // 空闲：完全跳过
      if (now - lastRun < 33) return;   // 变化中：30fps 上限
      lastRun = now;
      lastCamKey = camKey;
      lastSizeKey = sizeKey;

      const next: Record<string, HotspotScreenPos> = {};
      let dirty = false;

      for (const inst of instances) {
        if (!inst.hotspot) continue;
        // 局部锚点 → 世界坐标：优先用完整世界矩阵（含资产基准校正，与锚点采集同源）
        const m = getMatrixRef.current?.(inst.instanceId);
        if (m) {
          v.set(...inst.hotspot.anchor).applyMatrix4(m);
        } else {
          // 回退：按 transform 手算（统一缩放 → 欧拉旋转 → 平移）
          v.set(...inst.hotspot.anchor);
          const q = new THREE.Quaternion().setFromEuler(
            new THREE.Euler(
              (inst.transform.rotation[0] * Math.PI) / 180,
              (inst.transform.rotation[1] * Math.PI) / 180,
              (inst.transform.rotation[2] * Math.PI) / 180,
            ),
          );
          v.multiplyScalar(inst.transform.scale).applyQuaternion(q).add(new THREE.Vector3(...inst.transform.position));
        }

        const inFront = v.clone().sub(cam.position).dot(new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion)) > 0;
        v.project(cam);
        const x = (v.x * 0.5 + 0.5) * rect.width;
        const y = (-v.y * 0.5 + 0.5) * rect.height;
        const visible = inFront && v.z > -1 && v.z < 1;

        const prev = last[inst.instanceId];
        if (!prev || Math.abs(prev.x - x) > 0.5 || Math.abs(prev.y - y) > 0.5 || prev.visible !== visible) {
          dirty = true;
        }
        next[inst.instanceId] = { x, y, visible };
      }

      if (dirty || Object.keys(next).length !== Object.keys(last).length) {
        last = next;
        setPositions(next);
      }
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [viewerRef, containerRef, instances, enabled]);

  return positions;
}
