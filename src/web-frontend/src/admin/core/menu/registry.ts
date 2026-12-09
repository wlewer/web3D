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
  // 4D 作品管理（4D 插件提供数据，页面只做列表 + 上传）
  '/admin/web4d-assets': React.lazy(() => import('../../modules/web4d/pages/Web4DAssetList')),
  '/admin/templates': React.lazy(() => import('../../modules/template').then(m => ({ default: m.AssetCenter }))),
  '/admin/templates/official': React.lazy(() => import('../../modules/template').then(m => ({ default: m.OfficialTemplateManagement }))),
  '/admin/account/settings': React.lazy(() => import('../../modules/account').then(m => ({ default: m.AccountSettingsPage }))),
  '/admin/settings/api-keys': React.lazy(() => import('../../modules/settings').then(m => ({ default: m.SettingsPage }))),
  '/admin/settings/supersplat': React.lazy(() => import('../../modules/settings').then(m => ({ default: m.SupersplatDownloadPage }))),
  '/admin/settings/model-convert': React.lazy(() => import('../../modules/settings').then(m => ({ default: m.ModelConvertPage }))),
  '/admin/settings/platform-health': React.lazy(() => import('../../modules/settings').then(m => ({ default: m.PlatformHealthPage }))),
  '/admin/settings/outputs': React.lazy(() => import('../../modules/settings').then(m => ({ default: m.OutputsCleanupPage }))),
  '/admin/settings/streaming-test': React.lazy(() => import('../../modules/settings').then(m => ({ default: m.StreamingTestPage }))),
  '/admin/settings/schema-dict': React.lazy(() => import('../../modules/settings').then(m => ({ default: m.SchemaDictPage }))),
  '/admin/media/video-imgs': React.lazy(() => import('../../modules/media/VideoToImgsPage')),
  // [HONGYANG] 宏阳独立模块：模型环绕录制抽帧（与 video-imgs 同级，零官方耦合）
  '/admin/media/orbit-capture': React.lazy(() => import('../../modules/hongyang/orbit-capture/OrbitCapturePage').then(m => ({ default: m.OrbitCapturePage }))),
  // 骨骼动态体系：绑骨人体 GLB + 动作库，点击即播（与 orbit-capture 同级）
  '/admin/media/skeleton-motion': React.lazy(() => import('../../modules/media/skeleton-motion/SkeletonMotionPage').then(m => ({ default: m.default }))),
  '/admin/mobile': React.lazy(() => import('../../modules/mobile/MobileManagementPage')),
  // 运维中心（任务管理 / 运维管理）
  '/admin/tasks': React.lazy(() => import('../../modules/ops').then(m => ({ default: m.TaskCenterPage }))),
  '/admin/dev-knowledge': React.lazy(() => import('../../modules/dev-knowledge/DevKnowledgePage').then(m => ({ default: m.DevKnowledgePage }))),
  // ★ 2026-12-09 拆分：变更闸门独立菜单（维护者域，与 dev-knowledge 解耦消除冲突热区）
  '/admin/change-gate': React.lazy(() => import('../../modules/change-gate/ChangeGatePage').then(m => ({ default: m.ChangeGatePage }))),
  '/admin/ops': React.lazy(() => import('../../modules/ops').then(m => ({ default: m.OpsCenterPage }))),
  '/admin/dashboard-templates': React.lazy(() => import('../../modules/dashboard-templates/DashboardTemplatesPage').then(m => ({ default: m.default }))),
  // ★ UI 架构库（与模板库同级）：技术栈 / 分层 / 设计 Token / Table·Tag·组件规范样板，
  //   规范真源在 modules/ui-architecture/uiArchitectureSpec.ts，本页只做可视化。
  '/admin/ui-architecture': React.lazy(() => import('../../modules/ui-architecture/UIArchitecturePage').then(m => ({ default: m.default }))),
  // ★ 探针技术库（与 UI 架构库同级）：让 agent 拿最真实探针结果的输入注入真源
  //   （事件真实性分级 / 开源框架 / CDP 命令族 / gizmo 拖拽法 / 拟人化进阶），
  //   真源在 modules/probe-tech/probeTechSpec.ts，本页只做可视化。
  '/admin/probe-tech': React.lazy(() => import('../../modules/probe-tech/ProbeTechPage').then(m => ({ default: m.default }))),
  // 看板模板可视化编辑器（MVP 闭环）：/admin/dashboard-templates/edit/:id
  '/admin/dashboard-templates/edit/:id': React.lazy(() => import('../../modules/dashboard-templates/DashboardEditorPage').then(m => ({ default: m.default }))),
  // ★ 数据源管理（twin_datasources CRUD + 连接测试）
  '/admin/datasources': React.lazy(() => import('../../modules/datasources/DatasourceManagerPage').then(m => ({ default: m.default }))),
  '/admin/ai/assistant': React.lazy(() => import('../../modules/ai').then(m => ({ default: m.AiAssistantPage }))),
  '/admin/ai/models': React.lazy(() => import('../../modules/ai').then(m => ({ default: m.ModelConfigPage }))),
  '/admin/ai/logs': React.lazy(() => import('../../modules/ai').then(m => ({ default: m.ExecLogPage }))),
  '/admin/ai/memory': React.lazy(() => import('../../modules/ai').then(m => ({ default: m.ConversationMemoryPage }))),
  // ★ 标注编辑器后台入口（复用腾空的 twin-dashboard 位置；复用前台组件，前后台同体验）
  '/admin/annotation-editor': React.lazy(() => import('../../../components/3d/annotations/editor/AnnotationEditorApp').then(m => ({ default: m.AnnotationEditorApp }))),
  // ★ 展厅场景编排器（规格 D1：独立编排器页；产出 SceneManifest v3，前台三栏展厅即其消费端）
  '/admin/scene-composer': React.lazy(() => import('../../modules/scene-composer').then(m => ({ default: m.SceneComposerPage }))),
  // ★ 3D 空间编辑（2026-11-08）：轻量化空间装配台，与上面的全功能编排器**并存**
  //   设计依据 docs/02-设计文档/OK编辑器核心设计.md；壳重写、内核（SceneCanvas/Provider/坐标链）复用不复制
  // ★ 菜单入口 = 常规后台页 + iframe（保留 Header/侧栏层级）；编辑器本体在 /spatial-editor
  '/admin/spatial-composer': React.lazy(() => import('../../modules/spatial-composer').then(m => ({ default: m.SpatialComposerEmbed }))),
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
  PlatformHealthPage: '/admin/settings/platform-health',
  OutputsCleanupPage: '/admin/settings/outputs',
  TaskCenterPage: '/admin/tasks',
  DevKnowledgePage: '/admin/dev-knowledge',
  ChangeGatePage: '/admin/change-gate',
  OpsCenterPage: '/admin/ops',
  StreamingTestPage: '/admin/settings/streaming-test',
  SchemaDictPage: '/admin/settings/schema-dict',
  VideoToImgsPage: '/admin/media/video-imgs',
  // [HONGYANG] 宏阳模块入口 key（后端 nav_menus 可挂此 component_key）
  OrbitCapture: '/admin/media/orbit-capture',
  SkeletonMotion: '/admin/media/skeleton-motion',
  MobileManagement: '/admin/mobile',
  DashboardTemplates: '/admin/dashboard-templates',
  UIArchitecture: '/admin/ui-architecture',
  ProbeTech: '/admin/probe-tech',
  AiAssistantPage: '/admin/ai/assistant',
  ModelConfigPage: '/admin/ai/models',
  ExecLogPage: '/admin/ai/logs',
  ConversationMemoryPage: '/admin/ai/memory',
  AnnotationEditor: '/admin/annotation-editor',
  SceneComposer: '/admin/scene-composer',
  /** 轻量化空间装配台（3D 空间编辑）—— 与 SceneComposer 并存，互不影响 */
  SpatialComposer: '/admin/spatial-composer',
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
  // 通用 / 导航
  DashboardOutlined, MenuOutlined, UnorderedListOutlined, BarsOutlined, FilterOutlined, SortAscendingOutlined,
  ColumnWidthOutlined, DragOutlined, ExpandOutlined, CompressOutlined, FullscreenOutlined, LinkOutlined,
  ShareAltOutlined, PushpinOutlined, FlagOutlined, StarOutlined, TrophyOutlined, BulbOutlined,
  // 3D / 空间
  BoxPlotOutlined, BlockOutlined, BuildOutlined, ApartmentOutlined, ClusterOutlined, DeploymentUnitOutlined,
  LayoutOutlined, PartitionOutlined, NodeIndexOutlined, BranchesOutlined, GatewayOutlined, GoldOutlined,
  AimOutlined, CompassOutlined, ScanOutlined, BorderOutlined, EnvironmentOutlined, GlobalOutlined,
  HomeOutlined, BankOutlined,
  // 媒体 / 素材
  CameraOutlined, VideoCameraOutlined, PictureOutlined, PlayCircleOutlined, SoundOutlined, CustomerServiceOutlined,
  FileImageOutlined,
  // 数据 / 图表
  DatabaseOutlined, ApiOutlined, TableOutlined, HddOutlined, CloudServerOutlined, CloudOutlined,
  CloudUploadOutlined, LineChartOutlined, BarChartOutlined, PieChartOutlined, AreaChartOutlined, FundOutlined,
  DotChartOutlined, RadarChartOutlined, HeatMapOutlined, StockOutlined, PercentageOutlined, NumberOutlined,
  // 内容 / 文档
  FileTextOutlined, FileSearchOutlined, FolderOpenOutlined, BookOutlined, ReadOutlined, ProfileOutlined,
  TagOutlined, TagsOutlined, SolutionOutlined, AuditOutlined, FileProtectOutlined,
  // 用户 / 消息
  TeamOutlined, UserOutlined, IdcardOutlined, ContactsOutlined, NotificationOutlined, BellOutlined,
  MessageOutlined, CommentOutlined,
  // 商业 / 运营
  ShopOutlined, ShoppingOutlined, ShoppingCartOutlined, GiftOutlined, CrownOutlined, MoneyCollectOutlined,
  WalletOutlined, AlipayOutlined, WechatOutlined,
  // 系统 / 运维
  SettingOutlined, ToolOutlined, CodeOutlined, BugOutlined, SyncOutlined, ReloadOutlined,
  HistoryOutlined, ClockCircleOutlined, CalendarOutlined, ScheduleOutlined, ImportOutlined, ExportOutlined,
  UploadOutlined, DownloadOutlined, LockOutlined, KeyOutlined, SafetyCertificateOutlined, SecurityScanOutlined,
  AlertOutlined, InfoCircleOutlined, QuestionCircleOutlined, ControlOutlined, SlidersOutlined, WifiOutlined,
  MobileOutlined, DesktopOutlined, TabletOutlined, MonitorOutlined, ThunderboltOutlined, RocketOutlined,
  FireOutlined, EyeOutlined, BgColorsOutlined, HighlightOutlined, FontSizeOutlined, ExperimentOutlined,
  RobotOutlined, SwapOutlined, AppstoreOutlined, AppstoreAddOutlined,
} from '@ant-design/icons';

/**
 * 菜单图标库（2026-11-08 扩容：10 → 131 个，按用途分组）
 *
 * 单一真源：后台「选择图标」弹层把本表直接铺成网格（Object.keys(iconMap)），
 * 新增图标 = 在此加一条 + 确认 antd 图标包里有同名文件（node_modules/@ant-design/icons/<Name>.js）。
 * ★ 顺序即网格顺序：通用/常用放最前，避免用户每次都要滚动寻找。
 * ★ 只写用到的具名导入（不要 `import * as`）——命名空间导入会破坏 tree-shaking，
 *   把整包 800+ 图标打进后台首屏。
 */
export const iconMap: Record<string, ComponentType> = {
  // 通用 / 导航
  DashboardOutlined,
  MenuOutlined,
  UnorderedListOutlined,
  BarsOutlined,
  FilterOutlined,
  SortAscendingOutlined,
  ColumnWidthOutlined,
  DragOutlined,
  ExpandOutlined,
  CompressOutlined,
  FullscreenOutlined,
  LinkOutlined,
  ShareAltOutlined,
  PushpinOutlined,
  FlagOutlined,
  StarOutlined,
  TrophyOutlined,
  BulbOutlined,
  // 3D / 空间
  BoxPlotOutlined,
  BlockOutlined,
  BuildOutlined,
  ApartmentOutlined,
  ClusterOutlined,
  DeploymentUnitOutlined,
  LayoutOutlined,
  PartitionOutlined,
  NodeIndexOutlined,
  BranchesOutlined,
  GatewayOutlined,
  GoldOutlined,
  AimOutlined,
  CompassOutlined,
  ScanOutlined,
  BorderOutlined,
  EnvironmentOutlined,
  GlobalOutlined,
  HomeOutlined,
  BankOutlined,
  // 媒体 / 素材
  CameraOutlined,
  VideoCameraOutlined,
  PictureOutlined,
  PlayCircleOutlined,
  SoundOutlined,
  CustomerServiceOutlined,
  FileImageOutlined,
  // 数据 / 图表
  DatabaseOutlined,
  ApiOutlined,
  TableOutlined,
  HddOutlined,
  CloudServerOutlined,
  CloudOutlined,
  CloudUploadOutlined,
  LineChartOutlined,
  BarChartOutlined,
  PieChartOutlined,
  AreaChartOutlined,
  FundOutlined,
  DotChartOutlined,
  RadarChartOutlined,
  HeatMapOutlined,
  StockOutlined,
  PercentageOutlined,
  NumberOutlined,
  // 内容 / 文档
  FileTextOutlined,
  FileSearchOutlined,
  FolderOpenOutlined,
  BookOutlined,
  ReadOutlined,
  ProfileOutlined,
  TagOutlined,
  TagsOutlined,
  SolutionOutlined,
  AuditOutlined,
  FileProtectOutlined,
  // 用户 / 消息
  TeamOutlined,
  UserOutlined,
  IdcardOutlined,
  ContactsOutlined,
  NotificationOutlined,
  BellOutlined,
  MessageOutlined,
  CommentOutlined,
  // 商业 / 运营
  ShopOutlined,
  ShoppingOutlined,
  ShoppingCartOutlined,
  GiftOutlined,
  CrownOutlined,
  MoneyCollectOutlined,
  WalletOutlined,
  AlipayOutlined,
  WechatOutlined,
  // 系统 / 运维
  SettingOutlined,
  ToolOutlined,
  CodeOutlined,
  BugOutlined,
  SyncOutlined,
  ReloadOutlined,
  HistoryOutlined,
  ClockCircleOutlined,
  CalendarOutlined,
  ScheduleOutlined,
  ImportOutlined,
  ExportOutlined,
  UploadOutlined,
  DownloadOutlined,
  LockOutlined,
  KeyOutlined,
  SafetyCertificateOutlined,
  SecurityScanOutlined,
  AlertOutlined,
  InfoCircleOutlined,
  QuestionCircleOutlined,
  ControlOutlined,
  SlidersOutlined,
  WifiOutlined,
  MobileOutlined,
  DesktopOutlined,
  TabletOutlined,
  MonitorOutlined,
  ThunderboltOutlined,
  RocketOutlined,
  FireOutlined,
  EyeOutlined,
  BgColorsOutlined,
  HighlightOutlined,
  FontSizeOutlined,
  ExperimentOutlined,
  RobotOutlined,
  SwapOutlined,
  AppstoreOutlined,
  AppstoreAddOutlined,
};

/** 菜单图标名 → 组件（未知/缺省返回 null，由调用方决定兜底图标） */
export function resolveIcon(iconName?: string | null): ComponentType | null {
  if (!iconName) return null;
  return iconMap[iconName] ?? null;
}
