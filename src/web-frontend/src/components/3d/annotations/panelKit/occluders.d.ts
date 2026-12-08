/** occluders.js 的类型声明（实现是框架无关 JS，demo 与 app 共用同一份射线体构造） */
import type * as THREE from 'three';

export interface OccluderSpec {
  kind: 'box' | 'plane' | 'cyl' | string;
  center?: { u?: number; v?: number; w?: number };
  size?: { u?: number; v?: number; w?: number };
  rotY?: number;
  rotX?: number;
}

export declare function buildOccluders(list: OccluderSpec[] | null | undefined, bbox: THREE.Box3): THREE.Group;

export declare function pickOccluderSurface(
  group: THREE.Group | null,
  nx: number,
  ny: number,
  camera: THREE.Camera | null
): { position: THREE.Vector3; normal: THREE.Vector3 } | null;
