# 后台标注编辑器 · 商业顶尖功能规格（v1.0）

> 目标：让 `/studio/park-overview` 达到截图级「SISPARK 空间现实可视化系统」的商业效果——**360 全景背景 + 3D 模型 + 多媒体标注 + 看板拖拽 + 后台自由编辑闭环**。
> 原则：**复用不重写**（dashboard-templates 编辑器 / ChartBlock / binding 插件 / AnnotationLayer 内核），扩展点先行设计，格式/内容类型可插拔。
> 日期：2026-08-23

---

## 1. 结论速览

| 能力 | 现状（已核实） | 目标 | 动作 |
|---|---|---|---|
| 标注弹窗内容 | ✅ 图片 / 外链 / 标题 / 描述 | + **视频 / 音频 / 富文本** | **M1**（低风险高回报） |
| 场景背景 | ⚠️ 仅纯色 `scene.background=Color` | + **360 全景图背景**（equirectangular） | **M2**（验证后加） |
| 看板拖拽编辑 | ✅ `DashboardBlock` 已有 x/y/w/h 布局模型 + 自带编辑器 | 接入 park-overview 配置驱动 | **M3**（复用） |
| 标注落点/编辑 | ✅ 内核（层级树/LOD/坐标纪律）已落地 | + **后台拖拽落点 + LOD 数值 UI** | **M4** |
| 持久化 | ⚠️ localStorage + 整记录 PUT | + **结构化 JSONB 表 + 发布/预览** | **M5** |
| 数据绑定 | ✅ binding 插件契约（mock/rest/ws） | 可视化字段映射 + wsPlugin | M3 附带 |

---

## 2. 后台编辑器功能清单（商业顶配）

### A. 标注编辑器（核心面板）
1. **落点**：点击模型拾取（已有 `pickPoint`）+ **拖拽 gizmo 微调坐标**
2. **类型**：pin / rect / text / measure / shape（`AnnotationKind` 已有超集）
3. **层级树**：parentId / level（park→楼栋→楼层→设备）**可视化拖拽挂载**（PH3-A 已落地字段）
4. **LOD**：minDist / maxDist 数值编辑（PH3-A 已落地）
5. **排序**：sortOrder 拖拽（PH3-A 已落地）
6. **内容框（popup）**：
   - 标题 / 描述（已有）
   - 图片（已有 `image` 字段）
   - **视频**：`media: { type:'video', url, poster }` → popup 内嵌 `<video controls>`
   - **音频**：`media: { type:'audio', url }` → popup 内嵌 `<audio controls>`
   - 外链（已有 `links`）
   - 富文本（可选：description 支持 markdown/HTML 白名单渲染）

### B. 多媒体扩展（内容类型可插拔）
- 类型设计：`ModelAnnotation.media?: { type:'image'|'video'|'audio'|'iframe', url, poster?, caption? }`（新增，向后兼容 image/links）
- 渲染器 `AnnotationPopup` 按 `media.type` 分发组件（`MediaImage/MediaVideo/MediaAudio/MediaIframe`）——**新增组件目录，不改老逻辑**
- 素材管理：复用后端已有上传接口（`/api/v1/media` 已存在，项目有 uploads/ 目录）

### C. 360 全景背景
- `Base3DViewer` 新增 `panoramaUrl?: string` prop → `scene.background = TextureLoader().load(equirectangular图)`
- 候选素材：`public/panoramas/workshop.jpg`（2.5MB 已有）
- 多场景：`panoramaUrl` 与 modelUrl 组合配置（后台可选"纯全景 / 纯模型 / 全景+模型"）
- ⚠️ 风险：Spark 渲染器对 `scene.background` 纹理的支持需实测（背景色 Color 已生效，纹理大概率可行；若不行则备选：CSS 全景层 + 透明 WebGL 叠加）

### D. 看板拖拽编辑（复用 dashboard-templates）
- **直接复用** `DashboardEditorPage`（已有 x/y/w/h 绝对定位 + 拖拽 + 6 种区块类型 header/number/chart/list/map/text + 6 种图表 line/bar/pie/radar/map/gauge）
- 接入方式：park 场景加载 `layout_json` → 渲染 `HudDashboard`（PARK_BLOCKS 改为后端下发，不再硬编码）
- **数据绑定可视化**：区块 ↔ binding 字段映射 UI（endpoint + fields 路径 → 卡片 slot），复用现有 `useBindingData` + 插件
- 数据源：mock / rest / **ws**（`wsPlugin` 补齐，实时推送人流/告警）

### E. 持久化闭环（PH3-F）
- 新表：`park_designs(id, park_id, layout_json, bindings_json, annotations_json, panorama_url, model_url, updated_at)`
- 标注结构化：`model_annotations`（model_id 维度）或并入 park_designs.annotations_json（先简后繁）
- 接口：`GET/PUT /api/v1/dashboard/park/{id}/design`
- 发布/预览：draft（编辑中）→ published（studio 只读渲染）

---

## 3. 技术可行性（逐项，已核实代码）

| 能力 | 可行性 | 依据 |
|---|---|---|
| 视频/音频弹窗 | ✅ 零风险 | popup 是 React DOM，直接加 `<video>/<audio>`；`media` 字段向后兼容 |
| 360 全景 | ✅ 低风险（需实测） | `scene.background` 已用于背景色（Base3DViewer:716），Texture 同机制；备选 CSS 全景层 |
| 看板拖拽 | ✅ 复用 | `DashboardBlock` x/y/w/h（templateAssets:37-59）+ `DashboardEditorPage.tsx`（463 行） |
| binding 插件化 | ✅ 已有契约 | `DatasourcePlugin`（binding/types.ts:25），mock/rest 已实现，ws 类型已预留 |
| 标注落点编辑 | ✅ 内核已备 | `pickPoint` + `AnnotationViewerHandle` + PH3-A 层级/LOD 字段 |
| 持久化 | ✅ 后端已备 | `models.py` 已有 metadata_json 通道，新增 design 接口即可 |

---

## 4. 实施阶段（按"商业效果增量 / 成本"排序）

| 阶段 | 内容 | 工作量 | 风险 | 效果增量 |
|---|---|---|---|---|
| **M1** | 弹窗多媒体：media 字段 + video/audio/iframe 渲染 | 小 | 低 | ★★ 弹窗商业感 |
| **M2** | 360 全景背景：panoramaUrl prop + workshop.jpg 验证 | 小 | 中（Spark 纹理待实测） | ★★★ 视觉震撼（截图最大差距） |
| **M3** | 看板拖拽：dashboard-templates 编辑器接入 + layout_json 下发 | 中 | 低 | ★★★ 后台闭环核心 |
| **M4** | 标注编辑器 UI：落点/拖拽微调/层级树/LOD 表单 | 中 | 低 | ★★★ 自由编辑 |
| **M5** | 持久化：park_designs JSONB + 发布/预览 | 中 | 低 | ★★ 数据不丢 |

**建议启动顺序：M1 → M2 → M3 → M4 → M5**（每步可验证、不互相阻塞）

---

## 5. 与商业顶尖效果差距对照

| 截图要素 | 现状 | 缺口 | 对应阶段 |
|---|---|---|---|
| 中央 3D 园区实景 | 塔3 GLB（外景单模型） | 全景实景背景 + 多模型切换 | M2 / Phase0 |
| 楼栋文字标注 G2/D3 | ✅ 数字 pin（PH3-A） | 落点/文案后台可编辑 | M4 |
| 右侧天气/环境/告警卡 | ✅ HudDashboard 5 卡 | 后台拖拽配置 + ws 实时 | M3 |
| 左侧人流/车流/收入图 | ❌ 未做 | ChartBlock 左栏 + 数据绑定 | M3 |
| 后台编辑闭环 | ❌ 未做 | M3/M4/M5 | M3-M5 |
| 多媒体（视频/图片/音频） | ⚠️ 仅图片/链接 | video/audio/iframe | M1 |

---

## 6. 关键扩展点（架构上必须预留，一次想好）

1. **标注类型**：`AnnotationKind` 已为超集（pin/rect/text/measure/shape）→ 未来加"3D 箭头/路径"不破坏老数据
2. **内容类型**：`media.type` 可插拔（image/video/audio/iframe + 未来 AR 锚点/3D 预览）
3. **数据源**：`DatasourcePlugin` 插件化 → 未来加 SQL/WebSocket/业务 API 只需新增插件
4. **场景层**：背景层（全景/CSS）与模型层（SPZ/GLB/PLY/SOG）分离配置 → 任意组合
5. **布局**：`DashboardBlock` 绝对定位模型已通用 → 左/右/全屏面板统一由 layout_json 驱动
