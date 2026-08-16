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
  '/admin/templates/nav-menus': React.lazy(() => import('../../modules/template/AdminMenuManagement')),
  '/admin/templates': React.lazy(() => import('../../modules/template').then(m => ({ default: m.AssetCenter }))),
  '/admin/templates/official': React.lazy(() => import('../../modules/template').then(m => ({ default: m.OfficialTemplateManagement }))),
  '/admin/account/settings': React.lazy(() => import('../../modules/account').then(m => ({ default: m.AccountSettingsPage }))),
  '/admin/settings/api-keys': React.lazy(() => import('../../modules/settings').then(m => ({ default: m.SettingsPage }))),
  '/admin/settings/gallery-layouts': React.lazy(() => import('../../modules/settings/GalleryLayoutPanel').then(m => ({ default: m.GalleryLayoutPanel }))),
  '/admin/settings/supersplat': React.lazy(() => import('../../modules/settings').then(m => ({ default: m.SupersplatDownloadPage }))),
  '/admin/settings/model-convert': React.lazy(() => import('../../modules/settings').then(m => ({ default: m.ModelConvertPage }))),
  '/admin/settings/streaming-test': React.lazy(() => import('../../modules/settings').then(m => ({ default: m.StreamingTestPage }))),
  '/admin/settings/schema-dict': React.lazy(() => import('../../modules/settings').then(m => ({ default: m.SchemaDictPage }))),
  '/admin/media/video-imgs': React.lazy(() => import('../../modules/media/VideoToImgsPage')),
  '/admin/mobile': React.lazy(() => import('../../modules/mobile/MobileManagementPage')),
  '/admin/twin-dashboard': React.lazy(() => import('../../modules/twin/TwinDashboardFrame').then(m => ({ default: m.TwinDashboardFrame }))),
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
  ThreepipeEditorPage: '/admin/experimental/threepipe-editor',
  SuperSplatPage: '/admin/experimental/supersplat',
  OpenSplatTabs: '/admin/opensplat/generation',
  AccountSettingsPage: '/admin/account/settings',
  SettingsPage: '/admin/settings/api-keys',
  GalleryLayoutPanel: '/admin/settings/gallery-layouts',
  SupersplatDownloadPage: '/admin/settings/supersplat',
  ModelConvertPage: '/admin/settings/model-convert',
  StreamingTestPage: '/admin/settings/streaming-test',
  SchemaDictPage: '/admin/settings/schema-dict',
  VideoToImgsPage: '/admin/media/video-imgs',
  MobileManagement: '/admin/mobile',
  TwinDashboard: '/admin/twin-dashboard',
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
};

export function resolveIcon(iconName?: string | null): ComponentType | null {
  if (!iconName) return null;
  return iconMap[iconName] ?? null;
}
