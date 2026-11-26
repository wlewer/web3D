// 遮挡代理：**纯 CPU 射线体，不参与任何 GPU 光栅**。
// 为什么不能用"只写深度的隐形几何"：实测 colorWrite:false + depthWrite:true 会让 splat 被
// depthTest 掉，在模型身上挖出一个与代理投影等大的矩形黑洞（留档：shots/proxy-depthwrite-hole.png）。
// 而面板本身是 depthTest:false，也不会被这份深度挡住，所以 depthWrite 只有副作用没有收益；
// 遮挡判定全部走 panel3d._applyOcclusion 的射线投票。
// 代理尺寸用包围盒比例表达，模型换尺度/重训练不用重标。
import * as THREE from 'three';

const _ray = new THREE.Raycaster();
const _ndc = new THREE.Vector2();

const RAYCAST_ONLY = new THREE.MeshBasicMaterial({
  colorWrite: false,
  depthWrite: false,
  depthTest: false,
  transparent: false,
  side: THREE.DoubleSide,
});

export function buildOccluders(list, bbox) {
  const group = new THREE.Group();
  group.name = 'occluders';
  const min = bbox.min;
  const size = bbox.max.clone().sub(bbox.min);
  const at = (c) => new THREE.Vector3(min.x + (c.u ?? 0.5) * size.x, min.y + (c.v ?? 0.5) * size.y, min.z + (c.w ?? 0.5) * size.z);

  for (const c of list || []) {
    let geo = null;
    if (c.kind === 'box') {
      geo = new THREE.BoxGeometry((c.size?.u ?? 0.2) * size.x, (c.size?.v ?? 0.2) * size.y, (c.size?.w ?? 0.2) * size.z);
    } else if (c.kind === 'plane') {
      geo = new THREE.PlaneGeometry((c.size?.u ?? 0.5) * size.x, (c.size?.v ?? 0.5) * size.y);
    } else if (c.kind === 'cyl') {
      geo = new THREE.CylinderGeometry((c.size?.u ?? 0.1) * size.x, (c.size?.w ?? 0.1) * size.z, (c.size?.v ?? 0.5) * size.y, 16, 1, true);
    }
    if (!geo) continue;
    const m = new THREE.Mesh(geo, RAYCAST_ONLY);
    m.position.copy(at(c.center || {}));
    if (c.rotY) m.rotation.y = c.rotY;
    if (c.rotX) m.rotation.x = c.rotX;
    m.frustumCulled = true;
    group.add(m);
  }
  return group;
}

/**
 * 射线打代理面，返回世界命中点 + **真实平面法线**。
 * 为什么需要：3DGS 的 SplatMesh 没有可射线三角几何，viewer.pickPoint 只能退化到包围球/包围盒，
 *   得到的"法线"是球面法线——贴墙展签的朝向等于在猜。代理盒与模型体量吻合，
 *   命中它的面就给出该墙/塔身的平面法线，运营点一下即得到可用锚点+朝向。
 * @param {THREE.Group} group buildOccluders() 的产物（挂进场景或临时脱离均可，需已有世界矩阵）
 * @param {number} nx 相对渲染区左上角的归一化横坐标 0–1
 * @param {number} ny 归一化纵坐标 0–1（向下为正，与 DOM clientY 同向）
 * @returns {{position: THREE.Vector3, normal: THREE.Vector3}|null}
 */
export function pickOccluderSurface(group, nx, ny, camera) {
  if (!group || !camera) return null;
  _ndc.set(nx * 2 - 1, -(ny * 2 - 1));
  _ray.setFromCamera(_ndc, camera);
  const hits = _ray.intersectObjects(group.children, false);
  if (!hits.length) return null;
  const h = hits[0];
  if (!h.face) return null; // 拿不到面法线就交回上层兜底，不要写一个错朝向进标注
  return {
    position: h.point.clone(),
    normal: h.face.normal.clone().transformDirection(h.object.matrixWorld).normalize(),
  };
}
