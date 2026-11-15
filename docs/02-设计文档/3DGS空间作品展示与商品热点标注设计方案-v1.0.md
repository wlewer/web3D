# 3DGS 空间作品展示与商品热点标注设计方案 v1.0

> 创建日期：2026-09-11
> 状态：设计稿（待评审）
> 关联模块：Gallery / Showcase / Base3DViewer / annotations 体系
>
> **⚠️ 存储口径已变更（2026-09-11）**：本文档多处提到的"复用 annotations 体系、新增 `hotspot-product` 标注类型"**已被取代**。最新定稿（D3）为**新建 `scene_annotations` 表**；坐标约定（实例局部坐标 `position:[x,y,z]`）不变，因此本文的坐标/交互设计仍然有效，**仅存储落点请以
> `docs/02-设计文档/3DGS空间展厅-场景编排与标注编辑器规格-v1.0.md` §5、§9.1 为准**。

---

## 一、诉求解析（用户原话 → 结构化需求）

用户诉求：**在一个"房间级"3D 高斯场景中，多个商品（作品）各自呈现真实三维效果，并且针对每个商品提供"预览模型 + 提示介绍信息"的展示。**

拆解为 5 个具体需求点：

| # | 需求点 | 说明 | 现状 |
|:--|:--|:--|:--|
| N1 | 房间级场景 | 一个完整室内空间（房间 splat 场景）作为"展厅"底座 | ❌ 当前 viewer 仅支持单 `modelUrl`，无多模型同场景 |
| N2 | 多商品同场景摆放 | 多个商品 splat（PLY/SPZ/SOG）以实例形式摆进房间（位置/旋转/缩放） | ❌ `ModelAnnotationTypes` 仅留 `modelId` 多模型占位注释 |
| N3 | 商品三维预览 | 点击/聚焦某商品时能近距离查看其三维效果（相机飞行、聚焦） | ❌ 无 viewpoint/相机预设机制 |
| N4 | 提示介绍信息 | 每个商品挂"热点（hotspot）"，点击弹出信息卡（名称/简介/价格/材质/详情链接） | 🟡 已有 annotations 体系（pin/text/measure 等 7 类）+ 后端持久化，但**无"商品信息卡"类型**，且热点数据需手动传入，无场景级编辑 |
| N5 | 场景可配置 | 非技术人员能配置"哪个房间 + 摆哪些商品 + 热点在哪 + 介绍写什么" | ❌ gallery-layout 目前只是卡片网格参数（columns/rows/gap），无空间语义 |

**一句话结论**：项目已具备 60% 的底层能力（viewer 引擎、标注系统、模型元数据、后端持久化），缺的是**「场景层」**——把单模型查看器升级为"房间 + 多商品实例 + 空间热点 + 信息卡"的场景化展示体系。

---

## 二、开源社区案例调研（可直接借鉴）

| 案例 | 技术栈 | 与本诉求的契合点 | 借鉴方式 |
|:--|:--|:--|:--|
| **Reall3dViewer**（reall3d-com，国内） | Three.js，支持 .sog/.spx/.spz/.ply | ⭐ 最契合：自带**标注/测量/水印**；有**"Complete indoor exhibition"室内展厅 LOD 大场景 demo**；流式加载 1 亿点级场景 | 借鉴其热点标注交互与 meta.json 每模型独立配置思路；其 SOG 格式与本项目一致，可参考其 LOD 大场景方案 |
| **3DGSWeb3D**（FlyingCarp，PlayCanvas+SuperSplat） | PlayCanvas，多 SOG 场景 | ⭐ **POI 热点系统**（`poi-system.ts`：3D 标记 + 相机导航聚焦）+ **场景管理器**（多 SOG 模型加载/切换）+ 三段式上滑菜单 | 直接借鉴 POI 系统交互范式："点标记 → 相机飞过去 → 弹信息" |
| **SplatLabJs**（cs-util-com） | Three.js + gaussian-splats-3d | 多 splat **场景列表 + TransformControls 摆放**（移动/旋转/缩放）+ 场景切换 | 借鉴"多商品实例摆放"的场景编辑器实现 |
| **MyRoom3D**（StarAtNyte） | 原生 Three.js + 3DGS | 单张房间图生成 3DGS 后，**PCA 平面拟合实现贴地/贴墙放置物体**，防 Z-fighting 偏移 | 借鉴其"在 splat 场景上锚定物体/标注"的几何方法（地板/墙面吸附） |
| **PlayCanvas 官方生态 / SuperSplat** | PlayCanvas | 热点、动画、UI 与 splat 同一 WebGL 上下文；SuperSplat 编辑器支持**裁剪/分割/注释/发布** | 参考其"编辑器产出场景包 → viewer 消费"的产研分工 |
| **mkkellogg/GaussianSplats3D** | Three.js | 可嵌入 React/Next 的 splat 渲染底座，交互全自建 | 已知方案，作为 fallback 引擎参考 |
| **Sketchfab 标注范式**（行业标杆交互） | — | 热点编号圆点 + 悬停提示 + 点击弹卡 + 相机飞行的交互标准 | 作为 N3/N4 的交互规范蓝本 |

> 选型倾向：本项目已有 Spark 引擎 + Base3DViewer（含 `pickPoint` 标注投影），**不建议换引擎**；借鉴上述案例的**场景清单（Scene Manifest）+ POI 热点 + 相机预设**三件套，叠加在现有引擎之上（零入侵原则）。

---

## 三、总体设计

### 3.1 分层架构

```
┌─────────────────────────────────────────────────────┐
│ L3 展示层   GalleryShowcasePage（房间展厅页）          │
│            商品信息卡 / 底部商品栏 / 视角预设栏        │
├─────────────────────────────────────────────────────┤
│ L2 热点层   HotspotLayer（复用 annotations 体系）     │
│            新增 hotspot-product 类型：                │
│            3D锚点 → pickPoint 屏幕投影 → 遮挡检测     │
│            → 编号圆点/脉冲动画 → 点击弹卡             │
├─────────────────────────────────────────────────────┤
│ L1 场景层   SceneManager（新增）                      │
│            解析 SceneManifest → 加载房间 splat        │
│            → 逐个实例化商品 splat(transform)          │
│            → 视角预设(viewpoints) 相机飞行            │
├─────────────────────────────────────────────────────┤
│ L0 数据层   SceneManifest JSON（新增）+ 后端存储      │
└─────────────────────────────────────────────────────┘
```

### 3.2 SceneManifest 数据模型（核心新增）

```jsonc
{
  "scene_id": "showroom-001",
  "name": "客厅商品展厅",
  "room": { "model_id": 101, "model_url": ".../room.sog", "camera_params": {...} },
  "products": [
    {
      "instance_id": "p-sofa-01",
      "model_id": 201,                    // 指向 models 表（PLY/SPZ/SOG）
      "transform": { "position": [x,y,z], "rotation": [rx,ry,rz], "scale": 1.0 },
      "surface_anchor": "floor",          // floor | wall | free（借鉴 MyRoom3D 贴地/贴墙）
      "hotspot": {
        "anchor": [x,y,z],                // 3D 锚点（编辑器里 pickPoint 打点）
        "label_offset": [0, 0.3, 0],      // 屏幕标签偏移
        "min_distance": 0.8               // 太远时收起为小点
      },
      "info": {                           // 商品信息卡内容（也可引用 models.metadata_json）
        "title": "极简懒人沙发",
        "summary": "一体成型 3DGS 扫描，支持 360° 材质查看…",
        "tags": ["客厅", "布艺"],
        "price": "¥1299",
        "detail_url": "/products/201",
        "gallery": ["thumb1.jpg", "thumb2.jpg"]
      }
    }
  ],
  "viewpoints": [                          // 视角预设（相机飞行目标）
    { "id": "entry", "name": "入口全景", "position": [...], "target": [...] },
    { "id": "sofa",  "name": "沙发区",   "position": [...], "target": ["p-sofa-01"] }
  ]
}
```

### 3.3 关键交互设计（对标 Sketchfab / 3DGSWeb3D）

1. **热点编号圆点**：商品位置上方悬浮编号 pin（1/2/3…），始终面向相机，被家具遮挡时半透明；悬停显示商品名，点击触发相机飞行 + 弹出信息卡。
2. **相机飞行**：缓动飞至该商品的预定义观察位（约 45° 俯角、1.2m 距离），信息卡从右侧滑入。
3. **信息卡**：标题 + 一句话简介 + 标签 + 价格 + 「360° 独立预览」（切到单模型查看器）+「查看详情」。
4. **底部商品栏**：横向缩略图列表，点击等同点击热点；当前聚焦商品高亮。
5. **视角预设栏**：入口全景 / 分区名，一键巡航，适合非专业用户快速浏览。
6. **移动端**：单指旋转、双指缩放；信息卡改为底部抽屉（借鉴 3DGSWeb3D 上滑菜单三段式）。

### 3.4 性能策略（借鉴 Reall3dViewer）

- 房间用 SOG 流式 + LOD；商品 splat 单独压缩（每件 <50 万高斯点，SuperSplat 压缩 70~90%）。
- 按视角预设**懒加载**商品实例（飞近才加载/显示）。
- 移动端限制总渲染点数（参考 Reall3dViewer `maxRenderCountOfMobile` 自适应质量）。

---

## 四、实施路径（三阶段，零入侵增量）

| 阶段 | 内容 | 复用 | 新增 |
|:--|:--|:--|:--|
| **P1 热点信息卡**（最小可用） | 单房间模型内打商品热点，点击弹信息卡 | annotations 体系（新增 hotspot-product 类型）、AnnotationLayer、models 元数据、`pickPoint` | 信息卡组件 ProductInfoCard |
| **P2 场景化** | SceneManifest + 多商品实例同场景 + 视角预设 + 底部商品栏 | Base3DViewer/Spark 引擎、ModelLoader（多实例加载） | SceneManager、viewpoint 相机飞行 |
| **P3 场景编辑器** | 可视化摆放商品（拖拽/旋转/缩放）+ 打热点 + 编辑信息卡，产出 SceneManifest | ModelAnnotationEditor 编辑模式、SplatLabJs 的 TransformControls 思路、MyRoom3D 平面拟合贴地 | 场景编辑面板 + Manifest 保存 API |

P1 即可验证"商品三维效果 + 提示介绍"的核心诉求；P2 达成"房间级展厅"；P3 让非技术人员可配置（对齐 N5）。

---

## 五、风险与对策

| 风险 | 对策 |
|:--|:--|
| 多 splat 同场景排序/性能（Spark 逐模型排序开销） | 按视角懒加载 + 分帧实例化；移动端降质量档 |
| 商品 splat 与房间 splat 的坐标系/比例不一致 | SceneManifest 显式 transform + 编辑器所见即所得校准（借鉴 SplatLabJs Gizmo） |
| 热点遮挡误判（3DGS 无 mesh，射线检测难） | 复用现有 `pickPoint` 深度采样方案；遮挡仅做透明度衰减不硬裁剪 |
| 信息卡内容维护成本 | P1 直接读 models 表 `description/tags/metadata_json`，P3 编辑器再开放覆盖字段 |

---

## 六、结论

1. 诉求成立且与项目方向高度一致——这是 3DGS 相比传统 3D 建模的**差异化落地场景**（真实扫描商品 + 真实空间）。
2. 开源案例充足：**Reall3dViewer**（室内展厅 + 标注）、**3DGSWeb3D**（POI 系统）是最直接的两块可借鉴拼图，且都是 SOG 格式生态。
3. 项目地基已有 60%，按 P1→P2→P3 增量落地，P1 一周内可出可演示效果（复用标注系统，改动集中在新增组件）。
