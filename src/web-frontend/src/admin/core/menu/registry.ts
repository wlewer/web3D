/**
 * Admin 组件注册表 + 图标映射
 * 
 * 单一真相源：菜单 route(完整路径) → 前端组件 / 图标。
 * 后端 nav_menus.component_key 对应此处的 key，route 对应此处的路由键。
 * 新增页面只需在此注册一次，菜单数据通过 component_key 引用，无需改两处。
 */
import React from 'react';

// ===== 懒加载组件注册表 =====
// key = 菜单 route 完整路径（含 /admin），value = React.lazy 组件
export const componentRegistry: Record<string, React.LazyExoticComponent<React.FC>> = {
  '/admin': React.lazy(() => import('../../modules/dashboard/DashboardPage')),
  '/admin/models': React.lazy(() => import('../../modules/model').then(m => ({ default: m.ModelList }))),
  '/admin/models/review': React.lazy(() => import('../../modules/model').then(m => ({ default: m.ModelList }))),
  // 详情页（动态路由，App.tsx 用正则兜底）
  '/admin/models/show/:id': React.lazy(() => import('../../modules/model').then(m => ({ default: m.ModelDetail }))),
  '/admin/experimental/generation': React.lazy(() => import('../../modules/experimental').then(m => ({ default: m.ExperimentalGeneration }))),
  '/admin/opensplat/generation': React.lazy(() => import('../../modules/opensplat').then(m => ({ default: m.OpenSplatTabs }))),
  '/admin/experimental/threepipe-editor': React.lazy(() => import('../../modules/experimental').then(m => ({ default: m.ThreepipeEditorPage }))),
  '/admin/experimental/supersplat': React.lazy(() => import('../../modules/experimental').then(m => ({ default: m.SuperSplatPage }))),
  '/admin/professional/generation': React.lazy(() => import('../../modules/professional').then(m => ({ default: m.ProfessionalGenerationPage }))),
  '/admin/professional/img2threejs': React.lazy(() => import('../../modules/professional').then(m => ({ default: m.Img2ThreeJSShowcase }))),
  '/admin/ai/tools': React.lazy(() => import('../../modules/experimental/pages/AiToolsPage').then(m => ({ default: m.default }))),
  '/admin/templates/nav-menus': React.lazy(() => import('../../modules/template/AdminMenuManagement')),
  '/admin/templates': React.lazy(() => import('../../modules/template').then(m => ({ default: m.AssetCenter }))),
  '/admin/templates/official': React.lazy(() => import('../../modules/template').then(m => ({ default: m.OfficialTemplateManagement }))),
  '/admin/account/settings': React.lazy(() => import('../../modules/account').then(m => ({ default: m.AccountSettingsPage }))),
  '/admin/settings/api-keys': React.lazy(() => import('../../modules/settings').then(m => ({ default: m.SettingsPage }))),
  '/admin/settings/supersplat': React.lazy(() => import('../../modules/settings').then(m => ({ default: m.SupersplatDownloadPage }))),
  '/admin/settings/model-convert': React.lazy(() => import('../../modules/settings').then(m => ({ default: m.ModelConvertPage }))),
  '/admin/settings/streaming-test': React.lazy(() => import('../../modules/settings').then(m => ({ default: m.StreamingTestPage }))),
  '/admin/settings/schema-dict': React.lazy(() => import('../../modules/settings').then(m => ({ default: m.SchemaDictPage }))),
  '/admin/media/video-imgs': React.lazy(() => import('../../modules/media/VideoToImgsPage')),
  '/admin/mobile': React.lazy(() => import('../../modules/mobile/MobileManagementPage')),
  '/admin/dashboard-templates': React.lazy(() => import('../../modules/dashboard-templates/DashboardTemplatesPage').then(m => ({ default: m.default }))),
  // 看板模板可视化编辑器（MVP 闭环）：/admin/dashboard-templates/edit/:id
  '/admin/dashboard-templates/edit/:id': React.lazy(() => import('../../modules/dashboard-templates/DashboardEditorPage').then(m => ({ default: m.default }))),
  // ★ 数据源管理（twin_datasources CRUD + 连接测试）
  '/admin/datasources': React.lazy(() => import('../../modules/datasources/DatasourceManagerPage').then(m => ({ default: m.default }))),
  '/admin/ai/assistant': React.lazy(() => import('../../modules/ai').then(m => ({ default: m.AiAssistantPage }))),
  '/admin/ai/models': React.lazy(() => import('../../modules/ai').then(m => ({ default: m.ModelConfigPage }))),
  '/admin/ai/logs': React.lazy(() => import('../../modules/ai').then(m => ({ default: m.ExecLogPage }))),
  // ★ 标注编辑器后台入口（复用腾空的 twin-dashboard 位置；复用前台组件，前后台同体验）
  '/admin/annotation-editor': React.lazy(() => import('../../../components/3d/annotations/editor/AnnotationEditorApp').then(m => ({ default: m.AnnotationEditorApp }))),
  // ★ 展厅场景编排器（规格 D1：独立编排器页；产出 SceneManifest v3，前台三栏展厅即其消费端）
  '/admin/scene-composer': React.lazy(() => import('../../modules/scene-composer').then(m => ({ default: m.SceneComposerPage }))),
  // ★ 标注编辑器 V2 Demo（界面与架构重构设计稿的落地验证；与老入口 /admin/annotation-editor 并存）
  //   设计稿：docs/02-设计文档/标注编辑器界面与架构重构设计方案-v1.0.md
  //   无需 nav_menus 行即可访问（按 pathname 精确匹配渲染）
  '/admin/annotation-editor-v2': React.lazy(() => import('../../modules/annotation-editor-v2').then(m => ({ default: m.AnnotationEditorV2Page }))),
};

// component_key → route 反查（用于菜单项 component_key 解析到 route）
// 菜单项存 component_key，前端据此找到对应 route 再查 registry
export const componentKeyToRoute: Record<string, string> = {
  Dashboard: '/admin',
  ModelList: '/admin/models',
  AdminMenuManagement: '/admin/templates/nav-menus',
  AssetCenter: '/admin/templates',
  OfficialTemplateManagement: '/admin/templates/official',
  ExperimentalGeneration: '/admin/experimental/generation',
  ProfessionalGenerationPage: '/admin/professional/generation',
  Img2ThreeJSShowcase: '/admin/professional/img2threejs',
  ThreepipeEditorPage: '/admin/experimental/threepipe-editor',
  SuperSplatPage: '/admin/experimental/supersplat',
  OpenSplatTabs: '/admin/opensplat/generation',
  AccountSettingsPage: '/admin/account/settings',
  SettingsPage: '/admin/settings/api-keys',
  SupersplatDownloadPage: '/admin/settings/supersplat',
  ModelConvertPage: '/admin/settings/model-convert',
  StreamingTestPage: '/admin/settings/streaming-test',
  SchemaDictPage: '/admin/settings/schema-dict',
  VideoToImgsPage: '/admin/media/video-imgs',
  MobileManagement: '/admin/mobile',
  DashboardTemplates: '/admin/dashboard-templates',
  AiAssistantPage: '/admin/ai/assistant',
  ModelConfigPage: '/admin/ai/models',
  ExecLogPage: '/admin/ai/logs',
  AnnotationEditor: '/admin/annotation-editor',
  SceneComposer: '/admin/scene-composer',
  DatasourceManager: '/admin/datasources',
};

// 根据 component_key 解析出可渲染的组件（菜单动态路由核心）
export function resolveComponent(componentKey?: string | null): React.LazyExoticComponent<React.FC> | null {
  if (!componentKey) return null;
  const route = componentKeyToRoute[componentKey];
  if (!route) return null;
  return componentRegistry[route] ?? null;
}

// ===== 图标映射（@ant-design/icons 名字 → 组件）=====
import type { ComponentType } from 'react';
import {
  DashboardOutlined,
  BoxPlotOutlined,
  AppstoreOutlined,
  ExperimentOutlined,
  SettingOutlined,
  SwapOutlined,
  DatabaseOutlined,
  AppstoreAddOutlined,
  BarsOutlined,
  RobotOutlined,
} from '@ant-design/icons';

export const iconMap: Record<string, ComponentType> = {
  DashboardOutlined,
  BoxPlotOutlined,
  AppstoreOutlined,
  ExperimentOutlined,
  SettingOutlined,
  SwapOutlined,
  DatabaseOutlined,
  AppstoreAddOutlined,
  BarsOutlined,
  RobotOutlined,
};

export function resolveIcon(iconName?: string | null): ComponentType | null {
  if (!iconName) return null;
  return iconMap[iconName] ?? null;
}
