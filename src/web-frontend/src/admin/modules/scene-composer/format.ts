/**
 * 场景编排 —— 模型格式族判定（单一真源）
 *
 * 为什么需要这个文件：
 *   画布里的「实例」可能来自不同格式，而不同族要挂到**不同的父节点**上：
 *     · 高斯族（spz / splat / sog / rad / ksplat / 高斯 ply / streaming）
 *       → SplatMesh，必须挂在 SparkRenderer 下，由 Spark 做深度排序与合成
 *     · 网格族（glb / gltf / stl / obj / 普通点云 ply）
 *       → THREE.Object3D，挂在 THREE.Scene 根下，由普通渲染管线绘制
 *   两族**可以共存于同一画布**：Base3DViewer 走 Spark 路径时执行的是
 *   `spark.render(scene, camera)`，其内部就是 `renderer.render(scene, camera)`，
 *   因此整个场景（含普通网格）都会被绘制，Spark 只额外接管高斯合成。
 *
 * 纪律：禁止在各组件里各写一套 `['splat','sog',...]` 白名单——判定只在这里做。
 *
 * @date 2026-09-11
 */
import { isSplatFormat, type ModelFormat } from '@/components/3d/engines/ModelLoader';
import type { ModelRef } from './types';

// 编排器内的格式判定统一从这里取，避免各处再直接依赖 3d/engines 的路径细节
export { isSplatFormat };

/** 渲染族 */
export type ModelFamily = 'splat' | 'mesh';

/** 面向运营的格式中文标签（左栏卡片 / 模型库抽屉用） */
const FORMAT_LABELS: Record<string, string> = {
  splat: '高斯 · splat',
  spz: '高斯 · spz',
  sog: '高斯 · sog',
  rad: '高斯 · rad',
  ksplat: '高斯 · ksplat',
  ply: '高斯 · ply',
  glb: '网格 · glb',
  gltf: '网格 · gltf',
  stl: '网格 · stl',
  obj: '网格 · obj',
  streaming: '高斯 · 流式',
  unknown: '未知格式',
};

/** 画布可渲染的格式集合（与 ModelLoader 支持矩阵对齐；`fbx` 无加载器故不在内） */
const RENDERABLE_FORMATS: readonly string[] = [
  'splat', 'sog', 'spz', 'rad', 'ksplat', 'ply', // 高斯族
  'glb', 'gltf', 'stl', 'obj',                   // 网格族
  'streaming',                                   // 流式标记（PCSOGS）
];

/** 该格式能否在画布中渲染 */
export function isRenderableFormat(format?: string): boolean {
  if (!format) return false;
  return RENDERABLE_FORMATS.includes(format.toLowerCase().replace(/^\./, '').trim());
}

/** 格式中文标签 */
export function formatLabel(format?: string): string {
  const f = (format || '').toLowerCase().replace(/^\./, '').trim();
  return FORMAT_LABELS[f] || f || '未知格式';
}

/** 模型 URL 是否指向「已解包的流式 PCSOGS 目录」（meta.json 入口）→ 属高斯族 */
function looksLikeStreamEntry(url: string): boolean {
  const clean = url.split(/[?#]/, 1)[0];
  return /\/meta\.json$/i.test(clean) || /\.json$/i.test(clean);
}

/** 是否走「流式加载」路径（PCSOGS 目录 / 显式流式标记） */
export function isStreamInstance(model: ModelRef): boolean {
  return !!model.streaming || looksLikeStreamEntry(model.url);
}

/**
 * 归一为 ModelLoader 可接受的 format 值
 *
 * `streaming` / `3dgs` 只是标记，不是 ModelFormat 成员——它们的加载方式由
 * `options.isStreaming` 决定，此处返回 undefined 让加载器按 URL 自行判定。
 * 把这次 `as ModelFormat` 收敛在这一个函数里，避免调用点到处裸转。
 */
export function loaderFormatOf(model: ModelRef): ModelFormat | undefined {
  const f = (model.format || '').toLowerCase().replace(/^\./, '').trim();
  if (!f || f === 'streaming' || f === '3dgs' || f === 'unknown') return undefined;
  return f as ModelFormat;
}

/**
 * 判定模型引用的渲染族
 *
 * 优先级：显式 streaming 标记 > URL 形态（meta.json）> 扩展名 > format 字段
 * ★ URL 形态优先于 format 字段：模型库里常有「format 记的是源文件 ply，
 *   但 model_url 已被转码成 meta.json」的记录，此时必须按流式加载。
 */
export function familyOf(model: ModelRef): ModelFamily {
  if (model.streaming) return 'splat';
  if (looksLikeStreamEntry(model.url)) return 'splat';
  if (isSplatFormat(model.format)) return 'splat';
  return 'mesh';
}
