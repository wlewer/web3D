import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/governor.ts";
let s = readFileSync(p, "utf8");
s = s.replace(
`export interface GovLevel {
  name: string;
  /** 渲染分辨率倍率（相对 DPR，1 = 不降） */
  pixelRatioScale: number;
  /** 排序节流（ms） */
  sortMs: number;
  /** 预算倍率（仅在 enableLod 时有意义） */
  lodSplatScale: number;
}

export const GOV_LEVELS: GovLevel[] = [
  { name: 'L0 全画质', pixelRatioScale: 1.0, sortMs: 0, lodSplatScale: 1.0 },
  { name: 'L1 轻降', pixelRatioScale: 0.85, sortMs: 33, lodSplatScale: 0.8 },
  { name: 'L2 中降', pixelRatioScale: 0.72, sortMs: 50, lodSplatScale: 0.65 },
  { name: 'L3 保帧率', pixelRatioScale: 0.6, sortMs: 66, lodSplatScale: 0.5 },
];`,
`export interface GovLevel {
  name: string;
  /** 渲染分辨率倍率（相对 DPR，1 = 不降） */
  pixelRatioScale: number;
  /** 排序节流（ms） */
  sortMs: number;
  /** 预算倍率（仅在 enableLod 时有意义） */
  lodSplatScale: number;
  /**
   * ★ 每块金字塔的**档位上限**（100/50/25）：降档时把"允许的最高清晰度"压下来。
   *   为什么这是主杠杆：2026-11-01 实测（city-4x4 全量 2.68M 高斯、CPU 6× 限速）
   *   只降 pixelRatio（L3=0.6）+ 排序节流，帧时间 24.9ms **反而比 L0 的 23.3ms 更差** ——
   *   3DGS 的开销随**高斯数**走，不随**像素数**走；降分辨率救不了它，降高斯数才行。
   */
  tileLevelCap: number;
  /** 驻留预算倍率（同时缩放块数与 MB 预算） */
  residentScale: number;
}

export const GOV_LEVELS: GovLevel[] = [
  { name: 'L0 全画质', pixelRatioScale: 1.0, sortMs: 0, lodSplatScale: 1.0, tileLevelCap: 100, residentScale: 1 },
  // L1/L2 先砍"看得见多少高斯"（远端块降到 50/25 档），分辨率只轻降
  { name: 'L1 轻降', pixelRatioScale: 0.9, sortMs: 33, lodSplatScale: 0.8, tileLevelCap: 50, residentScale: 0.75 },
  { name: 'L2 中降', pixelRatioScale: 0.8, sortMs: 50, lodSplatScale: 0.65, tileLevelCap: 25, residentScale: 0.5 },
  // L3 才动分辨率 + 最强节流
  { name: 'L3 保帧率', pixelRatioScale: 0.65, sortMs: 66, lodSplatScale: 0.5, tileLevelCap: 25, residentScale: 0.35 },
];`
);
writeFileSync(p, s);
console.log("governor patched");
