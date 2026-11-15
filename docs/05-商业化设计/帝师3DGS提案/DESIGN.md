# DESIGN.md · 帝师 × 3DGS 商业合作方案

## 1. 画布与母版（默认三区，1280×720）

| 母版区 | 位置 | 高度 | 规则 |
|---|---|---|---|
| A 标题块 | 0–120px | 120px | 主标题 32–40px bold，左侧色条 `#3B82F6` 6px |
| B 内容区 | 120–660px | 540px | 正文/图/卡片，禁占 A/C |
| C 页脚条 | 660–720px | 60px | 左：项目名「帝师 × 3DGS 合作方案」14px 灰；右：页码 `NN / 14` 14px 灰 |

- 页面 padding：上下 20px、左右 64px（A/B/C 在 padding 内排布）。
- 封面/章节扉页/结束页允许自定义版式，省略 C 区或弱化。

## 2. 颜色系统（深色科技商务，≤4 hex + 中性）

| 角色 | hex | 用途 | 面积上限 |
|---|---|---|---|
| 背景主色 | `#0F172A` | 深蓝黑底、大色块 | ≤60% |
| 主色 | `#3B82F6` | 标题色条、卡片头、链接 | ≤30% |
| 辅色 | `#06B6D4` | 图表第二系列、分隔线、次级高亮 | ≤30% |
| 强调色（金） | `#F59E0B` | 巨型数字、CTA、核心数据标注、关键 icon | ≤10%（Hero 可达 15-20%） |
| 文本主色 | `#F8FAFC` | 正文/标题文字 | 剩余 |
| 文本次色 | `#94A3B8` | 副文/页码/注释 | 剩余 |

**色彩节奏**：Hero 页（封面/一页纸/结束）强调金 `#F59E0B` 占比提升；Supporting 页强调色≤5%、辅色≤20%。禁止全篇比例雷同（至少 2 页比例显著不同）。

## 3. 渐变与半透明

- 标题栏/卡片头渐变：`linear-gradient(135deg, #3B82F6 0%, #06B6D4 100%)`
- 大图蒙版：背景图叠 `rgba(15,23,42,0.55)` 让白字清晰
- 卡片浮起：`boxShadow: '0 4px 20px rgba(0,0,0,0.35)'`
- 浅色覆盖：`rgba(59,130,246,0.10)`

## 4. 字体系统

| 层级 | 字号 | 字重 | 字体 |
|---|---|---|---|
| 封面主标题 | 64px | bold | 思源黑体 / PingFang SC |
| 章节大字 | 60px | bold | 思源黑体 / PingFang SC |
| 巨型锚点数字 | 84–110px | bold | 同族 + letterSpacing 加宽 |
| 页面主标题 | 34px | bold | 思源黑体 / PingFang SC |
| 卡片小标题 | 24px | 600 | 思源黑体 |
| 正文 | 22px | regular | 思源黑体 |
| 引文/副标 | 20px | italic | 思源黑体 |
| 脚注/页码 | 14px | regular | 思源黑体 |

西文/数字搭配：Inter / Helvetica Neue。禁止全篇只用系统默认无衬线。

## 5. 信息密度门禁

- 常规内容页留白 ≤ 35%；封面/章节/结束页可放宽至 40%。
- 卡片填充率 ≥ 85%：高 ≥380px 卡片正文 ≥100 字；尾部元素 `marginTop:auto` 钉底。
- 每页 ≥1 视觉锚点（≥44px 元素或 ≥40% B 区图）。

## 6. 配图规划（L1 主视觉用 ImageGen，风格统一为「3D 高斯泼溅科技艺术」）

| 页 | 图文件 | 等级 | 说明 |
|---|---|---|---|
| 01 cover | cover_3dgs.png | L1 | 佛珠/直播间 3DGS 点云自由视角，深蓝金调 |
| 04 sec1 | sec_bg.png | L1 | 抽象 3D 点云空间，氛围 |
| 06 sec2 | sec_bg2.png | L1 | 观众沉浸式看货的 3D 空间 |
| 07 interaction | interaction_3d.png | L1 | 手机/大屏自由旋转 3D 商品 |
| 09 sec3 | sec_bg3.png | L1 | 三阶段演进光带 |
| 11 sec4 | sec_bg4.png | L1 | 寺庙/山水 3DGS 重建外景 |
| 12 assets | asset_scene.png | L1 | 外景采集→3D 资产闭环示意 |

其余页用 SVG 图标/图表/巨型数字，不另生图。所有生图统一风格词：「3D gaussian splatting, point cloud, photorealistic, deep navy #0F172A background, amber #F59E0B accents, cinematic, tech art」。

## 7. 页面映射表（契约）

| # | 文件 | 类型 | 角色 | 版式 | L1 | 字数 | 留白 | 色彩分配 |
|---|---|---|---|---|---|---|---|---|
| 01 | 01_cover | cover | hero | 全屏视觉+骑线 | cover_3dgs | 30 | 35% | 主60%+辅30%+金15% |
| 02 | 02_catalog | catalog | supporting | 左标题+右内容 | — | 120 | 25% | 主40%+辅25% |
| 03 | 03_onepager | content | hero | 居中金句 | — | 60 | 30% | 主50%+金20% |
| 04 | 04_sec1 | section | transition | 全屏大字 | sec_bg | 30 | 40% | 主70%+金10% |
| 05 | 05_opportunity | content | supporting | 非对称双栏 | — | 220 | 25% | 主45%+辅20% |
| 06 | 06_sec2 | section | transition | 全屏大字 | sec_bg2 | 30 | 40% | 主70%+金10% |
| 07 | 07_interaction | content | supporting | 左大图+右文字 | interaction_3d | 200 | 28% | 主50%+辅20% |
| 08 | 08_playbooks | content | supporting | 左标题+右内容 | — | 260 | 22% | 主40%+辅25% |
| 09 | 09_sec3 | section | transition | 全屏大字 | sec_bg3 | 30 | 40% | 主70%+金10% |
| 10 | 10_threesteps | content | supporting | 非对称双栏 | — | 240 | 22% | 主45%+辅20% |
| 11 | 11_sec4 | section | transition | 全屏大字 | sec_bg4 | 30 | 40% | 主70%+金10% |
| 12 | 12_assets | content | supporting | 左大图+右文字 | asset_scene | 220 | 25% | 主50%+辅20% |
| 13 | 13_tech_biz | content | supporting | 左标题+右内容 | — | 280 | 20% | 主40%+辅25% |
| 14 | 14_ending | ending | hero | 居中金句 | — | 40 | 35% | 主50%+金15% |
