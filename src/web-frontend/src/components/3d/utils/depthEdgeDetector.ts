import * as THREE from 'three';

/**
 * ★★ 屏幕空间深度边缘检测（视角无关轮廓，2026-09-25）
 *
 * 本模块从 pointCloudSkeleton.ts 拆出（2026-09-25）：算法只依赖 THREE 矩阵，
 * 与骨架解析管线无关，拆出后可独立单测、独立做性能剖析。
 *
 * 为什么需要它：StructureIndex 的「XZ 列高差」是**世界空间**判定，依赖垂直落差。
 * 航拍俯视机位下楼顶与地面在屏幕上的深度差被压扁，列高再准也投不出可读轮廓
 * ——实测港科大 SOG 剪影期就是「密点铺满」而非「体块描边」。
 *
 * 做法（经典 depth-discontinuity silhouette，适配点云）：
 *   1) 把参与点按相机深度填进降采样屏幕格，每格只留**最小深度**（近表面）；
 *   2) 邻域（R=2 格）扫描：找出「最大落差」方向，与**其余方向的均值**比；
 *   3) 最大落差 > 其余均值 × 3.5，且超过绝对下限 → **靠相机更近的那一格**标为边缘
 *      （近侧表面压在背景前 → 那一圈正是建筑朝向观察者的轮廓线）；
 *   4) 回写逐点 out[]，由 skeleton 融合进边缘样式（亮而大）。
 *
 * ★★ 判据为什么是「局部比值」而不是「全局阈值」（2026-09-25 实测推翻了全局阈值）：
 *   早先写死「阈值 = 邻格深度差 P75 × K」。放进真实体块场景一量就发现路走不通：
 *      · 地面是斜平面，它**自身的透视梯度**已经是 P90 = 18.3；
 *      · 而楼高 12、相机仰角 32° 时，屋顶与地面的真实深度落差只有 6.3
 *        （落差 ≈ 楼高 × sin(相机仰角)，视角越低越小）。
 *    两者差 3 倍之内 → 全局阈值压到 6.3 以下就满屏轮廓，压到 6.3 以上一条边都勾不出。
 *   改成局部比值后（平地基线实测 P50≈2.05 / max≈2.66，体块处 P99≈15.9），
 *   分离度立刻拉开，且纯地面误判为 0 —— 判据是「落差相对周围梯度是否离群」，
 *   天然尺度无关，斜平面自己就免疫。
 *
 * 结果只与「相机 + 已上屏点」有关，任何机位都成立；相机不动时结果稳定。
 */
const DEPTH_EDGE_GRID = 320;   // 屏幕格分辨率（1280 宽下每格约 4px）
const DEPTH_EDGE_RATIO = 3.5;  // 判据：最大落差 > 其余方向均值 × 此倍率（实测平地基线 2.66）
const DEPTH_EDGE_ABS = 0.005;  // 绝对下限（×场景尺度）：退化数据（如纯平面）防过度敏感
const DEPTH_EDGE_MIN = 1e-4;   // 退化保护：跨度过小时也别判成全边缘
const DEPTH_EDGE_RING = 8;     // 邻域有效格下限：样本太少时比值统计不可靠
/**
 * 邻域半径 R=2 格（而非 1 格）：格要细才能分辨小结构，但格细了直接邻格常常是空的
 * （骨架期点少），1 格邻域会「无数据可比」→ 轮廓断成虚线。半径 2 让稀疏处也能命中。
 */
const DEPTH_EDGE_R = 2;
const EDGE_DIRS_RING: readonly [number, number][] = buildEdgeDirs();

function buildEdgeDirs(): [number, number][] {
  const out: [number, number][] = [];
  for (let dy = -DEPTH_EDGE_R; dy <= DEPTH_EDGE_R; dy += 1) {
    for (let dx = -DEPTH_EDGE_R; dx <= DEPTH_EDGE_R; dx += 1) {
      if (dx === 0 && dy === 0) continue;
      out.push([dx, dy]);
    }
  }
  return out;
}
export const DEPTH_EDGE_INTERVAL = 240; // 调用方节流基准（ms）

export class DepthEdgeDetector {
  /** 逐点判定结果（长度 = cap，与 scan 的 count 对齐） */
  readonly out: Uint8Array;
  /** 上一轮判出的边缘点数（诊断用） */
  edgeCount = 0;

  /** 当前格分辨率（随点数自适应：格数≈√(点数/4)，保证每格有几个点、邻域不空） */
  private g = DEPTH_EDGE_GRID;
  private depth = new Float32Array(DEPTH_EDGE_GRID * DEPTH_EDGE_GRID);
  private edge = new Uint8Array(DEPTH_EDGE_GRID * DEPTH_EDGE_GRID);
  private readonly ptCell: Int32Array;

  constructor(cap: number) {
    const n = Math.max(1, cap | 0);
    this.out = new Uint8Array(n);
    this.ptCell = new Int32Array(n);
  }

  /**
   * 对前 count 个点做一次屏幕空间深度边缘扫描。
   * @param pos 世界坐标 xyz 连续数组
   * @param idx 非 null 时第 k 个参与点的全局下标取 idx[k]（SOG 显示索引表）
   * @param mView camera.matrixWorldInverse
   * @param mProj camera.projectionMatrix
   * @param sceneScale 场景尺度（密集盒对角线）：阈值绝对下限，尺度自适应防过度敏感
   *
   * ★ 本方法**恒定全量重算**，不接受「增量叠加」开关（2026-09-25 实测定论）：
   *   曾经留过 `reset=false` 增量模式，实际从未被启用（两处调用方都不传）；更关键的是
   *   **增量在本架构下不成立**——即使只投影新增点，末尾 `out[]` 回填仍必须遍历全部参与点，
   *   而相机一动深度图就得重铺；省不掉任何 O(n)。实测成本随点数线性增长
   *   （1 万点 1.21ms / 10 万 6.74ms / 50 万 29.3ms / 150 万 61.2ms），
   *   所以真正的收缩手段是**调用侧按 revealed 自适应降频**（见 refreshDepthEdges 的间隔策略），
   *   而不是这里加增量开关。留着只会让人以为「已支持增量」而误用。
   */
  scan(
    pos: Float32Array,
    idx: Uint32Array | null,
    count: number,
    mView: THREE.Matrix4,
    mProj: THREE.Matrix4,
    sceneScale = 0,
  ): void {
    const n = Math.min(Math.max(0, count | 0), this.out.length);
    const G = this.grow(n);
    const depth = this.depth;
    const edge = this.edge;
    depth.fill(Infinity);
    const v = mView.elements;
    const p = mProj.elements;
    let valid = 0;

    for (let k = 0; k < n; k += 1) {
      const g = idx ? idx[k] : k;
      const x = pos[g * 3];
      const y = pos[g * 3 + 1];
      const z = pos[g * 3 + 2];
      const vx = v[0] * x + v[4] * y + v[8] * z + v[12];
      const vy = v[1] * x + v[5] * y + v[9] * z + v[13];
      const vz = v[2] * x + v[6] * y + v[10] * z + v[14];
      const d = -vz;                       // 相机空间深度（>0）
      const cw = p[3] * vx + p[7] * vy + p[11] * vz + p[15];
      if (!(d > 0) || cw <= 0) { this.ptCell[k] = -1; continue; }  // 相机后方 / 裁剪外
      const nx = (p[0] * vx + p[4] * vy + p[8] * vz + p[12]) / cw;
      const ny = (p[1] * vx + p[5] * vy + p[9] * vz + p[13]) / cw;
      const gx = Math.floor((nx * 0.5 + 0.5) * G);
      const gy = Math.floor((ny * 0.5 + 0.5) * G);
      if (gx < 0 || gx >= G || gy < 0 || gy >= G) { this.ptCell[k] = -1; continue; }
      const ci = gy * G + gx;
      if (d < depth[ci]) depth[ci] = d;    // 每格留最近表面
      this.ptCell[k] = ci;
      valid += 1;
    }
    if (valid === 0) {
      this.edge.fill(0);
      this.edgeCount = 0;
      return;
    }

    edge.fill(0);
    const dirs = EDGE_DIRS_RING;
    const floor = Math.max(sceneScale * DEPTH_EDGE_ABS, DEPTH_EDGE_MIN);
    for (let gy = 0; gy < G; gy += 1) {
      const row = gy * G;
      for (let gx = 0; gx < G; gx += 1) {
        const ci = row + gx;
        const d0 = depth[ci];
        if (!Number.isFinite(d0)) continue;
        // 邻域统计：最大落差 maxv（带方向 argmax）+ 其余方向均值
        //   —— 平地各方向梯度接近（比值基线 ≈2.7），体块棱线只有一个方向突出（比值 ≈15+）
        let sum = 0;
        let cnt = 0;
        let maxv = 0;
        let argmax = -1;
        for (let d = 0; d < dirs.length; d += 1) {
          const nx2 = gx + dirs[d][0];
          const ny2 = gy + dirs[d][1];
          if (nx2 < 0 || nx2 >= G || ny2 < 0 || ny2 >= G) continue;
          const cn = ny2 * G + nx2;
          const dn = depth[cn];
          if (!Number.isFinite(dn)) continue;
          const ad = Math.abs(d0 - dn);
          sum += ad;
          cnt += 1;
          if (ad > maxv) {
            maxv = ad;
            argmax = cn;
          }
        }
        if (cnt < DEPTH_EDGE_RING || argmax < 0) continue;
        const meanEx = (sum - maxv) / (cnt - 1);
        if (!(maxv > floor) || !(maxv > DEPTH_EDGE_RATIO * meanEx)) continue;
        // ★ 勾在**靠相机更近**的那一侧表面上（近侧表面压在前 → 那圈才是朝向观察者的轮廓线）。
        //   别标成远侧：远侧那圈本来就被物体挡住，画了只会让轮廓变粗一倍、
        //   还会把紧贴物体一圈的地面一起点亮（实测误判 2.6%）。
        if (depth[argmax] < d0) edge[argmax] = 1;
        else edge[ci] = 1;
      }
    }

    const out = this.out;
    let ec = 0;
    for (let k = 0; k < n; k += 1) {
      const ci = this.ptCell[k];
      if (ci < 0) { out[k] = 0; continue; }
      const e = edge[ci] ? 1 : 0;
      out[k] = e;
      ec += e;
    }
    this.edgeCount = ec;
  }

  /**
   * 格分辨率随参与点数自适应：格数 ≈ √(点数/4)。
   * 固定 320² 在 1 万点时会「每格 <1 点」→ 邻格全空，深度突变无从比较；
   * 反过来在 500 点时 320² 也是空场。自适应后每格稳定有几个点，轮廓线不断。
   */
  private grow(n: number): number {
    // ★★ 系数是 1/4 而不是 ×8（2026-09-25 实测纠正）：
    //   G = √(8n) 意味着「每格只有 1/8 个点」——深度图 87% 是空的，
    //   24 格邻域平均只摊到 3 个有效格，「最大落差 vs 其余均值」根本统计不出来，
    //   轮廓断成散点（表现为边界检出率 50%）。
    //   G = √(n/4) 才是「每格 4 个点」：邻域 ~12 个有效格，比值判据站得住；
    //   同时格又足够细（10 万点约 160²≈每格 8px），小结构仍分辨得出。
    const want = Math.max(32, Math.min(DEPTH_EDGE_GRID, Math.round(Math.sqrt(n / 4))));
    if (want !== this.g) {
      this.g = want;
      this.depth = new Float32Array(want * want);
      this.edge = new Uint8Array(want * want);
    }
    return this.g;
  }
}
