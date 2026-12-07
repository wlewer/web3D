/**
 * 菜单预览的"元数据"：每个菜单的中英文作用说明 + 文件名规则
 * 抓图脚本（capture-menu-preview.mjs）与文档生成脚本（build-menu-preview-md.mjs）共用，避免两处维护。
 *
 * ★ 2026-12-08 修订：
 *   - 补齐 4 个新菜单（4D 模型 / 模型环绕录制 / 骨骼动态体系 / 开发经验与规范）
 *   - 新增 DESC_EN（英文说明），README.md 与 README.en.md 中英对称
 *   - 菜单显示名以服务端 nav_menus 的 label.zh / label.en 为真源，本文件只管"作用说明"
 */

// 路由 → 中文作用说明（10~16 字）
export const DESC = {
  '/admin': '全局概览与巡检异常',
  '/admin/models': '3D 模型库检索审核',
  '/admin/web4d-assets': '4D 作品与帧序列管理',
  '/admin/templates/official': '官网模型属性配置',
  '/admin/scene-composer': '展厅场景与动线编排',
  '/admin/annotation-editor': '模型标注与热点编辑',
  '/admin/spatial-composer': '三维空间标注编辑',
  '/admin/templates': '渲染引擎与素材版本',
  '/admin/dashboard-templates': '大屏模板与卡片库',
  '/admin/experimental/generation': '文图生成 3D 网格',
  '/admin/professional/generation': '官方大模型 3D 生成',
  '/admin/experimental/threepipe-editor': '轻量三维编辑器',
  '/admin/experimental/supersplat': '高斯泼溅在线编辑',
  '/admin/professional/img2threejs': '图片转 Three.js 场景',
  '/admin/opensplat/generation': '本地训练高斯模型',
  '/admin/media/video-imgs': '视频抽帧生成图集',
  '/admin/media/orbit-capture': '模型环绕录制与成片',
  '/admin/media/skeleton-motion': '骨骼人体动作播放',
  '/admin/settings/supersplat': '抓取公开高斯模型',
  '/admin/settings/model-convert': '模型格式与 LOD 转换',
  '/admin/settings/streaming-test': '流式加载链路测试',
  '/admin/mobile': '手机端包与页面管理',
  '/admin/ai/assistant': '后台智能体对话',
  '/admin/ai/models': '大模型渠道与连通性',
  '/admin/ai/logs': '智能体执行日志',
  '/admin/ai/memory': 'AI 会话记忆检索',
  '/admin/ai/tools': '智能体工具与审计',
  '/admin/tasks': '定时任务与执行记录',
  '/admin/dev-knowledge': '开发经验与规范沉淀',
  '/admin/ops': '数据转换与一键打包',
  '/admin/settings/schema-dict': '数据库字典查看',
  '/admin/settings/platform-health': '巡检项与告警台账',
  '/admin/settings/outputs': '临时产物清理策略',
  '/admin/templates/nav-menus': '后台菜单与权限配置',
  '/admin/settings/api-keys': '第三方服务密钥管理',
};

// 路由 → English function description（与 DESC 一一对应）
export const DESC_EN = {
  '/admin': 'Overview, KPIs and inspection alerts',
  '/admin/models': 'Search, review and manage 3D models',
  '/admin/web4d-assets': 'Manage 4D assets and frame sequences',
  '/admin/templates/official': 'Configure official model attributes',
  '/admin/scene-composer': 'Compose showroom scenes and tour paths',
  '/admin/annotation-editor': 'Annotate models and place hotspots',
  '/admin/spatial-composer': 'Edit 3D spatial annotations',
  '/admin/templates': 'Rendering engines and asset versions',
  '/admin/dashboard-templates': 'Dashboard templates and card library',
  '/admin/experimental/generation': 'Generate 3D meshes from text or images',
  '/admin/professional/generation': 'Official large-model 3D generation',
  '/admin/experimental/threepipe-editor': 'Lightweight 3D editor',
  '/admin/experimental/supersplat': 'Online Gaussian splatting editor',
  '/admin/professional/img2threejs': 'Convert images to Three.js scenes',
  '/admin/opensplat/generation': 'Train Gaussian models locally',
  '/admin/media/video-imgs': 'Extract video frames into image sets',
  '/admin/media/orbit-capture': 'Capture model orbits and render videos',
  '/admin/media/skeleton-motion': 'Play motions on rigged human models',
  '/admin/settings/supersplat': 'Fetch public Gaussian models',
  '/admin/settings/model-convert': 'Convert model formats and build LODs',
  '/admin/settings/streaming-test': 'Test the progressive streaming pipeline',
  '/admin/mobile': 'Manage mobile packages and pages',
  '/admin/ai/assistant': 'Chat with the backend AI assistant',
  '/admin/ai/models': 'LLM providers and connectivity checks',
  '/admin/ai/logs': 'AI agent execution logs',
  '/admin/ai/memory': 'Search AI conversation memory',
  '/admin/ai/tools': 'AI agent tools and audit trail',
  '/admin/tasks': 'Scheduled jobs and execution history',
  '/admin/dev-knowledge': 'Development knowledge and conventions',
  '/admin/ops': 'Data conversion and one-click packaging',
  '/admin/settings/schema-dict': 'Browse the database schema dictionary',
  '/admin/settings/platform-health': 'Inspection items and alert records',
  '/admin/settings/outputs': 'Temporary artifact cleanup policies',
  '/admin/templates/nav-menus': 'Configure admin menus and permissions',
  '/admin/settings/api-keys': 'Manage third-party service API keys',
};

// 需要上下文参数的页面（空开会失败/白屏，抓图必须带真实参数）
export const QUERY = {
  '/admin/experimental/supersplat': '?model=ff2be195-a774-419f-83c8-d1ee59729954',
};

// 截图说明里要额外提示的特殊页面
export const NOTE = {
  '/admin/experimental/supersplat': '内嵌 SuperSplat 编辑器，需模型参数；无头浏览器 WebGL 可能不可用，必要时 HEADED=1 补截。',
  '/admin/settings/streaming-test': '展示流式加载链路（2.7GB PLY 渐进上屏）；截图定格在加载进度中，进度条即本页功能的正确展示态。',
  '/admin/media/orbit-capture': '用于环绕录制 3D/4D 模型并导出成片，页面含采集参数与任务状态。',
};

// 英文备注（与 NOTE 对应；无备注的路由省略）
export const NOTE_EN = {
  '/admin/experimental/supersplat': 'Embedded SuperSplat editor; requires a model parameter. WebGL may be unavailable in headless mode.',
  '/admin/settings/streaming-test': 'Progressive streaming of a 2.7GB PLY; the screenshot captures the loading progress bar, which is the expected state of this page.',
  '/admin/media/orbit-capture': 'Capture orbit videos of 3D/4D models with acquisition settings and task status.',
};

export const slug = (r) => r.replace(/^\/admin\/?/, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '') || 'dashboard';

export const fileName = (idx, route) => `${String(idx).padStart(2, '0')}-${slug(route)}.png`;
