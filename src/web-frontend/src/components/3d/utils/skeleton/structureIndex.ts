/**
 * ★ 结构感知剪影三件套之「统计与去重」（2026-09-26 从 pointCloudSkeleton.ts 拆出）
 *
 * StructureIndex：XZ 列高度统计（256×256 网格，reservoir 式全局样本定标）——
 *   列高差 > 阈值的列是「结构柱」，其顶部点 = 屋脊/楼顶 → 边缘点。O(1)/点，无第二遍解码。
 * VoxelSet：剪影期 3D 体素去重/配额准入 → 表面均匀覆盖、消除窗口采样斑块。
 *
 * 纯计算模块（无 THREE / 无 DOM），可独立单测 —— 单测即行为规格说明书。
 */

/**
 * ★★ 结构感知剪影（2026-09-25「立体轮廓」定稿）：
 * 均匀抽样剪影在俯视大场景下读作「彩色糖霜」——屋顶/树冠/路面按真实点密度同权出现，
 * 眼睛读出颜色噪声、读不出几何。剪影的可读性来自【对比】：边缘（屋脊/楼顶/结构顶）亮而大，
 * 内部（平面/地面）暗而小 → 先见体块，填充时「先描边、再填肉」。
 *
 * 三件套（三个骨架类共用，SPZ 顺序单色骨架不参与）：
 * - StructureIndex：XZ 列高度统计（256×256 网格，reservoir 式全局样本定标）——
 *   列高差 > 阈值 的列是「结构柱」，其顶部点 = 屋脊/楼顶 → 边缘点。O(1)/点，无第二遍解码。
 * - VoxelSet：剪影期 3D 体素去重（每体素只留 1 个代表点）→ 表面均匀覆盖、消除窗口采样斑块。
 * - 着色器补丁：PointsMaterial 注入逐点 aPtSize/aPtShade（单 draw call 实现双层观感）。
 */
import * as THREE from 'three';
import { computeDenseBBox, denseBBoxWork } from './denseBBox';

/** 结构索引临时向量（本模块专用） */
const structVecTmp = new THREE.Vector3();

const STRUCT_GRID_N = 256;
/** 结构定标所需的全局样本数（Range 窗口/SOG 抽样点天然全模型均匀分布） */
const STRUCT_INIT_SAMPLES = 32768;
/** init 前顺序流观测的暂存上限（Morton 文件头是局部区域，不能拿它定标，但列统计别缺） */
const STRUCT_PREINIT_CAP = 400_000;
/** 结构柱判定：列顶往下这个比例带内的点算边缘（屋脊/楼顶/结构顶） */
const STRUCT_EDGE_BAND = 0.25;
export class StructureIndex {
  inited = false;
  private readonly initNeed: number;
  private sN = 0;
  private sPts: Float32Array = new Float32Array(0);
  private preBuf = new Float32Array(0);
  private preN = 0;
  private minX = 0;
  private minZ = 0;
  private cell = 1;
  private tSpan = 1;
  private colN = new Uint16Array(STRUCT_GRID_N * STRUCT_GRID_N);
  private colMin = new Float32Array(STRUCT_GRID_N * STRUCT_GRID_N);
  private colMax = new Float32Array(STRUCT_GRID_N * STRUCT_GRID_N);

  constructor(initSamples = STRUCT_INIT_SAMPLES) {
    this.initNeed = Math.max(16, initSamples);
  }

  /** 剪影体素去重用的体素边长（未定标 = 0 → 去重自动放行） */
  get voxelCell(): number {
    return this.inited ? this.cell : 0;
  }

  /** 记录一个点；globalSample=来自全模型均匀采样（Range 窗口/SOG 抽样），用于定标 */
  observe(x: number, y: number, z: number, globalSample = false): void {
    if (!this.inited) {
      if (globalSample) {
        if (this.sN === 0) this.sPts = new Float32Array(this.initNeed * 3);
        if (this.sN < this.initNeed) {
          this.sPts[this.sN * 3] = x;
          this.sPts[this.sN * 3 + 1] = y;
          this.sPts[this.sN * 3 + 2] = z;
          this.sN += 1;
          if (this.sN >= this.initNeed) this.initFromSamples();
        }
      } else if (this.preN < STRUCT_PREINIT_CAP) {
        if (this.preN === 0) this.preBuf = new Float32Array(STRUCT_PREINIT_CAP * 3);
        this.preBuf[this.preN * 3] = x;
        this.preBuf[this.preN * 3 + 1] = y;
        this.preBuf[this.preN * 3 + 2] = z;
        this.preN += 1;
      }
      if (this.inited) this.addColumn(x, y, z);
      return;
    }
    this.addColumn(x, y, z);
  }

  private initFromSamples(): void {
    if (!computeDenseBBox((k, out) => {
      out[0] = this.sPts[k * 3];
      out[1] = this.sPts[k * 3 + 1];
      out[2] = this.sPts[k * 3 + 2];
    }, this.sN, denseBBoxWork)) return;
    const size = denseBBoxWork.getSize(structVecTmp);
    const diag = size.length();
    if (!(diag > 0)) return;
    this.cell = Math.max(diag / 230, 1e-9);
    this.minX = denseBBoxWork.min.x;
    this.minZ = denseBBoxWork.min.z;
    this.tSpan = Math.max(this.cell * 2, size.y * 0.06);
    this.inited = true;
    for (let k = 0; k < this.sN; k += 1) {
      this.addColumn(this.sPts[k * 3], this.sPts[k * 3 + 1], this.sPts[k * 3 + 2]);
    }
    for (let k = 0; k < this.preN; k += 1) {
      this.addColumn(this.preBuf[k * 3], this.preBuf[k * 3 + 1], this.preBuf[k * 3 + 2]);
    }
    this.sPts = new Float32Array(0);
    this.preBuf = new Float32Array(0);
  }

  private addColumn(x: number, y: number, z: number): void {
    const gx = Math.floor((x - this.minX) / this.cell);
    const gz = Math.floor((z - this.minZ) / this.cell);
    if (gx < 0 || gx >= STRUCT_GRID_N || gz < 0 || gz >= STRUCT_GRID_N) return;
    const ci = gz * STRUCT_GRID_N + gx;
    const n = this.colN[ci];
    this.colN[ci] = n >= 65535 ? 65535 : n + 1;
    if (n === 0) {
      this.colMin[ci] = y;
      this.colMax[ci] = y;
    } else {
      if (y < this.colMin[ci]) this.colMin[ci] = y;
      if (y > this.colMax[ci]) this.colMax[ci] = y;
    }
  }

  /** 是否「结构顶边缘」点（列高差达标 + 位于列顶部边缘带内）；未定标 → false（中性） */
  classify(x: number, y: number, z: number): boolean {
    if (!this.inited) return false;
    const gx = Math.floor((x - this.minX) / this.cell);
    const gz = Math.floor((z - this.minZ) / this.cell);
    if (gx < 0 || gx >= STRUCT_GRID_N || gz < 0 || gz >= STRUCT_GRID_N) return false;
    const ci = gz * STRUCT_GRID_N + gx;
    if (this.colN[ci] === 0) return false;
    const t = this.colMax[ci] - this.colMin[ci];
    if (t <= this.tSpan) return false;
    return y >= this.colMax[ci] - this.tSpan * STRUCT_EDGE_BAND;
  }
}

/**
 * 剪影期 3D 体素去重：每体素只放行第一个点（first-wins），cell≤0 时全部放行。
 *
 * ★★ 分级准入 tryAdmitTiered（2026-09-25 马赛克根因修复）：
 * 单级「每体素 1 点」在密集成团的模型上会大量丢样——实测西红柿首富 50 万剪影采样
 * 只剩 41925 点（通过率 8.4%，丢弃 91.6%）→ 剪影点距 ≈ 3.4×体素格 ≫ 点径
 * （baseSize=对角线/172 ≈ 1.34×体素格，按【设计密度】定标）→ 一颗颗分离的大圆盘 = 马赛克。
 * 分级规则：粗格（cell）未占 → 占粗格+同时占住其细分格；粗格已占 → 试细分格
 * （cell/2，每粗格恰 2³=8 个细分格，粗格内代表点间距 ≥ cell/2）。
 * 稀疏表面（粗格首点即中）行为与旧版逐点一致、零差异；密集区通过率自适应恢复
 * （8.4% → 最坏也 ~67%），无需任何模型特判/格式分支——「游刃有余」就在这一层。
 */
export class VoxelSet {
  private map = new Map<number, number>();
  /** 细分格占用表（cell/2）：只记录「粗格已满后降级进来的点」+ 粗格首点自身 */
  private fine = new Map<number, number>();
  /** 每粗格已准入计数（tryAdmitQuota 专用，剪影第二遍配额加密） */
  private cnt = new Map<number, number>();

  private static hash(x: number, y: number, z: number, cell: number): number {
    const gx = Math.floor(x / cell);
    const gy = Math.floor(y / cell);
    const gz = Math.floor(z / cell);
    let h = (Math.imul(gx, 73856093) ^ Math.imul(gy, 19349663) ^ Math.imul(gz, 83492791)) | 0;
    if (h < 0) h = -h;
    return h;
  }

  /** 旧版单级去重：语义保留（单元测试/兼容），渲染链路一律走 tryAdmitTiered */
  tryAdmit(x: number, y: number, z: number, cell: number): boolean {
    if (!(cell > 0)) return true;
    const h = VoxelSet.hash(x, y, z, cell);
    if (this.map.has(h)) return false;
    this.map.set(h, 1);
    return true;
  }

  /** ★ 分级准入：粗格优先、细格兜底（见类注释）。渲染链路统一入口。 */
  tryAdmitTiered(x: number, y: number, z: number, cell: number): boolean {
    if (!(cell > 0)) return true;
    if (!this.map.has(VoxelSet.hash(x, y, z, cell))) {
      this.map.set(VoxelSet.hash(x, y, z, cell), 1);
      // 首点同时占住所在细分格：同细分格的后续点不得再进（保证粗格内代表点 ≥ cell/2 间距）
      this.fine.set(VoxelSet.hash(x, y, z, cell / 2), 1);
      return true;
    }
    const hf = VoxelSet.hash(x, y, z, cell / 2);
    if (!this.fine.has(hf)) {
      this.fine.set(hf, 1);
      return true;
    }
    return false;
  }

  /** 已占用的粗格数（剪影第二遍的配额计算用） */
  get coarseCount(): number {
    return this.map.size;
  }

  /**
   * ★ 配额准入（剪影第二遍 densify 专用，2026-09-25 四轮）：每粗格至多 quota 个代表点。
   * 与分级准入的区别：允许同细格多点（密集补点），跨格均匀由「每格同一配额」保证——
   * quota=⌈预算/格数⌉ 时全池扫完总额≈预算且各格密度一致（无 Morton 前后偏斜）。
   * quota 为实例字段（startQuota 设置），多轮加密逐轮翻倍且 cnt 跨轮累计
   * （同一实例续扫不产生重复 admit）。格数=成团场景的不重复格数（量级小）。
   */
  private quota = 0;

  startQuota(q: number): void {
    this.quota = q;
  }

  tryAdmitQuota(x: number, y: number, z: number, cell: number): boolean {
    if (!(cell > 0)) return true;
    if (this.quota <= 0) return false;
    const h = VoxelSet.hash(x, y, z, cell);
    const c = this.cnt.get(h) ?? 0;
    if (c >= this.quota) return false;
    this.cnt.set(h, c + 1);
    return true;
  }
}

/** 逐点尺寸/明暗属性（PointsMaterial 单 size 无法逐点 → 着色器补丁注入） */
