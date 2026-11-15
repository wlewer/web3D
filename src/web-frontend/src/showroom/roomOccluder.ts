/**
 * roomOccluder —— 空间遮挡壳（2026-09-21）
 * ============================================================================
 * 解决的问题：3DGS 点云**不写深度缓冲**（Spark/各引擎通病）→ 站在房间外看，
 * 屋内的面板/海报/视频屏/展签会"穿墙"可见（用户实测：画板 5 场景从外看一排面板悬在空中）。
 *
 * 方案：按底模包围盒生成一个**隐形盒子壳**（colorWrite:false 只写深度）：
 *   · 壳面比面板/点云更靠近相机的部分 → 深度测试挡住它们（墙外视角屋内内容被墙挡住）
 *   · 屋内正常视角：壳面都在内容后方 → 零影响
 *   · 不写颜色：视觉上完全隐形，不改变底模外观
 *
 * 已知边界（诚实声明）：
 *   · DOM 投影类标记（编号热点胶囊）在 WebGL 之外，不受壳影响——它们有自己的可见性逻辑
 *   · 从墙外看底模点云本身依旧"破"（点云不写深度，墙自己也挡不住墙）——这是采集物本性，
 *     需要兜外观时关闭开关即可（编辑器 ⚙️ 设置；展厅默认开）
 * @date 2026-09-21
 */
import * as THREE from 'three';

/** 包围盒有效下限：过小（退化/高斯族无包围盒）不生成壳 */
const MIN_SIZE_M = 0.5;

/** 生成遮挡壳；包围盒不可用返回 null（调用方跳过，维持现状） */
export function createRoomOccluder(box: THREE.Box3): THREE.Mesh | null {
  const size = box.getSize(new THREE.Vector3());
  if (!Number.isFinite(size.x) || Math.min(size.x, size.y, size.z) < MIN_SIZE_M) return null;
  const center = box.getCenter(new THREE.Vector3());
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(size.x, size.y, size.z),
    new THREE.MeshBasicMaterial({
      // 隐形：不写颜色、只写深度；双面——无论相机在盒内/盒外，视线穿过的壳面都会挡住更远的内容
      colorWrite: false,
      depthWrite: true,
      side: THREE.DoubleSide,
    }),
  );
  mesh.name = 'room-occluder-shell';
  mesh.renderOrder = -10;   // 最先渲染：先写深度，后续一切 depthTest 的内容都受它约束
  mesh.position.copy(center);
  return mesh;
}

/** 从场景移除并释放（宿主 effect cleanup 共用） */
export function removeRoomOccluder(scene: THREE.Scene, shell: THREE.Mesh | null): void {
  if (!shell) return;
  scene.remove(shell);
  shell.geometry.dispose();
  (shell.material as THREE.Material).dispose();
}
