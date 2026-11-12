/**
 * 菜单预览的"元数据"：每个菜单 10 字左右的作用说明 + 文件名规则
 * 抓图脚本（capture-menu-preview.mjs）与文档生成脚本（build-menu-preview-md.mjs）共用，避免两处维护。
 */

// 路由 → 10 字左右的作用说明
export const DESC = {
  '/admin': '全局概览与巡检异常',
  '/admin/models': '模型库检索审核',
  '/admin/models/review': '待审模型快速过审',
  '/admin/templates/nav-menus': '配置后台菜单与权限',
  '/admin/templates': '渲染引擎与素材版本',
  '/admin/templates/official': '官网模型属性配置',
  '/admin/experimental/generation': '文图生成 3D 网格',
  '/admin/professional/generation': '官方大模型 3D 生成',
  '/admin/experimental/threepipe-editor': '轻量三维编辑器',
  '/admin/experimental/supersplat': '高斯泼溅在线编辑',
  '/admin/opensplat/generation': '本地训练高斯模型',
  '/admin/settings/api-keys': '第三方服务密钥管理',
  '/admin/settings/supersplat': '抓取公开高斯模型',
  '/admin/settings/model-convert': '模型格式与 LOD 转换',
  '/admin/settings/streaming-test': '流式加载链路测试',
  '/admin/settings/schema-dict': '数据库字典查看',
  '/admin/media/video-imgs': '视频抽帧生成图集',
  '/admin/mobile': '手机端包与页面管理',
  '/admin/annotation-editor': '模型标注与热点编辑',
  '/admin/dashboard-templates': '大屏模板与卡片库',
  '/admin/ai/tools': '智能体工具与审计',
  '/admin/ai/assistant': '后台智能体对话',
  '/admin/ai/models': '大模型渠道与连通性',
  '/admin/ai/logs': '智能体执行日志',
  '/admin/ai/memory': 'AI 会话记忆检索',
  '/admin/professional/img2threejs': '图片转 Three.js 场景',
  '/admin/scene-composer': '展厅场景与动线编排',
  '/admin/settings/platform-health': '巡检项与告警台账',
  '/admin/spatial-composer': '三维空间标注编辑',
  '/admin/settings/outputs': '临时产物清理策略',
  '/admin/dsh/echarts': '数据看板图表模板',
  '/admin/ops': '数据转换与一键打包交付',
  '/admin/tasks': '定时任务与执行记录',
};

// 需要上下文参数的页面（空开会失败/白屏，抓图必须带真实参数）
export const QUERY = {
  '/admin/experimental/supersplat': '?model=ff2be195-a774-419f-83c8-d1ee59729954',
};

// 截图说明里要额外提示的特殊页面
export const NOTE = {
  '/admin/experimental/supersplat': '内嵌 SuperSplat 编辑器，需模型参数；无头浏览器 WebGL 起不来，需 HEADED=1 补截',
  '/admin/settings/streaming-test': '截图为示例大模型（2.7GB PLY）加载中，用于观察流式加载进度',
};

export const slug = (r) => r.replace(/^\/admin\/?/, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '') || 'dashboard';

export const fileName = (idx, route) => `${String(idx).padStart(2, '0')}-${slug(route)}.png`;
