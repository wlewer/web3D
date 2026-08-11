---
name: web3d-frontend-react
description: Web3D React/TS 前端架构约定 — Vite + AntD 5 + Zustand + Spark + React DnD + 零代码设计器 + npm workspaces + apiConfig 动态解析
---

# Web3D React 前端架构 Skill

## 何时加载

当用户讨论以下话题时自动加载：
- React/TS 组件开发、Hook 编写
- AntD 5 表单/表格/Modal 使用
- Vite 配置、构建优化
- API 调用（`buildApiUrl` / `getModelBase`）
- 零代码设计器（React DnD + 绝对定位）
- npm workspaces / 依赖管理

## 项目结构（必须熟悉）

```
src/web-frontend/                   # 主前端（npm workspaces 成员）
├── src/
│   ├── admin/                      # 后台管理
│   │   ├── modules/                # 功能模块
│   │   │   ├── settings/           # 系统设置（SettingsPage/ServiceEndpointPanel/...）
│   │   │   ├── opensplat/          # OpenSplat 训练
│   │   │   └── ...
│   │   ├── layout/components/      # AdminLayout 菜单
│   │   └── core/providers/         # axiosInstance + locales
│   ├── pages/                      # 前台页面（Home/Gallery/Viewer/...）
│   ├── shared/                     # 跨模块组件
│   ├── utils/
│   │   └── apiConfig.ts            # 动态地址解析
│   ├── core/template/
│   │   └── resolveViewer.ts        # 引擎解析层（菜单绑定引擎）
│   └── App.tsx
├── public/                         # 静态资源
├── vite.config.ts                  # resolve.alias → ../../node_modules/three
└── package.json                    # React 18 + TS 5 + Vite 5 + AntD 5 + Spark
```

## 关键技术约束

### 包管理（🔴 P0）

- 根 `npm install`（npm workspaces 已落地）
- **禁止** `cd src/web-frontend && npm install`
- 镜像：`https://registry.npmmirror.com`（根 `.npmrc` 已固化）

### API 地址解析（🔴 v2.39 落地）

```typescript
import { buildApiUrl, getModelBase } from '@/utils/apiConfig';

// ✅ 业务接口（base 空时走 Vite proxy / Nginx）
fetch(buildApiUrl('/api/v1/models'));

// ✅ 大文件直连
fetch(`${getModelBase()}/static-models/foo.spz`);

// ❌ 写死
fetch(`http://localhost:8000/api/v1/models`);
fetch(`${getApiBase()}/api/v1/models`);  // 已废弃写法
```

### antd 5 废弃 API（🔴 2026 新版）

| 废弃 | 替代 |
|:---|:---|
| `addonBefore/After` 传 `<span>` | ✅ 用 `addonBefore={<span>}` |
| `Slider tipFormatter` | `tooltip={{formatter}}` |
| `Modal destroyOnClose` | `destroyOnHidden` |
| `Tabs type="card"` | `items={[...]} 数组形式` |

### 静态挂载（前端读取）

```typescript
// 模型文件（白名单：.ply/.splat/.spz/.glb）
const modelUrl = `${getModelBase()}/static-models/opensplat/foo.ply`;

// meta.json 走专用 API，不走静态
const meta = await axios.get(buildApiUrl('/api/v1/models/foo/meta'));

// SuperSplat 抓取的模型
const splatUrl = `${getModelBase()}/supersplat-models/foo.spz`;
```

## 编码规范

- TypeScript strict 模式（tsconfig 已开）
- 函数组件 + Hooks（不用 class）
- 状态管理：Zustand（小状态）+ useState（页面级）
- UI 库：AntD 5.x（**禁用** 4.x 写法）
- 路由：项目自研 AdminLayout 菜单 + React Router
- 命名：组件 PascalCase / Hook useXxx / 工具 camelCase / 常量 SCREAMING_SNAKE_CASE

## 零代码设计器（阶段二核心）

- **绝对定位 + 自由拖拽**：组件可放到任何位置（不是固定栅格）
- **像素级精确定位**：用户拖到哪就是哪
- **嵌套组合**：组件可包含其他组件
- **数据驱动**：根据数据模型自动生成表单/表格/图表
- 技术栈：React DnD + 绝对定位（CSS `position: absolute`）+ 状态管理

## 启动命令

```bash
# 从项目根启动（npm workspaces）
cd d:\HBuilderProjects\web3D && npm run dev -w src/web-frontend

# 构建
npm run build -w src/web-frontend

# 类型检查
npx tsc --noEmit -p src/web-frontend/tsconfig.json
```

## 编辑铁律

1. `replace_in_file` 删除/重构后立即 `read_lints` 查标签/括号配对
2. **交付前必须实际验证**：启 dev server 查无 PARSE_ERROR
3. 绝不把语法/编译验证甩给用户；验证真实跑通再回复"完成"

## 排障铁律

- CORS + 500 同时出现 = 后端 500，先查后端日志
- `172.18.144.1:8000` 事故：清 `localStorage.removeItem('web3d_api_base')`
- 资源 404：先看 `backend/app/main.py` 静态挂载映射

## 相关 Agent

- `web3d-frontend-dev` — 前端开发
- `web3d-3d-pipeline-expert` — 3D 处理

## 相关文档

- `docs/04-开发文档/前端依赖Monorepo设计方案-v1.0.md`
- `docs/04-开发文档/项目文件命名规范.md`