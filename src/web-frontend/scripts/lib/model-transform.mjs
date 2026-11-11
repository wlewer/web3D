/**
 * 模型变换补偿：把 modelTransform 应用到"相机位姿"上
 * ---------------------------------------------------------------------------
 * 背景：官方 supersplat-viewer 1.29 **不读取**模型记录里的 modelTransform，
 *       而 `camera_params` 是在**应用变换后**的画面里保存的 ⇒ 直接用会让画面倾斜/错位。
 * 做法：把模型变换 R（Euler XYZ，弧度）× scale + position 预乘到相机 eye/target 上。
 *
 * @param {{eye:number[],target:number[],fov:number}} pose
 * @param {{rotation?:number[],position?:number[],scale?:number}|null} mt
 * @returns {boolean} 是否应用了变换
 */
export function applyModelTransform(pose, mt) {
  if (!mt || !Array.isArray(mt.rotation)) return false;
  const [rx, ry, rz] = mt.rotation;
  if (![rx, ry, rz].every((v) => Math.abs(v) < 1e-6)) {
    // 计算 R = Rz * Ry * Rx
    const cx = Math.cos(rx), sx = Math.sin(rx);
    const cy = Math.cos(ry), sy = Math.sin(ry);
    const cz = Math.cos(rz), sz = Math.sin(rz);
    const R = [
      [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx],
      [sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx],
      [-sy, cy * sx, cy * cx],
    ];
    const sc = Number(mt.scale ?? 1) || 1;
    const off = Array.isArray(mt.position) ? mt.position : [0, 0, 0];
    const toWorld = (v) => {
      const s = [v[0] * sc, v[1] * sc, v[2] * sc];
      return [
        R[0][0] * s[0] + R[0][1] * s[1] + R[0][2] * s[2] + off[0],
        R[1][0] * s[0] + R[1][1] * s[1] + R[1][2] * s[2] + off[1],
        R[2][0] * s[0] + R[2][1] * s[1] + R[2][2] * s[2] + off[2],
      ];
    };
    pose.eye = toWorld(pose.eye);
    pose.target = toWorld(pose.target);
    return true;
  }
  // 纯平移/缩放
  const sc = Number(mt.scale ?? 1) || 1;
  const off = Array.isArray(mt.position) ? mt.position : [0, 0, 0];
  if (sc !== 1 || off.some((v) => Math.abs(v) > 1e-6)) {
    const toWorld = (v) => [v[0] * sc + off[0], v[1] * sc + off[1], v[2] * sc + off[2]];
    pose.eye = toWorld(pose.eye);
    pose.target = toWorld(pose.target);
    return true;
  }
  return false;
}
