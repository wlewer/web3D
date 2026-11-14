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
 * 版本：v1.0 · 2026-11-14
 */

export const UI_ARCH_META = {
  version: 'v1.0',
  updatedAt: '2026-11-14',
  route: '/admin/ui-architecture',
  componentKey: 'UIArchitecture',
  menuLabel: 'UI 架构库',
  owner: 'web3D 后台',
  summary:
    '本项目后台为 React 18 + Ant Design 5 单栈，UI 一致性由「antd Token + 全局设计变量 + 组件规范样板」三层保证，' +
    '不需要、也不引入 TDesign / Flutter / UniApp 等第二套设计体系。',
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
    topic: 'Flutter / UniApp / React Native',
    conclusion: '不引入',
    reason:
      '移动端由同仓库 H5 页面承载（src/pages、showroom、showcase），未使用 Dart / 小程序跨端栈。' +
      '引入第二套渲染体系会同时分裂设计 Token 与组件规范，正是本规范要避免的问题。',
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
];

export const NEW_PAGE_CHECKLIST: string[] = [
  '1. 在 admin/modules/<业务>/ 新建 XxxPage.tsx + 同名 .css（页面根节点套 uia-page 白面板）',
  '2. registry.ts 的 componentRegistry 增加 "/admin/xxx": React.lazy(...)',
  '3. registry.ts 的 componentKeyToRoute 增加 "XxxPage": "/admin/xxx"',
  '4. 写 backend/database/migrations/seed_xxx_menu.py（幂等，查 route 已存在则跳过），执行一次',
  '5. 页面内 Table / Tag / Card / Form 一律复制本页 COMPONENT_SPECS 的样板，禁魔法值',
  '6. 收尾跑 tsc -b（EXIT=0）；若改动涉及后端代码，重启后端进程',
  '7. 对照 ANTI_PATTERNS 逐条自查，新增反例要同步回 uiArchitectureSpec.ts',
];

/* ==========================================================================
 * 8. 多终端视角 —— 一套数据、多个视角，不拆多套页面/多套规范
 * --------------------------------------------------------------------------
 * ★ 设计决策（回答「不同终端是否需要不同页签」）：
 *   **不拆页面、不复制规范**：拆成 4 套页面必然漂移，正是本项目要根治的问题。
 *   做法是「一份真源 + 终端 Profile 过滤」：每个视角只看到与自己相关的页签与样板。
 *   真正有差异的是「内容」，不是「页签结构」——所以结构共用、内容按标签收敛。
 * ========================================================================== */
export type Terminal = 'all' | 'admin-web' | 'front-web' | 'mobile-h5' | 'backend';

export const TAB_KEYS = [
  'overview', 'stack', 'layers', 'tokens', 'components', 'mobile', 'contract', 'rules',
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
    tabs: ['overview', 'stack', 'layers', 'tokens', 'components', 'rules'],
    specKeys: ['page', 'grid', 'table', 'tag', 'card', 'form', 'button'],
    highlight: '后台唯一组件库是 Ant Design 5；Table / Tag / Form 样式全部由 theme.ts 的组件 Token 控制，页面禁止覆盖。',
  },
  {
    key: 'front-web', label: '前台 Web', desc: '官网 / 展厅 / 3D 展示页',
    tabs: ['overview', 'stack', 'tokens', 'components', 'rules'],
    specKeys: ['grid', 'card', 'button'],
    highlight: '前台用 styles/design-tokens.css 的暗色色板与 3D 组件，不引入 antd Table/Tag 等后台数据密集组件。',
  },
  {
    key: 'mobile-h5', label: '手机端 H5', desc: '同仓库 H5 页面（非 Flutter / 非小程序）',
    tabs: ['overview', 'tokens', 'mobile', 'components', 'rules'],
    specKeys: ['grid', 'card', 'button'],
    highlight: '手机端禁 Table（改列表卡片）、触控目标 ≥44px、单列断点 <768px；规范共用，交互形态按终端变体。',
  },
  {
    key: 'backend', label: '后端', desc: 'FastAPI 接口 / 数据契约',
    tabs: ['overview', 'stack', 'layers', 'contract', 'rules'],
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
];

/* ==========================================================================
 * 11. 快捷调用（调用层）—— 让规范从「查文档」变成「一键注入上下文」
 * ========================================================================== */
export interface QuickAction { key: string; label: string; trigger: string; detail: string }

export const QUICK_ACTIONS: QuickAction[] = [
  { key: 'global-drawer', label: '全局快捷面板', trigger: 'Ctrl / ⌘ + Shift + U', detail: '后台任意页面唤起抽屉，不打断当前工作；直接复制当前终端的常用样板。' },
  { key: 'ai-context', label: '复制给 AI', trigger: '页头主按钮 / 面板内 G 键', detail: '把当前终端视角的完整规范生成 Markdown 并复制，粘给 AI 即可按规范产出界面。' },
  { key: 'export-json', label: '导出规范 JSON', trigger: '页头「导出 JSON」按钮', detail: '导出结构化真源，供后端 Python / 手机端 / 其他工具或 Agent 读取（同一份数据，不会漂移）。' },
  { key: 'deeplink', label: 'URL 深链', trigger: '?terminal=admin-web&tab=components&spec=table', detail: '可存书签，也可由 AI 直接给链接定位到具体样板。' },
  { key: 'tab-keys', label: '页签快捷键', trigger: '数字键 1 ~ 8', detail: '在架构库页面内一键切页签。' },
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

  if (p.tabs.includes('tokens')) {
    out.push('## 1. 设计 Token（真实值，直接引用）', '');
    for (const [group, items] of Object.entries(DESIGN_TOKENS)) {
      out.push(`### ${group}`);
      for (const t of items) out.push(`- \`${t.name}\` = \`${t.value}\`${t.note ? ` — ${t.note}` : ''}`);
      out.push('');
    }
  }

  const specs = COMPONENT_SPECS.filter((s) => p.specKeys.includes(s.key));
  if (specs.length) {
    out.push('## 2. 组件规范样板（照抄，不要自由发挥）', '');
    for (const s of specs) {
      out.push(`### ${s.name}`, '', s.summary, '');
      for (const r of s.rules) out.push(`- ${r}`);
      out.push('', '```tsx', s.code.join('\n'), '```', '');
    }
  }

  if (p.tabs.includes('contract')) {
    out.push('## 3. 接口契约（后端）', '');
    out.push('| 主题 | 规则 | 示例 |', '| --- | --- | --- |');
    for (const c of INTERFACE_CONTRACT) out.push(`| ${c.topic} | ${c.rule} | \`${c.example}\` |`);
    out.push('');
  }

  if (p.tabs.includes('mobile')) {
    out.push('## 4. 手机端 H5 规范', '');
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
