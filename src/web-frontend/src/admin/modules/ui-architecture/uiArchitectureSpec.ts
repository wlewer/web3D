/**
 * 后台 UI 架构规范 · 单一真源（Single Source of Truth）
 * ==========================================================================
 * 目的：终结「每次布局 UI 都没有参考、要花大量时间纠正」。
 *
 * ★ 使用方式（人 & AI 都适用）：
 *   1. 写新后台页面前，先读本文件的 DESIGN_TOKENS / COMPONENT_SPECS / ANTI_PATTERNS；
 *   2. 需要 Table / Tag / Card / 表单 / 网格时，直接复制 COMPONENT_SPECS[].code；
 *   3. 严禁在页面里写魔法值（#1890ff / padding: 13px / borderRadius: 7px），一律用 Token；
 *   4. UIArchitecturePage.tsx 只是「把本文件渲染成网格」的视图层，不另存一份文案。
 *   5. 问「本系统用了哪些技术 / 跑在哪几种端」→ 读 SYSTEM_ENDPOINTS / SYSTEM_TECH / SYSTEM_FLOWS
 *      （v1.1 独立页签，每条带证据文件路径）；改依赖先核对证据文件再同步这里，别让清单过期。
 *   6. 一页只留一排主导航：筛选器用带边框下拉、放页签条左侧；动作按钮放页头右侧（v1.2）。
 *
 * ★ 数据来源分级（避免把「建议」误当「现状」）：
 *   - [现状] 从项目代码实测读取，附文件路径；
 *   - [约定] 本规范确立的统一写法，后续新页面一律遵守。
 *
 * ★ 真源文件（改规范先改这些地方，再同步本文件）：
 *   · antd Token ................ src/admin/core/config/theme.ts
 *   · 全局设计变量 .............. src/styles/design-tokens.css
 *   · 路由 / 组件注册表 ......... src/admin/core/menu/registry.ts
 *   · 菜单数据 .................. backend/web3d.db → nav_menus(scope='admin')
 *   · 主题 Provider ............. src/admin/core/theme/AdminThemeProvider.tsx
 *
 * 版本：v1.2 · 2026-11-14（单行导航布局：筛选器降级为下拉、动作按钮归页头，消除「上下两排页签」）
 *        v1.1 · 2026-11-14（新增「本系统架构」独立页签：按实测代码盘点全系统技术架构）
 */

export const UI_ARCH_META = {
  version: 'v1.2',
  updatedAt: '2026-11-14',
  route: '/admin/ui-architecture',
  componentKey: 'UIArchitecture',
  menuLabel: 'UI 架构库',
  owner: 'web3D 后台',
  summary:
    '本项目后台为 React 18 + Ant Design 5 单栈，UI 一致性由「antd Token + 全局设计变量 + 组件规范样板」三层保证，' +
    '不需要、也不引入 TDesign / Flutter / UniApp 等第二套设计体系；全系统（前后端 / 手机端 / 原生壳 / 3D 引擎）的真实技术构成见「本系统架构」页签。',
} as const;

/* ==========================================================================
 * 1. 选型结论 —— 回答「咱们到底用哪套 UI 架构」
 * ========================================================================== */
export interface DecisionItem {
  topic: string;
  conclusion: string;
  reason: string;
  verdict: 'adopt' | 'keep' | 'reject';
}

export const DECISIONS: DecisionItem[] = [
  {
    topic: 'UI 组件库',
    conclusion: 'Ant Design 5.29（保持现状，不迁移）',
    reason:
      '后台 40+ 模块全部基于 antd（Table/Form/Modal/Tabs/Card/Tag），主题已在 core/config/theme.ts 定制完成。' +
      '换 TDesign 需重写全部页面，收益仅是「跨 Flutter 统一」——而本项目没有 Flutter 端。',
    verdict: 'keep',
  },
  {
    topic: '设计体系（TDesign / GetLotUI）',
    conclusion: '不引入，沿用「antd Token + 自建 CSS 变量」双层',
    reason:
      'TDesign 的核心价值是「同一 Token 下 React + Flutter 双端实现」。本项目是纯 Web 后台 + 3D 前台，' +
      '无跨端诉求；且已有的 theme.ts 与 design-tokens.css 就是现成 Token 层，缺的只是可视化入口。',
    verdict: 'reject',
  },
  {
    topic: '跨端 UI 框架（Flutter / UniApp / RN）',
    conclusion: '不引入第二套 UI 渲染体系；但移动端确有 3 个原生薄壳',
    reason:
      '【v1.1 事实修正】移动端不止 H5，还有微信小程序 / Capacitor / 鸿蒙三个原生薄壳，但都复用同一套 viewer26 H5 与 design-tokens.css（全貌见「本系统架构」页签）。' +
      '要拒绝的是引入第二套 UI 组件体系，否则 Token 与组件规范必然分裂。',
    verdict: 'reject',
  },
  {
    topic: '一致性落地手段',
    conclusion: 'Token 单一真源 + 组件样板 + 反例清单（本页即入口）',
    reason:
      '把「禁止硬编码魔法值」「优先复用既有组件」「反例清单」固化成 spec 数据文件，' +
      '人和 AI 都能直接读取，比每次在提示词里口头强调更可靠。',
    verdict: 'adopt',
  },
  {
    topic: '后台菜单 / 路由',
    conclusion: '后端 nav_menus 表驱动，component_key → registry.ts 解析组件',
    reason:
      '新增页面只需 ① registry.ts 加 2 条映射 ② seed 脚本插入一条菜单，无需改 App.tsx 硬编码路由表。',
    verdict: 'keep',
  },
];

/* ==========================================================================
 * 2. 技术栈 —— [现状] 实测自 package.json / 后端环境
 * ========================================================================== */
export type TechGroup = '框架与语言' | 'UI 与组件' | '状态与路由' | '构建与工程' | '3D 与可视化' | '后端与数据';

export interface TechCard {
  group: TechGroup;
  name: string;
  version: string;
  role: string;
  source: string;
}

export const TECH_STACK: TechCard[] = [
  { group: '框架与语言', name: 'React', version: '18.3.1', role: 'UI 基础库（函数组件 + Hooks）', source: 'package.json' },
  { group: '框架与语言', name: 'TypeScript', version: '~6.0.2', role: '类型闸门，tsc -b 零红线方可交付', source: 'package.json / tsconfig' },
  { group: 'UI 与组件', name: 'Ant Design', version: '^5.29.3', role: '后台唯一组件库（Token 体系）', source: 'package.json' },
  { group: 'UI 与组件', name: '@ant-design/icons', version: '^5.6.1', role: '图标单一来源，registry.ts 具名导入', source: 'package.json' },
  { group: 'UI 与组件', name: 'antd ConfigProvider', version: '内置', role: 'light/dark 双主题 + 10 语言 locale', source: 'core/theme/AdminThemeProvider.tsx' },
  { group: '状态与路由', name: 'react-router-dom', version: '^7.14.1', role: '路由；后台用 useLocation + registry 解析', source: 'package.json / admin/App.tsx' },
  { group: '状态与路由', name: 'Zustand', version: '^5.0.12', role: '局部/编辑器状态', source: 'package.json' },
  { group: '状态与路由', name: '@tanstack/react-query', version: '^4.36.1', role: '服务端状态与缓存', source: 'package.json' },
  { group: '状态与路由', name: 'Axios', version: '^1.15.0', role: 'HTTP；响应拦截器转 camelCase', source: 'package.json / core/menu/providers/axios' },
  { group: '构建与工程', name: 'Vite', version: '^8.0.4', role: 'dev server(5173) / 生产构建', source: 'package.json' },
  { group: '构建与工程', name: 'Vitest', version: '^3.0.0', role: '前端单测（真调函数体 + 阴性对照）', source: 'package.json / vitest.config.ts' },
  { group: '构建与工程', name: 'CSS 变量层', version: '自建', role: 'src/styles/design-tokens.css 定义色板/间距/圆角/字号', source: 'styles/design-tokens.css' },
  { group: '3D 与可视化', name: 'Three.js / R3F', version: '0.180 / 8.x', role: '3D 场景与标注编辑器', source: 'package.json' },
  { group: '3D 与可视化', name: 'PlayCanvas / SuperSplat', version: '2.18 / 1.19', role: '3DGS 查看器与编辑器', source: 'package.json' },
  { group: '3D 与可视化', name: 'ECharts', version: '^6.1.0', role: '看板图表（dashboard-templates）', source: 'package.json' },
  { group: '后端与数据', name: 'FastAPI', version: 'Python 3.12', role: 'REST API（/api/v1/*、/nav-menus）', source: 'backend/app' },
  { group: '后端与数据', name: 'SQLite', version: 'web3d.db', role: '菜单/模型/模板等元数据', source: 'backend/web3d.db' },
  { group: '后端与数据', name: 'nav_menus 表', version: 'DB 驱动', role: '后台侧边栏菜单树，component_key 关联前端', source: 'backend/database/migrations/seed_*.py' },
];

/* ==========================================================================
 * 2B. 本系统真实技术架构 —— v1.1 新增，独立页签 `system` 的唯一数据真源
 * --------------------------------------------------------------------------
 * ★ 与 §2 TECH_STACK 的分工（严禁两套清单各自漂移）：
 *   - TECH_STACK  = UI 规范速查（写后台页面时看），版本由 package.json 实测；
 *   - SYSTEM_*    = 全系统真实架构全景（架构评审 / 新人入门 / 复制给 AI 时看），
 *                   UI 条目通过 uiTech() 从 TECH_STACK 派生，不重复抄一遍版本。
 * ★ 每条 SYSTEM_TECH 必带 source（真实存在的证据文件）；改依赖先核对真源再改这里。
 * ★ 取证日期 2026-11-14，所有证据路径已逐个 existence 校验。
 * ★ status 诚实标注：'在用' = 生产链路在用；'实验/探针' = 有真机/构建产物但未作为正式发布端。
 * ========================================================================== */

/** 运行终端 / 运行形态：回答「本系统到底跑在哪几种地方」 */
export interface SystemEndpoint {
  key: string;
  name: string;
  kind: string;
  /** 该端实际使用的 UI 体系（不臆测，按代码） */
  uiSystem: string;
  /** 核心技术构成 */
  stack: string;
  /** 入口 / 证据文件路径 */
  entry: string;
  status: '在用' | '实验/探针';
  /** 关键约束或已踩过的坑（可验证的事实，不写空话） */
  note: string;
}

export const SYSTEM_ENDPOINTS: SystemEndpoint[] = [
  {
    key: 'admin-web', name: '后台管理 Web', kind: '桌面 Web · SPA',
    uiSystem: 'Ant Design 5.29（ConfigProvider Token）+ design-tokens.css',
    stack: 'React 18.3 · TypeScript 6 · Vite 8 · react-router 7 · Refine 4 · Zustand / React Query',
    entry: 'src/web-frontend/src/admin/App.tsx',
    status: '在用',
    note: '菜单由后端 nav_menus 表驱动，component_key → core/menu/registry.ts 懒加载；新增页面不改硬编码路由表。',
  },
  {
    key: 'front-web', name: '前台官网 / 展厅 Web', kind: '桌面 + 移动响应式 Web',
    uiSystem: 'design-tokens.css 暗色色板 + 自研组件（不引 antd 数据密集组件）',
    stack: 'React 18 · Spark / Aholo / Three.js(R3F) · PlayCanvas · ECharts',
    entry: 'src/web-frontend/src/pages · showroom · showcase · editor',
    status: '在用',
    note: '场景编辑器（editor / vrlab）与展厅共用同一套 3D 组件；i18n 由 src/i18n + scripts/i18n 工具链维护。',
  },
  {
    key: 'mobile-h5', name: '手机端 H5（共享内核）', kind: '移动浏览器 H5',
    uiSystem: '与前台共用 design-tokens.css，同一份响应式断点',
    stack: 'React 18 · viewer26 直开 / iframe · hls.js',
    entry: 'backend/static/supersplat-viewer26/index.html',
    status: '在用',
    note: '<768px 单列、禁 Table、触控目标 ≥44px；是所有原生壳共同加载的 H5 内核，不是独立第二套 UI。',
  },
  {
    key: 'wechat-miniprogram', name: '微信小程序', kind: '微信原生小程序（非 UniApp / Taro）',
    uiSystem: '原生 WXML / WXSS + app.json 自定义色板（window / tabBar）',
    stack: '原生小程序 · three-platformize · web-view 嵌 viewer26 · 原生 canvas WebGL1 降级',
    entry: 'mobile-apps/miniprogram/app.json',
    status: '实验/探针',
    note: '已注册 9 个页面；viewer 主链路 URL 必带 wb=1（否则四层不生效），30s bindload 看门狗，失败降级 pages/viewer-native；web-view 域名须 https + 已登记业务域名。',
  },
  {
    key: 'capacitor-app', name: 'Capacitor 原生 App', kind: 'Android / iOS 原生壳（WebView）',
    uiSystem: '共享 viewer26 H5，无原生 UI 组件重写',
    stack: 'Capacitor 8 · @capacitor/android · @capacitor/ios · WebView · fflate',
    entry: 'mobile-apps/capacitor-app/capacitor.config.json',
    status: '实验/探针',
    note: 'appId com.web3d.viewer，webDir=www；mobile-apps/ 下留有 20+ 个真机 debug APK（真机 3DGS WebGL2 / WebGPU 验证产物）。',
  },
  {
    key: 'harmonyos', name: '鸿蒙 ArkTS 薄壳', kind: 'HarmonyOS 原生薄壳',
    uiSystem: '共享 viewer26 H5，ArkTS 只提供 <Web> 容器',
    stack: 'ArkTS · <Web> · rawfile/www/viewer26',
    entry: 'mobile-apps/harmonyos/oh-package.json5',
    status: '实验/探针',
    note: '零运行时 npm 依赖（仅 @ohos/hypium 测试），靠 sync-www.bat 同步共享 H5，不复制第二份引擎代码。',
  },
  {
    key: 'viewer26', name: '3D 查看器 viewer26', kind: '独立静态站点（iframe / web-view 嵌入）',
    uiSystem: '引擎内联 UI，不使用后台 antd',
    stack: 'WebGL2 → QuadRenderer → GLSL 四层 LOD / WebGPU 回落 · PLY / SPLAT / SPZ / SOG / KSPLAT',
    entry: 'backend/static/supersplat-viewer26/index.html',
    status: '在用',
    note: '渐进揭幕四层总开关由 URL 的 wb=1 控制；H5 链（小程序 web-view / iframe）不带即只换壳、四层全失效。',
  },
  {
    key: 'backend-api', name: '后端服务', kind: 'REST API / 异步任务管线',
    uiSystem: '不提供 UI，仅 JSON 契约（请求 snake_case / axios 响应 camelCase）',
    stack: 'FastAPI 0.109 · Uvicorn 0.27 · Pydantic 2 · SQLAlchemy 2 · Redis · SQLite / PostgreSQL',
    entry: 'backend/app/main.py',
    status: '在用',
    note: '40+ /api/v1 模块；多租户中间件 + /static-models 扩展名白名单（防训练原图泄露）。',
  },
];

/** 技术分层（按层，不按端）—— 每条必带证据文件 */
export type SystemLayer =
  | '终端与运行形态' | '前端框架层' | 'UI 体系层' | '3D 引擎与格式层'
  | '移动原生壳层' | '后端服务层' | '数据与存储层' | 'AI / 3D 算法层' | '工程与部署层';

export interface SystemTechItem {
  layer: SystemLayer;
  name: string;
  version: string;
  role: string;
  /** 证据文件（真实存在，改依赖先核对这里） */
  source: string;
  status: '在用' | '实验/探针';
  /** 生效终端（与 SYSTEM_ENDPOINTS[].key 对应） */
  terminals: string[];
}

/**
 * 从 §2 TECH_STACK 派生 UI 条目：版本只维护一份。
 * 若引用名写错，页面会显式显示「真源缺失」，不会静默给出过期版本、也不会崩页面。
 */
const uiTech = (names: string[], layer: SystemLayer, terminals: string[]): SystemTechItem[] =>
  names.map((name) => {
    const t = TECH_STACK.find((x) => x.name === name);
    return t
      ? { layer, name: t.name, version: t.version, role: t.role, source: t.source, status: '在用' as const, terminals }
      : {
        layer, name, version: '—', role: '⚠️ 真源缺失：请核对 TECH_STACK 的 name',
        source: 'uiArchitectureSpec.ts', status: '实验/探针' as const, terminals,
      };
  });

const WEB_TERMINALS = ['admin-web', 'front-web', 'mobile-h5', 'viewer26'];

export const SYSTEM_TECH: SystemTechItem[] = [
  // —— 前端框架层 / UI 体系层：直接派生自 TECH_STACK，杜绝版本二次抄写 ——
  ...uiTech(['React', 'TypeScript', 'react-router-dom', 'Zustand', '@tanstack/react-query', 'Axios', 'Vite', 'Vitest'], '前端框架层', WEB_TERMINALS),
  ...uiTech(['Ant Design', '@ant-design/icons', 'antd ConfigProvider', 'CSS 变量层'], 'UI 体系层', ['admin-web']),
  ...uiTech(['Three.js / R3F', 'PlayCanvas / SuperSplat', 'ECharts'], '3D 引擎与格式层', ['front-web', 'viewer26']),

  // —— 终端与运行形态层：8 个端自身 ——
  ...SYSTEM_ENDPOINTS.map((e) => ({
    layer: '终端与运行形态' as const,
    name: e.name,
    version: e.status,
    role: `${e.kind} · ${e.stack}`,
    source: e.entry,
    status: e.status,
    terminals: [e.key],
  })),

  // —— 3D 引擎与格式层：viewer26 / 开源引擎 / 格式 ——
  { layer: '3D 引擎与格式层', name: 'SuperSplat Viewer26（自研四层）', version: '静态站点', role: '渐进揭幕 L1~L4、LOD 八叉树、WebGL2 GLSL 主链路', source: 'backend/static/supersplat-viewer26/index.html', status: '在用', terminals: ['viewer26', 'mobile-h5', 'wechat-miniprogram', 'capacitor-app', 'harmonyos'] },
  { layer: '3D 引擎与格式层', name: '@sparkjsdev/spark', version: '^2.2.0', role: 'Three.js 体系 3DGS 渲染（前台展厅）', source: 'src/web-frontend/package.json', status: '在用', terminals: ['front-web'] },
  { layer: '3D 引擎与格式层', name: '@manycore/aholo-viewer', version: '^1.5.1', role: '第三方 3D 查看器接入（Showcase）', source: 'src/web-frontend/package.json', status: '在用', terminals: ['front-web'] },
  { layer: '3D 引擎与格式层', name: 'splat-transform / supersplat', version: '仓库内子项目', role: 'PLY / SOG / SPZ / KSPLAT 格式互转与压缩', source: 'src/splat-transform · src/supersplat', status: '在用', terminals: ['viewer26'] },
  { layer: '3D 引擎与格式层', name: 'hls.js', version: '^1.6.17', role: '视频流 / 展厅媒体播放', source: 'src/web-frontend/package.json', status: '在用', terminals: ['front-web', 'mobile-h5'] },

  // —— 移动原生壳层 ——
  { layer: '移动原生壳层', name: '微信原生小程序', version: 'app.json 9 页面', role: '画廊 / 生成 / 任务 / 用户 + viewer(web-view) + viewer-native(canvas 降级)', source: 'mobile-apps/miniprogram/app.json', status: '实验/探针', terminals: ['wechat-miniprogram'] },
  { layer: '移动原生壳层', name: 'three-platformize', version: '^1.133.3', role: '小程序内 Three.js 兼容层（原生 canvas 降级渲染）', source: 'mobile-apps/miniprogram/package.json', status: '实验/探针', terminals: ['wechat-miniprogram'] },
  { layer: '移动原生壳层', name: 'Capacitor', version: '^8.5.0', role: 'Android / iOS WebView 壳 + 原生插件（http / filesystem / share / sqlite / splash）', source: 'mobile-apps/capacitor-app/package.json', status: '实验/探针', terminals: ['capacitor-app'] },
  { layer: '移动原生壳层', name: 'fflate', version: '^0.8.2', role: 'App 内 SOG / ZIP 分片解压', source: 'mobile-apps/capacitor-app/package.json', status: '实验/探针', terminals: ['capacitor-app'] },
  { layer: '移动原生壳层', name: 'ArkTS + <Web>', version: 'HarmonyOS', role: '鸿蒙薄壳，rawfile/www 加载共享 H5', source: 'mobile-apps/harmonyos/oh-package.json5', status: '实验/探针', terminals: ['harmonyos'] },
  { layer: '移动原生壳层', name: 'web-view + wb=1 契约', version: '必带参数', role: '小程序查看器 URL 必须带 wb=1 才启用四层 LOD；另配 30s 看门狗', source: 'mobile-apps/miniprogram/utils/viewer.js', status: '在用', terminals: ['wechat-miniprogram', 'viewer26'] },

  // —— 后端服务层 ——
  { layer: '后端服务层', name: 'FastAPI', version: '0.109.0', role: 'REST API 主体（/api/v1/* 40+ 模块）、CORS、静态挂载', source: 'backend/requirements.txt · backend/app/main.py', status: '在用', terminals: ['backend-api'] },
  { layer: '后端服务层', name: 'Uvicorn', version: '0.27.0', role: 'ASGI 服务器（dev 带 --reload，prod 单实例）', source: 'backend/requirements.txt', status: '在用', terminals: ['backend-api'] },
  { layer: '后端服务层', name: 'Pydantic + pydantic-settings', version: '2.5.3 / 2.1.0', role: '请求校验、配置与 .env 读取', source: 'backend/requirements.txt', status: '在用', terminals: ['backend-api'] },
  { layer: '后端服务层', name: 'SQLAlchemy + Alembic', version: '2.0.25 / 1.13.1', role: 'ORM 与迁移', source: 'backend/requirements.txt', status: '在用', terminals: ['backend-api'] },
  { layer: '后端服务层', name: 'JWT + passlib + slowapi', version: 'python-jose 3.3 / slowapi ≥0.1.9', role: '鉴权、密码哈希、接口限流', source: 'backend/requirements.txt', status: '在用', terminals: ['backend-api'] },
  { layer: '后端服务层', name: '多租户中间件', version: '自研', role: 'TenantResolverMiddleware + install_tenant_filter 数据隔离', source: 'backend/app/main.py', status: '在用', terminals: ['backend-api', 'admin-web'] },
  { layer: '后端服务层', name: 'StaticModelsGuardMiddleware', version: '自研', role: '/static-models 扩展名白名单，拦截训练原图与 _work_ 目录', source: 'backend/app/main.py', status: '在用', terminals: ['backend-api', 'viewer26'] },

  // —— 数据与存储层 ——
  { layer: '数据与存储层', name: 'SQLite', version: 'web3d.db', role: '菜单 / 模型 / 模板 / 场景等元数据（默认库）', source: 'backend/web3d.db', status: '在用', terminals: ['backend-api'] },
  { layer: '数据与存储层', name: 'PostgreSQL', version: 'asyncpg 0.29 / psycopg2 2.9.9', role: '可选生产库（docker-compose 提供 PG 实例）', source: 'backend/requirements.txt · backend/docker-compose.yml', status: '在用', terminals: ['backend-api'] },
  { layer: '数据与存储层', name: 'Redis', version: 'redis[hiredis] ≥5.0', role: 'TaskStore 任务状态持久化、缓存、限流', source: 'backend/requirements.txt · backend/app/core/redis_client.py', status: '在用', terminals: ['backend-api'] },
  { layer: '数据与存储层', name: 'nav_menus 表', version: 'DB 驱动', role: '后台侧边栏菜单树；component_key 关联前端 registry.ts', source: 'backend/database/migrations/seed_ui_architecture_menu.py', status: '在用', terminals: ['backend-api', 'admin-web'] },

  // —— AI / 3D 算法层 ——
  { layer: 'AI / 3D 算法层', name: 'OpenSplat + COLMAP', version: 'vendors/openSplat', role: '上传 → COLMAP → 训练 → 迭代精修（3DGS）', source: 'vendors/openSplat/train_pipeline.py', status: '在用', terminals: ['backend-api', 'admin-web'] },
  { layer: 'AI / 3D 算法层', name: 'OpenCV / trimesh / numpy', version: '4.9 / 4.11 / 1.26', role: '视频抽帧、网格处理、数值计算', source: 'backend/requirements.txt · backend/app/api/v1/media.py', status: '在用', terminals: ['backend-api'] },
  { layer: 'AI / 3D 算法层', name: 'rembg / scikit-image / pymeshlab', version: '≥2.0.55 / ≥0.22 / 2023.12', role: '背景移除、图像算法、网格减面', source: 'backend/requirements.txt', status: '在用', terminals: ['backend-api'] },
  { layer: 'AI / 3D 算法层', name: 'fast-simplification / networkx', version: '≥0.1.10 / ≥3.0', role: 'LOD 减面与八叉树构建', source: 'backend/requirements.txt', status: '在用', terminals: ['backend-api', 'viewer26'] },
  { layer: 'AI / 3D 算法层', name: '腾讯云混元 3D SDK', version: '≥3.1.83', role: '云端 AI 生成 3D（rapid / pro）', source: 'backend/requirements.txt', status: '在用', terminals: ['backend-api', 'admin-web'] },
  { layer: 'AI / 3D 算法层', name: 'edge-tts / CosyVoice', version: '可切换后端', role: '展厅语音导览合成（发布路径不 await 合成）', source: 'backend/app/services/tts_backends/', status: '在用', terminals: ['backend-api', 'front-web'] },
  { layer: 'AI / 3D 算法层', name: 'Hunyuan3D / TripoSR / SF3D（GPU）', version: 'Mock / 降级', role: '本地 GPU 生成模型，未装权重前走程序化 fallback', source: 'backend/requirements.txt（模块 3~7 注释）', status: '实验/探针', terminals: ['backend-api'] },

  // —— 工程与部署层 ——
  { layer: '工程与部署层', name: 'npm workspaces Monorepo', version: '根 package.json', role: 'src/web-frontend + mobile-apps/capacitor-app 两个 workspace', source: 'package.json', status: '在用', terminals: ['admin-web', 'front-web', 'capacitor-app'] },
  { layer: '工程与部署层', name: 'Docker Compose', version: '4 份 compose', role: 'dev-pg / offline / data-only / 默认编排', source: 'backend/docker-compose.yml', status: '在用', terminals: ['backend-api'] },
  { layer: '工程与部署层', name: 'tsc -b 类型闸门', version: 'TS 6.0', role: '前端改动零红线方可交付', source: '.codebuddy/rules/ts-typecheck-gate.mdc', status: '在用', terminals: ['admin-web', 'front-web'] },
  { layer: '工程与部署层', name: 'Vitest + Playwright', version: '^3.0 / ^1.62', role: '单测 + 运行时截图取证（tests/probe.mjs 等）', source: 'src/web-frontend/package.json · package.json', status: '在用', terminals: ['admin-web', 'front-web', 'viewer26'] },
  { layer: '工程与部署层', name: 'i18n 工具链', version: 'scripts/i18n/*', role: '10 语言 locale + 自动同步 / 覆盖率门禁', source: 'src/web-frontend/src/i18n · scripts/i18n', status: '在用', terminals: ['admin-web', 'front-web'] },
];

/** 关键调用链路：数据 / 请求到底怎么走（架构评审最常问的部分） */
export interface SystemFlow { name: string; path: string; note: string; source: string }

export const SYSTEM_FLOWS: SystemFlow[] = [
  {
    name: '后台页面渲染',
    path: 'GET /api/v1/nav-menus → useAdminMenu → component_key → registry.ts → React.lazy 页面 → theme.ts Token → /api/v1/*',
    note: '菜单是 DB 驱动的，不是前端硬编码路由表；component_key 对不上就会点开空白。',
    source: 'src/web-frontend/src/admin/core/menu/registry.ts',
  },
  {
    name: '3D 模型上屏',
    path: '上传 → COLMAP / OpenSplat 训练 → PLY / SOG / SPZ → /static-models 白名单 → viewer26（WebGL2 GLSL 四层 LOD）→ iframe / web-view',
    note: 'meta.json 与 webp 分片必须走专用 API 或放行前缀；裸 URL 会被安全中间件拦掉。',
    source: 'backend/app/main.py · vendors/openSplat/train_pipeline.py',
  },
  {
    name: '小程序查看模型',
    path: 'pages/viewer → utils/viewer.buildGsplatUrl(wb=1) → web-view(https 已登记域名) → viewer26 → 30s 看门狗 → pages/viewer-native(canvas WebGL1)',
    note: '不带 wb=1 则四层全失效，只换壳；看门狗防止 bindload 永不触发导致白屏。',
    source: 'mobile-apps/miniprogram/utils/viewer.js',
  },
  {
    name: '视频抽帧',
    path: 'VideoToImgsPage → POST /api/v1/media/extract → OpenCV CAP_PROP_POS_MSEC seek → [start,end) 等间隔采样 → 帧文件',
    note: '前后端共用 ceil-eps 帧数公式与 resolveSampleEndSec，避免预估/实抽/进度分母三处不一致。',
    source: 'backend/app/api/v1/media.py · src/web-frontend/src/admin/modules/media/extractUtils.ts',
  },
  {
    name: '展厅语音导览',
    path: 'scenes.data JSON 开关 → _iter_speech_targets → edge-tts / CosyVoice → 原子写缓存 → publish 只做命中检查',
    note: '发布路径绝不 await 合成；未命中缓存时不下发 audioUrl，前台静默降级。',
    source: 'backend/app/services/audio_guide.py',
  },
];

/** 按层分组（页面渲染顺序稳定，不依赖数组偶然顺序） */
export const SYSTEM_LAYERS: SystemLayer[] = [
  '终端与运行形态', '前端框架层', 'UI 体系层', '3D 引擎与格式层', '移动原生壳层',
  '后端服务层', '数据与存储层', 'AI / 3D 算法层', '工程与部署层',
];

/* ==========================================================================
 * 3. UI 分层与调用链 —— [现状]
 * ========================================================================== */
export interface LayerItem {
  order: number;
  layer: string;
  file: string;
  duty: string;
  calls: string;
}

export const LAYERS: LayerItem[] = [
  { order: 1, layer: '应用入口', file: 'src/main.tsx / admin/index.tsx', duty: '挂载 Refine Provider、全局样式', calls: '→ AdminThemeProvider' },
  { order: 2, layer: '主题层', file: 'admin/core/theme/AdminThemeProvider.tsx', duty: 'ConfigProvider 注入 antd Token / locale / direction', calls: '→ core/config/theme.ts' },
  { order: 3, layer: '路由解析', file: 'admin/App.tsx', duty: 'useLocation → componentRegistry 精确匹配（动态路由正则兜底）', calls: '→ core/menu/registry.ts' },
  { order: 4, layer: '菜单数据', file: 'backend nav_menus', duty: 'GET /nav-menus 拉菜单树，component_key 反查 route', calls: '→ useAdminMenu.tsx' },
  { order: 5, layer: '布局壳', file: 'admin/layout/（AdminSider / AdminHeader）', duty: '侧栏 + 顶栏 + Content，ErrorBoundary / Suspense', calls: '→ 业务页面' },
  { order: 6, layer: '页面层', file: 'admin/modules/<业务>/XxxPage.tsx', duty: '用 antd 组件拼装，模块内 .css 管局部样式', calls: '→ 组件规范样板' },
  { order: 7, layer: '服务层', file: 'admin/core/menu/providers/axios 等', duty: 'axiosInstance（camel）/ apiFetch（snake）', calls: '→ FastAPI /api/v1' },
  { order: 8, layer: '后端', file: 'backend/app/api/v1/*', duty: '业务接口、菜单、上传、抽帧、3DGS 管线', calls: '→ SQLite / 文件系统' },
];

/* ==========================================================================
 * 4. 设计 Token —— [现状] 全部取自 theme.ts / design-tokens.css
 * ========================================================================== */
export interface TokenEntry { name: string; value: string; note?: string }

export const DESIGN_TOKENS = {
  colors: [
    { name: 'colorPrimary', value: '#667eea', note: '品牌主色（theme.ts）' },
    { name: 'colorSuccess', value: '#52c41a' },
    { name: 'colorWarning', value: '#faad14' },
    { name: 'colorError', value: '#ff4d4f' },
    { name: 'colorInfo', value: '#667eea' },
    { name: 'Layout.bodyBg', value: '#f5f5f7', note: '后台内容区底色' },
    { name: 'Table.headerBg', value: '#fafafa' },
    { name: 'Tag.defaultBg', value: '#f0f0f5' },
    { name: '--color-primary', value: '#3b82f6', note: 'design-tokens.css（前台/3D 展示层）' },
    { name: '--color-accent', value: '#06b6d4' },
    { name: '--color-success', value: '#10b981' },
    { name: '--color-error', value: '#ef4444' },
  ] as TokenEntry[],
  radius: [
    { name: 'borderRadiusSM', value: '4px' },
    { name: 'borderRadius', value: '6px', note: '默认' },
    { name: 'borderRadiusLG', value: '8px' },
    { name: 'Tag.borderRadiusSM', value: '10px', note: '标签胶囊' },
    { name: '页面容器', value: '16px', note: '[约定] .tpl-lib-page 同款白面板' },
  ] as TokenEntry[],
  spacing: [
    { name: 'paddingXS', value: '8px' },
    { name: 'paddingSM', value: '12px' },
    { name: 'padding', value: '16px' },
    { name: 'paddingLG', value: '24px' },
    { name: '网格 gutter', value: '[20, 20]', note: '[约定] Row gutter' },
  ] as TokenEntry[],
  typography: [
    { name: 'fontSize', value: '14px' },
    { name: 'fontSizeLG', value: '16px' },
    { name: 'fontSizeSM', value: '12px' },
    { name: 'Table.fontSize', value: '13px' },
    { name: 'lineHeight', value: '1.5715' },
  ] as TokenEntry[],
  control: [
    { name: 'controlHeightSM', value: '28px' },
    { name: 'controlHeight', value: '34px' },
    { name: 'controlHeightLG', value: '40px' },
    { name: 'Table.cellPaddingBlock', value: '12px' },
    { name: 'Table.cellPaddingInline', value: '16px' },
  ] as TokenEntry[],
};

/* ==========================================================================
 * 5. 组件规范样板 —— [约定] 以后 Table / 标签 / 卡片统一照抄
 * ========================================================================== */
export interface ComponentSpec {
  key: string;
  name: string;
  icon: string;
  summary: string;
  rules: string[];
  code: string[];
  source: string;
}

/** 生成代码行数组（页面渲染时 join('\n')；用数组避免模板字符串嵌套反引号） */
const codeLines = (...arr: string[]) => arr;

export const COMPONENT_SPECS: ComponentSpec[] = [
  {
    key: 'page',
    name: '页面容器',
    icon: 'LayoutOutlined',
    summary: '所有后台列表页统一收进一张白面板：描边 + 16px 圆角 + 轻阴影，卡片网格落在面板内。',
    rules: [
      '根节点固定 class="uia-page"（本项目模板库用 .tpl-lib-page），padding 18px 22px 32px',
      '背景/边框色取自 antd token（colorBgContainer / colorBorderSecondary），不写 #fff 魔法值',
      '页面标题用 Typography.Title level={4}，副说明用 Text type="secondary"',
    ],
    code: codeLines(
      "import { theme, Typography } from 'antd';",
      '',
      'const { token } = theme.useToken();',
      'return (',
      '  <div className="uia-page" style={{',
      '    background: token.colorBgContainer,',
      '    border: `1px solid ${token.colorBorderSecondary}`,',
      '    borderRadius: 16,',
      '    padding: `18px 22px 32px`,',
      '  }}>',
      '    <Typography.Title level={4} style={{ marginTop: 0 }}>页面标题</Typography.Title>',
      '    {/* 内容 */}',
      '  </div>',
      ');',
    ),
    source: 'admin/modules/dashboard-templates/templateLibrary.css',
  },
  {
    key: 'grid',
    name: '网格布局 Row/Col',
    icon: 'AppstoreOutlined',
    summary: '卡片列表统一 24 栅格，响应式断点 xs24 / sm12 / md8 / lg6 / xl4，gutter [20,20]。',
    rules: [
      '禁手写 display:grid + 魔法 minmax；统一 Row + Col 保证与 antd 断点一致',
      '大屏模板卡 6 列（xl=4），表单/详情类用 xs24 / lg12',
    ],
    code: codeLines(
      "import { Row, Col, Card } from 'antd';",
      '',
      '<Row gutter={[20, 20]}>',
      '  {items.map((it) => (',
      '    <Col key={it.id} xs={24} sm={12} md={8} lg={6} xl={4}>',
      '      <Card hoverable styles={{ body: { padding: 12 } }}>',
      '        {/* 卡片内容 */}',
      '      </Card>',
      '    </Col>',
      '  ))}',
      '</Row>',
    ),
    source: 'admin/modules/dashboard-templates/DashboardTemplatesPage.tsx',
  },
  {
    key: 'table',
    name: '数据表格 Table',
    icon: 'TableOutlined',
    summary: '统一 rowKey / size / pagination / scroll / 空态；表头、行高、字号由 theme.ts 的 Table Token 全局控制，页面禁止覆盖。',
    rules: [
      '必写 rowKey（用稳定的 id，禁止用数组下标）',
      '分页统一 showSizeChanger + showTotal，pageSize 默认 20',
      '列宽用 width 固定关键列，长文本用 ellipsis: true，禁在 render 里塞复杂布局',
      '表头/单元格样式禁止内联覆盖（已在 core/config/theme.ts 的 components.Table 统一）',
      'loading、空态用 antd 原生，不要自绘 skeleton',
    ],
    code: codeLines(
      "import { Table, Tag } from 'antd';",
      '',
      'const columns = [',
      "  { title: '名称', dataIndex: 'name', key: 'name', ellipsis: true },",
      "  { title: '状态', dataIndex: 'status', key: 'status', width: 110,",
      "    render: (v: string) => <Tag color={STATUS_COLOR[v]}>{v}</Tag> },",
      "  { title: '创建时间', dataIndex: 'createdAt', key: 'createdAt', width: 180 },",
      '];',
      '',
      '<Table',
      '  rowKey="id"',
      '  size="middle"',
      '  columns={columns}',
      '  dataSource={list}',
      '  loading={loading}',
      '  scroll={{ x: 800 }}',
      '  pagination={{ pageSize: 20, showSizeChanger: true, showTotal: (t) => `共 ${t} 条` }}',
      '/>',
    ),
    source: 'admin/core/config/theme.ts → components.Table',
  },
  {
    key: 'tag',
    name: '标签 Tag / 状态色',
    icon: 'TagOutlined',
    summary: '状态语义与颜色一一映射，全后台只准用这张映射表，禁止临时挑颜色。',
    rules: [
      '成功/完成 → success（绿）；警告/待处理 → warning（橙）；失败/禁用 → error（红）',
      '进行中 → processing（品牌蓝）；中性/草稿 → default',
      '业务分类色板（如模板库 CategoryColors）集中定义在页面顶部常量，不散落',
      '禁止自写 background/color 内联样式，圆角由 theme.ts 的 Tag.borderRadiusSM=10 统一',
    ],
    code: codeLines(
      "import { Tag } from 'antd';",
      '',
      '/** 全后台统一状态色映射（单一真源） */',
      'export const STATUS_COLOR: Record<string, string> = {',
      "  成功: 'success', 已完成: 'success', 已发布: 'success',",
      "  警告: 'warning', 待处理: 'warning', 审核中: 'warning',",
      "  失败: 'error', 已禁用: 'error',",
      "  进行中: 'processing',",
      "  草稿: 'default', 未开始: 'default',",
      '};',
      '',
      '<Tag color={STATUS_COLOR[status] ?? \'default\'}>{status}</Tag>',
    ),
    source: 'admin/core/config/theme.ts → components.Tag',
  },
  {
    key: 'card',
    name: '卡片 Card',
    icon: 'IdcardOutlined',
    summary: '列表卡片统一 hoverable + Card.Meta，标题 14px、描述 12px secondary，媒体区固定高度。',
    rules: [
      'hoverable 与 onClick 成对；纯展示卡不加 hoverable（避免误导可点）',
      'body padding 12；媒体区高度固定（模板库 150px）防网格跳动',
      '标题用 Tooltip 包裹防溢出，描述用 Text ellipsis',
    ],
    code: codeLines(
      "import { Card, Tag, Space, Tooltip, Typography } from 'antd';",
      "const { Text } = Typography;",
      '',
      '<Card hoverable onClick={() => open(item)} styles={{ body: { padding: 12 } }}',
      '  cover={<div style={{ height: 150, overflow: "hidden" }}>{media}</div>}>',
      '  <Card.Meta',
      '    title={<Tooltip title={item.name}><span style={{ fontSize: 14 }}>{item.name}</span></Tooltip>}',
      '    description={',
      '      <Space direction="vertical" size={6} style={{ width: "100%" }}>',
      '        <Tag color="blue">{item.category}</Tag>',
      '        <Text type="secondary" ellipsis style={{ fontSize: 12 }}>{item.desc}</Text>',
      '      </Space>',
      '    }',
      '  />',
      '</Card>',
    ),
    source: 'admin/modules/dashboard-templates/DashboardTemplatesPage.tsx',
  },
  {
    key: 'form',
    name: '表单 / 弹窗',
    icon: 'FormOutlined',
    summary: 'Modal 内双列表单；labelCol/控件间距由 theme.ts 的 Form Token 统一，页面不重复设置。',
    rules: [
      '统一 Form layout="vertical" 或项目约定的 labelCol={{span:6}}，不混用',
      '提交按钮放 Modal footer，禁在 Form 内部自绘操作栏',
      '校验提示用 Form.Item rules，禁 toast 里拼错误信息',
    ],
    code: codeLines(
      "import { Modal, Form, Input, Select } from 'antd';",
      '',
      '<Modal open={open} title="编辑" onOk={() => form.submit()} onCancel={close} destroyOnClose>',
      '  <Form form={form} layout="vertical" onFinish={onSubmit}>',
      '    <Form.Item name="name" label="名称" rules={[{ required: true, message: "请输入名称" }]}>',
      '      <Input placeholder="请输入" />',
      '    </Form.Item>',
      '    <Form.Item name="status" label="状态"><Select options={STATUS_OPTIONS} /></Form.Item>',
      '  </Form>',
      '</Modal>',
    ),
    source: 'admin/core/config/theme.ts → components.Form / Modal',
  },
  {
    key: 'button',
    name: '按钮 / 操作区',
    icon: 'ControlOutlined',
    summary: '主操作 1 个，其余降级为 default / text；危险操作二次确认。',
    rules: [
      '一屏只允许一个 type="primary"；批量操作用 Space 包裹并靠右',
      '删除/清空必须 Popconfirm 或 Modal.confirm',
      '图标按钮必须带 Tooltip（无障碍 + 明确语义）',
    ],
    code: codeLines(
      "import { Button, Space, Popconfirm, Tooltip } from 'antd';",
      "import { PlusOutlined, ReloadOutlined, DeleteOutlined } from '@ant-design/icons';",
      '',
      '<Space>',
      '  <Tooltip title="刷新"><Button icon={<ReloadOutlined />} onClick={reload} /></Tooltip>',
      '  <Popconfirm title="确认删除？" onConfirm={remove}>',
      '    <Button danger icon={<DeleteOutlined />}>删除</Button>',
      '  </Popconfirm>',
      '  <Button type="primary" icon={<PlusOutlined />} onClick={create}>新建</Button>',
      '</Space>',
    ),
    source: '[约定] 本规范',
  },
];

/* ==========================================================================
 * 6. 反例清单 —— 明确禁止项（比「注意统一」有效）
 * ========================================================================== */
export interface AntiPattern { bad: string; why: string; fix: string }

export const ANTI_PATTERNS: AntiPattern[] = [
  { bad: "color: '#1890ff' / padding: 13px / borderRadius: 7px", why: '魔法值绕过 Token，换肤与 dark 模式必然破相', fix: 'theme.useToken() 取 token，或用 CSS 变量' },
  { bad: '手写 <div className="my-table"> 拼表格', why: '行高、表头、hover 与全后台漂移', fix: '直接 <Table>，样式交给 components.Table Token' },
  { bad: '每个页面各自定义一套状态色', why: '同一个「成功」在不同页显示不同颜色', fix: '复用 STATUS_COLOR 单一映射' },
  { bad: '<Card> 无 hoverable 却绑定 onClick', why: '用户看不出可点击', fix: 'hoverable 与 onClick 成对出现' },
  { bad: 'Row 里混用 display:grid 与魔法 minmax', why: '响应式断点与 antd 不一致，换行错乱', fix: '统一 Row + Col xs/sm/md/lg/xl' },
  { bad: '卡片媒体区不设固定高度', why: '图片加载完成时网格跳动', fix: 'cover 外层固定 height + overflow hidden' },
  { bad: '新增页面直接改 App.tsx 加 if/else 路由', why: '破坏「registry 单一真相源」，多套路由漂移', fix: 'registry.ts 注册 + nav_menus seed' },
  { bad: '同一字段有的地方 snake、有的地方 camel', why: 'axios 拦截器转 camel，手写 snake 会恒 undefined', fix: 'axiosInstance→camel；原生 fetch→snake' },
  { bad: '引入第二套 UI 库（TDesign / Arco）局部试用', why: '同一页面两套设计语言，一致性彻底失守', fix: '一律 antd，缺组件就基于 antd 封装' },
  { bad: '列表上方放全宽 <Alert> 说明横幅', why: '两条横幅即占 120px+，把网格/表格挤出首屏', fix: '用 InlineHint：图标 + 一行短句，全文收进 Tooltip' },
  { bad: '页头副标题复述页签名称', why: '与页签重复却独占一栏，信息零增量', fix: '标题+版本+技术栈压成一行，说明收进 ⓘ 图标' },
  { bad: '筛选器与内容页签都做成高亮胶囊、上下各一排', why: '两排同构控件看着像两级页签，用户不知道先点哪个，且多占一整行把列表挤出首屏', fix: '一页只留一排主导航：筛选器改带边框下拉放页签条左侧，动作按钮归页头右侧' },
  { bad: '切筛选后页签数量变化却不给预期', why: '导航条突然变短、数字键对应项跟着变，操作不可预期', fix: '筛选选项直接标「N 页」；切后结果收进页签条右侧 ⓘ Tooltip（只占图标，不挤页签宽度）' },
  { bad: '架构清单里写死技术版本却不给证据文件', why: '依赖升级后清单过期，AI 会照旧版本生成代码', fix: '每条 SYSTEM_TECH 必带 source 证据路径；改依赖先核对真源再同步本文件' },
  { bad: '把「实验探针端」写成正式在用架构', why: '新人 / AI 会按未发布端的能力做设计决策', fix: 'SYSTEM_ENDPOINTS.status 如实标注「在用 / 实验/探针」，并在 note 写可验证的构建产物' },
];

/* ==========================================================================
 * 7. 文件索引 + 新增页面清单
 * ========================================================================== */
export interface SourceFile { label: string; path: string; duty: string }

export const SOURCE_FILES: SourceFile[] = [
  { label: 'UI 规范真源', path: 'src/web-frontend/src/admin/modules/ui-architecture/uiArchitectureSpec.ts', duty: '本文件，Token/组件/反例的结构化定义' },
  { label: '规范可视化页', path: 'src/web-frontend/src/admin/modules/ui-architecture/UIArchitecturePage.tsx', duty: '网格列表入口（本菜单）' },
  { label: 'antd 主题 Token', path: 'src/web-frontend/src/admin/core/config/theme.ts', duty: 'light/dark 全部组件级 Token' },
  { label: '主题 Provider', path: 'src/web-frontend/src/admin/core/theme/AdminThemeProvider.tsx', duty: 'ConfigProvider + locale + direction' },
  { label: '全局设计变量', path: 'src/web-frontend/src/styles/design-tokens.css', duty: '色板/间距/圆角/字号/阴影 CSS 变量' },
  { label: '组件注册表', path: 'src/web-frontend/src/admin/core/menu/registry.ts', duty: 'route → Lazy 组件；component_key → route' },
  { label: '路由解析', path: 'src/web-frontend/src/admin/App.tsx', duty: 'useLocation + registry；动态路由正则兜底' },
  { label: '菜单 Hook', path: 'src/web-frontend/src/admin/core/menu/useAdminMenu.tsx', duty: 'GET /nav-menus 构建 antd Menu items' },
  { label: '菜单数据', path: 'backend/web3d.db → nav_menus', duty: 'scope=admin 菜单树，component_key 关联前端' },
  { label: '菜单种子', path: 'backend/database/migrations/seed_ui_architecture_menu.py', duty: '幂等插入本页菜单（同级挂 templates-group）' },
  { label: '图标化轻提示', path: 'src/web-frontend/src/admin/modules/ui-architecture/InlineHint.tsx', duty: '替代全宽 Alert 的一行提示，Tooltip 看全文' },
  { label: '单行导航控件', path: 'src/web-frontend/src/admin/modules/ui-architecture/UiSpecToolbar.tsx', duty: '页头动作区 + 页签条左侧筛选器（下拉，非胶囊）' },
  { label: '本系统架构页签', path: 'src/web-frontend/src/admin/modules/ui-architecture/SystemArchPane.tsx', duty: '终端全景 / 技术分层 / 关键链路的网格视图（只读真源）' },
  { label: '技术架构真源', path: 'src/web-frontend/src/admin/modules/ui-architecture/uiArchitectureSpec.ts → SYSTEM_*', duty: '全系统真实技术构成，每条带证据文件路径与在用状态' },
];

export const NEW_PAGE_CHECKLIST: string[] = [
  '1. 在 admin/modules/<业务>/ 新建 XxxPage.tsx + 同名 .css（页面根节点套 uia-page 白面板）',
  '2. registry.ts 的 componentRegistry 增加 "/admin/xxx": React.lazy(...)',
  '3. registry.ts 的 componentKeyToRoute 增加 "XxxPage": "/admin/xxx"',
  '4. 写 backend/database/migrations/seed_xxx_menu.py（幂等，查 route 已存在则跳过），执行一次',
  '5. 页面内 Table / Tag / Card / Form 一律复制本页 COMPONENT_SPECS 的样板，禁魔法值',
  '6. 收尾跑 tsc -b（EXIT=0）；若改动涉及后端代码，重启后端进程',
  '7. 对照 ANTI_PATTERNS 逐条自查，新增反例要同步回 uiArchitectureSpec.ts',
  '8. 新增终端 / 引入新依赖时，同步 SYSTEM_ENDPOINTS / SYSTEM_TECH（必带 source 证据路径与 status），避免「本系统架构」页签过期',
  '9. 一页只留一排主导航；若确需筛选，用带边框下拉放页签条左侧并标出筛选后页数，禁止再造一排高亮胶囊',
];

/* ==========================================================================
 * 8. 多终端视角 —— 一套数据、多个视角，不拆多套页面/多套规范
 * --------------------------------------------------------------------------
 * ★ 设计决策（回答「不同终端是否需要不同页签」）：
 *   **不拆页面、不复制规范**：拆成 4 套页面必然漂移，正是本项目要根治的问题。
 *   做法是「一份真源 + 终端 Profile 过滤」：每个视角只看到与自己相关的页签与样板。
 *   真正有差异的是「内容」，不是「页签结构」——所以结构共用、内容按标签收敛。
 * ★ v1.2 UI 层级：筛选（下拉，页签条左） / 导航（唯一一排胶囊） / 动作（页头右）三者形态必须不同，
 *   且筛选选项与页签条右侧都要写明「会看到几个页签」，让数量变化可预期。
 * ========================================================================== */
export type Terminal = 'all' | 'admin-web' | 'front-web' | 'mobile-h5' | 'backend';

export const TAB_KEYS = [
  'overview', 'system', 'stack', 'layers', 'tokens', 'components', 'mobile', 'contract', 'rules',
] as const;
export type TabKey = typeof TAB_KEYS[number];

export interface TerminalProfile {
  key: Terminal;
  label: string;
  desc: string;
  tabs: TabKey[];
  specKeys: string[];
  /** 该视角最该记住的一句话 */
  highlight: string;
}

export const TERMINALS: TerminalProfile[] = [
  {
    key: 'all', label: '全部', desc: '完整规范，适合架构评审 / 新人入门',
    tabs: [...TAB_KEYS], specKeys: COMPONENT_SPECS.map((s) => s.key),
    highlight: '一套真源服务所有终端，按视角过滤内容，不维护第二份规范。',
  },
  {
    key: 'admin-web', label: '后台 Web', desc: '管理后台页面（React 18 + antd 5）',
    tabs: ['overview', 'system', 'stack', 'layers', 'tokens', 'components', 'rules'],
    specKeys: ['page', 'grid', 'table', 'tag', 'card', 'form', 'button'],
    highlight: '后台唯一组件库是 Ant Design 5；Table / Tag / Form 样式全部由 theme.ts 的组件 Token 控制，页面禁止覆盖。',
  },
  {
    key: 'front-web', label: '前台 Web', desc: '官网 / 展厅 / 3D 展示页',
    tabs: ['overview', 'system', 'stack', 'tokens', 'components', 'rules'],
    specKeys: ['grid', 'card', 'button'],
    highlight: '前台用 styles/design-tokens.css 的暗色色板与 3D 组件，不引入 antd Table/Tag 等后台数据密集组件。',
  },
  {
    key: 'mobile-h5', label: '手机端 H5', desc: '共享 H5 内核 + 小程序 / Capacitor / 鸿蒙三个原生薄壳',
    tabs: ['overview', 'system', 'tokens', 'mobile', 'components', 'rules'],
    specKeys: ['grid', 'card', 'button'],
    highlight: '【v1.1 事实修正】手机端不止 H5：另有微信小程序、Capacitor App、鸿蒙薄壳，但都复用同一套 viewer26 H5 与 design-tokens.css；禁 Table、触控目标 ≥44px、<768px 单列，小程序 web-view 必带 wb=1。',
  },
  {
    key: 'backend', label: '后端', desc: 'FastAPI 接口 / 数据契约',
    tabs: ['overview', 'system', 'stack', 'layers', 'contract', 'rules'],
    specKeys: [],
    highlight: '后端不需要色板与组件样板，需要的是接口契约：字段命名、响应包装、错误格式、分页与上传限制。',
  },
];

export const DEFAULT_TERMINAL: Terminal = 'all';

/** 从 URL 读取终端视角（非法值回落 all，不抛错） */
export function parseTerminal(raw: string | null): Terminal {
  return TERMINALS.some((t) => t.key === raw) ? (raw as Terminal) : DEFAULT_TERMINAL;
}

export function terminalProfile(key: Terminal): TerminalProfile {
  return TERMINALS.find((t) => t.key === key) ?? TERMINALS[0];
}

/* ==========================================================================
 * 9. 接口契约（后端视角专用）—— 实测自项目代码 / 规则
 * ========================================================================== */
export interface ContractItem { topic: string; rule: string; example: string; source: string }

export const INTERFACE_CONTRACT: ContractItem[] = [
  {
    topic: '字段命名',
    rule: '后端 DB / API / 请求体用 snake_case；经 axiosInstance 的响应用 camelCase（拦截器转换）；原生 fetch 用 snake_case。禁止同物异名。',
    example: '请求 body: { page_size, model_type } → 响应: { pageSize, modelType }',
    source: '.codebuddy/rules/engine-field-naming.mdc',
  },
  {
    topic: '响应包装',
    rule: '列表 / 树形接口统一包在 data 字段下；前端读 resp.data?.data，并兼容拦截器未生效时的 snake_case。',
    example: 'GET /api/v1/nav-menus → { data: [ { id, parent_id, component_key, ... } ] }',
    source: 'admin/core/menu/useAdminMenu.tsx:109-135',
  },
  {
    topic: '错误格式',
    rule: '用 FastAPI HTTPException(status_code, detail)，detail 必须写清原因 + 可操作建议，禁止笼统「操作失败」。',
    example: '400 → {"detail": "不支持的容器格式：.xyz … 请转换为 MP4(H.264) 后重试"}',
    source: 'backend/app/api/v1/media.py（P3-3 失败可读）',
  },
  {
    topic: '分页参数',
    rule: '请求用 page / page_size；响应含 total。排序字段必须走白名单，动态列（如 has_streaming）不可排序。',
    example: 'GET /api/v1/models?page=1&page_size=20&sort_by=created_at',
    source: '项目长期约定 / admin 排序白名单',
  },
  {
    topic: '菜单契约',
    rule: '后台菜单由 nav_menus 表驱动；component_key 必须与前端 registry.ts 的 componentKeyToRoute 一一对应，否则菜单点了空白。',
    example: 'component_key="UIArchitecture" → route="/admin/ui-architecture"',
    source: 'admin/core/menu/registry.ts + backend/database/migrations/seed_*.py',
  },
  {
    topic: '上传与布尔',
    rule: 'FormData 里布尔值传字符串 "true"/"false"；大文件分块流式写盘，内存峰值恒为单 chunk；超限用 413 明确报错。',
    example: "formData.append('auto_matting', 'false')；1GB 上限 → 413 {detail: …}",
    source: 'backend/app/api/v1/media.py',
  },
  {
    topic: '鉴权',
    rule: '后端 require_role 是真正鉴权；前端菜单过滤只是 UI 层优化，不能当权限依据。',
    example: 'perms 为空 = 所有登录用户可见；super_admin / admin 拥有全部',
    source: 'admin/core/menu/useAdminMenu.tsx:66-77',
  },
];

/* ==========================================================================
 * 10. 手机端 H5 规范（移动端视角专用）
 * ========================================================================== */
export interface MobileRule { topic: string; rule: string; bad: string }

export const MOBILE_RULES: MobileRule[] = [
  { topic: '触控目标', rule: '可点元素最小 44×44px，相邻间距 ≥8px', bad: '28px 小图标按钮、按钮贴边无间距' },
  { topic: '断点', rule: '<768px 一律单列（Col xs=24）；≥768 再转多列', bad: '手机端仍用 lg=6 四列卡' },
  { topic: '数据列表', rule: '禁止 Table；改为列表卡片（Card/List）+ 关键信息前置 + 详情抽屉', bad: '横向滚动的双列以上数据表' },
  { topic: '安全区', rule: '底部操作栏加 env(safe-area-inset-bottom)，避开刘海屏 Home Indicator', bad: '固定底栏贴 screen bottom' },
  { topic: '交互', rule: 'hover 不能是唯一触发方式；全部提供点击/触摸等价路径', bad: '仅 hover 才显示的操作按钮' },
  { topic: '字号', rule: '正文 ≥14px，辅助 ≥12px；禁止 10px 级说明文字', bad: '10px 的时间戳 / 状态说明' },
  { topic: '图片', rule: '懒加载 + WebP + 固定宽高比容器，防加载抖动', bad: '不设尺寸的 <img> 撑高布局' },
  { topic: '滚动', rule: '长列表虚拟滚动；页面只有一个滚动容器，避免嵌套滚动', bad: '抽屉内再套一层可滚动 div' },
  // v1.1：原生壳（微信小程序 / Capacitor / 鸿蒙）真实约束，取证自 mobile-apps/
  { topic: '小程序 web-view', rule: 'viewer URL 必带 wb=1；域名须 https 且已登记「业务域名」', bad: '不带 wb=1 ⇒ 四层 LOD 全失效，等于只换壳' },
  { topic: '加载看门狗', rule: 'bindload 跨域/被拦截时可能永不触发，30s 未到即降级原生 canvas WebGL1 点云', bad: '只等 bindload，被拦截时永久白屏' },
  { topic: '原生壳复用', rule: 'Capacitor / 鸿蒙只做 WebView 薄壳，Web 资源由 www 同步，共享同一套 design-tokens.css', bad: '在原生壳里重写一套 UI，或把 viewer26 源码复制一份进去' },
];

/* ==========================================================================
 * 11. 快捷调用（调用层）—— 让规范从「查文档」变成「一键注入上下文」
 * ========================================================================== */
export interface QuickAction { key: string; label: string; trigger: string; detail: string }

export const QUICK_ACTIONS: QuickAction[] = [
  { key: 'global-drawer', label: '全局快捷面板', trigger: 'Ctrl / ⌘ + Shift + U', detail: '后台任意页面唤起抽屉，不打断当前工作；直接复制当前终端的常用样板。' },
  { key: 'ai-context', label: '复制给 AI', trigger: '页头主按钮 / 面板内 G 键', detail: '把当前终端视角的完整规范 + 本系统真实技术架构全景生成 Markdown 并复制，粘给 AI 即可按规范产出界面。' },
  { key: 'terminal-filter', label: '适用终端筛选', trigger: '导航条左侧下拉 / URL ?terminal=', detail: '只显示该终端相关页签，选项直接标出页数；选「全部」看完整 9 页。规范数据仍是同一份，不拆页面。' },
  { key: 'export-json', label: '导出规范 JSON', trigger: '页头「导出 JSON」按钮', detail: '导出结构化真源（含 systemArchitecture 终端/技术分层/链路），供后端 Python / 手机端 / 其他工具或 Agent 读取，同一份数据不会漂移。' },
  { key: 'deeplink', label: 'URL 深链', trigger: '?terminal=admin-web&tab=components&spec=table', detail: '可存书签，也可由 AI 直接给链接定位到具体样板；tab=system 直达本系统技术架构全景。' },
  { key: 'tab-keys', label: '页签快捷键', trigger: '数字键 1 ~ 9', detail: '在架构库页面内一键切页签（2 = 本系统架构）。' },
  { key: 'copy-code', label: '复制当前样板', trigger: 'C 键', detail: '在「组件样板」页一键复制当前组件的代码。' },
];

/**
 * 生成「给 AI 的规范上下文」—— 这是以后最常用的一键调用产物。
 * 内容全部来自本文件的真源数据，永不漂移；按终端视角裁剪，避免无关信息淹没重点。
 */
export function buildAiContext(terminal: Terminal): string {
  const p = terminalProfile(terminal);
  const out: string[] = [
    `# Web3D 项目 UI 架构规范（视角：${p.label}）`,
    '',
    `> 真源：src/web-frontend/src/admin/modules/ui-architecture/uiArchitectureSpec.ts（${UI_ARCH_META.version} / ${UI_ARCH_META.updatedAt}）`,
    `> 路由：${UI_ARCH_META.route}　适用：${p.desc}`,
    '',
    `## 0. 铁律`,
    `- ${p.highlight}`,
    '- 颜色 / 间距 / 圆角 / 字号一律取 Token，严禁 #1890ff、padding: 13px 等魔法值。',
    '- 优先复用既有组件；已有组件能覆盖的场景，禁止自己拼样式。',
    '- 引入新 UI 库前必须先确认本项目是否已有等价能力（本项目后台唯一组件库 = Ant Design 5）。',
    '',
  ];

  // ★ v1.1：把「本系统真实技术架构」注入 AI 上下文，避免 AI 只知道 UI 规范、不知道全系统有哪些端与依赖
  if (p.tabs.includes('system')) {
    out.push(`## 1. 本系统真实技术架构（${UI_ARCH_META.updatedAt} 实测，每条带证据文件）`, '');
    out.push('> 与「技术栈」页签互补：那里是 UI 速查，这里是全系统前后端 / 移动端 / 3D 引擎 / 部署的全景；版本以证据文件为准。', '');
    out.push('### 运行终端 / 运行形态', '');
    out.push('| 终端 | 形态 | UI 体系 | 核心技术 | 状态 | 入口 / 证据 |', '| --- | --- | --- | --- | --- | --- |');
    for (const e of SYSTEM_ENDPOINTS) {
      out.push(`| ${e.name} | ${e.kind} | ${e.uiSystem} | ${e.stack} | ${e.status} | \`${e.entry}\` |`);
    }
    out.push('', '### 技术分层', '');
    for (const layer of SYSTEM_LAYERS) {
      const items = SYSTEM_TECH.filter((t) => t.layer === layer);
      out.push(`- **${layer}**（${items.length} 项）：${items.map((t) => `${t.name} ${t.version}`).join('、')}`);
    }
    out.push('', '### 关键调用链', '');
    for (const f of SYSTEM_FLOWS) out.push(`- **${f.name}**：\`${f.path}\` — ${f.note}（证据：\`${f.source}\`）`);
    out.push('');
  }

  if (p.tabs.includes('tokens')) {
    out.push('## 2. 设计 Token（真实值，直接引用）', '');
    for (const [group, items] of Object.entries(DESIGN_TOKENS)) {
      out.push(`### ${group}`);
      for (const t of items) out.push(`- \`${t.name}\` = \`${t.value}\`${t.note ? ` — ${t.note}` : ''}`);
      out.push('');
    }
  }

  const specs = COMPONENT_SPECS.filter((s) => p.specKeys.includes(s.key));
  if (specs.length) {
    out.push('## 3. 组件规范样板（照抄，不要自由发挥）', '');
    for (const s of specs) {
      out.push(`### ${s.name}`, '', s.summary, '');
      for (const r of s.rules) out.push(`- ${r}`);
      out.push('', '```tsx', s.code.join('\n'), '```', '');
    }
  }

  if (p.tabs.includes('contract')) {
    out.push('## 4. 接口契约（后端）', '');
    out.push('| 主题 | 规则 | 示例 |', '| --- | --- | --- |');
    for (const c of INTERFACE_CONTRACT) out.push(`| ${c.topic} | ${c.rule} | \`${c.example}\` |`);
    out.push('');
  }

  if (p.tabs.includes('mobile')) {
    out.push('## 5. 手机端 H5 规范（原生壳约束同列，全貌见 §1）', '');
    out.push('| 主题 | 必须 | 禁止 |', '| --- | --- | --- |');
    MOBILE_RULES.forEach((m) => out.push(`| ${m.topic} | ${m.rule} | ${m.bad} |`));
    out.push('');
  }

  out.push('## 反例清单（禁止项）', '');
  for (const a of ANTI_PATTERNS) out.push(`- ❌ \`${a.bad}\` → ${a.why} → ✅ ${a.fix}`);
  out.push('', '## 新增页面清单', '');
  for (const s of NEW_PAGE_CHECKLIST) out.push(`- ${s}`);
  out.push('', '---', '生成界面时请严格按以上 Token 与样板产出；如确需偏离，先说明原因。', '');
  return out.join('\n');
}

/** 导出结构化真源（跨语言 / 跨终端可读，供 Python、Agent、CI 消费，且与页面同源不漂移） */
export function buildSpecJson(): string {
  return JSON.stringify({
    meta: UI_ARCH_META,
    terminals: TERMINALS,
    decisions: DECISIONS,
    techStack: TECH_STACK,
    // ★ v1.1：全系统真实技术架构（独立页签 system 的结构化输出，供 Python / Agent / CI 消费）
    systemArchitecture: {
      countedAt: UI_ARCH_META.updatedAt,
      endpoints: SYSTEM_ENDPOINTS,
      tech: SYSTEM_TECH,
      layers: SYSTEM_LAYERS,
      flows: SYSTEM_FLOWS,
    },
    layers: LAYERS,
    designTokens: DESIGN_TOKENS,
    componentSpecs: COMPONENT_SPECS,
    interfaceContract: INTERFACE_CONTRACT,
    mobileRules: MOBILE_RULES,
    antiPatterns: ANTI_PATTERNS,
    sourceFiles: SOURCE_FILES,
    newPageChecklist: NEW_PAGE_CHECKLIST,
    quickActions: QUICK_ACTIONS,
  }, null, 2);
}
