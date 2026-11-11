/**
 * 3D 空间编辑（Spatial Composer）—— 独立入口，与「展厅场景编排」并存
 * ==================================================================
 * 设计依据：docs/02-设计文档/OK编辑器核心设计.md（轻量化空间装配台）
 * 实施方案：docs/03-技术文档/3D空间编辑-改造实施方案-v1.0.md
 *
 * ★ 与旧入口的关系（重要）：
 *   - 旧入口 `/admin/scene-composer` 一行不动（全功能编排器）。
 *   - 本入口 `/admin/spatial-composer` 是**空间装配台**：只管「底模坐标系 + 模板引用与装配」。
 *   - 画布内核 / 文档状态 / 坐标链**复用不复制**（SceneCanvas + SceneComposerProvider +
 *     transformMath），避免坐标链与拾取逻辑出现第二份实现（项目铁律）。
 *
 * 单文件行数硬上限 2000：本模块按「壳 / 面板 / 钩子 / 模板」拆分，最大文件 < 700 行。
 *
 * @date 2026-11-08
 */
export { SpatialComposerPage } from './SpatialComposerPage';
/** 后台菜单入口用：常规页面 + iframe 内嵌编辑器（保持后台层级，不再全屏盖壳） */
export { SpatialComposerEmbed } from './SpatialComposerEmbed';
