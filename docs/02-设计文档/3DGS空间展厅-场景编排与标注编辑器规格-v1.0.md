# 3DGS 空间展厅 —— 场景编排与标注编辑器规格 v1.0

> **文档版本**：v1.4（第三轮落地：SOG 假限制解封 + 全格式两族共融画布 + 「空间底模」正名 + format.ts 单一真源 18 单测；详见 §12.5）
> **创建日期**：2026-09-11
> **上游文档**：
> - `docs/01-需求文档/3DGS空间展厅-交互诉求理解与确认-v1.0.md`（诉求与参考图对齐）
> - `docs/02-设计文档/3DGS空间展厅-三栏联动交互设计-v2.0.md`（前台三栏消费端规格，v2.3）
> **本文定位**：回答「要做出那套界面效果，后台编辑器必须做到什么」——即**生产端**规格。

---

## 一、先回答：是否必须做后台编辑器？

**结论：必须，但不是"再做一个编辑器"，而是把已有的「单模型标注编辑器」升级为「场景编排器」。**

三条刚性理由：

| # | 理由 | 说明 |
|:--|:--|:--|
| 1 | **3D 锚点无法手写** | 前台编号热点必须钉在 3DGS 空间的真实位置。当前原型用房间照片的百分比坐标（`fx/fy`），一旦换成真实 splat 场景、相机可自由环视，百分比坐标会立刻漂移失效。3D 世界坐标只能靠**可视化拾取**产生，无法在 JSON 里手填 |
| 2 | **多模型嵌入必须有工具** | 商品是独立重建的 splat，与房间 splat **各自尺度任意**（COLMAP/训练产物无统一单位）。位置、朝向、缩放、贴地这些参数，无编辑器就只能硬编码，运营无法自服务 |
| 3 | **界面每一处都是编辑产物** | 编号胶囊、标注数、左栏卡片缩略图、机位胶囊、信息表、子标注小点、全屏视角——逐项可回溯到编辑器的一个写入动作（见第三节追踪表）。缺任一项，界面就复现不出来 |

> 一句话：前台是**消费端**，编辑器是**生产端**。没有生产端，前台只能靠改代码喂数据。

---

## 二、现状盘点（已有 / 缺什么）

基于对现有代码的核查（文件路径已验）：

| 能力 | 现状 | 关键位置 | 判定 |
|:--|:--|:--|:--|
| 标注数据模型 | `model_annotations` 表：`annotation_id / model_id / parent_id / level(0-3) / kind / sort_order` + **`data`(JSON 权威载荷)** + `version`(乐观锁) + `sync_uuid` + `deleted_at`(软删) | `backend/app/models/annotation.py:20-59` | ✅ 可复用 |
| 标注 API | GET 整集 / **PUT 整集批量 upsert + 软删** / POST 单条 / DELETE / 发布快照 | `backend/app/api/v1/models.py:722,741,837,885,914` | ✅ 可复用 |
| 标注坐标 | **3D 模型局部坐标** `position:[x,y,z]`，另含 `normal` / `corners`(rect 四角) / `popupOffset` / `binding`；类型定义注释明确"与 position 同坐标系，**跟随模型变换**" | `components/3d/annotations/types/ModelAnnotationTypes.ts:48,105` | ✅ **重大利好，见 §6.1** |
| 标注类型体系 | 7 类插件化（pin/text/measure/shape/rect/hazard/screen），`registerAnnotationType` 自包含注册 | `annotationTypeSchema.ts:23,301-412` | ✅ 可复用 |
| 标注编辑器 | **后台入口已存在**，复用前台编辑组件 | `admin/core/menu/registry.ts:45` → `/admin/annotation-editor` | ✅ 扩展而非新建 |
| 3D 拾取 | `pickPoint(clientX,clientY):PickResult` 四级降级：① GPU 深度缓冲反投影（splat 表面世界坐标）② 三角面 raycaster+法线 ③ SplatMesh 包围球+近似法线 ④ 包围盒兜底 | `Base3DViewer.tsx:2483,2497-2553` | ✅ 可复用 |
| iframe 引擎桥接 | viewer26 / supersplat 通过 `IframeAnnotationViewerHandle` 归一为同一 `PickResult` 接口 | `IframeAnnotationViewerHandle.ts` | ⚠️ **SparkViewer / RouteEngineBinding 未实现 pickPoint**，需补齐 |
| 多 splat 同场景 | `SparkRenderer` + `SplatMesh` 每个实例一个 mesh，支持 `position / rotation(quaternion) / scale(number\|[x,y,z])`；Y-up、米、原点居中 | `components/3d/Spark/SplatMesh.tsx:12-64` | ✅ 能力具备，**无编排数据** |
| 模型上传/元数据 | `Model3D`：name/description/format/file_size/thumbnail_url/metadata_json/tags/display_name/camera_params/stream_url/status…；`polygon_count` 有 | `backend/app/models/model.py:13-93` | ⚠️ **无 bbox / 尺寸 / 点数专用列** → 自动缩放与自动贴地缺依据 |
| 场景/组合层 | **不存在** 任何 scene / room / instance 表；`dashboard_layouts` 是 2D 看板；所谓 `gallery-layouts` 实为**看板模板** | — | ❌ **核心缺口** |
| 摆放编辑器 | 前端无 gizmo 摆放编辑器；`ThreepipeEditorPage.tsx:753` 有 `TransformControlsPlugin` 但默认关闭，且属通用材质编辑器 | — | ❌ **核心缺口** |
| 多模型标注绑定 | 标注类型里 **已预留 `modelId` 字段**，但 `getModelById` 未实现（iframe 侧回退单模型） | `IframeAnnotationViewerHandle` | ⚠️ 预留位，需落地 |

**盘点结论**：单模型维度的标注生产已成熟（约占 60%）；缺的是 **场景组合层 + 摆放工具 + 尺度依据 + 多模型绑定**。

---

## 三、界面元素 ← 编辑器动作 追踪表

这是判断"编辑器要做什么"最客观的方法：把参考图里的每个可见元素反查到生产动作。

| 截图元素 | 数据来源 | 编辑器必须提供的动作 |
|:--|:--|:--|
| 中栏房间全景 | 房间 splat 模型 + 初始机位 | 选择/上传房间模型；设单位与朝向；设默认机位 |
| 中栏 `01…05` 编号胶囊 | 商品实例的**3D 世界锚点**（每帧投影到屏幕） | 在 3D 画布上拾取落点、拖拽微调、自动分配序号 |
| 编号间的连线小圆点 | 同一商品的子标注（notes）3D 锚点 | 为商品增设子标注并拾取落点、命名 |
| 左栏卡片主图 | 商品**缩略图**（也可由编辑器截取当前机位生成） | 上传缩略图 / 一键"截取当前机位为封面" |
| 左栏卡片「名称」 | 商品的运营名 | 编辑 `display_name`（或场景内别名） |
| 左栏卡片「简称 · 位置 · 材质」 | 结构化副标题字段 | 编辑 3 个短字段（简称/所在位置/材质） |
| 左栏卡片「N 处标注」 | 该商品 `notes` 数量 | 由子标注动作自动统计（无需单独填） |
| 左栏卡片分类胶囊 | 商品分类/标签 | 编辑分类（复用现有 tags） |
| 右栏 4 个机位胶囊（正面/背面/左侧/右侧） | 相机预设（朝向 + 俯角 + 距离/包围盒适配） | 在场景内摆好相机 → 「记录为机位」 |
| 右栏 3D 模型视口 | 该商品的 splat + 孤立渲染 | 编辑器记录"模型自身归一化参数"（居中、贴地、取景半径） |
| 基本信息表 6 个字段 | 商品规格 k/v 数组 | 键值对编辑（可模板化复用） |
| 场景标注 N 处 + 名称胶囊 | 子标注名称 | 同上，自动统计 |
| 商品介绍正文 | 商品简介文案 | 多行文本编辑（含字数提示 60–120 字） |
| 全屏独立预览 | 商品 splat + 机位接续 | 无额外生产需求（消费端行为） |
| 顶栏分类筛选 | 分类去重集合 | 由分类字段自动汇总 |

---

## 四、编辑器必须做到的 6 个能力模块

按"没有它界面就出不来"排序，P0 = 缺则无法复现界面。

### M1 场景创建与房间底模（P0）

| 项 | 规格 |
|:--|:--|
| 场景实体 | 新建场景（名称/封面/分类/状态草稿·已发布），一个场景 = 一个展厅 |
| 房间模型 | 从模型库选已重建的房间 splat；或直接上传 |
| 单位与朝向 | 设 1 单位 = 1 米；校正朝向（地面法线朝 +Y）、原点（房间地面中心） |
| 初始机位 | 拖动相机到理想全景位置后「存为默认机位」 |
| 房间渲染分层 | 标记房间为"底模"（地面/墙体/天花），与商品分属不同渲染层，便于控制遮挡策略 |
| 场景清单 | 列出房间内全部商品实例（增删排序、状态、操作人、更新时间） |

### M2 商品嵌入与摆放（P0）——即你问的"多模型嵌入"

| 项 | 规格 |
|:--|:--|
| 添加实例 | 从模型库选商品 splat → 以实例形式加入场景（同一模型可在场景内出现多次） |
| 变换 | gizmo 拖拽/数值输入：`position / rotation / scale`（三轴均可非等比） |
| **尺度校准** | 三种方式并存：① 输入实体真实高度（如 820mm）→ 按 `Model3D` 尺寸自动算 `scale`；② 场景内放参考物体（A4 纸 / 1 米标尺）对齐；③ 手输 `scale` 系数兜底。**前置依赖：`Model3D` 需补 bbox/尺寸字段** |
| 贴地吸附 | 一键"落到地面/桌面"（沿 +Y 落到目标平面），避免悬空/陷入 |
| 吸附与对齐 | 网格吸附、轴约束、旋转步进（15°）、对齐到墙面 |
| 实例属性 | 别名（本场景内显示名）、是否可交互、渲染顺序、是否参与巡航 |
| 复制/镜像 | 复制实例（保留标注绑定策略待定，见 §9 决策） |
| 合规护栏 | 越界（超出房间 AABB）、埋墙（与房间几何深度交叉）时高亮警告 |

### M3 3D 热点与子标注（P0）——3D 锚定的具体做法

| 项 | 规格 |
|:--|:--|
| 落点拾取 | 在 3D 画布点击 → `pickPoint` 返回世界坐标 → 换算为该实例的**局部坐标**后存储 |
| 归属绑定 | 每个热点必须绑定到一个实例（`modelId` + `instanceId`），保证变换跟随 |
| 序号 | 自动分配 01…N（按左栏顺序），可手动改序；序号与左栏、场景、右栏三处一致 |
| 子标注（notes） | 同一商品可挂 N 个子标注：名称 + 3D 落点；数量即界面上的「N 处标注」 |
| 拖拽微调 | 选中后拖拽移动；支持沿法线偏移（`normal` 已有字段），避免陷进表面 |
| 显示规则 | 是否随距离缩放、遮挡时淡出、是否仅编辑态可见 |
| 预览校验 | 编辑态与运行态**分离呈现**（编辑态显示所有锚点/辅助线，运行态只显示编号） |

### M4 相机机位预设（P0）

| 项 | 规格 |
|:--|:--|
| 记录机位 | 「记录为机位」，命名（正面/背面/左侧/右侧/自定义），存 `yaw/pitch/距离` 或相机矩阵 |
| 机位归属 | 可挂在**场景级**（房间全景）或**商品级**（右栏 4 个胶囊） |
| 相机飞行 | 选中商品时飞向该商品的"聚焦机位"（场景内原地聚焦），支持缓动时长配置 |
| 自动取景 | 依据实例包围盒自动计算取景距离（避免瘦高商品被裁） |

### M5 商品运营信息（P1，但界面强依赖）

| 字段 | 用途 |
|:--|:--|
| 运营名 / 简称 / 所在位置 / 材质 | 左栏卡片三行文案 |
| 分类 | 顶栏筛选 + 卡片胶囊 |
| 规格 k/v（6 项） | 右栏基本信息 2×3 网格（缺失则留空占位） |
| 简介 | 右栏「商品介绍」页签 |
| 价格 | 卡片/浮层/HUD |
| 缩略图 | 卡片主图（未上传时可一键截取） |
| 场景标注名 | 子标注胶囊文案 |

> 建议做**字段模板**：按商品类目预置 k/v 键（家具：尺寸/坐感/材质…；数码：续航/接口…），运营只填值。

### M6 校验与发布（P0）

| 项 | 规格 |
|:--|:--|
| 体检清单 | ① 房间模型存在且已设单位 ② 每个实例有变换与缩略图 ③ 每个热点已绑定实例 ④ 序号无重复无缺号 ⑤ 至少 1 个机位 ⑥ 规格/简介非空 ⑦ 无越界/埋墙实例 |
| 预览 | 一键进入"运行态预览"（就是前台那三栏界面），所见即发布效果 |
| 快照 | 发布生成版本快照（参考现有标注发布快照机制），支持回滚 |
| 打包 | 产物 = `SceneManifest` JSON + 资源引用（房间模型 / 商品模型 / 缩略图）+ 版本号 |
| 缓存与CDN | 发布后刷新清单缓存；模型走既有流式加载链路 |

---

## 五、数据模型：SceneManifest v3（3D 锚定版）

> v2 的 `products[].anchor:{fx,fy}`（2D 百分比）**作废**，改为 3D 锚定。

```jsonc
{
  "sceneId": "living-room-01",
  "version": 3,
  "units": "meter",
  "room": {
    "modelId": 1024,
    "url": "sog/room_living.sog",
    "transform": { "position": [0, 0, 0], "rotation": [0, 0, 0, 1], "scale": 1 },
    "defaultCamera": { "position": [2.4, 1.55, 3.2], "target": [0, 1.1, 0] }
  },
  "instances": [
    {
      "instanceId": "sofa-1",
      "modelId": 2001,                        // 商品自身的 splat 模型
      "alias": "布艺双人沙发",
      "transform": {                          // 商品嵌入房间的摆放
        "position": [-1.12, 0, 0.35],
        "rotation": [0, 0.3827, 0, 0.9239],   // 四元数
        "scale": [0.92, 0.92, 0.92]
      },
      "fit": { "realHeightMm": 820, "autoScale": true },   // 尺度校准依据
      "hotspot": {                            // 编号热点（3D 锚定）
        "seq": 1,
        "anchor": [0.42, 0.58, 0.96],         // 该实例的「局部坐标」→ 变换跟随
        "offsetAlong": 0.03                   // 沿法线外移，防止陷面
      },
      "notes": [                              // 子标注：即界面的「N 处标注」→ 前台「场景标注」内容卡
        { "id": "n1", "title": "整体比例", "anchor": [0.0, 0.9, 0.5],
          "description": "沙发整体为二人位规格，座高 42cm 适合多数客厅。",   // ★ 内容卡正文（可空）
          "imageUrl": "/app/scene-notes/ab12….jpg" },                    // ★ 内容卡配图（URL，可空）
        { "id": "n2", "title": "坐垫塌陷", "anchor": [0.2, 0.45, 0.95], "description": "", "imageUrl": null },
        { "id": "n3", "title": "扶手缝线", "anchor": [0.95, 0.62, 0.3], "description": "", "imageUrl": null }
      ],
      "camera": {                             // 商品级机位（右栏 4 个胶囊）
        "focus":    { "yaw": 0,   "pitch": 16, "margin": 1.10 },
        "presets": [
          { "id": "front", "label": "正面", "yaw": 0,   "pitch": 16 },
          { "id": "back",  "label": "背面", "yaw": 180, "pitch": 16 },
          { "id": "left",  "label": "左侧", "yaw": -90, "pitch": 16 },
          { "id": "right", "label": "右侧", "yaw": 90,  "pitch": 16 }
        ]
      },
      "info": {
        "category": "家具",
        "tagline": "沙发 · 客厅 · 布艺软包",
        "specs": [["扫描年份","2025"],["模型格式","SOG 流式"],["高斯点数","约 96 万"],
                  ["尺寸","2100×950×820mm"],["坐感","中软 · 可拆洗"],["价格","¥4,680"]],
        "summary": "整厅视觉重心。3D 高斯扫描完整还原织物经纬纹理与软包塌陷感……",
        "price": "¥4,680",
        "thumbnail": "thumbs/sofa-1.webp"
      }
    }
  ],
  "cruise": { "enabled": true, "intervalMs": 4000, "order": ["sofa-1", "lamp-1"] }
}
```

**与现有标注表的关系**（D3 已定稿：**新建 `scene_annotations` 表**）：

- 场景标注**不再**复用 `model_annotations`，而是独立建表。语义上更纯：单模型标注是"给一个模型做的说明"，场景标注是"给一个展厅实例做的运营标注"，两者的归属、版本节奏、发布时机都不同。
- **坐标约定完全一致**：仍然存**实例局部坐标** `position:[x,y,z]`（与 `anchor` 同义），因此 §6.1 的"变换跟随"机制不受影响——换的只是表，不是坐标系。
- **需要自己实现的代价**（这是选择独立表的真实成本，务必按既有范式照抄，避免重新发明）：

| 能力 | 现有 `model_annotations` 已有 | 新表需实现 |
|:--|:--|:--|
| 批量整集 upsert | ✅ `PUT /{id}/annotations` 整集替换 + 软删差集 | 需实现（建议**照抄**同一算法） |
| 乐观锁 | ✅ `version` 字段 | 需实现 |
| 软删 | ✅ `deleted_at` | 需实现 |
| 发布快照 / 回滚 | ✅ `/publish` 快照 | 需实现（或并入 SceneManifest 快照） |
| 层级 | ✅ `parent_id` + `level(0-3)` | 场景里只有两级（实例热点 → 子标注），可简化 |
| 插件化类型注册 | ✅ 7 类 `registerAnnotationType` | **建议复用前端注册机制**，新类型注册在场景编辑器侧，不改动既有类型 |

- `instances[]` / `room` / `camera` 属场景编排，落 **`scenes` + `scene_instances` 关系表**（D2 已定稿），`SceneManifest` 由关系表**派生**生成，不手工维护。

---

## 六、关键技术问题与对策

### 6.1 坐标空间：三层变换链（**本方案的最大红利**）

```
场景世界坐标 (scene)
 └─ 实例变换 M_instance(position/rotation/scale)   ← 编辑器 gizmo 产生
     └─ 标注局部坐标 anchor                        ← 编辑器拾取产生（现有标注系统就是这个坐标系）
```

现有标注类型的注释写着"**与 position 同坐标系，跟随模型变换**"——意味着：
**商品实例一旦通过 `M_instance` 摆放，其热点与子标注存局部坐标即可自动跟随**（移动、旋转、缩放都不用重标）。这正好是"房间内多商品 + 每件商品各自热点"所需的结构，**无需改造标注系统**，只需在前台渲染时逐帧做 `世界坐标 = M_instance × anchor` → 投影到屏幕。

同理，右栏"商品孤立视口"也用同一套局部坐标渲染，**同一个热点数据同时服务中栏空间视图与右栏独立视图**，不存在两套标注。

> 前台渲染循环要点：每帧 `project(world)`，并按相机朝向决定 pin 的可见性与朝向（billboard）。

### 6.2 尺度统一（务必前置）

房间 splat 与商品 splat 来自**各自独立的训练**，绝对尺度不相同。三条路：

| 方案 | 做法 | 评价 |
|:--|:--|:--|
| **A 实高反推（推荐）** | 编辑器输入商品真实高度 → `scale = realHeight / modelHeight`；需补 `Model3D` 的 bbox/尺寸字段（或加载时用 `SmartCenteringEngine` 计算并回写） | 一次录入长期复用，最稳 |
| B 参考物校准 | 场景内放已知尺寸参考物（A4 纸 / 1m 标尺），目视对齐缩放 | 无数据依赖，但精度靠眼 |
| C 手输系数 | 直接给 `scale` 数值 | 兜底 |

**配套**：房间侧也要有一次"场景标定"——用已知尺寸物体（门高 2.0m、地砖 0.6m）把房间 splat 的单位校准到米，否则 `position/scale` 全凭感觉。

### 6.3 遮挡与深度（splat 的硬骨头）

3DGS 之间**没有真正的深度合成**：商品 splat 与房间 splat 互相穿插时会出现"影子穿模"（被墙挡住的商品仍然可见）。

| 对策 | 说明 | 采用 |
|:--|:--|:--|
| 摆放规避 | 商品放在开阔地面/台面，避免嵌入墙体等实体；编辑器给出"埋墙/越界"警告 | ✅ P0 |
| 渲染分层 | 房间拆"底模（地/墙/天花）"与"可交互区"，商品只在可交互区摆放 | ✅ P0 |
| 深度测试近似 | 依房间深度图对商品做裁剪（部分引擎可行，Spark 需验证） | ⚠️ P1 验证项 |
| 编辑期人工确认 | 编辑器提供"绕房间走一圈"的检查机位，运营目视确认无穿模 | ✅ P0 |

> 这是**必须在编辑器里解决**的问题——它无法靠前台代码兜住，只能靠"摆得对"。

### 6.4 点击命中：用编号做交互入口（架构简化）

不要去解决"精确点中某个 splat 本体"（hit-test 高斯点代价高且不稳）。参考图里用户点的就是**编号数字**，因此：

- **编号 pin 是唯一交互入口**，pin 是 DOM/Canvas 叠加层，命中判定 = 屏幕坐标距离，稳定且零成本；
- 商品本体的拾取只在**编辑态**使用（放热点、贴地），运行态不需要；
- 附带收益：手机端小屏也能可靠点中。

### 6.5 命名纪律（避免后续歧义）

- `gallery-layouts` 在现有代码里**实为看板模板**（dashboard-templates），与 3D 展厅无关，**禁止**用它承载展厅布局；
- `multiview` 在多视图图片→生成 3D 的语境里已占用，本方案一律用 `viewports` / 多视角预览 / 机位预设；
- 新概念统一用：**场景（scene）/ 实例（instance）/ 热点（hotspot）/ 子标注（note）/ 机位（camera preset）**。

---

## 七、复用与改动清单

| 模块 | 复用 | 需改 |
|:--|:--|:--|
| 标注存储与 API | 现有 `model_annotations` 仅作**实现范式参考**（批量 upsert / 乐观锁 / 软删 / 发布快照的写法约定） | **新建 `scene_annotations` 表**（D3 定稿）+ 一套 CRUD / 版本 / 发布 API；前端**复用** `registerAnnotationType` 插件化注册机制，新增场景侧类型 |
| 标注编辑器 UI | `/admin/annotation-editor` + `AnnotationLayer` / `AnnotationEditorApp` 的**拾取与渲染内核** | D1 定稿：新建独立「场景编排器」页面（`/admin/scenes` 一类），内核复用、容器独立，不再往单模型编辑器里塞"场景模式" |
| 3D 拾取 | `pickPoint` 四级降级 | **给 SparkViewer / RouteEngineBinding 补 `pickPoint` 实现**（否则新引擎上无法落点） |
| 渲染 | `SplatMesh` 的 `position/rotation/scale` | 新增 `SceneRenderer`（房间 + N 实例编排 + 每帧投影热点） |
| 模型元数据 | `Model3D` 现有字段 | **补 bbox/尺寸/点数**（D5 实高反推的**前置依赖**，或加载时计算回写），支撑自动缩放与贴地 |
| 后台框架 | 模型库/表单/上传/AI 对话框/可视化编辑器模式 | 新增「场景编排」菜单与页面 |
| 新增后端 | — | `scenes` + `scene_instances` + `scene_annotations` 三表 + CRUD + 发布/回滚 API |

---

## 八、实施阶段与验收

| 阶段 | 内容 | 验收 | 状态 |
|:--|:--|:--|:--|
| **E1 场景数据与服务** | `scenes` / `scene_instances` / `scene_annotations` 三表 + 8 个 API + 发布与清单派生 | 一个房间 + 1 件商品能存能取；运行态能加载并显示 | ✅ **2026-09-11 完成**（见第十二章） |
| **E2 编排器 MVP** | 独立编排器页面骨架（场景清单 / 3D 画布 / 属性面板）+ 添加实例 + 变换编辑 + 实高自动缩放 + 贴地 + 删除确认 | 把 5 件商品摆进房间，刷新后位置不丢 | ✅ 已完成（含贴地吸附、机位预设；埋墙警告待房间边界数据） |
| **E3 标注与机位** | 热点落点拾取 + 子标注 + 序号管理 + 机位记录 + 撤销 | 前台三栏界面**完整跑通**（左栏卡片 / 中栏编号 / 右栏模型与信息） | 🟡 编辑器侧完成；**前台三栏展示页尚未开发**（读 `GET /scenes/public/{id}/manifest`） |
| **E4 校验与发布** | 体检清单 + 运行态预览 + 快照回滚 + 缩略图截取 | 运营无需开发介入，独立完成一个展厅上架 | 🟡 体检与发布快照已完成；运行态预览、封面截取待做 |

**E3 编辑器侧完成即具备你的目标**：编辑器产出 → 前台三栏界面读同一份清单自动复现。当前唯一缺口是**前台展示页本身**（消费端）。

---

## 九、决策记录

### 9.1 已定稿（2026-09-11）

| # | 决策点 | **结论** | 对实施的影响 |
|:--|:--|:--|:--|
| D1 | 编辑器形态 | **新建独立「场景编排器」页面**（不复用单模型编辑器的容器） | 新增页面与菜单；**拾取/渲染内核复用** `AnnotationLayer` / `pickPoint`，不重写底层 |
| D2 | 场景数据存储 | **关系表 `scenes` + `scene_instances`** | 需建表 + CRUD；`SceneManifest` 作为**派生产物**（不手工维护），便于运营按"某商品被哪些场景使用"检索 |
| D3 | 场景标注落点 | **新建 `scene_annotations` 表**（不复用 `model_annotations`） | 需自行实现批量 upsert / 乐观锁 / 软删 / 发布快照（**照抄 `annotation.py` 范式**）；坐标约定不变，§6.1 的变换跟随机制不受影响 |
| D5 | 尺度校准 | **输入实体真实高度反推 `scale`** | `Model3D` 补 bbox/尺寸列为**前置依赖**；参考物目视与手输系数保留为兜底入口 |

### 9.2 仍待定

| # | 决策点 | 选项 | 备注 |
|:--|:--|:--|:--|
| D4 | 商品本体现阶段是否可点 | A 只有编号可点 / B 商品本体也可点 | 建议 A（稳）；B 需 splat hit-test，列为 E4 之后的增强 |
| D6 | 场景标注的发布节奏 | A 随场景发布 / B 独立发布 | 因 D3 改为独立表，两者解耦，需明确以谁为准 |
| D7 | 一个商品模型被多场景复用时，标注是否共享 | A 各场景独立标注 / B 共享模型级标注 + 场景级覆盖 | 影响 `scene_annotations` 的归属键设计，建议 A（简单、无歧义） |


---

## 十、一页总结

要做出来那套界面，编辑器必须能回答四个问题：

1. **房间在哪、单位多大**（M1 场景与标定）
2. **商品摆在房间的哪个位置、多大多高**（M2 嵌入与摆放 + §6.2 尺度统一）
3. **每个编号钉在空间的哪个点上**（M3 3D 锚定 + §6.1 变换跟随 + §6.4 编号即入口）
4. **点开之后看到什么机位、什么信息**（M4 机位 + M5 运营信息）

再加一道 **M6 校验发布**，把配置固化成 `SceneManifest` 快照。这样前台那三栏界面就是"读清单渲染"的纯消费端，运营换场景、换商品、换文案都不需要改代码。

**已定稿路径**：独立「场景编排器」页面 + 关系表（`scenes` / `scene_instances`）+ 独立 `scene_annotations` 表 + 实体真实高度反推缩放（详见第九章）。

---

## 十一、动态编辑处理清单（本章回答「必须做到哪些动态编辑处理」）

> 提问：「要达到咱们前端展示效果，编辑器必须做到哪些**动态编辑处理**？」
> 本章按「缺了会怎样」排序：**P0 = 缺则界面出不来**，**P1 = 界面出得来但运营不可用**，**P2 = 体验增强**。
> 每项给出：动态动作 → 写入数据 → 前台消费点 → 验收口径。

### 11.1 先明确「动态」的含义

前台展厅是**运行态**：相机在动、编号在动、选中态在变。因此编辑器不能只做「填表存库」，必须做到三件事：

| 必要性 | 说明 | 缺了会怎样 |
|:--|:--|:--|
| **A. 帧级反馈** | 拖动/输入的每一帧都要立刻反映在 3D 画面 | 摆位置靠"改数字→刷新→再看"，无法工作 |
| **B. 坐标可逆** | 3D 拾取出的世界坐标必须能换算回实例局部坐标（并能反向验证） | 热点钉不上物体，或一动摆放就漂移 |
| **C. 与运行态同源** | 编辑态与运行态读同一份清单、同一套投影算法 | 编辑时好看、前台走样 |

### 11.2 P0（缺则界面出不来）

| # | 动态编辑处理 | 交互动作 | 写入数据 | 前台消费点 | 验收口径 |
|:--|:--|:--|:--|:--|:--|
| **P0-1** | **房间底模动态挂载/切换** | 选模型 → 画布立刻换上；不刷新页面 | `room.model` | 中栏空间 | 切换房间后旧场景资源被释放，无内存泄漏 |
| **P0-2** | **实例动态增删** | 添加商品 → 立刻出现在画布；删除需二次确认 | `instances[]` | 左栏卡片数量、中栏编号总数 | 增删后编号自动重排为 01…N，无断号 |
| **P0-3** | **实时变换（位置/旋转/缩放）** | 滑块或数值输入 → 画面帧级跟随；三轴 X/Y/Z + 绕 Y + 缩放 | `transform.position/rotation/scale` | 商品在空间中的位置与朝向 | 松手即到位，无"提交"按钮 |
| **P0-4** | **热点 3D 落点拾取** | 选中实例 → 切「落编号热点」→ 点模型表面 | `hotspot.anchor`（**实例局部坐标**） | 中栏 `01…N` 编号胶囊 | 落点后编号出现在点击处；**移动实例，编号跟着物走**（这是坐标链的判据） |
| **P0-5** | **热点跟随验证（改摆放不重标）** | 改完摆放直接观察，无需重新落点 | —（验证 P0-4 的坐标系） | 同上 | 实例平移/旋转/缩放后，热点仍贴在商品同一物理部位 |
| **P0-6** | **编号顺序管理** | 左栏上移/下移 | `instances` 顺序 → `hotspot.seq` | 中栏编号、左栏次序、右栏序号三处一致 | 上移一位后，编号同步改，不出现两个 03 |
| **P0-7** | **实高反推缩放（§6.2 方案 A）** | 录入实体真实高度（mm）→ 一键反推 | `fit.realHeightMm` → `transform.scale` | 商品与房间的尺度关系是否可信 | 反推后商品高度 = 录入值（±5%） |
| **P0-8** | **撤销 / 重做** | Ctrl+Z / 按钮 | 文档快照栈 | —（编辑保障） | 误操作可逐级回退，含删除恢复 |
| **P0-9** | **落点态与选择态互斥** | 工具在「选择 / 落编号 / 落子标注」间切换 | —（UI 状态） | — | 选择态下点击不会误落点；落点成功自动回到选择态 |
| **P0-10** | **清单派生（SceneManifest）** | 随时查看/导出 JSON | 全量（派生，不手工维护） | 前台渲染的唯一输入 | 清单里 `anchorSpace: instance-local`，与渲染代码一致 |
| **P0-11** | **场景体检** | 未选中实例时右栏列出缺口 | —（只读诊断） | 发布把关 | 缺编号/缺实高/缺副标题/缺简介/编号重复 逐条列出 |

### 11.3 P1（界面出得来，但运营不可用）

| # | 动态编辑处理 | 为什么是 P1 | 前台消费点 |
|:--|:--|:--|:--|
| **P1-1** | **子标注（note）增删改名** | 缺则「N 处标注」永远为 0，右栏信息页签退化 | 左栏卡片「N 处标注」、右栏场景标注小节 |
| **P1-2** | **运营信息即时编辑** | 卡片副标题、6 项规格、简介、价格全靠它 | 左栏卡片三行 + 右栏信息网格 + 介绍页签 |
| **P1-3** | **贴地吸附** | 缺则商品悬空/陷地，需肉眼反复试 | 摆放可信度 |
| **P1-4** | **机位预设记录**（场景级全景 + 商品级 4 视角） | 缺则右栏 4 个机位胶囊只能硬编码 | 右栏机位胶囊、选中聚焦动画 |
| **P1-5** | **自动保存 + 脏标记** | 缺则刷新即丢（当前用 localStorage 顶住） | —（编辑保障） |
| **P1-6** | **编辑态 / 运行态切换** | 缺则辅助线、锚点全在，无法核对最终样子 | 中栏纯净度；`§6.4` 只显示编号 |
| **P1-7** | **越界/埋墙实时警告** | 3DGS 无深度合成（§6.3），只能靠"摆得对" | 空间可信度（穿模是致命观感问题） |
| **P1-8** | **缩略图/封面板截取** | 缺则左栏卡片主图只能另找图，与模型不一致 | 左栏卡片主图 |

### 11.4 P2（体验增强）

| # | 动态编辑处理 | 说明 |
|:--|:--|:--|
| **P2-1** | 网格/轴吸附、旋转 15° 步进、对齐墙面 | 摆放效率 |
| **P2-2** | 实例复制/镜像（含标注绑定策略，见 D 决策） | 同款多件 |
| **P2-3** | 规格字段模板（按类目预置 k/v 键） | 减少录入 |
| **P2-4** | 巡航路线录制与预览 | 中栏自动漫游 |
| **P2-5** | 发布快照与回滚、乐观锁冲突提示 | 多运营协作 |
| **P2-6** | 键盘精调（方向键推像素级位移） | 精细摆放 |

### 11.5 支撑以上清单的四条技术底座

| 底座 | 具体做法 | 已在代码中体现 |
|:--|:--|:--|
| **① 坐标链可逆** | `localWorldToLocal：Matrix4.compose(位置, 绕Y四元数, 缩放) → invert() → applyMatrix4()` | `scene-composer/hooks/useSceneInstances.ts` 的 `worldToLocal()` |
| **② 帧级投影循环** | `requestAnimationFrame` 每帧 `world = M_instance × anchor` → `project(camera)` → 屏幕像素；带 >0.5px 变化节流，避免无谓重渲染 | `hooks/useHotspotProjection.ts` |
| **③ 声明式 diff 挂载** | 实例增删只做差集（新增挂载 / 移除释放），变换变化只改 `position/quaternion/scale`，**不重载模型** | `hooks/useSceneInstances.ts` |
| **④ 不可变文档 + 快照栈** | 所有编辑走 `commit(updater)` 生成新文档，历史栈上限 50 步；渲染器回填类写入走 `silent()` 不污染历史 | `scene-composer/store.tsx` |

### 11.6 一句话结论

> **前台要「编号钉在商品上、点开就对焦」，编辑器就必须做到 P0 的 11 项动态处理**；
> 其中真正不可替代的只有一条：**落点拾取 + 局部坐标存储**（§6.1 三层坐标链）。
> 其余（变换、缩放、顺序、撤销）都是围绕它把"可运营"补齐。

---

## 十二、落地记录

### 12.1 第一轮（2026-09-11 · 页面与骨架）

| 项 | 内容 |
|:--|:--|
| **后台入口** | 侧边栏「模型管理 → 展厅场景编排」，路由 `/admin/scene-composer`，`component_key = SceneComposer`（已写入 `nav_menus`，与「标注编辑器」同目录、排序在其前） |
| **前端页面** | `src/web-frontend/src/admin/modules/scene-composer/`（三栏：实例清单 / 3D 编排画布 / 属性面板；含 SceneManifest 查看、场景体检） |
| **零侵入复用** | 未改动 `Base3DViewer` / 标注编辑器；商品实例通过 `getModel().parent`（SparkRenderer）动态挂载 `SplatMesh` |

### 12.2 第二轮（2026-09-11 · E1 落地：真存储）

#### 后端（`backend/app/`）

| 产物 | 位置 | 要点 |
|:--|:--|:--|
| 三表模型 | `models/scene.py` | `scenes` 17 列 / `scene_instances` 17 列 / `scene_annotations` 16 列；沿用 `model_annotations` 的**「结构化键列 + data JSON」双轨**范式，前端加字段后端零迁移 |
| 服务层 | `services/scene_service.py` | 租户隔离、CAS 乐观锁、整集 diff upsert、标注索引重建、发布与清单导出 |
| 清单装配 | `services/scene_manifest.py` | `build_manifest` / `local_to_world`（局部→世界）/ `validate_for_publish`（发布体检） |
| 契约 | `schemas/scene.py` | 列表摘要用强类型；文档与实例用宽松 `Dict`（**不重复声明前端 40+ 字段**，避免同物异名） |
| 路由 | `api/v1/scenes.py` | 8 个端点（见下），已在 `main.py` 注册 |
| 建表 | `main.py` 启动幂等 `create_all` | 照抄 `Annotation` 那段，保证老库/生产库也补齐，不依赖迁移脚本 |

**8 个端点**

| 方法 | 路径 | 说明 |
|:--|:--|:--|
| GET | `/api/v1/scenes` | 列表（含实例数 / 热点数 / 状态） |
| POST | `/api/v1/scenes` | 新建（id 由服务端生成） |
| GET | `/api/v1/scenes/{id}` | 取 SceneDocument |
| PUT | `/api/v1/scenes/{id}` | 整集保存；带 `version` 走 CAS，冲突 **409** |
| DELETE | `/api/v1/scenes/{id}` | 软删（204） |
| POST | `/api/v1/scenes/{id}/publish` | 发布：生成 Manifest 快照；**阻断级问题 → 400**（含具体原因） |
| GET | `/api/v1/scenes/{id}/manifest` | 实时清单（编辑器预览，需登录） |
| GET | `/api/v1/scenes/public/{id}/manifest` | **已发布**清单（匿名可读，前台展厅消费）；草稿永不可匿名读 |

#### 字段契约纪律（★ 本轮最重要的沉淀）

后端**直接输出 camelCase**，而不是像老接口那样输出 snake 再靠前端拦截器转。理由是实测过拦截器行为（`admin/core/providers/axios.ts`）：`transformKeys` 是**递归 + 双写**（原 key 与 camel key 同时保留）。

- 后端给 **camel** → 转换器幂等、单写，**响应体积不膨胀**；
- 后端给 snake → 每个字段生成两个 key，**响应体积约翻倍**。

而前端 `types.ts` 全 camel，故 camel 直出是唯一既正确又省流量的选择。DB 列名仍保持 snake（键列），两者互不冲突。**实测 8 项嵌套字段（`transform.rotationY` / `fit.modelBottomM` / `hotspot.anchor` / `notes[].title` / `info.price` / `room.defaultCamera` 等）存读对称，无漂移。**

> 教训同步：本轮发现前端曾有一份 `manifest.ts` 重复实现清单派生（字段形状与后端不同：`instances` vs `products`、旋转用四元数 vs `rotationY`）。这正是项目 mdc 警告的**同物异名**。已**删除该文件**，「查看 SceneManifest」改为直接拉服务端 `GET /scenes/{id}/manifest` —— 单一真源。

#### 前端（`admin/modules/scene-composer/`）

| 产物 | 职责 |
|:--|:--|
| `api.ts` | 场景 REST 访问 + **离线兜底**（网络层失败→写 localStorage，业务错误不降级） |
| `hooks/useAutoSave.ts` | 保存调度：900ms 防抖 → **串行化**（飞行中只置 pending，避免并发 PUT 互相撞 409）→ 冲突/离线分类上报 |
| `hooks/useSceneSession.ts` | 场景列表 / 切换 / 新建 / 删除 / 发布 / 重载；**所有破坏性动作前先 flush**（否则防抖窗口里的编辑会丢） |
| `components/ComposerToolbar.tsx` | 顶栏：场景切换、保存态徽标（保存中/已保存+时刻/本地暂存/版本冲突→「载入服务端版本」）、发布 |

三条设计红线：**本地先响应**（编辑立即改内存，UI 永不卡顿）、**串行不并发**、**离线不丢件**。`version` 基线存 ref 而非 doc —— 保存成功后服务端会递增 version，若回写 doc 会触发新一轮自动保存造成**无限循环**。

#### 本轮补齐的动态编辑能力（对照第十一章清单）

| 清单项 | 级别 | 实现方式 |
|:--|:--|:--|
| 机位预设记录 | P1 | 复用 `Base3DViewer.saveCameraConfig()` / `loadCameraConfig()`，中栏「记录机位 / 回到机位」；数据落 `room.defaultCamera`，清单里产出给前台做初始视角 |
| 贴地吸附 | P1 | **用实测包围盒底部 `box.min.y` 而非「原点在几何中心」的假设**：世界 y = `position.y + scale × modelBottomM`，令其为 0 ⇒ `position.y = −scale × modelBottomM`。假设法会让部分导出工具的模型浮空 h/2 |
| 体检补项 | P0 | 未记录默认机位 → 提醒级问题 |
| 编号顺序管理 | P0 | 列表顺序即序号 01…N（`resequence`，服务端 `sort_order` 同源） |

#### 修复的 Bug（实测发现）

**bootstrap 竞态导致重复建场景**：库中出现两条**同一秒**创建的「未命名展厅」。根因是 React StrictMode 下 effect 执行两次，两次 `listScenes` 都返回空 → 各 `POST` 一次。已加 `bootingRef` 并发守卫（**注意不能在 effect 清理函数里重置，否则守卫失效**），并把竞态产生的空壳场景软删。

#### 验证证据

| 验证 | 结果 |
|:--|:--|
| API 冒烟 `tests/scenes_smoke.py` | **31 项断言全通过、0 失败**：新建→整集保存→详情回环→CAS 409→发布体检 400→补热点发布 200→匿名清单（`worldAnchor` 手算一致）→租户越权 404→标注派生索引行数→软删 |
| 字段契约（真实 HTTP + token） | 8 项嵌套字段存读对称，无漂移 |
| `worldAnchor` 计算 | `pos(1,0,-0.5) + Ry90·(2×(1,0,0)) = (1,0,-2.5)` —— 服务端输出与手算一致 |
| 前端类型闸门 | `tsc -b` **零红线** |
| 前端模块编译 | 16 个文件经 Vite dev server 逐一编译通过 |
| 浏览器实测 | 用户已在页面实际操作（库里产生「汉堡包」实例），证明挂载与保存链路可用 |

### 12.3 遗留（下一轮）

| # | 事项 | 说明 |
|:--|:--|:--|
| 1 | **前台三栏展示页** | E3 唯一缺口。纯消费端，读 `GET /scenes/public/{id}/manifest`，按原型 `outputs/3dgs-showroom-v2.html` 还原 |
| 2 | `Model3D` 无 bbox 列 | 目前实高反推与贴地吸附依赖**加载时回填**的几何度量，首次进页面需等模型加载完才能点；补列后可预置 |
| 3 | 埋墙/越界警告 | 需要房间边界数据（可从房间 splat 包围盒粗取），尚未实现 |
| 4 | 封面截取 | `Base3DViewer.screenshot()` 可用，但需要媒体上传链路，未接 |
| 5 | 巡航录制 | P2，未做 |
| 6 | D4 / D6 / D7 决策 | 商品本体是否可点、标注发布节奏、跨场景是否共享标注 —— **仍待定**（见 §9.2） |

### 12.4 本轮新增/改动文件

**后端（新增）**：`app/models/scene.py`、`app/schemas/scene.py`、`app/services/scene_service.py`、`app/services/scene_manifest.py`、`app/api/v1/scenes.py`
**后端（改动）**：`app/models/__init__.py`（注册 ORM，漏了就不建表）、`app/main.py`（启动建表 + 路由注册）
**前端（新增）**：`hooks/useAutoSave.ts`、`hooks/useSceneSession.ts`、`components/ComposerToolbar.tsx`
**前端（改写）**：`api.ts`、`store.tsx`、`pages/SceneComposerPage.tsx`、`components/SceneCanvas.tsx`、`components/InspectorPanel.tsx`、`hooks/useSceneInstances.ts`、`types.ts`、`styles.css`、`index.ts`
**前端（删除）**：`manifest.ts`（重复实现的清单派生器，改为单一真源）
**测试（新增）**：`tests/scenes_smoke.py`

---

### 12.5 第三轮（2026-09-11 · 全格式画布 + 空间底模正名）

#### （1）根因：一条自设的假限制，挡住了整个空间底模

页面报错 `SOG 单文件请通过 SuperSplat viewer（iframe）加载，Base3DViewer/Spark 不直接支持该封装格式`。

**这条是误判。** 依据（全部实测，非推测）：

| 证据 | 结果 |
|:--|:--|
| Spark 2.1.0 `SplatFileType` 枚举 | 含 `PLY / SPZ / SPLAT / KSPLAT / PCSOGS / **PCSOGSZIP** / RAD` |
| Spark `getSplatFileTypeFromPath()` 源码 | `if (extension === 'sog') return SplatFileType.PCSOGSZIP;` —— **官方就是认 sog 的** |
| Spark 官方 `getSplatFileType()` 跑真实文件 | `大佛寺.sog` / `房间.sog` / `千岛湖.sog` → 全部返回 **`pcsogszip`** |
| `.sog` 真身 | ZIP 包（`PK\x03\x04` + `meta...` 条目：meta.json + webp 纹理），正是 PCSOGSZIP 的预期结构 |
| 后端交付（HTTP 实测） | `GET /static-models/ztx/大佛寺.sog` → **200 / 32527386 字节**，与磁盘真身一致 |

结论：`.sog` 单文件 **Spark 原生支持**，无需 iframe，也无需 SuperSplat。

**修复**：
- `engines/ModelLoader.ts`：删除抛错分支，新增 `loadSog()` → 走 `SplatFileType.PCSOGSZIP`，沿用「URL 直连 → 失败回退字节」两级策略；补 `rad` / `ksplat` 路由；把格式→fileType 映射收敛为单一常量表。
- `Base3DViewer.tsx`：`detectFormat` 补 `sog/rad/ksplat` 并**剥离 query/hash**（旧实现 `url.split('.').pop()` 遇到 `a.sog?t=1` 会得到脏值，落回默认 spz）；`loadModel` 改用 `isSplatFormat()` 统一路由。

#### （2）全模型格式画布：为什么两族能同屏

**架构事实**（读 Spark 源码确认）：`SparkRenderer.render(scene, camera)` 的实现就是

```js
render(scene, camera) {
  try { SparkRenderer.sparkOverride = this; this.renderer.render(scene, camera); } finally { … }
}
```

即**整个 THREE 场景照常绘制**，Spark 只是额外接管高斯合成。所以高斯与网格可以在同一画布共存，只需按族挂载到不同父节点：

| 族 | 格式 | 加载器 | 挂载父节点 |
|:--|:--|:--|:--|
| **高斯族** | spz / splat / sog / rad / ksplat / 高斯 ply / 流式(meta.json) | `SplatMesh` | **SparkRenderer**（`getSplatHost()`） |
| **网格族** | glb / gltf / stl / obj / 普通点云 ply | GLTF/STL/OBJ Loader | **THREE.Scene**（`getScene()`） |

**改动**：
- 新增 `scene-composer/format.ts`（98 行）：`familyOf()` / `isSplatFormat()` / `isStreamInstance()` / `loaderFormatOf()` / `formatLabel()` / `isRenderableFormat()` —— **格式判定唯一真源**，禁止组件里再各写白名单。
- `useSceneInstances.ts` 重写：不再自己 `new SplatMesh({url})`（这正是原先 GLB/SOG 实例必然失败的原因），改为统一走 `ModelLoader.load()`——与基座模型、模型库预览**共用同一套加载实现**，格式支持矩阵只有一份。
- `Base3DViewer` 新增 `getScene()` / `getSplatHost()`：此前外部只能靠 `getModel().parent` 猜 SparkRenderer、再 `.parent` 猜 Scene，链路脆弱；显式暴露后挂载点稳定。
- 模型库抽屉默认 **不再限制格式**（原 `onlySplat` 默认 true，会把 glb/stl/obj 全过滤掉）。

#### （3）命名正名：房间底模 → 空间底模

承载实例的是**空间**（展厅 / 房间 / 户外场景皆可），故 UI 一律改称「空间底模」。
共 12 处文案：`InstanceList`（标题/移除确认/空态）、`SceneCanvas`（空态/错误提示）、`ModelPickerDrawer`、`SceneComposerPage`（toast/抽屉标题/清单说明）、`types.ts`（注释与体检文案）、`ComposerToolbar`（清空确认）。

> **字段名不改**：`scenes.room` 是已落地的后端契约，改字段属破坏性变更，收益低风险高。已在 `RoomRef` 注释中说明。

#### （4）本轮自查抓到并修掉的并发 bug（重要）

扩展 `useSceneInstances` 时我先用了「effect 快照 + 代际号」判活，自审时发现**会导致实例永久挂不上**：

```
实例 A 在途加载中 → 用户拖动/改字段（instances 换新引用）→ effect 重跑
  → 新一轮：A 仍在 inflight，跳过
  → 旧一轮完成：代际号已过期，丢弃结果并释放模型
  ⇒ A 永远不出现在画布上
```

**修法**：判活一律读 `aliveRef`（每次 effect 原地替换的最新存活集），任务完成时再取**最新**宿主与变换。已在文件头注释中写明这条坑，避免后人重踩。

#### （5）质量发现：同一条旧认知还在别处（**本轮未改，建议专项处理**）

「SOG 只能走 SuperSplat iframe」这个误判在代码库里还有 **3 处**，与已验证事实矛盾：

| 位置 | 现状 | 与事实的冲突 |
|:--|:--|:--|
| `showcase/utils/formatDetector.ts:203` | `sog: { required: 'iframe', default: 'iframe', overridable: false }` —— **强制**且不可覆盖 | 注释写「SogBundleParser 仅 SuperSplat」 |
| `showcase/pages/ShowcasePage.tsx:70-71` | `ENGINE_CAN_RENDER.spark` 的列表**不含 sog**，而上方 `ENGINE_OPTIONS.spark.formats`（第 61 行）**列了 SOG** | **同文件内自相矛盾**：标签说能渲染，能力表说不能 |
| `admin/modules/mobile/MobileManagementPage.tsx:312` | `needViewer26` 白名单不含 `sog` | .sog 预览不会走 viewer26 |

**为什么本轮不动它们**：Showcase 的强制 iframe 策略可能是在**保护大文件 LOD 路径**（`sparkLoader.ts` 对 >50MB 走 `SplatLoader.loadAsync`，该路径是否认 sog 未验证；而 `房间.sog` 有 60MB）。盲改一行数据表可能把「可用」换成「黑屏」。这三处应作为**独立专项**，每处配一次真机验证后再改。

> 记账：`showcase/engine/sparkLoader.ts:110-111` **已经**显式处理 `.sog`（与 formatDetector 直接打架），说明这条旧认知在项目内从未被统一过。

#### （6）本轮验证证据

| 项目 | 结果 |
|:--|:--|
| `tsc -b` | **零红线** |
| 新增单测 `format.test.ts` | **18 / 18 通过**（含 `a.sog?t=1` 剥离 query、`.SOG` 大小写、`format=ply` 但 URL 是 meta.json 的错配场景） |
| Vite 逐模块编译 | 11 个改动模块全部 200，无 transform / resolve 错误 |
| 后端交付 sog | HTTP 200 / 32527386 字节（大佛寺 32MB）、2635641 字节（ASCII 路径 sog 亦通） |
| 浏览器截图 | ❌ **未取到** —— agent-browser 第三次假死（2m42s 无输出，已终止）。页面渲染需人工确认 |

#### （7）本轮新增/改动文件

**前端（新增）**：`scene-composer/format.ts`、`scene-composer/format.test.ts`
**前端（改写）**：`scene-composer/hooks/useSceneInstances.ts`（全格式 + 并发修复）
**前端（改动）**：`components/3d/engines/ModelLoader.ts`（核心修复）、`components/3d/Base3DViewer.tsx`（detectFormat / 路由 / 新增 ref 方法）、`components/3d/UniversalGaussianCardV3.tsx`（ref 桩补方法）、`scene-composer/api.ts`、`types.ts`、`components/SceneCanvas.tsx`、`components/InstanceList.tsx`、`components/ModelPickerDrawer.tsx`、`components/ComposerToolbar.tsx`、`pages/SceneComposerPage.tsx`

#### （8）遗留（更新）

| # | 事项 | 说明 |
|:--|:--|:--|
| 1 | **前台三栏展示页** | E3 唯一缺口，仍是最优先 |
| 2 | **格式判定三处分叉** | 见 §12.5(5)，需专项验证后统一 |
| 3 | `ModelLoader.ts` 992 行 | 超出 P1 门限（300 行）。建议拆 `loaders/splatLoaders.ts` + `loaders/meshLoaders.ts` + `loaders/zipUtil.ts`。**本轮未拆**：刚修完关键路径，不宜同时做结构手术 |
| 4 | `Model3D` 无 bbox 列 | 实高反推依赖加载后回填 |
| 5 | 埋墙警告 / 封面截取 / 巡航录制 | 同前 |
| 6 | D4 / D6 / D7 决策 | 仍待定 |
| 7 | 根目录 `nul` 文件 | Win32 保留名，环境安全机制拦住所有删除手段，**需人工** `del "\\?\D:\HBuilderProjects\web3D\nul"` |



### 12.6 第四轮（2026-09-12 · E3 前台三栏展厅落地）

#### （1）本轮目标与结论

E3（前台纯消费端）落地：新路由 `/showroom?scene=<sceneId>`，读取公开清单渲染三栏联动界面，与上游交互规格 v2.0 对齐。

#### （2）新增文件

| 文件 | 职责 |
|:--|:--|
| `src/showroom/ShowroomPage.tsx` | 三栏主页面：顶栏（场景名/分类 Tab/巡航/全屏）+ 左栏商品列表 + 中栏 3D 视口（编号热点/底部标题浮层/功能钮）+ 右栏详情 |
| `src/showroom/manifestClient.ts` | 公开清单数据访问（原生 fetch 匿名读；**实测响应为包装结构，manifest 在 `data` 内层**，已兼容） |
| `src/showroom/ProductPanel.tsx` | 右栏商品详情（序号/缩略图/规格网格/价格/简介/N 处标注） |
| `src/showroom/showroom.css` | 视觉令牌对齐 v2.0 §2（底纸 `#FAF7F2` / 主色 `#667eea` / 衬线标题） |

#### （3）渲染复用（格式支持矩阵只有一份）

- 空间底模：`Base3DViewer`（本轮即 `大佛寺.sog`，走第三轮解封的 PCSOGSZIP 路径）
- 商品实例挂载：复用编排器 `useSceneInstances`（多格式两族共融）
- 编号热点投影：复用 `useHotspotProjection`
- 原地聚焦（§3.2）：复用 `loadCameraConfig`（内部 TWEEN 平滑过渡 + 控制器同步），观察距离按实高 1.8 倍反推

#### （4）路由接线（App.tsx，与 supersplat-gallery 同款策略）

LazyShowroomPage 懒加载 → `getPageFromPath` 识别 `/showroom` → **LegacyPage 之前优先拦截**（不依赖后台菜单配置）→ pathMap/routeMap/KNOWN_HARDCODED_PAGES 同步登记。编排器顶栏新增「前台预览」按钮（`window.open('/showroom?scene=<id>')`）。

#### （5）真链路验证

| 项目 | 结果 |
|:--|:--|
| `tsc -b` | 零红线 |
| Vite 编译 | showroom 4 个模块 + App.tsx 全部 200 |
| 发布体检 | 匿名发布流程实跑：体检正确拦截「未落热点」「编号重复」（测试脚本补齐后通过） |
| 公开端点 | `GET /scenes/public/{id}/manifest` 匿名 200，返回 v21 快照（2 商品 / 2 热点） |
| 浏览器渲染 | **未截图验证**（浏览器自动化近期不稳定），需人工打开 `/showroom?scene=<id>` 确认 |

#### （6）验证辅助脚本（tests/，一次性）

`publish_scene_once.py` / `fix_hotspot_and_publish.py`：进程内发布（绕过登录）。后者曾给「毛绒标志」补了默认热点（局部原点，seq 自动去重）——**建议在编排器里重新落点**。

#### （7）遗留（更新）

| # | 事项 |
|:--|:--|
| 1 | 右栏**实时 3D 模型视口**（D3 全屏细看）为下一增量 |
| 2 | 热点重叠避让（>6 件）/ 遮挡降透明度 / 移动端 34px 命中区 |
| 3 | 移动端布局完整适配（当前仅 1100px 以下收窄左右栏） |
| 4 | 菜单可视化入口（nav_menus 配 `/showroom`） |
| 5 | 格式判定三处分叉（§12.5(5)）仍待专项 |
| 6 | D4 / D6 / D7 决策仍待定 |

### 12.7 第五轮（2026-09-12 · 嵌入「打得到实际效果」顶尖化）

#### （1）用户核心诉求
> 操作模型嵌入融合到空间模型当中必须达到实际效果；发布到前端预览效果真实有效；做到最好最顶尖。

经核查，上一轮发布的演示场景存在**根因级缺陷**（不是渲染 bug，是"嵌入操作"未把商品真正落进空间）：
- 两个商品实例 `transform.position` 全为 `[0,0,0]`、`scale=1`、`fit={}`（空）——全部叠在「大佛寺.sog」世界原点（寺庙基座中心），取景相机下小到看不见；
- 「汉堡包」热点锚点 `[11.36,20.40,-28.39]` 是当初在世界坐标点寺庙表面拾取、被当作"实例局部坐标"存下，渲染时飘在寺庙 28 米外而非商品本体。

#### （2）根因：加商品默认落位
`SceneComposerPage.handlePick`（model 分支）原调用 `createInstance` 时**未传 transform**，默认 `[0,0,0]`+1×——每个新商品都落在世界原点。这就是"嵌入打不到实际效果"的操作级根因。

#### （3）本轮修复（代码，src/web-frontend）
| 文件 | 改动 | 效果 |
|:--|:--|:--|
| `types.ts` | `createInstance` 支持传入初始 `transform`；新增共享常量 `TARGET_DISPLAY_HEIGHT_M=1.4` | 落位可参数化、展示高单一真源 |
| `SceneComposerPage.tsx` | 提升 `viewerRef` 到 shell；新增 `computePlacement(viewer, index)`：**相机感知落位**——落在当前视野正前方地面、按序号横向错开，避免叠原点/互重叠 | 加商品所见即所得，直接落进空间 |
| `SceneCanvas.tsx` | 接收外部 `viewerRef`；`handleModelMetrics` 扩展**首次加载自动贴地缩放**：按目标展示高反推 `scale`、令 `position.y = −bottom·scale` 贴地，`fit.autoScaled=true`（已标定则不覆盖用户摆放） | 商品尺寸合理、站在地面，无需手工调 |

#### （4）演示场景数据修正（tests/fix_scene_layout.py，进程内发布）
- 毛绒标志：`[-3.2, 0.7, 5.0]`、缩放 0.467（≈1.4m 展示高）、贴地；热点落**商品本体**（局部 `[0,0.7,0]`→世界 `[-3.2,1.03,5.0]`）；分类「文创周边」。
- 汉堡包：`[3.2, 0.7, 5.0]`、同样缩放贴地；热点落商品本体；分类「美食」。
- 场景 `defaultCamera` 设为框住商品区 `[0,2.2,13]→[0,1,4.5]`，前台初始视角即见嵌入商品。
- 重新发布 v22（2 商品 / 2 热点，体检通过）。匿名清单已核对：商品位置/缩放/热点世界坐标/分类均正确。

#### （5）确定性验证（本环境无法跑真实浏览器截图，用以下手段钉死正确性）
- **`useSceneInstances.test.ts`（3 断言全过）**：mock Spark 加载器、注入宿主，证明
  ① 高斯族商品按 `transform`（position/scale/rotationY）**精确挂到 SparkRenderer 宿主**；
  ② 网格族商品挂到 `THREE.Scene` 宿主（双族共融、不串宿主）；
  ③ 加载失败 `onError` 上报且不残留。
  → 直接证明"嵌入逻辑"成立，反向约束"旧代码全落原点"的退化。
- `tsc -b` 零红线；`format.test.ts` 18/18 通过。
- 后端/清单/前端三端点均 200；公开清单 JSON 字段已逐条核对。

#### （6）环境限制（需人工确认项）
- **本 Windows 环境 `agent-browser` daemon 无法启动**（无 chrome 进程、零输出，与历史一致），**无法产出像素级截图**。逻辑与数据已确定性验证，但"视觉效果"需用户在浏览器打开确认：
  `http://localhost:5173/showroom?scene=ad221af8-2f36-4106-a33a-bc299ed518c1`
- 若商品尺寸/落位与预期略有偏差（估算原生高≈3m），在编排器拖动或改 `scale` 即可，数据已真实有效。

#### （7）遗留（更新）
| # | 事项 |
|:--|:--|
| 1 | 浏览器像素级截图验证（环境限制，待人工） |
| 2 | 右栏实时 3D 模型视口（D3） |
| 3 | 热点重叠避让 / 移动端命中区 |
| 4 | 菜单可视化入口 nav_menus 配 `/showroom` |
| 5 | D4 / D6 / D7 决策仍待定 |

### 12.8 第六轮（2026-09-12 · 空间底模倒立修复 + 工具栏入画框）

#### （1）用户反馈（截图）
① 空间底模「大佛寺.sog」在编排画布上**倒立**（地衣面朝上、塔身朝下悬挂）；② 顶部工具栏 + 蓝色说明横幅占画框外两整行，要求收进画框，把空间还给 3D 视口。

#### （2）倒立根因（不是渲染引擎缺陷）
- Spark 约定：点云数据 **Y 轴朝下**存储，官方 Getting Started 示例即 `quaternion.set(1,0,0,0)`（绕 X 转 180°）。
- 项目既有多条加载通路各自做了翻转（SparkViewer/Model3DCard/GaussianCard），而 Base3DViewer 走「**逐资产 modelTransform 校正**」策略（代码注释明确：不同工具导出朝向不一，不能一刀切）——校正真源 = 模型库 `metadata_json.renderConfig.modelTransform`，GalleryPage 已在消费。
- **断点**：编排器（SceneCanvas 底模 + useSceneInstances 实例）和前台展厅都没接这个字段；且 大佛寺 资产记录的 metadata_json 是空的，连真源都没有。汉堡包/毛绒标志其实早配了 `[π,0,0]`，所以在画廊正立、在编排器同样会倒立。

#### （3）修复（全链路接通单一真源，零硬编码）
| 层 | 改动 |
|:--|:--|
| 资产库 | `tests/fix_orientation_and_publish.py` 给 大佛寺 补 `renderConfig.modelTransform = rotation:[π,0,0]`（与另两件对齐） |
| `scene-composer/api.ts` | `toModelRef` 透传 `metadata_json.renderConfig.modelTransform` |
| `types.ts` | `ModelRef.modelTransform?: ModelTransformParams`（引用 `@/types/render-config` 单一类型） |
| `SceneCanvas.tsx` | 底模 `<Base3DViewer modelTransform={room.model.modelTransform}>`（Base3DViewer 既有能力，原样接上）；空场景分支也渲染工具栏 |
| `useSceneInstances.ts` | 新增 `assetBasisMatrix()`；挂载/变换同步/度量/热点投影四处统一复合 `M_world = M_摆放 ∘ M_校正`；度量把局部包围盒先变换进校正空间再取 min.y（贴地吸附不再贴反） |
| `scene_manifest.py` | `build_product` 的 model 白名单补 `modelTransform`（room 本就整包透传）；**后端已重启生效** |
| `ShowroomPage.tsx` | 商品实例映射与底模 Base3DViewer 同构透传 modelTransform |

#### （4）工具栏入画框（UI 零逻辑改动）
- 页顶 `ComposerToolbar` 行 + 蓝色说明横幅**移除**；ComposerToolbar 改为浮层渲染在画布顶部内侧（`.sc-stage__scenebar`，浅色半透明卡片），画布净增约两行高度。
- 说明文案收进工具栏 **ⓘ Popover**（「清单」按钮同排）；「查看 SceneManifest」精简为「清单」。
- 工具行（选择/落热点/落标注 + 机位）同步浮层化到画布**底部内侧**（地图工具条风格）；错误 Alert 上移避让（margin-bottom 54px）。
- ≤1500px 视宽自动隐藏浮层内品牌字样，给场景控件让位。

#### （5）验证
- **新增回归测试**（useSceneInstances.test.ts 第 4 断言）：非对称包围盒 + π 翻转资产 → ① 最终四元数含翻转分量（不被 applyTransform 覆盖）；② 度量取校正后包围盒（bottom -0.8 而非 -0.2，贴地不贴反）；③ rotY 90° 复合把局部 +Z 映射到世界 -X（映射语义验证）。**22/22 全过**。
- `tsc -b` 零红线；公开清单 v37 实测：大佛寺/汉堡包/毛绒标志三者 modelTransform 均为 `[π,0,0]`，热点锚点已重置为商品原点 `[0,0,0]`（翻转后语义正确）。
- 视觉效果待人工确认：`http://localhost:5173/admin/scene-composer` 与 `/showroom?scene=ad221af8-...`。

#### （6）注意事项 / 遗留
| # | 事项 |
|:--|:--|
| 1 | **编辑器页面需刷新一次**：旧标签页内存中的文档快照无 modelTransform，交互触发自动保存会回退本轮数据修正（代码已兼容，刷新后载入即含校正） |
| 2 | 商品贴地按估算（原生高≈3m）；翻转后如有悬浮/入地，在编排器微调或重挂一次即自动重算 |
| 3 | 服务端 worldAnchor 便捷值未复合资产校正（热点真源是 anchor 局部坐标 + 前端投影，不受影响）；如需清单级 worldAnchor 精确，后端可读 models_3d 校正再算 |
| 4 | 旧隐患仍在：ShowcasePage 等三处 sog 归 iframe 的误区（§12.5(5)）；D4/D6/D7 待定 |

### 12.9 第七轮（2026-09-12 · 质量审计与阻塞修复）

#### （1）审计方式

两路**相互独立**的审查，避免单方视角漏判：

| 路线 | 范围 | 产出 |
|:--|:--|:--|
| **代码质量审计** | `scene-composer/`（7 hooks/components）+ `showroom/` + `backend` 的 `scenes`/`datasources`/`metric_series` | P0/P1/P2 清单 + **资源生命周期逐 hook 核对**（rAF / AbortController / WebGL / dispose / 订阅 / 定时器） |
| **规范覆盖度审计** | 本规格 §三 16 行元素、§四 M1–M6、§十一 P0-1…P0-11 / P1 / P2、§八 E1–E4、`三栏联动交互设计-v2.0` | 逐条 ✅/🟡/❌ 矩阵 + 证据行号 + **遗漏点清单** |

#### （2）质量判定

| 层 | 判定 | 依据 |
|:--|:--|:--|
| 后端 `scenes` 等 | ✅ **达标** | 分层（router→service→model）、全参数化 `select()`、租户 `_scoped` 越权 404、CAS 409、`MAX_INSTANCES=300` 防载荷、`publish_scene` 服务端体检兜底、`scene_annotations` 派生索引「以 data JSON 为权威」 |
| 前端 **hook 层** | ✅ **优秀（无泄漏）** | `useSceneInstances` 差集 dispose + `aliveRef` 判活（典范）；`useHotspotProjection` rAF 正确 cancel；`SceneCanvas` 的 TC / window+canvas 监听 / dragRaf 全清理；`useAutoSave`/`useSceneSession` 定时器与 StrictMode 守卫齐备 |
| 前端 **页面层** | ❌ **曾不可交付 → 本轮已救回** | `SceneComposerPage.tsx:137` 发布是桩 `message.info('发布功能开发中')`；真正实现「发布 / 切换 / 新建 / 删除 / 冲突载入」的 `ComposerToolbar.tsx` **全库零引用（死码）** ⇒ **运营无法发布，前台 `/showroom` 永久 404**；冲突态（409）**无任何自救入口** |

#### （3）本轮已修（4 项，`tsc -b` EXIT=0 / lint 0 error）

| # | 文件 | 改法 | 依据条款 |
|:--|:--|:--|:--|
| 1 | `pages/SceneComposerPage.tsx`、`components/CanvasToolbar.tsx` | 新增 `handlePublish`：确认 → `session.publish()`（内部先 flush，保证**服务端 = 前端最新态**）→ 成功弹「查看前台」；失败 `Modal.warning` **逐条列出 `problems`** 且**不打开预览**；按钮加 `publishing` pending 防重复提交 | §3.1（发布失败不得打开预览）、§3.2（异步 pending） |
| 2 | `pages/SceneComposerPage.tsx`、`styles.css` | `saveState==='conflict'` 时渲染 Alert +「载入服务端版本」按钮（**恢复唯一自救入口**）；新增 `.sc-savebar` 常驻保存态条（未同步 / 本地暂存 / 失败 +「立即保存」） | §3.3、§11.2（A2 灰显 + 说明原因） |
| 3 | `showroom/manifestClient.ts`、`showroom/ShowroomPage.tsx` | `fetchPublicManifest(sceneId, signal)`：转发外部 `AbortSignal` + **自带 15s 超时**；调用侧 cleanup **真 `abort()`**、`AbortError` 静默、`TimeoutError` 给可操作提示 | 项目 P0 铁律（fetch + AbortController，卸载必须中断） |
| 4 | `showroom/manifestClient.ts`、`ShowroomPage.tsx`、`scene-composer/api.ts` | `ManifestModel` 补 `modelTransform?: ModelTransformParams \| null`（**复用 `@/types/render-config` 单一真源**）→ 消除 ShowroomPage 两处 `(x.model as any)`；`publishScene` **错误分类**（400=体检项 / 无 response=网络 / 其余带 HTTP 码），不再把 500 误报成"配置问题" | 类型逃逸禁令；§3.2 失败须可区分 |

#### （4）端到端验证证据（真实后端 + 进程内清单装配）

| 验证 | 结果 |
|:--|:--|
| 发布体检（真实库） | 「大佛寺空间」→ **400「海鲈鱼未落编号热点」**；「未命名展厅」→ **400「未选择房间底模…」** ⇒ 与本轮新弹窗展示内容一致 |
| `build_manifest` 内存装配 | 顶层 keys = `coordinateSystem / cruise / generatedAt / manifestVersion / name / products / room / sceneId / stats`，**与 `manifestClient` 接口完全一致**；`model.modelTransform` 确有输出（证明类型补字段必要且正确） |
| `tsc -b` / `read_lints` | **EXIT=0 / 0 error** |

#### （5）本轮**未修**的 P0（已定位，下一批第一件）

| 项 | 位置 | 风险 |
|:--|:--|:--|
| 换底模后 `ready` 未复位 | `components/SceneCanvas.tsx`（`key={room.model.url}` 重建 + TC 重挂依赖 `[ready]`） | 底模 URL 变化时 TransformControls 可能 attach 到**已被销毁的旧 Object3D** → Gizmo 悬空或抛异常 |

> 修法：`useEffect(() => setReady(false), [room?.model?.url])`；`useSceneInstances` 卸载清理已 `entriesRef.clear()` 缓解旧引用。

#### （6）本轮改动文件

**前端（改动）**：`scene-composer/pages/SceneComposerPage.tsx`、`scene-composer/components/CanvasToolbar.tsx`、`scene-composer/api.ts`、`scene-composer/styles.css`、`showroom/manifestClient.ts`、`showroom/ShowroomPage.tsx`

### 12.10 第八轮（2026-09-13 · 子标注内容化：正文 + 配图 + 上传管线）

#### （1）目标（用户决策：前台先出效果 → 再上后台字段）
「细节标注」此前只有标题+坐标，前台仅显示一排胶囊，**体现不出展示价值**。对标 Sketchfab Annotations / 数字孪生热点：3D 标注价值 = **位置(锚) × 内容(富媒体) × 镜头(视角)**。本轮补齐「内容」维度的最小完备集。

#### （2）字段设计（最小完备，不做过度设计）
| 字段 | 类型 | 语义 | 缺省行为 |
|:--|:--|:--|:--|
| `description` | string（≤500 字） | 标注正文（纯文本，支持换行；不用富文本避免 XSS/依赖） | 空串 → 前台显示引导占位（浅色） |
| `imageUrl` | string \| null | 配图 URL（**上传管线产物**，同域 `/app/scene-notes/…`） | null → 前台显示占位块 |

**明确不做**：多图数组、标注级独立机位（`worldAnchor` 定位已够）、标注排序拖拽、富文本——均属过度设计，后续按数据驱动再加。

#### （3）全链路（9 环，两端白名单是易漏点）
```
编排器 UI(InspectorPanel 展开编辑器) → store.updateNote → commit → 自动保存(PUT 整集)
  → scene_instances.data(JSON 零迁移) → 发布 build_manifest[★白名单需透传]
  → published_manifest → GET /scenes/public/{id}/manifest → 前台 ProductPanel 内容卡
  └ 预览旁路：manifestFromDoc[★白名单需透传] → 编辑预览与发布一致
配图旁路：Upload customRequest → POST /api/v1/scenes/note-image → backend/static/scene-notes/
  → 返回 /app/scene-notes/<uuid>.<ext> → 写入 note.imageUrl
```

**两个白名单（P0 风险点，漏改则字段静默丢失）**：
1. `app/services/scene_manifest.py` `build_product` 的 notes 组装（已补 2 字段，缺省 `or None`，与 `room.description` 同范式）
2. `showroom/ShowroomPage.tsx` `manifestFromDoc` 的预览派生（已补，否则「编辑时预览无图无文、发布后才有」）

#### （4）为什么配图必须走上传管线（不是 base64）
海报 `posterImage` 的教训：base64 直存 → 发布快照 7.3MB / 3 张、且在 `scene_instances` 与 `published_manifest` 双存。标注配图从第一天即**文件落盘 + URL 引用**。

**上传端点设计**（`POST /api/v1/scenes/note-image`，仿租户 logo 范式）：
- 白名单 `image/png|jpeg|webp`、≤2MB、uuid 文件名（防碰撞/防遍历）、非法扩展名回退 `.png`
- **落 `backend/static/scene-notes/` → URL 前缀 `/app/**`**：★ 绝不可落 `/static-models/**`——该前缀有扩展名白名单（仅 3D 模型），图片会被 404 拦截（`main.py` StaticModelsGuardMiddleware）
- 需登录（与 scenes 其它写操作一致）

#### （5）前台消费（零改动即生效）
`ProductPanel` 内容卡读取 `description` / `imageUrl`：有值显示真内容，无值显示引导占位（`is-demo` 浅色区分），演示占位文案明示「上线字段后此处展示运营撰写内容」。`imageUrl` 经 `resolveModelUrl` 解析（跨域部署防裂图）；正文 `white-space: pre-wrap` 保留换行。

#### （6）编排器交互
每条标注行新增「编辑」按钮 → 展开编辑器（同一时刻一条）：正文 `TextArea`（blur 提交、maxLength 500、showCount）+ 配图上传（`Upload customRequest`，2MB/类型前置校验）或已传缩略图 + 移除按钮。标题仍内联编辑。`store.updateNote(instanceId, noteId, patch)` 统一 patch（空标题回退原值、`imageUrl: null` 清图）。

#### （7）兼容与归一
`normalizeSceneDocument` 对 notes 元素补默认值（`description: ''`、`imageUrl: null`）——旧数据一处兜住全部消费点，避免 `?? ` 散落。后端 `_derive_annotations`（scene_annotations 索引表）无需改（只服务统计/轻查询）。

#### （8）验证证据
| 项 | 结果 |
|:--|:--|
| `tsc -b` | EXIT=0 |
| vitest | 163/163 |
| `py_compile` scenes.py / scene_manifest.py | OK |
| 上传端点直调（HTTP 鉴权另测） | 7/7：正常上传落盘+`/app` URL、非图片拒 400、超 2MB 拒 400、非法扩展名回退 .png |
| `build_manifest` 透传（纯函数） | ✅ 有内容透传、无内容归一 `None` |
| 路由注册 | `POST /api/v1/scenes/note-image` 未授权 401（存在） |

### 12.11 第九轮（2026-09-13 · 质量审计整改 + 规格完全动态）

#### （1）质量审计方式与结论
对 12.10 交付物做独立审查（审查方无文件读取权限，输出为**模式化推测**），逐项**对照真实代码核实**后分级处置：

| 审查项 | 核实结论 | 处置 |
|:--|:--|:--|
| 路由顺序（静态路由被 `/{scene_id}` 吞） | ✅ 无误：POST 与 GET 方法不同、无 `POST /{scene_id}` 冲突；实测 401 命中 handler | 无需改 |
| 文件名落盘目录遍历 | ✅ 无误：uuid + 白名单后缀，未使用原始文件名 | 无需改 |
| `Content-Type: multipart/form-data` 手动设置破坏 boundary | ✅ 无误：axios 检测 FormData 时会剥离该头交由浏览器补 boundary；项目内 `modelApi.upload` 同写法且线上可用 | 无需改 |
| ProductPanel hooks 位置（早退前） | ✅ 无误：useState/useEffect 均在 `if (!product) return` 之前 | 无需改 |
| `updateNote` 无变化也入撤销栈 | ✅ 无误：调用点均有等值判断后才提交 | 无需改 |
| `or None` 归一 | ✅ 无误：单值字段（非数组）语义正确；前端 `?? null` 兜底 | 无需改 |
| **展开态残留**（切商品后 expandedNoteId 未重置） | ❗确认存在 | **已修**：`useEffect([selectedId])` 内重置 |
| **TextArea `defaultValue` 撤销后显示不同步** | ❗确认存在（显示旧值→下次失焦写回旧文案，撤销失效） | **已修**：抽 `NoteDescEditor`（受控草稿 + `useEffect` 同步 + 失焦提交） |
| **上传重复点击竞态 / antd 内部 fileList 累积** | ❗确认存在 | **已修**：`uploadingNoteId` 互斥 + `fileList={[]}` 受控 + 按钮 loading |
| **`locateNote` 距离硬编码 2m**（大小模型通吃失败） | ❗确认存在 | **已修**：按 `fit.realHeightMm` 自适应 `clamp(realH×0.7, 0.6, 4)` |
| **手机照片 >2MB 频繁失败** | ❗确认存在（体验） | **已修**：新增 `imageCompress.ts` 上传前压缩（长边 1600 / q0.82，≤1.5MB 免压，失败降级原图） |
| App.test.tsx 偶发超时（机器高负载 collect 阶段 200s+） | ❗环境敏感 | **已修**：`testTimeout` 60s → 120s（超时值应压过最坏环境） |

**判定**：审查所列 4 项 P0 中 **3 项经核实为误报**（模式化推测所致），1 项（Upload fileList）降级为 P2 并已顺手修复；P1 中 4 项确认为真问题并已修复。

#### （2）规格完全动态（用户诉求：「每个模型特性不一样，标题与内容自己写」）
现状澄清：**数据层 `specs: [k,v][]` 本就是动态数组**，是编排器 UI 只能改值、不能增删（固定 6 项来自无向量的起始模板）。

| 改动 | 说明 |
|:--|:--|
| `InstanceInfoFields` 规格区 | 每行加删除按钮、底部「添加一项」（上限 **12** 项防布局失控）；label 从「规格 6 项」改「规格 N」（Tag 实时计数）；placeholder 保留按类目的建议键 |
| 空行语义 | 前台 `filter(([k,v]) => !!k \|\| !!v)` 已过滤全空行；标题空时 `dt` 显示 `—`（不出现空白格） |
| 体检文案 | 「规格 6 项为空」→「规格未填写」（去固定项数口径）；空数组也纳入告警 |
| 前台渲染 | 双列网格对任意项数自适应（含奇数项），无需改 |

#### （3）本轮留档的 P2 技术债（并入 §13.3 台账）
| 项 | 说明 | 建议 |
|:--|:--|:--|
| 孤儿配图 | 替换/删除标注后旧图片文件不回收 | 落库引用表 + 定时扫孤儿（**不在请求链路全量扫描**） |
| magic bytes 校验 | 上传仅校验 content-type 与扩展名（可伪造） | 校验 PNG/JPEG/WEBP 文件头 + 上传目录禁脚本执行 |
| `Content-Length` 预检 | 先全量 `read()` 再判 2MB | 分块读累加限额，超限即 413（当前 Starlette 会 spool 落盘，风险低） |
| 上传端点权限粒度 | 仅需登录（与租户 logo 同级），无场景归属校验 | 若未来做多租户素材隔离，改为 `{scene_id}/note-image` + 归属校验 |

---

## 十三、缺失能力台账与排期（2026-09-12 审计产出 · 全量遗漏点）

> 用途：**本表是"还缺什么、归哪批、怎么算做完"的唯一台账**，替代散落在 §11/§12 的多处"遗留"列表。
> 分级口径沿用 §十一：**P0 = 缺则目标界面出不来**；**P1 = 界面出得来但运营不可用 / 不可对外**；**P2 = 体验增强**。

### 13.1 P0 台账（缺则截图效果出不来）

| # | 缺失项 | 现状与根因（证据） | 需要做什么 | 验收口径 |
|:--|:--|:--|:--|:--|
| **T-01** | **商品级 4 视角机位** | 规范 §五 定义 `instances[].camera.focus/presets[4]`，后端 `scene_manifest.build_product` **完全没有 `camera` 键**（`scene_manifest.py:101-125`）；前端只有 `room.defaultCamera` | 后端：`build_product` 输出 `camera{focus,presets}`；编排器：加「商品级视角槽位」（yaw/pitch/margin，**商品自身坐标系**，默认由 bbox 生成 0/180/-90/90） | 右栏四个胶囊（正面/背面/左侧/右侧）可切且小视口跟随 |
| **T-02** | **右栏实时 3D 模型视口（LIVE）** | `ProductPanel.tsx:6` 自认"缩略图占位，实时视口为下一增量" | 后端补 `product.preview{url,format,streaming,fit{center,radius}}`（孤立渲染归一化参数）；前端复用 `Base3DViewer` **独立实例 + 懒挂载/严格 dispose**（防 WebGL 上下文耗尽） | 右栏可见实时旋转的商品模型 + 「LOD 实时渲染」徽标 |
| **T-03** | **卡片主图 / 封面截取** | `cover_url` 列存在但**无 UI、无截取 API、无存储路径约定**（`models/scene.py:52`）；左/右栏只能读 `model.thumbnail` | 用 `Base3DViewer.screenshot()` 生成 → 媒体上传链路 → 写 `info.thumbnail` / `scenes.cover_url` | 卡片主图与模型一致（可一键截取） |
| **T-04** | **`cruise.order` 巡航顺序** | 规范 §五 有 `cruise.order`；实现仅 `{enabled, intervalMs}`（`types.ts:203`、`scene_manifest.py:209-212`）⇒ 截图顶栏 `01/05` + 圆点分页**无从产出** | 后端扩 `cruise{order,loop,dwellMs}`；编排器加巡航顺序管理（拖拽排序 + 预览）；前台消费出分页/圆点 | 顶栏显示 `01/05`，圆点可点跳转 |
| **T-05** | **LOD / 高斯点数（≈96 万）/ 格式标签** | `models_3d.polygon_count` 是**面数**非高斯点数；无 `point_count`/`streaming_format`/`lod_tier` | **模型入库时解析落库**（PLY 头 / splat 32B·N / SOG 解包）；**禁止手填**（对齐"真相来自代码"）；解析失败留空不显示徽标 | 右栏「SOG 流式」「约 96 万」来自真实元数据 |
| **T-06** | **结构化尺寸 / 价格** | `SceneInfo.price` 为 `string`、尺寸混在 `specs`（`types.ts:156-167`） | 增 `info.dimension{w,d,h,unit}` / `info.price{amount,currency}`；`specs` 中的两行**由结构化生成**（避免双真相） | 「2100×950×820mm」「¥4,680」可格式化输出 |
| **T-07** | 换底模后 `ready` 未复位（见 §12.9(5)） | `SceneCanvas.tsx` | 见 12.9(5) 修法 | 连续切换底模无 Gizmo 异常 |

### 13.2 P1 台账（界面出得来，但运营不可用 / 不可对外）

| # | 缺失项 | 说明 | 验收 |
|:--|:--|:--|:--|
| T-08 | **发布版本回滚** | `published_manifest` 为**单列**，无版本历史表 ⇒ 坏发布无法回退 | 版本表 + `rollback(id, version)` + 前台读指定版本 |
| T-09 | **变更审计** | `audit_logs` 表存在，但 scenes 的保存/发布/删除**均未写审计**（合规缺口） | 三动作落审计（谁/何时/前后版本） |
| T-10 | **草稿评审（未发布预览）** | 草稿匿名 404，客户评审必须"先发布" | 分享 token / 限时只读链接 |
| T-11 | **多租户只读分享** | 匿名端点仅"已发布 + 已知 id" | 见 T-10，可合并 |
| T-12 | **前台失败降级** | 商品模型 404/格式不支持时 `ShowroomPage` 未传 `onError` ⇒ **静默消失** | 缺件占位 + 明确提示，不静默 |
| T-13 | **热点重叠避让 / 遮挡淡化** | v2.0 §3.1 要求 >6 件避让、遮挡 45% 透明 | 密集场景编号可点 |
| T-14 | **移动端适配** | 仅一条 1100px 媒体查询；34px pin / 44px 命中区未实现 | 手机端可浏览可点 |
| T-15 | **性能预算** | 后端限 300 实例，前台**一次性全量挂载**、无 LOD/剔除 | 定实例数上限 + 视锥剔除/降级策略 |
| T-16 | **模型引用完整性** | 模型软删后场景变哑引用，体检无此项 | 体检增「引用了已删模型」 |
| T-17 | **场景级运营字段** | `scenes` 表无 `category` / `description` 列 | 多展厅可分类管理 |
| T-18 | **子标注改名 / 热点拖拽微调 / 非等比缩放** | M2/M3 半成品：note 名自动"标注 N"不可改；热点不可拖；`scale` 仅单值 | 运营可自服务修正 |
| T-19 | **Ctrl+Z 键盘未绑定** | 按钮栈可用，但 `ComposerToolbar` 的 tooltip 声称 Ctrl+Z 而 `SceneCanvas` 仅处理 Esc/1/2/3 | 键位与提示一致 |
| T-20 | **P0-10 `anchorSpace` 字段缺失** | 清单无 `anchorSpace: instance-local`（§11.2 P0-10 要求显式声明） | 清单显式声明坐标空间 |
| T-21 | **`SceneCanvas` 774 行 / `useSceneInstances` 346 / `InspectorPanel` 311** | 超 300 行门限 | 拆分后每文件 <250 行 |

### 13.3 P2 台账（体验与技术债）

| # | 事项 |
|:--|:--|
| T-22 | 删除场景时的**孤儿静态文件清理**（现仅软删，模型为软引用） |
| T-23 | manifest **缓存与 CDN 失效**（现直读 DB 快照，无缓存层） |
| T-24 | 运营字段 **i18n**（全中文硬编码） |
| T-25 | `slug` 路由（列存在未用，现仅 `?scene=<id>`） |
| T-26 | undo 栈**跨刷新持久化**（现仅内存，刷新即失） |
| T-27 | 无障碍（pin 无 `aria-label`；右栏页签无 `role=tablist`） |
| T-28 | 场景复制 / 版本历史列表端点 |
| T-29 | 草稿 vs 已发布 **diff 提示**（运营不知前台是否最新） |
| T-30 | 网格吸附 / 旋转 15° 步进（Ctrl 吸附已有）/ 键盘方向键精调 / 对齐墙面 |
| T-31 | 生产代码残留 `console.log/warn` 4 处（`SceneCanvas`）；位置 Slider `±10` 与 HUD 拖拽范围冲突；`newScene/deleteScene` 无 busy 互斥；`useSceneSession.refreshList` 静默吞异常（无法区分"空列表"与"请求失败"） |
| T-32 | 每帧热点投影仍全量计算 + `getMatrix/getObject3D` 引用不稳 ⇒ `staleHotspots` useMemo **每帧失效**、`pickInstanceAt` 每次点击 O(N) 造 `Box3` |
| T-33 | `ComposerToolbar.tsx` **死码**：本轮已把其能力（保存态条 / 冲突自救 / 发布）迁至 `SceneComposerPage` + `CanvasToolbar`，该文件应在确认无回滚需求后**删除**，避免"两套工具栏"困惑 |

### 13.4 命名与契约漂移（一次性收敛，否则持续扩散）

| 概念 | 规范 §五 | 实现 | 建议 |
|:--|:--|:--|:--|
| 商品数组 | `instances` | `products` | **改规范**（实现已落地且前台依赖，改代码属破坏性变更） |
| 子标注标题键 | `notes[].t` | `notes[].title` | 改规范为 `title` |
| 清单版本 | `version` | `manifestVersion` | 改规范 |
| 单位 | `units` | `coordinateSystem.unit` | 改规范（实现更完整，含 axis/handedness） |
| 旋转表示 | 四元数 | **欧拉角 XYZ·度** | 改规范（前端全按欧拉实现） |
| 自动缩放标记 | `autoScale` | `autoScaled` | 改规范 |
| 缩略图位置 | `info.thumbnail` | `model.thumbnail` | 二选一后统一（当前前台读 `model.thumbnail`） |
| 商品标识 | `instanceId` | `productKey`（清单）/ `instanceId`（文档） | 承认两态两名的现状，在 §10 术语表登记 |

### 13.5 决策待定项（阻塞排期）

| # | 决策 | 现状（de facto） | 影响 |
|:--|:--|:--|:--|
| D4 | 商品本体是否可点 | 事实取 A（仅编号可点） | 低 |
| D6 | 标注发布节奏 | 事实取 A（随场景发布，`scene_annotations` 为派生索引） | 中：若改 B 需拆派生逻辑 |
| D7 | 跨场景是否共享标注 | 事实取 A（按 `scene_id` 隔离） | 低 |
| **D8（新）** | 匿名清单是否允许**跨租户**读取已发布场景（`get_published_manifest` 未做 `_scoped`） | 现状允许 | **需产品拍板**：涉及对外投递安全 |
| **D9（新）** | `schemas/scene.py` 的 `warnings` 字段 | **定义但从未填充**（死字段） | 补齐或删除，避免"声明即未用"的影子契约 |

### 13.6 下一批执行顺序（建议）

1. **T-07** 换底模 `ready` 复位（P0，10 分钟）
2. **T-01 / T-04 / T-05** 后端字段批次：`camera.presets` + `cruise.order` + `pointCount/streaming/lodTier`（截图右上角与顶栏分页的根因字段）
3. **T-02 / T-03** 前端消费批次：右栏实时视口 + 4 视角胶囊 + 封面截取
4. **T-06** 结构化尺寸/价格（连带修 §13.4 双真相）
5. **T-08 / T-09 / T-12** 回滚 + 审计 + 前台失败降级（运营可托付的前提）
6. **T-21 / T-32** 结构拆分与引用稳定（性能债，趁改动窗口一并做）

### 13.7 目标截图的最终验收对照（做完 T-01…T-06 后逐项打勾）

| 截图元素 | 依赖台账项 | 通过标准 |
|:--|:--|:--|
| 左栏卡片（主图/名称/副标题/N 处标注/分类胶囊） | T-03 | 主图与模型一致；「N 处标注」自动统计 |
| 顶栏「共 N 件 · M 处标注」+ 分类 Tab | —（已具备） | 自动汇总 |
| 中栏编号胶囊 01…05 + 底部标题浮层 | —（已具备） | 3D 锚定、点选一致 |
| 顶栏 `01/05` + 圆点分页 | T-04 | 顺序可控、可点跳转 |
| 右栏 LIVE 实时渲染视口 + 徽标 | T-02、T-05 | 实时模型 + 真实 LOD/格式/点数 |
| 正面/背面/左侧/右侧 | T-01 | 四视角可切且取景自适应 |
| 基本信息 2×3（含尺寸/价格） | T-06 | 数值结构化、格式统一 |
| 「场景标注 N 处」+ 名称胶囊 | T-18 | 名称可编辑 |

---

> **记账（2026-09-12）**：§12.9 已完成 4 项阻塞修复（发布接线 / 冲突自救 / 前台请求可中断 / 类型与错误分类），并经真实后端验证；
> §十三 台账共 **33 项**（P0 7 / P1 14 / P2 12）+ 决策 **D8/D9** 新增待定 + 命名漂移 8 处待一次性收敛。

---

### 13.8 复审（2026-09-14 · 全景能力盘点 + 简化清单）

> 本轮只**核销状态 / 新增发现 / 提简化建议**，不重启台账。§13.1~13.3 原条目保留原样，凡状态变化在此登记。

#### （1）状态核销（对 §13.1~13.3 的逐项复核）

| 台账项 | 2026-09-14 状态 | 证据 |
|:--|:--|:--|
| T-33 `ComposerToolbar` 死码 | ✅ **已闭环** | 确认全库无引用后删除 |
| T-30 吸附 / 步进 | ✅ **已做** | `SceneCanvas:247-258`：Ctrl 吸附（平移 0.5m / 旋转 15° / 缩放 0.05） |
| T-18 子标注改名 | 🟠 **部分** | `updateNote` 已支持 title/description/imageUrl 全量 patch；**热点拖拽微调 / 非等比缩放仍缺** |
| T-03 卡片主图 / 封面 | 🟠 **半成品** | 商品级「拍照海报」✅ 已有（`posterImage` + `captureRef`）；**场景级 `scenes.cover_url` 无任何写入路径** |
| T-12 前台失败降级 | 🟠 **部分** | `ShowroomPage` 仅对**底模**传 `onError`；**商品**失败仍静默消失 |
| T-19 Ctrl+Z 键位 | ❌ 仍缺 | `SceneCanvas:449-462` keydown 只处理 `Esc / 1 / 2 / 3`；而工具栏 tooltip 声称 Ctrl+Z —— **承诺与实现不符** |
| T-07 换底模 `ready` 复位 | ❌ 仍缺 | `SceneCanvas:80 / :139` —— `ready` **只有 `setReady(true)`**；换 URL 时 `key` 变仅重挂 Base3DViewer，SceneCanvas 的 `ready` 仍为 true → TC / 热点 effect 提前跑 |
| T-04 巡航（UI + order） | ❌ 仍缺 | `types.ts:231` 仅 `{enabled, intervalMs}`；**组件层零命中**（无任何巡航编辑器） |
| T-05 真实点数 / LOD 档 | ❌ 仍缺 | scene-composer 零命中 |
| T-06 结构化尺寸 / 价格 | ❌ 仍缺 | 价格仍为 `string`（`InstanceInfoFields:101-107`） |
| T-09 变更审计 | ❌ 仍缺 | `scenes.py` 保存 / 发布 / 删除均无 audit 调用 |
| T-16 引用完整性 | ❌ 仍缺 | 体检无「引用了已删模型」 |
| T-21 结构超行 | ❌ **恶化** | SceneCanvas 774 → **1014**；InspectorPanel 311 → **639**；store **456**；useSceneInstances **365**（均超 300 门限） |
| T-01 四视角 / T-02 右栏实时视口 | ❌ 仍缺 | 右栏无 4 视角胶囊、无 LIVE 子视口 |

#### （2）新增发现（T-34~T-40）

| # | 问题 | 证据 | 影响 |
|:--|:--|:--|:--|
| T-34 | **分类标签与「规格预设」键复用** | `InstanceInfoFields:24-28` 的 `SPEC_PRESETS` 键（家具/数码/通用）在 `:66` 被直接当**分类标签**渲染 → 概念耦合，「通用」当分类毫无意义 | 语义混乱 |
| T-35 | **分类双输入** | `:65-81` CheckableTag 与自由 Input 写同一 `category`，且互不同步高亮 | 重复 + 易困惑 |
| T-36 | **规格默认 6 行硬模板** | `types.ts createInstance` 预塞 6 行；体检又据此判「规格未填写」 | 新建即脏、体检噪音 |
| T-37 | **让运营手填技术元数据** | 同上的 `扫描年份 / 模型格式 / 高斯点数` 属**模型元数据**，应由 T-05 自动带出 | 双真相、必漂移 |
| T-38 | **价格无结构** | `SceneInfo.price: string`（"¥4,680"）→ 无法排序 / 筛价 / 多币种 | 商业能力受限 |
| T-39 | **帮助图标过密** | 5 个字段 4 个带 QuestionCircle（`:59-63 / :85-89 / :110-115 / :158-165`） | 右栏视觉噪音 |
| T-40 | **两套朝向来源无 UI 表达** | `ModelRef.modelTransform`（资产级）与 `RoomRef.overrideTransform`（场景级）并存，优先级只写在文档 | 运营误用风险 |

#### （3）「不实用参数 / 属性」简化 · 裁剪清单

| # | 现状 | 建议 | 对应 |
|:--|:--|:--|:--|
| **S-01** | 分类双输入 + 复用 `SPEC_PRESETS` 键 | **只留一个**：预设胶囊（独立常量）+「+ 自定义」；或只留自由输入 | 消 T-34 / T-35 |
| **S-02** | 规格默认塞 6 行 | **默认 0 行**，占位「＋ 添加一项」 | 消 T-36 |
| **S-03** | 规格预设含技术元数据 | 从 `SPEC_PRESETS` 删除 `扫描年份 / 模型格式 / 高斯点数`，改为**只读自动展示**（依赖 T-05） | 消 T-37 |
| **S-04** | `price` 为 string | 结构化 `{amount, currency}`，前台格式化输出 | 消 T-38 |
| **S-05** | 4/5 字段带 `?` | 收敛为右栏顶部**一个「字段说明」折叠** | 消 T-39 |
| **S-06** | `cruise.intervalMs` 无 UI | 要么补巡航 UI（T-04），要么**先别存**该字段 | 现存即死字段 |
| **S-07** | `fetchModels` 的 `onlySplat` | 已无调用方传 true → 删或标 `@internal` | 半死参数 |
| **S-08** | `schemas/scene.py` 的 `warnings` | 定义但从未填充（§13.5 D9）→ 删 | 影子契约 |
| **S-09** | 「拍照海报」常驻右栏顶部 | 收进「海报 / 机位」折叠（与底模机位同区） | 释放右栏空间 |
| S-10 | `specs` 上限 12 项 | **保留** ✅ | 防布局失控，合理 |

#### （4）下一批执行排序（覆盖 §13.6 旧排序）

1. **批次 A · 运营可托付（P1 门槛；改动小、收益大）**
   `T-19` Ctrl+Z 键位 · `T-07` 换底模 ready 复位 · `T-12` 商品失败降级 · `T-16` 引用完整性体检 · `S-01 / S-02 / S-03` 右栏字段瘦身
2. **批次 B · 目标效果的最后缺口**
   `T-04` 巡航 UI + `order` · `T-03` 场景封面截取 · `T-06`+`S-04` 结构化价格 / 尺寸 · `T-05` 真实点数 + LOD 档
3. **批次 C · 结构债（趁改动窗口一次做）**
   `T-21` 拆 `SceneCanvas`(1014) / `InspectorPanel`(639) · `T-32` 投影引用稳定
4. **批次 D · 增强（可选）**
   `T-01` 四视角 · `T-02` 右栏实时子视口 · `T-13` 热点重叠避让 · `T-14` 移动端适配

> **本轮账目**：§13 原 33 项（T-33 已闭环，T-30 已做，T-03 / T-12 / T-18 部分）+ 新增 **T-34~T-40（7 项）** + 简化项 **S-01~S-09（9 项）**。
> 结论：**编辑器主干已达「能编排、能发布、能落地」**；缺口集中在 ①运营自服务闭环（快捷键 / 体检 / 降级）②截图指标字段（巡航分页 / 点数 / 封面）③结构债。

---

## 十四、画板（多工作区）定稿方案（2026-09-13 · 待启动开发）

> 需求：后台可创建多个「画板」并列工作，**最多 3 个**，切换着做标注编辑。
> 本章为**开发前定稿**——目标是一次做对，避免后期折腾（逻辑不通/数据丢失）。

### 14.1 选型定论（三候选可靠性对比）

| 维度 | A. 画板=场景（**采用**） | B. 单文档多画板 `doc.canvases[]` | C. 新表 `canvases`（后端建模） |
|:--|:--|:--|:--|
| 数据隔离 | ✅ 完全（独立行/独立快照） | ❌ 共享一份文档 | ✅ 完全 |
| 发布语义 | ✅ 天然正确（1 画板 = 1 展厅链接） | ❌ 需重新定义（1 快照 = N 空间 → 前台要加空间切换 UI） | ⚠️ 需新发布链路 |
| 改动面 | ✅ 纯前端（复用 `scenes` + `useSceneSession`） | ❌ 全链路（room/instances/hotspot/发布/前台/投影） | ❌ 前后端 + 迁移 + 会话层 |
| 故障域 | ✅ 小（画板互不影响） | ❌ 大（文档级损坏全崩） | ⚠️ 中 |
| 现有能力复用 | ✅ `switchScene` 已含「切换前 flush」 | ❌ 全部重写 | ❌ 新建 |
| **判定** | **✅ 采用** | ❌ 否决 | ❌ 收益不足 |

**结论**：画板 = 场景（`scenes` 行）。B 的唯一收益是「省一次网络加载」，代价是全链路重构 + 发布语义复杂化——**不划算**。

### 14.2 单一真源表（防「两份状态打架」）

| 数据 | 真源 | 说明 |
|:--|:--|:--|
| 画板内容（底模/实例/标注/运营信息） | 服务端 `scenes` + `scene_instances` | 业务唯一真源，**永不本地分叉** |
| **当前激活画板** | **URL query `?scene=<id>`（首选）** + `localStorage` 兜底 | URL 让刷新/分享/新标签页天然正确；localStorage 只补"首次进入" |
| 工作区槽位（≤3，含顺序） | `localStorage: web3d:composer:slots` | **界面偏好**，非业务数据；丢失可自愈（回退最近场景） |
| 槽位有效性 | 每次 `refreshList()` 后对账 | 已删/无权限的 id 自动剔除，不留死槽 |

**纪律**：工作区态（槽位/激活）**不进 store、不进文档**——避免污染撤销栈与自动保存。

### 14.3 生命周期与数据安全规则（本方案核心）

#### （1）操作 × 状态 决策表

| 操作 | 有未落库改动 (dirty) | 草稿 (draft) | 已发布且干净 (published & !dirty) |
|:--|:--|:--|:--|
| **切换画板** | 先 `flush` 再切（已有） | 直接切 | 直接切 |
| **关闭画板**（移出工作区） | 先 `flush`（防丢） → 移出 | 直接移出 | 直接移出 |
| **删除画板** | **强提示 Modal**：「有 N 项未保存改动将丢失」+ 前台链接失效说明 | **强提示 Modal**：「草稿删除后需在库中还原」 | **直接删 + 可撤销 toast**（不打断操作） |

> 用户规则落点：**提示的唯一目的是防止"未保存的劳动丢失"**；已发布且干净 → 无未保存损失，直接删 + 撤销兜底。

#### （2）"干净"的判定（必须三条件同时成立，避免误放行）
1. `dirty === false`（`useAutoSave` 无待落库改动）
2. `saveState` ∈ {`saved`, `idle`}（排除 `saving` / `conflict` / `error` / `offline`）
3. `doc.status === 'published'`

任一不满足 → 走强提示分支。**宁可多问一次，不可静默丢数据。**

#### （3）删除 = 软删（已有），且删除前**不做 flush**
删除语义是丢弃，flush 反而会先写盘再删（无意义写 + 混乱）。**关闭/切换才 flush。**

### 14.4 竞态与一致性防护（「逻辑不通」的高发区）

| # | 风险 | 现状 | 方案 |
|:--|:--|:--|:--|
| R1 | **切换乱序**：连点 tab A→B，A 的慢响应后到覆盖 B | ❌ 无守卫（已核实 `hydrate` 裸 setState） | `switchSeqRef` generation token：`loadScene` 返回时校验序号，过期即丢弃；`useSceneSession.switchScene` 内统一收口 |
| R2 | 切换中再次切换 | ⚠️ 仅 `loading` 态 | token 天然覆盖（R1）+ 切换期间 tab 禁用视觉 |
| R3 | 关闭当前激活画板 | — | 顺位激活右邻 tab；无右邻取左邻；空则回退最近场景/新建（复用 `deleteScene` 顺位逻辑） |
| R4 | 槽位与库不一致 | — | `refreshList` 后对账剔除失效 id；激活项失效 → 自动切到首个有效槽位 |
| R5 | 多标签页并发编辑同一画板 | ✅ 已有 CAS 乐观锁（409 → 「载入服务端版本」） | 保持，无需改 |
| R6 | localStorage 不可用/被清 | — | 全链路 try/catch 降级：无槽位则按「最近场景」启动（与现 bootstrap 同策略） |

### 14.5 代码结构（职责边界，防模块膨胀）

| 文件 | 类型 | 职责 | 依赖 |
|:--|:--|:--|:--|
| `hooks/useSceneSession.ts` | 已有（微调） | 文档**存续**：切换 / 新建 / 删除 / 发布 / 重载 | — |
| `hooks/useCanvasWorkspace.ts` | **新增** | 工作区**编排**：槽位、URL 同步、对账、上限 3、关闭语义 | session API |
| `components/CanvasTabs.tsx` | **新增** | 标签栏 UI：状态点 / 切换 / 关闭菜单 / 删除决策表 | workspace |
| `components/CreateCanvasModal.tsx` | **新增** | 创建：名称 + 底模两条路径（立即选 / 稍后） | ModelPickerDrawer |
| `components/ComposerToolbar.tsx` | 改造 | 场景 `Select` → `CanvasTabs`；其余不动 | CanvasTabs |
| `store.tsx` | **不动**（仅 R1 由 session 层收口） | — | — |

### 14.6 开发顺序（每步独立可验证，禁止跨步并行）

1. **R1 乱序守卫**（先修地基）：`switchScene` 加 generation token —— 单测可覆盖（伪造乱序响应）
2. **`useCanvasWorkspace`**：槽位 CRUD + URL 同步 + 对账（无 UI，纯逻辑可测）
3. **`CanvasTabs`** 替换 Select：状态点 + 切换 + 关闭 + 删除决策表（含三分支提示）
4. **`CreateCanvasModal`**：名称 + 「立即选底模 / 稍后添加」两条路径
5. **验证矩阵全跑**（见 14.7）+ 文档回填 §12.12

### 14.7 验证矩阵（做完即证据）

| # | 用例 | 期望 |
|:--|:--|:--|
| V1 | 3 画板各改内容后来回切换 6 次 | 每板内容全落库（DB 断言），无覆盖/丢失 |
| V2 | dirty 状态下点另一个 tab | 先落库（DB 时间戳变化）再切换 |
| V3 | 关闭画板 | 场景仍在库中（列表可查），槽位移除 |
| V4 | 删除「未保存/草稿/已发布干净」三种 | 前两者弹 Modal；第三者直接删 + toast（可撤销） |
| V5 | 刷新页面 / 复制 URL 到新标签页 | 恢复到 URL 指定画板 |
| V6 | 槽位含已删 id | 自动剔除并切换有效画板，不白屏 |
| V7 | 连点 tab A→B（模拟慢响应） | 最终停 B，不被 A 覆盖（R1） |
| V8 | `tsc -b` + `vitest` | 0 error / 163 通过 |

### 14.8 风险与对策

| 风险 | 对策 |
|:--|:--|
| 删除已发布画板 → 前台链接 404 | toast 明示「前台链接将失效」；软删可在库恢复 |
| 上限 3 的发现性（库里还有别的场景） | `CanvasTabs` 尾部「全部画板」下拉：库中其余场景可换入槽位 |
| 用户误以为关闭=删除 | 关闭按钮 tooltip 明示「移出工作区，不删数据」；删除只在菜单里 |
| 工作区与场景列表刷新不同步 | 单一入口 `refreshList` → 统一对账（R4） |

### 14.9 待确认决策（阻塞开发启动）

| # | 决策点 | 建议 |
|:--|:--|:--|
| D-14.1 | 「已发布干净」的删除交互 | **直接删 + 可撤销 toast**（不打断）；备选：轻确认 |
| D-14.2 | 「全部画板」下拉是否一期就做 | 建议做（否则库里多余场景无法换入，功能不闭环） |
| D-14.3 | 复制画板（以现有画板为模板新开） | 建议二期（依赖槽位稳定后） |

### 14.10 实施结果（2026-09-13 · 一期已落地）

#### （1）落地文件
| 文件 | 类型 | 说明 |
|:--|:--|:--|
| `hooks/useCanvasWorkspace.ts` | 新增 | 槽位 ≤3 / URL `?scene=` 同步 / 失效对账 / 关闭与删除语义 |
| `components/CanvasTabs.tsx` | 新增 | 标签栏：状态点、切换、关闭、删除（决策表）、全部画板、＋新建 |
| `components/CreateCanvasModal.tsx` | 新增 | 创建：名称 + 底模两条路径（立即选 / 稍后） |
| `hooks/useSceneSession.ts` | 改造 | **R1 乱序守卫**（`loadSeqRef`）、`newScene` 返回 id、`preferredSceneId` 首屏恢复 |
| `components/CanvasToolbar.tsx` | 改造 | 左区接入 CanvasTabs + 改名输入框（真顶栏） |
| `pages/SceneComposerPage.tsx` | 改造 | 接 `CreateCanvasModal` |
| `store.tsx` | 改造 | 接线 workspace + 暴露画板 API + `preferredSceneId`（ref 固定只读一次） |
| `components/ComposerToolbar.tsx` | **删除** | 全库无引用的死代码（真顶栏是 CanvasToolbar）——留着必被误改（实施中已误改一次） |

#### （2）实施中发现并修掉的两个真问题
1. **激活项被对账误剔除**（测试暴露）：新建画板后 `refreshList` 尚未返回的窗口期，新 id 不在 `scenes` → 被当"失效"剔除 → tab 闪现即消失。
   **修法**：对账时**豁免当前激活 id**；`slots` 映射对缺失的激活项给最小占位。
2. **双顶栏死代码**：`ComposerToolbar`（含旧「场景 Select / 新建·删除场景」按钮）无任何引用，实施时一度改错文件。
   **修法**：确认无引用后删除，并删除顶栏重复入口（避免"同物异名"）。

#### （3）决策落地对照
| 决策 | 落地 |
|:--|:--|
| D-14.1 已发布干净的删除交互 | 直接删 + **信息 toast**（非"可撤销"）：后端无 restore 端点，不做假承诺；文案如实告知"前台链接失效 / 软删可恢复"。回收站+restore 列入二期 |
| D-14.2 全部画板下拉 | **一期已做**（满 3 时禁用并提示） |
| D-14.3 复制画板 | 二期 |

#### （4）验证证据
| 项 | 结果 |
|:--|:--|
| `tsc -b` | EXIT=0 |
| vitest | **174/174**（新增 11：useSceneSession 3 + useCanvasWorkspace 8） |
| **V1 真链路（service 层）** | 3 画板各写 1/2/3 个实例 → 读回互不污染 ✅；各自发布（version 3）快照仅含自己实例 ✅；测试画板已软删清理 |
| 单测覆盖 | R1 乱序 / 切换前 flush / 槽位自愈 / 上限拒绝 / 关闭顺位 / URL 同步 / 创建窗口期豁免 |

#### （5）待人工验收（自动化不可覆盖部分）
真浏览器点一遍：3 个画板来回切（含改动）、关闭与删除三分支提示、刷新后回到原画板、`?scene=` 分享到新标签页。

---

### 14.11 一期代码审查与修复（2026-09-13 · 实证审查）

审查方式：**逐行通读 + 临时探针测试实测**（不看摘要），覆盖 `useCanvasWorkspace` / `useSceneSession` / `CanvasTabs` / `CreateCanvasModal` / `CanvasToolbar` / store 接线。

#### （1）核心发现：工作区不变量断裂（P1，已实测复现）

设计承诺「避免空工作区」，但**「激活画板必须始终在槽位中」这条不变量此前没有保障**：

| 触发 | 实测现象 | 根因 |
|:--|:--|:--|
| 关闭**唯一/最后一个**画板 | `slots = []`，`switchScene` 一次未调 | `closeCanvas` 无邻居时只清槽位；补种逻辑挂在「scenes/sceneId 变化」的 effect 上，而关闭后两者都没变 → effect 不重跑 |
| 关闭激活画板但切换失败 | 文档在编辑、标签栏却无对应 tab（失联） | 缺回滚 |

**修复（三道保障）**：
1. `closeCanvas` 关闭激活项时替代顺序 = **右邻 → 左邻 → 库中其它画板**；都没有则 **拒绝关闭**（返回 `false`，UI 提示）——不再允许工作区变空。
2. `switchScene` 改为返回 `Promise<boolean>`；**切换失败时把刚移出的槽位恢复**（不变量兜底）。
3. 对账 effect 增加不变量：**激活项有效却不在槽位 → 补回**（防其它路径造成失联）。

#### （2）P2 质量修复

| # | 问题 | 修复 |
|:--|:--|:--|
| 1 | `readSlotIds` 不去重 → 重复 tab + React key 重复警告（实测 `['s1','s1']`） | `[...new Set(ids)]` |
| 2 | `Modal.confirm` 文案含 `**粗体**` → antd 不渲染 Markdown，界面出现星号 | 改 JSX `<b>未保存的改动</b>` |
| 3 | `removeCanvas` 先移槽位后删 → 删除失败则「画板消失但数据还在」 | **先删成功再移槽位**；`deleteScene` 返回是否成功 |
| 4 | 删除激活画板**双载入**（先载 `list[0]` 再跳邻居）→ 画面闪现非目标画板 | `deleteScene(id, preferNext)`：直接载入邻居 |
| 5 | 激活画板名**重复显示两处**（tab + 工具栏输入框） | 删除独立输入框，改**双击 tab 就地改名**（唯一入口） |
| 6 | 「全部画板」满时全 `disabled` → 点击静默无反应 | 不禁用，点击给明确 warning |
| 7 | `slots` 占位用 `as SceneSummary` 断言不完整对象 | 改为补全字段的对象字面量（去掉断言） |
| 8 | `useRef(readSceneIdFromUrl())` 每次渲染都执行解析 | 改 `useMemo(() => …, [])` |

#### （3）`?scene=` 二次导航核实结论

后台组件经 `AdminApp.resolveComponent(pathname)` 按路径解析（`React.lazy`），**路径变化即卸载重挂** → bootstrap 重跑 → `?scene=` 生效 ✅。
唯一未覆盖：**同路径仅 query 变化**（`/admin/scene-composer?scene=X` → `?scene=Y`）不会重挂；当前无此类入口，若将来需要，在 store 侧监听 `location.search` 即可。

#### （4）修复后验证证据

| 项 | 结果 |
|:--|:--|
| `tsc -b` | EXIT=0 |
| vitest | **181/181**（28 文件；较修复前 +7：`useCanvasWorkspace` +6、`useSceneSession` +1） |
| 新增用例 | 关闭唯一画板→换入其它画板 / 库中无其它→拒绝关闭 / 切换失败→槽位回滚 / 脏数据去重 / 删除失败→槽位不变 / 删除成功→移槽位 / `deleteScene(preferNext)` 载邻居 / `switchScene` 失败返回 false |


