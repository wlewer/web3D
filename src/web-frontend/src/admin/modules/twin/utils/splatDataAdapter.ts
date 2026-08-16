/**
 * splat-transform DataTable ↔ PlayCanvas GSplatData 适配器
 *
 * 策略：
 * 1. 使用 splat-transform 的 writePly 把 DataTable 写成标准 PLY 二进制。
 * 2. 用 PlayCanvas 内置 PLY 解析得到 GSplatData（复用引擎内部 loadGSplatData 等价路径）。
 * 这样避免手写 GSplatData 字段映射，降低字段漂移风险。
 */
import {
  DataTable,
  writePly,
  MemoryFileSystem,
} from '@playcanvas/splat-transform';

export interface SplatDataBundle {
  dataTable: DataTable;
  /** 转换后的 PLY ArrayBuffer */
  plyBuffer: ArrayBuffer;
}

/**
 * 把 splat-transform DataTable 序列化为标准 PLY ArrayBuffer
 * 供 PlayCanvas GSplat 组件加载
 */
export async function dataTableToPlyBuffer(dataTable: DataTable): Promise<ArrayBuffer> {
  const fs = new MemoryFileSystem();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const plyData: any = {
    comments: [],
    elements: [{ name: 'vertex', dataTable }],
  };
  await writePly({ filename: 'model.ply', plyData }, fs);
  const out = fs.results.get('model.ply');
  if (!out) throw new Error('writePly 未生成 buffer');
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
}
