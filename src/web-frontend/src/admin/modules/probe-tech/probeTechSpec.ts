/**
 * 开源插件库 · 真源（probe-tech）
 * ============================================================================
 * 目的：把「本项目调用 / 参考过的开源工具」收敛成一份插件库真源。
 * 页签 = 分类（category），网格 = 插件卡（plugin）。以后凡是有帮助的开源工具，
 * 作为插件追加到对应分类即可，页面自动渲染。
 *
 * 状态口径：
 *   in-use    已在项目落地使用（有真实调用点）
 *   reference 调研/参考（尚未接入或仅对照）
 *   watched   关注中（将来可能用）
 */
export type PluginStatus = 'in-use' | 'reference' | 'watched';
export type PluginOrigin = 'third-party' | 'self-built';

export interface PluginCard {
  name: string;
  summary: string;
  repo?: string;
  usage?: string;
  status: PluginStatus;
  origin?: PluginOrigin;
  points?: string[];
  code?: { lang: string; snippet: string };
}

export interface PluginCategory {
  id: string;
  title: string;
  subtitle: string;
  origin: PluginOrigin;
  plugins: PluginCard[];
}

export const PLUGIN_CATEGORIES: PluginCategory[] = [
  {
    id: 'self-built',
    title: '自研插件',
    subtitle: '本项目自己造的插件机制 —— 区别于下方的第三方开源插件',
    origin: 'self-built',
    plugins: [
      {
        name: '健康巡检插件体系',
        summary: '自研插件机制：backend/app/services/health_plugins/ 下每个 .py = 一个插件模块，pkgutil 自动发现 + register_check 契约注册。',
        usage: 'backend/app/services/health_plugins/（27 个巡检插件）',
        status: 'in-use',
        origin: 'self-built',
        points: [
          '自动发现：丢 .py 进目录即加载，无需改核心或后台页面',
          '契约：name 小写+下划线 / description / boundary / fixable 必给 fixer / 不得重名',
          '坏插件不拖垮整体：LOAD_ERRORS 记录 + plugin_contract 自检如实上报',
          '插件市场 API /health/plugins（按模块归组 + 契约违规 + 加载失败）',
          '第三方接入模板 TEMPLATE.py.tpl（复制改名即用）',
        ],
        code: {
          lang: 'py',
          snippet: `# 每个 .py = 一个插件模块；import 时 register_check 注册
from app.services.platform_health import register_check
register_check(
    name="my_check", description="检查什么", boundary="只读安全边界",
    fixable=False, scope="backend",
)`,
        },
      },
      {
        name: '巡检插件清单（27 个）',
        summary: 'route_shadow / api_contract / git_deps / cover_format / backend_error_log / gpu_tdr / lod_integrity / unawaited_coroutine / root_hygiene / writable_paths ...',
        usage: '覆盖路由遮蔽、API 契约、未入库文件、封面格式、静默吞异常、TDR、骨架点径等巡检',
        status: 'in-use',
        origin: 'self-built',
      },
      {
        name: '前端菜单注册表',
        summary: 'admin/core/menu/registry.ts 的 component_key → route 反查，模块页面像插件一样挂载（ui-architecture / probe-tech 即此模式）。',
        usage: 'src/web-frontend/src/admin/core/menu/registry.ts',
        status: 'in-use',
        origin: 'self-built',
      },
      {
        name: '前端工具注册表',
        summary: 'CanvasToolbar 的 TOOL_DEFINITIONS（toolRegistry）——画布工具像插件一样注册（select / drop-* / track）。',
        usage: 'scene-composer/components/toolbar/toolRegistry.tsx',
        status: 'in-use',
        origin: 'self-built',
      },
      {
        name: 'overlay 单一构造器',
        summary: 'buildOverlaySpecs 编辑器与展厅共用同一个构造器，新增卡片类型只加一份定义、两端自动同步。',
        usage: 'src/overlay/buildOverlaySpecs.ts',
        status: 'in-use',
        origin: 'self-built',
      },
    ],
  },
  {
    id: 'browser-automation',
    title: '浏览器自动化',
    subtitle: '驱动浏览器、拿真实输入事件的开源工具（agent 浏览器操作的底层）',
    origin: 'third-party',
    plugins: [
      {
        name: 'Playwright',
        summary: '微软开源浏览器自动化框架，page.mouse/keyboard 在 Chromium 底层走 CDP 真实输入管线。本项目探针主力。',
        repo: 'github.com/microsoft/playwright',
        usage: 'tests/*.mjs 探针（真实鼠标/键盘/滚轮驱动 gizmo、贴墙、拖拽验证）',
        status: 'in-use',
        points: ['page.mouse/keyboard = CDP Input 底层，isTrusted 级真实事件', 'connect_over_cdp 可附加已登录的日常浏览器'],
      },
      {
        name: 'browser-use / Browser Harness',
        summary: 'AI agent 浏览器操作框架。v0.6.0 起弃 Playwright、自有 typed bindings 直接 CDP 驱动 Chromium；Harness 是其后继项目（~2 万 star）。',
        repo: 'github.com/browser-use/browser-harness',
        usage: '参考：agent 自选动作 vs 确定性脚本的取舍',
        status: 'reference',
      },
      {
        name: 'agent-browser',
        summary: 'Rust 原生 ~36k 行，CDP 直连。点击不是 element.click()，而是模拟 mouseMoved→mousePressed→mouseReleased 完整序列。',
        repo: 'github.com/vercel-labs/agent-browser',
        usage: '参考：真实事件序列注入的范式',
        status: 'reference',
      },
      {
        name: 'Puppeteer',
        summary: 'Chrome 官方 CDP 客户端，直接 WebSocket 通信。',
        repo: 'github.com/puppeteer/puppeteer',
        usage: '参考：CDP 直连方案',
        status: 'reference',
      },
      {
        name: 'WebDriver BiDi',
        summary: 'W3C 浏览器双向协议，浏览器原生事件触发（isTrusted 天然 true），无需 9222 调试端口。',
        usage: '参考：Firefox 友好、反检测更隐蔽的输入通道',
        status: 'watched',
      },
    ],
  },
  {
    id: 'probe-truth',
    title: '探针真源',
    subtitle: '让探针拿到最真实结果的输入注入技术（本仓已落地验证）',
    origin: 'third-party',
    plugins: [
      {
        name: '事件真实性分级',
        summary: 'CDP Input.dispatchMouseEvent（isTrusted=true）> Playwright mouse（CDP 底层）> JS 合成事件（isTrusted=false）。',
        usage: '探针选型第一判据：驱动 3D 指针拾取必须用前两级',
        status: 'in-use',
        points: ['JS 合成事件驱动不了 OrbitControls/TransformControls 的 raycast 拾取', 'isTrusted 不足以区分驱动层，反检测要看 event.path/时序'],
      },
      {
        name: 'CDP 输入命令族',
        summary: 'Input.dispatchMouseEvent / dispatchKeyEvent / dispatchTouchEvent 的真实输入注入代码。',
        status: 'in-use',
        code: {
          lang: 'js',
          snippet: `const cdp = await page.context().newCDPSession(page);
await cdp.send('Input.dispatchMouseEvent', {
  type: 'mousePressed', x: 456.9, y: 621,
  button: 'left', buttons: 1, clickCount: 1, pointerType: 'mouse',
});`,
        },
      },
      {
        name: 'gizmo 手柄拖拽真实验证法',
        summary: '3D 手柄 → 屏幕投影 → 真实鼠标序列 → 读文档锚点。本仓实测 X 轴拖拽锚点位移 2.44m。',
        usage: '验证 TransformControls 手柄（实例/面板/标注/卡片四套）',
        status: 'in-use',
        points: ['投影用 cam.project + .ov 容器 rect', '拖拽前必须等相机动画 settle（1.5~2.5s Tween）', '像素↔米用视线深度 viewDepth，非欧氏 distM'],
      },
      {
        name: '拟人化进阶',
        summary: '贝塞尔轨迹、加速度、时序抖动 —— 反检测/指纹识别场景才需要。',
        repo: 'github.com/feder-cr/invisible_playwright',
        usage: '参考：功能验证用不上，反检测场景才需要',
        status: 'watched',
      },
    ],
  },
  {
    id: '3d-rendering',
    title: '3D 渲染',
    subtitle: '三维渲染与高斯泼溅引擎（编辑器/展厅的渲染底座）',
    origin: 'third-party',
    plugins: [
      {
        name: 'three.js',
        summary: 'WebGL 3D 库，TransformControls（gizmo）、OrbitControls、raycast 拾取全部来自它。',
        repo: 'github.com/mrdoob/three.js',
        usage: 'src/components/3d 与 scene-composer 的渲染/gizmo/拾取',
        status: 'in-use',
      },
      {
        name: 'SuperSplat',
        summary: 'PlayCanvas 官方 3DGS 编辑器/查看器，本项目用作高斯模型本地查看与对齐参照。',
        repo: 'github.com/playcanvas/super-splat',
        usage: 'backend/static/supersplat-viewer-*（本地查看器）',
        status: 'in-use',
      },
      {
        name: 'PlayCanvas gizmo',
        summary: '官方 extras/gizmo 旋转工具，本仓 viewer26 已移植（欧拉回读 + 像素对比验收）。',
        repo: 'github.com/playcanvas/engine',
        usage: '旋转工具官方实现（勿自研，见记忆 project-official-gizmo-port）',
        status: 'in-use',
      },
      {
        name: 'Spark 3DGS（sparkjs）',
        summary: '3D 高斯泼溅流式渲染引擎（SplatMesh / LOD / SOG / PCSOGS）。',
        usage: '底模/商品的高斯渲染与体素拾取',
        status: 'in-use',
      },
    ],
  },
  {
    id: 'ai-generation',
    title: 'AI 生成',
    subtitle: '3D 生成与语音合成（导览讲解 / 模型生成链路）',
    origin: 'third-party',
    plugins: [
      {
        name: 'Hunyuan3D',
        summary: '腾讯混元 3D 生成大模型，单图 → 3D 模型。',
        usage: '/generation/upload（生成接口真实契约，见记忆 project-generation-api-contract）',
        status: 'in-use',
      },
      {
        name: 'CosyVoice',
        summary: '阿里语音合成（TTS），导览讲解首选后端。',
        usage: 'backend/app/services/tts_backends/cosyvoice_backend.py',
        status: 'in-use',
      },
      {
        name: 'edge-tts',
        summary: '微软 Edge 免费 TTS，CosyVoice 不可用时的回退。',
        usage: 'backend/app/services/tts_backends/edge_tts_backend.py',
        status: 'in-use',
      },
      {
        name: 'TripoSR',
        summary: '单图 → 3D 快速重建（Fast 3D Reconstruction），已评估降级。',
        repo: 'github.com/VAST-AI-Research/TripoSR',
        usage: '参考：无 GPU 环境下评估后保持版本并降级功能',
        status: 'reference',
      },
      {
        name: 'PhysAg3D',
        summary: '单图 → 带物理交互的 3D 资产（铰链开合/滑块抽拉/软垫回弹）。VLM 智能体 + TRELLIS.2（同款底座）+ 几何/仿真工具 + 渲染观测修订闭环。北大/华为/武大 2026-10。',
        repo: 'github.com/Supra-3D/PhysAg3D',
        usage: 'vendors/PhysAg3D（已克隆，MIT）；学习重点：method/WORKER_PROMPT.md 智能体协议、分层交互表示、修订预算。生成主机需 ≥28GiB 显存 Linux GPU',
        status: 'reference',
      },
    ],
  },
  {
    id: 'ui-components',
    title: 'UI 组件',
    subtitle: '前端组件库与设计令牌（后台 40+ 模块的统一底座）',
    origin: 'third-party',
    plugins: [
      {
        name: 'Ant Design 5',
        summary: '企业级 React UI 组件库，后台唯一组件库。',
        repo: 'github.com/ant-design/ant-design',
        usage: 'admin 后台全部模块（Tabs/Card/Table/Form）',
        status: 'in-use',
      },
      {
        name: '@ant-design/icons',
        summary: 'AntD 官方图标库，菜单/按钮图标来源。',
        usage: 'nav_menus.icon 与工具栏图标',
        status: 'in-use',
      },
      {
        name: 'GrapesJS / Craft.js',
        summary: '可视化页面构建器 —— 已评估：声明式 JSON + 白名单令牌更轻量，未采用。',
        repo: 'github.com/GrapesJS/grapesjs',
        usage: '参考：自定义设计选型结论（见记忆 feedback-oss-selection-lightweight）',
        status: 'reference',
      },
    ],
  },
  {
    id: 'build-engineering',
    title: '构建与工程',
    subtitle: '构建、语言与测试底座',
    origin: 'third-party',
    plugins: [
      {
        name: 'Vite',
        summary: '下一代前端构建工具，dev server / HMR / 打包。',
        repo: 'github.com/vitejs/vite',
        usage: 'src/web-frontend（vite.config、dev/build）',
        status: 'in-use',
      },
      {
        name: 'TypeScript',
        summary: 'JS 超集，类型系统。',
        usage: '全仓前端（tsc -b 体检）',
        status: 'in-use',
      },
      {
        name: 'Vitest',
        summary: 'Vite 原生单测框架。',
        usage: 'src/overlay/*.test.ts（kernel/project/declutter 等 88 用例）',
        status: 'in-use',
      },
      {
        name: 'React 18',
        summary: 'UI 运行时，后台与展厅共用。',
        usage: 'admin + showroom + overlay 内核',
        status: 'in-use',
      },
    ],
  },
];

export const PLUGIN_STATUS_LABEL: Record<PluginStatus, string> = {
  'in-use': '已用',
  reference: '参考',
  watched: '关注',
};
