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
├── app.js                    # 入口：静默登录
├── app.json                  # 全局配置（5 tabBar）
├── app.wxss                  # 暗色科技风主题变量
├── project.config.json       # 微信开发者工具配置
├── package.json              # TDesign 组件库依赖
├── utils/
│   ├── config.js             # API地址、引擎列表、常量
│   ├── request.js            # 统一请求 + Token管理 + 401自动刷新
│   ├── auth.js               # wx.login → 后端JWT
│   └── storage.js            # 本地存储封装
├── services/
│   ├── model.js              # 模型 CRUD（对接 /api/v1/models）
│   ├── generation.js         # AI 生成（对接 /api/v1/generation）
│   └── user.js               # 用户/额度（对接 /api/v1/users, /quota）
├── components/
│   ├── model-card/           # 模型卡片（缩略图 + 格式标签）
│   ├── engine-selector/      # AI引擎选择器
│   ├── empty-state/          # 空状态组件
│   └── upload-progress/      # 上传/生成进度条
├── pages/
│   ├── index/                # 首页：Hero + 快捷入口 + 精选模型
│   ├── gallery/              # 画廊：搜索 + 分类 + 排序 + 分页
│   ├── generate/             # 生成：拍照/选图 → 选引擎 → 提交 → 轮询
│   ├── model-detail/         # 详情：预览 + 信息 + 分享 + 浏览器打开
│   ├── tasks/                # 任务：Tab筛选 + 进度 + 操作
│   └── user/                 # 我的：登录 + 统计 + 菜单 + 退出
└── images/                   # Tab图标占位（需替换为实际设计稿）
```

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

修改 `utils/config.js` 中的 `API_BASE_URL` 为实际后端地址。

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
4. **隐私接口**：`chooseMedia` 需要在小程序后台申请权限
5. **数据库迁移**：User 模型新增 `wechat_openid`/`wechat_unionid` 字段，`email`/`password_hash` 改为 nullable。需执行数据库迁移
