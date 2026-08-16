/**
 * 数字联动（Twin Dashboard）领域类型
 * 单一真源：图层、模型源、相机状态
 */

export interface TwinModelSource {
  /** 模型唯一标识 */
  id: string;
  /** 显示名称 */
  name: string;
  /** 资源地址 */
  url: string;
  /** 格式：ply | sog | spz | splat */
  format: 'ply' | 'sog' | 'spz' | 'splat';
  /** 是否可见 */
  visible: boolean;
  /** 局部变换（世界坐标系，米） */
  transform?: TwinTransform;
  /** 颜色/透明度覆盖（可选） */
  tint?: [number, number, number, number];
}

export interface TwinTransform {
  position: [number, number, number];
  rotation: [number, number, number, number]; // quaternion x,y,z,w
  scale: [number, number, number];
}

export interface TwinLayer {
  id: string;
  name: string;
  modelIds: string[];
  visible: boolean;
  locked?: boolean;
}

export interface TwinCameraState {
  position: [number, number, number];
  target: [number, number, number];
  up: [number, number, number];
  fov: number;
  timestamp: number;
}

export interface TwinSceneState {
  models: TwinModelSource[];
  layers: TwinLayer[];
  camera: TwinCameraState | null;
}

export interface SplatLoadResult {
  /** splat-transform DataTable */
  dataTable: import('@playcanvas/splat-transform').DataTable;
  format: TwinModelSource['format'];
  /** 原始字节数（估算） */
  byteSize: number;
}

export type CameraSyncDirection = 'outbound' | 'inbound' | 'bidirectional';
