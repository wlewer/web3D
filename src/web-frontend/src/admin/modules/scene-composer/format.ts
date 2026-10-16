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

/**
 * 徽标格式名：直接显示实际格式大写（SOG/SPZ/PLY/GLB…），不再把高斯族统一写成 3DGS。
 * 用户诉求：徽标要反映「实际模型格式」，SOG 就是 SOG。（2026-09-13）
 * 无格式信息时按族兜底：高斯族 3DGS / 网格族 MODEL。
 */
export function formatBadgeOf(model: ModelRef): string {
  // ★ 2026-10-15 LOD 优先判据：LOD 转换版（lod-meta.json / .octree）必须标 LOD——
  //   DB format 字段仍是原始 ply ⇒ 只看 format 会误标（与 ShowcasePage resolveActualFormat 同口径，
  //   以实际传给引擎的内容 URL 为准）。
  const u = String(model.url || '').split(/[?#]/, 1)[0];
  if (/lod-meta\.json$/i.test(u) || /\.octree$/i.test(u)) return 'LOD';
  const f = (model.format || '').toLowerCase().replace(/^\./, '').trim();
  if (f) return f.toUpperCase();
  return familyOf(model) === 'splat' ? '3DGS' : 'MODEL';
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

/* ==========================================================================
 * 「空间底模」候选判定（2026-09-14 落库实证校准）
 *
 * 背景：模型库实际**没有** `scene` 分类，真正的空间/建筑模型落在
 *   `architecture`（25 个，均值 570MB）、`nature`（8 个，均值 555MB），
 *   以及 `other` 里的大件（餐厅 430MB / 客厅 190MB / 厨房 157MB）。
 *   早期用 `category='scene'` 精确匹配 → 结果恒为 0 条（用户实测反馈：
 *   「咱们不可能一个空间模型都没有」）。
 *
 * 判定信号（满足任一即视为空间级）：
 *   A. 分类 ∈ {scene, architecture, nature} —— 建筑/场景/自然
 *   B. 源文件 ≥ 100MB —— 尺寸分布天然断层：< 60MB 多为物件（蝴蝶 1.9MB /
 *      汉堡包 / 悟空外的角色），≥ 100MB 为空间级扫描（60–100MB 区间仅 8 个）
 *
 * 反例警示：**不能把 `streaming` 当空间信号**——实测 6 个流式模型里只有 1 个
 *   （上海贵州路）是空间，其余是蝴蝶/香蕉/沙发等小件（该模型另有 architecture
 *   分类兜住，故不影响召回，但用它当信号会引入大量噪音）。
 * ========================================================================== */

/** 空间类分类（「空间底模」首选；顺序无关，仅用于集合判定） */
export const SPACE_CATEGORIES = new Set(['scene', 'architecture', 'nature']);

/** 空间底模尺寸阈值（字节）：≥ 此值视为大型空间扫描 */
export const SPACE_MIN_BYTES = 100 * 1024 * 1024; // 100MB

/** 该模型是否属于空间类分类（建筑/场景/自然）——用于候选排序优先 */
export function isSpaceCategory(model: ModelRef): boolean {
  return SPACE_CATEGORIES.has((model.category || '').toLowerCase());
}

/**
 * 该模型是否适合作为「空间底模」（3DGS 空间展厅的场地 = 能走进去的大场景）。
 * 口径唯一真源，禁止在组件里另写一套 white-list。
 */
export function isSpaceBaseModel(model: ModelRef): boolean {
  if (isSpaceCategory(model)) return true;
  if ((model.fileSize ?? 0) >= SPACE_MIN_BYTES) return true;
  return false;
}
