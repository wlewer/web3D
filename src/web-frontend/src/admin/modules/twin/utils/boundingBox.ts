/**
 * 基于 splat-transform DataTable 计算包围盒与最佳相机位
 */
import { DataTable } from '@playcanvas/splat-transform';

export interface Aabb {
  min: { x: number; y: number; z: number };
  max: { x: number; y: number; z: number };
  center: { x: number; y: number; z: number };
  size: { x: number; y: number; z: number };
  diagonal: number;
}

function getColumnData(table: DataTable, names: string[]): Float32Array | null {
  for (const name of names) {
    const col = table.getColumnByName(name);
    if (col && col.data instanceof Float32Array) {
      return col.data;
    }
  }
  return null;
}

/**
 * 计算 splat DataTable 的轴对齐包围盒（AABB）
 * 使用 x/y/z 列，兼容标准 PLY 与 SOG
 */
export function calcDataTableAabb(table: DataTable): Aabb | null {
  const xs = getColumnData(table, ['x']);
  const ys = getColumnData(table, ['y']);
  const zs = getColumnData(table, ['z']);
  if (!xs || !ys || !zs) return null;

  const n = table.numRows;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  for (let i = 0; i < n; i++) {
    const x = xs[i], y = ys[i], z = zs[i];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }

  const sizeX = maxX - minX;
  const sizeY = maxY - minY;
  const sizeZ = maxZ - minZ;
  const diagonal = Math.sqrt(sizeX * sizeX + sizeY * sizeY + sizeZ * sizeZ);

  return {
    min: { x: minX, y: minY, z: minZ },
    max: { x: maxX, y: maxY, z: maxZ },
    center: { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 },
    size: { x: sizeX, y: sizeY, z: sizeZ },
    diagonal,
  };
}

/**
 * 根据模型包围盒选择最佳初始相机位
 * - 扁平/盘状模型：俯视
 * - 高大模型：平视正面
 * - 对角线用于计算视距
 */
export function computeInitialCamera(aabb: Aabb): {
  position: [number, number, number];
  target: [number, number, number];
  up: [number, number, number];
} {
  const { center, size, diagonal } = aabb;
  const isDisc = size.y < Math.max(size.x, size.z) * 0.25;

  const distance = Math.max(diagonal * 1.2, 0.5);

  if (isDisc) {
    return {
      position: [center.x, center.y + distance, center.z],
      target: [center.x, center.y, center.z],
      up: [0, 0, -1],
    };
  }

  return {
    position: [center.x + distance, center.y + distance * 0.3, center.z + distance],
    target: [center.x, center.y, center.z],
    up: [0, 1, 0],
  };
}

/**
 * 计算多个模型的合并包围盒
 */
export function mergeAabbs(aabbs: Aabb[]): Aabb | null {
  if (!aabbs.length) return null;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const a of aabbs) {
    if (a.min.x < minX) minX = a.min.x;
    if (a.min.y < minY) minY = a.min.y;
    if (a.min.z < minZ) minZ = a.min.z;
    if (a.max.x > maxX) maxX = a.max.x;
    if (a.max.y > maxY) maxY = a.max.y;
    if (a.max.z > maxZ) maxZ = a.max.z;
  }
  const sizeX = maxX - minX;
  const sizeY = maxY - minY;
  const sizeZ = maxZ - minZ;
  return {
    min: { x: minX, y: minY, z: minZ },
    max: { x: maxX, y: maxY, z: maxZ },
    center: { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 },
    size: { x: sizeX, y: sizeY, z: sizeZ },
    diagonal: Math.sqrt(sizeX * sizeX + sizeY * sizeY + sizeZ * sizeZ),
  };
}
