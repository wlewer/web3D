/** worldPanelManager.js 的类型声明（实现是框架无关 JS，与 demo 共用同一套面板几何逻辑） */
import type * as THREE from 'three';

export interface SpatialProfileLike {
  realHeightMeters?: number | null;
  rotation?: number[] | null;
  occluders?: any[];
}

export interface WorldSyncContext {
  viewer: any;
  model: THREE.Object3D;
  camera: THREE.Camera;
  scene: THREE.Object3D;
  /** 米 / 渲染单位。没有标定时传 1，管理器会跳过遮挡判定而不是让面板消失 */
  mpu: number;
  profile?: SpatialProfileLike | null;
  toCard: (ann: any) => any;
  /**
   * 模型的**世界**包围盒，必须由调用方给：
   * Box3.setFromObject() 对 Spark 的 SplatMesh 返回空盒，代理尺寸会算成 0 且静默失效。
   */
  modelBox: THREE.Box3;
  /** 画布像素高度：可读性按"屏幕上占多少像素"判断，没有它就只能按米数瞎猜 */
  viewH?: number;
}

export declare class WorldPanelManager {
  /** 本帧挂载中的面板（annotationId → WorldPanel），供调试/验收读取 */
  panels: Map<string, any>;
  /** 遮挡代理体组（未标定时为 null） */
  occluderGroup: THREE.Group | null;
  /** 返回本帧由三维展签接管的标注 id 集合，调用方据此跳过对应的 DOM 卡片 */
  sync(cardAnns: any[], ctx: WorldSyncContext): Set<string>;
  dispose(): void;
}

export declare function defaultToCard(ann: any): any;
