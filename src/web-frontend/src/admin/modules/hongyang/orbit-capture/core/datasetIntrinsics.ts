// 数据集相机内参/视场：NeRF 的 camera_angle_x 是**水平** FOV，camera_angle_y 是垂直 FOV。
// 纯函数，ZIP 与探针共用，避免 16:9 下把垂直 FOV 写进 camera_angle_x 导致焦距错算。

export interface DatasetFov {
  /** 垂直 FOV 弧度（three.js PerspectiveCamera.fov） */
  vRad: number;
  /** 水平 FOV 弧度（camera_angle_x） */
  hRad: number;
  fx: number;
  fy: number;
  cx: number;
  cy: number;
  w: number;
  h: number;
}

/** 由垂直 FOV 与分辨率反推 COLMAP PINHOLE 内参 [fx,fy,cx,cy] */
export function pinholeIntrinsics(w: number, h: number, fovDeg: number): [number, number, number, number] {
  const vHalf = (fovDeg * Math.PI) / 360;
  const fy = h / 2 / Math.tan(vHalf);
  const hHalf = Math.atan(Math.tan(vHalf) * (w / h));
  const fx = w / 2 / Math.tan(hHalf);
  return [fx, fy, w / 2, h / 2];
}

export function datasetFov(fovDeg: number, w: number, h: number): DatasetFov {
  const vRad = (fovDeg * Math.PI) / 180;
  const hRad = 2 * Math.atan(Math.tan(vRad / 2) * (w / Math.max(1, h)));
  const [fx, fy, cx, cy] = pinholeIntrinsics(w, h, fovDeg);
  return { vRad, hRad, fx, fy, cx, cy, w, h };
}
