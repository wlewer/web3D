/**
 * ★ 轨道巡航采样器（path 模式，自定义航点轨迹）
 *
 * 设计依据（开源调研，2026-09-14）：Three.js CatmullRomCurve3 / Varjo Teleport /
 * 3DGS Viewers / Gaussian Splatting Lightning 等**全部采用「离散航点 + 样条曲线插值」**，
 * 没有一个产品用「手画 3D 线条」——3D 空间里划线精度极差，放航点再自动拟合才是正解。
 *
 * 回放算法（编辑器预览与前台播放共用，避免两处实现漂移）：
 *   - 位置曲线：航点 position 拟合光滑 CatmullRom 样条，沿**弧长匀速**前进（getPointAt）。
 *   - 注视曲线：航点 target 单独拟合曲线，回放时相机看向插值后的注视点，
 *     比"看向前方切线"更贴合「捕获当前视角」工作流——用户每到一个点看向哪就记哪，
 *     中途不会突然转向撞墙（真实室内导览感）。
 *   - fov：相邻航点间线性插值。
 *
 * 航点 < 2 个视为未配置，返回 null（调用方回退 orbit / 停巡）。
 */
import * as THREE from 'three';
import type { CruiseConfig } from '../admin/modules/scene-composer/types';
import { MIN_PATH_WAYPOINTS } from '../admin/modules/scene-composer/types';

/** 采样得到的相机位姿（世界坐标 + fov，单位：米 / 度） */
export interface CruisePose {
  position: THREE.Vector3;
  target: THREE.Vector3;
  fov: number;
}

/** 沿航点轨迹的匀速采样器 */
export interface CruiseSampler {
  /** 轨迹总弧长（米） */
  length: number;
  /** 是否闭环（loop） */
  closed: boolean;
  /**
   * 在弧长归一化参数 u∈[0,1] 处采样。
   * 闭环时自动回绕；非闭环时钳制到 [0,1]（终点停住）。
   */
  sampleAt(u: number): CruisePose;
}

const DEFAULT_FOV = 50;

function vecOf(v: number[] | undefined): THREE.Vector3 {
  return new THREE.Vector3(v?.[0] ?? 0, v?.[1] ?? 0, v?.[2] ?? 0);
}

/** 由巡航配置构建轨迹采样器；航点不足返回 null */
export function buildCruiseSampler(cruise: CruiseConfig): CruiseSampler | null {
  const wps = (cruise.waypoints ?? []).filter(
    (w) => Array.isArray(w.position) && w.position.length === 3 && Array.isArray(w.target) && w.target.length === 3,
  );
  if (wps.length < 2) return null;

  const closed = cruise.loop ?? true;
  const posCurve = new THREE.CatmullRomCurve3(wps.map((w) => vecOf(w.position)), closed, 'catmullrom', 0.5);
  const tgtCurve = new THREE.CatmullRomCurve3(wps.map((w) => vecOf(w.target)), closed, 'catmullrom', 0.5);
  const fovs = wps.map((w) => (typeof w.fov === 'number' && Number.isFinite(w.fov) ? w.fov : DEFAULT_FOV));
  const length = posCurve.getLength();

  return {
    length,
    closed,
    sampleAt(u: number): CruisePose {
      let uu = u;
      if (closed) uu = ((u % 1) + 1) % 1;
      else uu = Math.min(1, Math.max(0, u));

      const position = posCurve.getPointAt(uu);
      const target = tgtCurve.getPointAt(uu);

      // fov 在相邻航点间线性插值（按弧长归一化 u 映射到航点序号，闭合时末→首）。
      // 注：不用 getUtoTmapping —— 其类型要求 distance 参数，且弧长↔参数换算对 fov 无必要，
      // 直接用 u（已按弧长归一化）近似即可，视觉上足够平滑。
      const n = fovs.length;
      let i0: number;
      let i1: number;
      let f: number;
      if (closed) {
        const ft = uu * n;
        i0 = Math.floor(ft) % n;
        i1 = (i0 + 1) % n;
        f = ft - Math.floor(ft);
      } else {
        const ft = Math.min(uu * (n - 1), n - 1);
        i0 = Math.floor(ft);
        i1 = Math.min(i0 + 1, n - 1);
        f = ft - i0;
      }
      const fov = fovs[i0] * (1 - f) + fovs[i1] * f;

      return { position, target, fov };
    },
  };
}

/**
 * ★ 航点轨迹 → 立体管道几何（TubeGeometry 沿 CatmullRom 曲线生成圆柱管道）。
 *
 * 单一真源：编排器航点可视化 与「拖拽航点时的实时管道预览」共用本函数，
 * 禁止两处各写一份曲线/半径算法（否则拖拽预览与最终形态会漂移）。
 * 半径随轨迹总长自适应：长轨迹稍粗以免看不见（上限 0.004），短轨迹细一点（下限 0.0015）。
 *
 * @param positions 航点相机位置（世界坐标）
 * @param closed    是否闭环（跟随 cruise.loop）
 * @returns 管道几何；航点不足 MIN_PATH_WAYPOINTS 时返回 null
 */
export function buildCruiseTubeGeometry(
  positions: THREE.Vector3[],
  closed: boolean,
): THREE.TubeGeometry | null {
  if (positions.length < MIN_PATH_WAYPOINTS) return null;
  const curve = new THREE.CatmullRomCurve3(positions, closed, 'catmullrom', 0.5);
  const tubeRadius = Math.max(0.0015, Math.min(0.004, curve.getLength() * 0.0003));
  return new THREE.TubeGeometry(curve, Math.max(64, positions.length * 20), tubeRadius, 8, closed);
}

/**
 * ★ 自适应巡航速度：保证全路径至少 MIN_DURATION 秒走完。
 *
 * 问题背景：固定 1.5 m/s 在小场景（路径长 5m）里 3.3 秒跑完——相机抖动、
 * 坐标跳变、用户来不及看清。大场景（路径长 500m）用 1.5 m/s 则 5.5 分钟太慢。
 *
 * 策略：
 *   - 用户**显式设过** speed → 直接用（尊重作者意图）
 *   - 用户**没设**（undefined）→ 按 length / MIN_DURATION 反推，
 *     钳制在 [MIN_SPEED, MAX_SPEED] 区间
 */
const MIN_DURATION = 10;    // 全程最少 10 秒（舒适导览）
const MIN_SPEED = 0.1;       // 最慢 0.1 m/s（极慢观察模式）
const MAX_SPEED = 8;         // 最快 8 m/s（跑车级）

export function effectiveCruiseSpeed(
  cruise: CruiseConfig,
  pathLength: number,
): number {
  // 用户显式设置过 → **忠实透传**（仅防 0/∞ 退化值）。
  // ★ 不能钳到 [MIN_SPEED, MAX_SPEED]：钳制会让「时长→速度」多对一——
  //   大场景里 60 秒和 100 秒反推的速度都超上限被压成同一个值（2026-09-14 用户实测），
  //   时间与速度不再一一对应。作者设定的极慢/极快巡航必须在回放端原样兑现。
  if (typeof cruise.speed === 'number' && cruise.speed > 0) {
    return Math.max(0.001, Math.min(1000, cruise.speed));
  }
  // 未设置 → 自适应默认（钳制只作用于这里——它只是默认值，不是用户意图）
  const adaptive = pathLength / MIN_DURATION;
  return Math.max(MIN_SPEED, Math.min(MAX_SPEED, adaptive));
}
