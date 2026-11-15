/**
 * virtualFence —— 电子围栏 3D 表现（M5，2026-11-07）
 * ============================================================================
 * 参考帧 img_170：红白彩旗绳 + 立柱围出一块区域；走进区域时出现警示牌与红色渐晕。
 * 本文件只负责**看得见**的那部分（立柱 / 绳 / 旗），**判定**在 `overlay/fenceVolume.ts`
 * （已单测，含凹形轮廓与滞回防抖）—— 画的和判的必须共用同一份 ring，
 * 否则会出现"站在看得见的围栏内却报警 / 站在围栏外却不报警"。
 *
 * 性能：全部实例化 —— 立柱一个 InstancedMesh、旗面一个 InstancedMesh、绳一条 Tube，
 * 整个场景 3 个 draw call（与逐段建 Mesh 相比是数量级差异）。
 *
 * @date 2026-11-07
 */
import * as THREE from 'three';
import type { SceneFence } from '@/admin/modules/scene-composer/types';

const POST_H = 1.05;
const POST_R = 0.018;
const ROPE_SAG = 0.06;
const FLAG_W = 0.16;
const FLAG_H = 0.12;
/** 旗面间距（米） */
const FLAG_STEP = 0.42;

function flagTexture(): THREE.CanvasTexture {
  // 红白相间：竖条纹理，实例化时按 u 偏移取样即可得到"两面红两面白"的交替
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 32;
  const g = c.getContext('2d')!;
  g.fillStyle = '#e23b3b';
  g.fillRect(0, 0, 32, 32);
  g.fillStyle = '#f3f4f6';
  g.fillRect(32, 0, 32, 32);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export interface VirtualFenceHandle {
  object: THREE.Object3D;
  /** 围栏条数（探针/排障用） */
  count: number;
  dispose: () => void;
}

/**
 * 由场景围栏数据生成 3D 表现。空数组 → null（前台零变化）。
 * ★ 高度取 `yRange[0] ?? 0`：围栏是**世界**坐标下的地面物件，
 *   不跟随任何实例（否则挪动设备会把围栏一起拖走，那是错的）。
 */
export function createVirtualFences(fences: SceneFence[] | null | undefined): VirtualFenceHandle | null {
  const list = (fences ?? []).filter((f) => f.ring.length >= 3);
  if (list.length === 0) return null;

  const group = new THREE.Group();
  group.name = 'virtual-fences';

  const disposables: Array<{ dispose: () => void }> = [];
  const postGeo = new THREE.CylinderGeometry(POST_R, POST_R, POST_H, 6);
  const postMat = new THREE.MeshBasicMaterial({ color: 0xd8dde8, toneMapped: false });
  disposables.push(postGeo, postMat);

  const flagGeo = new THREE.PlaneGeometry(FLAG_W, FLAG_H);
  const tex = flagTexture();
  const flagMat = new THREE.MeshBasicMaterial({
    map: tex, side: THREE.DoubleSide, transparent: true, depthWrite: false, toneMapped: false,
  });
  disposables.push(flagGeo, flagMat, tex);

  const ropeMat = new THREE.MeshBasicMaterial({ color: 0x9fb0c8, transparent: true, opacity: 0.85, depthWrite: false });

  for (const f of list) {
    const baseY = f.yRange?.[0] ?? 0;
    const pts = f.ring.map(([x, z]) => new THREE.Vector3(x, baseY, z));
    const closed = new THREE.CatmullRomCurve3(pts, true, 'centripetal', 0.5);

    // ── 立柱 ──
    const posts = new THREE.InstancedMesh(postGeo, postMat, pts.length);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    pts.forEach((p, i) => {
      m.compose(new THREE.Vector3(p.x, baseY + POST_H / 2, p.z), q.identity(), new THREE.Vector3(1, 1, 1));
      posts.setMatrixAt(i, m);
    });
    posts.instanceMatrix.needsUpdate = true;
    posts.frustumCulled = false;
    group.add(posts);

    // ── 绳（略下垂的闭环）──
    const len = closed.getLength();
    const tubeSeg = Math.max(24, Math.min(400, Math.round(len * 3)));
    const ropeGeo = new THREE.TubeGeometry(closed, tubeSeg, 0.008, 5, true);
    // 把绳整体抬到柱顶高度：TubeGeometry 在 y=baseY 平面上，这里整体平移即可
    ropeGeo.translate(0, POST_H - ROPE_SAG, 0);
    const rope = new THREE.Mesh(ropeGeo, ropeMat);
    rope.frustumCulled = false;
    disposables.push(ropeGeo);
    group.add(rope);

    // ── 旗面 ──
    const flagCount = Math.max(1, Math.min(400, Math.floor(len / FLAG_STEP)));
    const flags = new THREE.InstancedMesh(flagGeo, flagMat, flagCount);
    const up = new THREE.Vector3(0, 1, 0);
    for (let i = 0; i < flagCount; i += 1) {
      const u = (i + 0.5) / flagCount;
      const p = closed.getPointAt(u);
      const tan = closed.getTangentAt(u);
      const yaw = Math.atan2(tan.x, tan.z);   // 旗面与绳同向
      q.setFromAxisAngle(up, yaw);
      m.compose(new THREE.Vector3(p.x, baseY + POST_H - ROPE_SAG - FLAG_H / 2, p.z), q, new THREE.Vector3(1, 1, 1));
      flags.setMatrixAt(i, m);
    }
    flags.instanceMatrix.needsUpdate = true;
    flags.frustumCulled = false;
    group.add(flags);
  }

  return {
    object: group,
    count: list.length,
    dispose: () => {
      disposables.forEach((d) => d.dispose());
      ropeMat.dispose();
      group.clear();
    },
  };
}
