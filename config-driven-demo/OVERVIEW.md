# 配置驱动响应式站点 — MVP 概览

一个「后台改配置、前端即时变样」的最小可用原型，已按 web3D 技术栈实现并跑通。

## 核心机制
- **Schema 驱动**：页面结构是一份 JSON（`layout.json` / `GET /api/layout` 返回）。新增区块类型只改注册表，不碰渲染器。
- **组件注册表** `src/SchemaRenderer.tsx`：`type -> 组件` 映射（当前 hero / card / grid）。
- **递归渲染器**：遍历 schema 树渲染，栅格列数由 `columns.{desktop,tablet,mobile}` 决定，配合 CSS 媒体查询实现响应式。
- **SSE 实时下发**：后台保存 → `POST /api/layout` → 服务端推送给在线前端 → Zustand `setState` 无刷新热更新。

## 文件结构
```
config-driven-demo/
├── server.py            # 零依赖后端：GET/POST /api/layout + /api/layout/stream(SSE) + 托管 dist
├── layout.json          # 默认 schema 存储
├── src/
│   ├── App.tsx          # 公开页：拉取 schema + 订阅 SSE
│   ├── Admin.tsx        # 后台表单编辑器（复用同一渲染器做实时预览）
│   ├── SchemaRenderer.tsx # 递归渲染器 + 组件注册表
│   ├── components.tsx   # Hero / Card / Grid 三个区块组件
│   ├── store.ts         # Zustand 存当前 schema
│   ├── api.ts           # fetch / save / EventSource(SSE)
│   └── styles.css       # 响应式样式（grid + clamp + 媒体查询）
├── vite.config.ts / tsconfig.json / package.json
└── dist/                # 构建产物（已生成）
```

## 运行方式
后端已在后台运行：
- 公开站点：http://localhost:8011/
- 后台编辑器（带实时预览）：http://localhost:8011/#admin

重启命令（端口已被 Web3D 后端占用，故用 8011）：
```bash
cd d:/HBuilderProjects/web3D/config-driven-demo
PORT=8011 python server.py          # 后端（零依赖，任意 Python 可跑）
npm run dev                         # 或改前端后 npm run build 再起后端
```

## 体验步骤
1. 打开 `/#admin`，在左侧表单改标题、加区块、调列数/主题色。
2. 点「保存并发布」。
3. 另开 `/`（去掉 #admin）观察页面无刷新实时变化。

## 与现有 Flask 后端对接
`server.py` 路由与 Flask 1:1 对应，平移时：
- `GET /api/layout` → `flask.jsonify(load_layout())`
- `POST /api/layout` → 存库/写文件 + 向 SSE 订阅者广播
- `GET /api/layout/stream` → Flask 用 `Response(stream_with_context(...), mimetype='text/event-stream')`
- 静态托管交给 Nginx / 现有前端构建流程即可。

## 下一步可扩展
组件库（轮播/表单/图表）、多页面/多 schema、权限与版本回滚、AntD 升级后台 UI、拖拽式编辑器。
