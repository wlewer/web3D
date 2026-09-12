/**
 * 展厅场景编排器（Scene Composer）—— 模块出口
 *
 * 规格文档：docs/02-设计文档/3DGS空间展厅-场景编排与标注编辑器规格-v1.0.md
 * 后端入口：nav_menus.component_key = 'SceneComposer' → /admin/scene-composer
 *
 * @date 2026-09-11
 */
export { SceneComposerPage } from './pages/SceneComposerPage';
export { SceneComposerProvider, useComposer } from './store';
export * from './types';
export { sceneApi, fetchModels, resolveModelUrl } from './api';
export type { SceneSummary, SaveResult, PublishResult } from './api';
