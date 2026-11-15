# Web3D 微信小程序

> 移动端 3D 模型创作入口 — 拍摄、AI 生成、分享，复用 FastAPI 后端

---

## 📋 设计定位

| 小程序 | Web 端 |
|--------|--------|
| 📸 拍摄 → AI 生成 → 分享 | 🎨 深度 3D 渲染 + 交互 |
| 轻量预览（缩略图） | 高清 3D 查看器（Three.js / SPZ）|
| 微信生态闭环 | 后台管理 + 模板引擎 |

**原则**：3D 高清渲染归 Web 端，小程序聚焦移动端工作流。

---

## 🏗️ 项目结构

```
miniprogram/
├── app.js                    # 入口：静默登录 + applyApiBase() 运行时切地址
├── app.json                  # 全局配置（5 tabBar）
├── app.wxss                  # 暗色科技风主题变量
├── project.config.json       # 微信开发者工具配置
├── package.json              # TDesign 组件库依赖
├── utils/
│   ├── config.js             # API地址（按 develop/trial/release 分层）、引擎列表、常量
│   ├── viewer.js             # ★ 查看器 URL 唯一构造入口（引擎版本 / wb=1 / webgl / token）
│   ├── request.js            # 统一请求 + Token管理 + 401自动刷新
│   ├── auth.js               # wx.login → 后端JWT
│   └── storage.js            # 本地存储封装
├── services/
│   ├── model.js              # 模型 CRUD + getPreview（点云降级数据源）
│   ├── generation.js         # AI 生成（对接 /api/v1/generation）
│   └── user.js               # 用户/额度（对接 /api/v1/users, /quota）
├── components/
│   ├── model-card/           # 模型卡片（缩略图 + 格式标签 + 快捷预览）
│   ├── engine-selector/      # AI引擎选择器
│   ├── empty-state/          # 空状态组件
│   ├── upload-progress/      # 上传/生成进度条
│   └── connection-panel/     # ★ 服务器连接：改地址 + 测连通 + 渲染引擎逃生开关
├── pages/
│   ├── index/                # 首页：Hero + 快捷入口 + 精选模型
│   ├── gallery/              # 画廊：搜索 + 分类 + 排序 + 分页
│   ├── generate/             # 生成：拍照/选图 → 选引擎 → 提交 → 轮询
│   ├── model-detail/         # 详情：全屏查看器 + 看门狗 + 兼容模式
│   ├── viewer/               # 查看器容器：web-view + 看门狗 + 降级
│   ├── viewer-native/        # 兼容模式：原生 canvas WebGL1 点云（?mode=points）
│   ├── tasks/                # 任务：Tab筛选 + 进度 + 操作
│   └── user/                 # 我的：登录 + 统计 + 菜单 + 退出
├── scripts/                  # 取证脚本（见下）
└── images/                   # Tab图标占位（需替换为实际设计稿）
```

## 🧬 3D 查看器链路（2026-10-11 重写）

渲染引擎与 App 同源：**`/app/supersplat-viewer26/index.html`**（29 个 mods，含四层微尘 m13~m18 与 m26 移动端治理）。

URL 一律由 `utils/viewer.js` 构造，默认形态：

```
{host}/app/supersplat-viewer26/index.html
  ?content=<encoded>
  &settings=./settings.json
  &token=<jwt>          （已登录时）
  &camera=… &poster=…   （有则带）
  &webgl                （钉死 GLSL 路径，防 WebGPU/WGSL 绕过自研补丁）
  &wb=1                 （★ 四层总开关，缺了就只是"换了壳"）
```

> ⚠️ **`wb=1` 不能省**：`backend/static/supersplat-viewer26/index.html:46` 里
> `window.__wbM14` **默认为 false**，只有 URL 带 `wb=1` 才装四层。
> （App 壳 `www/viewer.html:715` 是写死开启的，所以 App 有、而改造前的小程序没有。）

**逃生开关**：`wx.setStorageSync('web3d_viewer_engine','legacy')` 回旧引擎；
也可在【我的 → 服务器连接 → 渲染引擎】里切换。

**降级链路**：web-view 30s 未就绪 / 加载失败 ⇒ 提示「兼容模式」⇒
`pages/viewer-native?mode=points`，用后端 `GET /models/{id}/preview` 的降采样点云在 WebGL1 上渲染。

详细背景与取证见 `docs/04-开发文档/微信小程序引擎升级与体验修复-v1.0.md`。

## 🔗 后端对接

复用现有 FastAPI：

| 接口 | 路径 | 状态 |
|------|------|:---:|
| 微信登录 | `POST /api/v1/auth/wx-login` | 🆕 新增 |
| 邮箱登录 | `POST /api/v1/auth/login` | ✅ 复用 |
| 用户信息 | `GET /api/v1/auth/me` | ✅ 复用 |
| Token刷新 | `POST /api/v1/auth/refresh` | ✅ 复用 |
| 公开模型 | `GET /api/v1/models/public` | ✅ 复用 |
| 首页模型 | `GET /api/v1/models/homepage` | ✅ 复用 |
| 模型详情 | `GET /api/v1/models/{id}` | ✅ 复用 |
| AI生成 | `POST /api/v1/generation/upload` 等 | ✅ 复用 |
| 额度查询 | `GET /api/v1/quota/balance` | ✅ 复用 |

## 🚀 启动指南

### 1. 配置后端

```bash
# 在 .env 中添加微信小程序配置
WECHAT_APPID=wx_your_appid
WECHAT_SECRET=your_app_secret
```

### 2. 配置小程序

修改 `project.config.json`：
```json
{
  "appid": "wx_your_appid_here"
}
```

API 地址**不需要改代码**：

- `utils/config.js` 按 `wx.getAccountInfoSync().miniProgram.envVersion` 分层：
  `develop` → localhost/局域网；`trial`/`release` → `PROD_API_BASE`（发布前必须改成真实 https 域名）。
- 真机调试改 IP：【我的 → 服务器连接】里直接填（如 `192.168.1.10:8000`），可测连通、可恢复默认。
- ⚠️ 不要再在 `onLaunch` 里无条件清 `web3d_api_url`（历史坑：用户填的地址每次冷启动被抹掉）。

### 3. 打开项目

1. 安装 [微信开发者工具](https://developers.weixin.qq.com/miniprogram/dev/devtools/download.html)
2. 打开项目 → 选择 `miniprogram/` 目录
3. 工具 → 构建 npm（安装 TDesign 组件库）
4. 开始开发

### 4. 图标替换

`images/` 目录下的图标为纯色占位，需替换为实际设计稿：
- tab-home.png / tab-home-active.png (81×81 px)
- tab-gallery.png / tab-gallery-active.png
- tab-create.png / tab-create-active.png
- tab-tasks.png / tab-tasks-active.png
- tab-user.png / tab-user-active.png

---

## 🎨 设计系统

- **主题**：暗色科技风（#0a0a1a 底色）
- **主色**：紫蓝渐变 #6c5ce7 → #4834d4
- **强调色**：青绿 #00cec9
- **组件库**：TDesign Miniprogram（腾讯出品）

---

## ⚠️ 注意事项

1. **AppID**：需在微信公众平台注册小程序获取
2. **HTTPS**：生产环境后端必须使用 HTTPS（小程序要求）
3. **域名白名单**：在微信后台配置 `request 合法域名` 为你的 API 域名
4. **业务域名**（web-view 必看）：`web-view` 的 src 必须 https 且已登记为「业务域名」，
   否则真机上 3D 查看器会被拦截（开发者工具可勾「不校验合法域名」绕过，真机需开「开发调试」）
5. **隐私接口**：`chooseMedia` 需要在小程序后台申请权限
6. **数据库迁移**：User 模型新增 `wechat_openid`/`wechat_unionid` 字段，`email`/`password_hash` 改为 nullable。需执行数据库迁移

---

## ✅ 取证脚本

```bash
# 静态 + 行为（41 项）：JSON/WXML/JS 语法、组件注册、URL 契约、旧引擎残留、阴性对照
node mobile-apps/miniprogram/scripts/_verify-miniprogram.mjs

# 端到端（8 项）：起本地静态服务 + Chromium(WebGL2) 打开真实 URL，
# 直接读引擎运行时 __wbM14 / __wbPhase / __wbDiag，含"去掉 wb=1"阴性对照
node mobile-apps/miniprogram/scripts/_verify-viewer26-e2e.mjs
```

改完 `utils/viewer.js` 或引擎版本后请跑一遍；断言失败会 exit 1。
