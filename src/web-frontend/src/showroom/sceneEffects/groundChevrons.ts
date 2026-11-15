/**
 * groundChevrons —— 地面导航箭头（M5，2026-11-07）
 * ============================================================================
 * 参考帧 img_5：绿色安全通道上那排蓝色 V 形箭头，**贴地**、随通道拐弯、串成一条引导线。
 *
 * 复用既有巡航数据：`cruise.waypoints` 已经描述了一条路径，箭头只是把它"画在地上"，
 * 因此**不需要任何新编排入口**（作者本来就在排航点）。这也是先做它的原因。
 *
 * 实现取舍：
 *   · 一个 InstancedMesh（1 draw call）+ 程序化 Canvas 纹理，不逐箭头建 Mesh；
 *   · 贴地 y = 路径点 y + 2cm（防 z-fighting）；`depthWrite:false + renderOrder`
 *     让箭头不被点云深度问题坑到（3DGS 不写深度，见 panelSurfaceRenderer 的同款说明）；
 *   · 沿切线决定朝向（箭头必须指向前进方向，否则会误导人往反方向走）。
 *
 * 不做的：编辑器侧渲染（编辑器已有巡航管/航点标记，再叠箭头反而吵）。
 *
 * @date 2026-11-07
 */
import * as THREE from 'three';
import { buildCruiseSampler } from '@/utils/cruisePath';
import type { CruiseConfig } from '@/admin/modules/scene-composer/types';

/** 箭头间距（米）：1.6m 接近人行步幅视觉节奏，太密像斑马线、太疏断断续续 */
const SPACING_M = 1.6;
/** 单个箭头尺寸（米） */
const CHEVRON_W = 0.9;
const CHEVRON_L = 0.7;
/** 贴地抬升（米）：防与地面/点云 z-fighting */
const LIFT_M = 0.02;
/** 最多画多少个：护栏，防止超长航线生成上千实例拖慢首帧 */
const MAX_CHEVRONS = 260;

/** 程序化箭头纹理（V 形：两道 45° 斜杠），返回可复用的 CanvasTexture */
function chevronTexture(): THREE.CanvasTexture {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const g = c.getContext('2d')!;
  g.clearRect(0, 0, S, S);
  g.strokeStyle = '#5bc8ff';
  g.lineWidth = 16;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  // V 形：从上边两角向内下汇聚（纹理平面随后被摆平到地面）
  g.beginPath();
  g.moveTo(S * 0.22, S * 0.28);
  g.lineTo(S * 0.5, S * 0.66);
  g.lineTo(S * 0.78, S * 0.28);
  g.stroke();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

export interface GroundChevronsHandle {
  object: THREE.Object3D;
  count: number;
  dispose: () => void;
}

/**
 * 由巡航配置生成地面箭头。航点不足 2 个 / 非 path 模式 → 返回 null（不画）。
 * ★ 只在 `cruise.mode === 'path'` 时画：orbit 模式没有"路径"这个概念，
 *   硬画会把商家环绕路线也铺上箭头，属于伪造引导。
 */
export function createGroundChevrons(cruise: CruiseConfig | null | undefined): GroundChevronsHandle | null {
  if (!cruise || cruise.mode !== 'path') return null;
  const sampler = buildCruiseSampler(cruise);
  if (!sampler) return null;

  const total = sampler.length;
  if (!(total > 0.5)) return null;
  const count = Math.max(1, Math.min(MAX_CHEVRONS, Math.floor(total / SPACING_M)));
  const stepU = count > 1 ? 1 / count : 0;

  const geo = new THREE.PlaneGeometry(CHEVRON_W, CHEVRON_L);
  const mat = new THREE.MeshBasicMaterial({
    map: chevronTexture(),
    transparent: true,
    depthWrite: false,      // 与点云共存：不写深度，避免和 splat 抢深度
    depthTest: true,
    toneMapped: false,
    opacity: 0.9,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.name = 'ground-chevrons';
  mesh.frustumCulled = false;   // 沿路分布很散，整体剔除意义不大且容易误剔
  mesh.renderOrder = 990;

  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const flat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3(1, 1, 1);

  for (let i = 0; i < count; i += 1) {
    const u = (i + 0.5) * stepU;
    const pose = sampler.sampleAt(u);
    pos.set(pose.position.x, pose.position.y + LIFT_M, pose.position.z);
    // 朝向 = 前进方向在地面上的投影
    const dx = pose.target.x - pose.position.x;
    const dz = pose.target.z - pose.position.z;
    const yaw = Math.atan2(dx, dz);
    // 先摆平（绕 X -90°），再绕世界 Y 转 yaw，顺序不能反
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw).multiply(flat);
    m.compose(pos, q, scl);
    mesh.setMatrixAt(i, m);
  }
  mesh.instanceMatrix.needsUpdate = true;

  return {
    object: mesh,
    count,
    dispose: () => {
      geo.dispose();
      mat.map?.dispose();
      mat.dispose();
      mesh.dispose();
    },
  };
}
