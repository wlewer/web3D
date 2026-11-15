# 工业数字孪生标注系统 — 技术选型分析

> 基于 13 张参考截图（某钢厂巡检系统）+ 我们 viewer26 已有内核 + 开源标注库调研  
> 日期：2026-08-30

---

## 一、参考系统能力全景图（13 张截图拆解）

### 1.1 核心交互模式

| 截图编号 | 文件名 | 展示能力 |
|---------|--------|---------|
| 01 | 3d-scene-device-tree-anchors.png | 3D 场景 + 左侧设备层级树 + 蓝色空间锚点圆点 + "点检实绩登记"入口 |
| 02 | inspection-detail-temp-overlay.png | 点检项清单(序号/标准名/建议/设备/状态) + 3D 温度圈叠加(36°C/37°C) |
| 03 | triple-panel-device-info.png | **三联屏**：左=设备资料查询 / 中=R2接近NO.2辊道电机日常检查表单 / 右=设备状态查看 |
| 04 | anomaly-history.png | 右面板切换为**异常履历**(异常现象/来源/处理进度/附件) |
| 05 | anomaly-dialog-picklist.png | **异常备注弹窗**：一键选择异常话术下拉列表(温度/漏油/振动/异音/管路漏油等) |
| 06 | inspection-save-success.png | "数据保存成功"确认 + 异常处理中状态标记 |
| 07 | digital-twin-location-binding.png | **数字信息关联设备物理位置**：287/492 处理进度 + 设备树 + 蓝色锚点 |
| 08 | realtime-feedback-overlay.png | **实时反馈叠加**：R2轧辊(1506mm/30mm)卡片 + "伺服阀给定反馈 4.5%" + 水平参数卡 + 红色警告三角 |
| 09 | equipment-query-status.png | **随时查看设备资料/状态**：三联屏布局(资料/检查项/故障履历) |
| 10 | spatial-info-cards-3d.png | **空间信息卡**：蓝色圆形锚点带标签文字，浮于 3D 场景中 |
| 11 | multi-panel-inspection.png | 多面板并行：左侧设备树 / 中间检查表单(全部提交/定量/定性) / 右侧设备树副本 |
| 12 | task-detail-3dto2d.png | **窗口3D转2D便于操作**：任务详情弹窗(辊道冷却水管卡·法兰螺丝紧固) |
| 13 | inspection-checklist-save.png | R2后导管区检查表单 + "数据保存成功" |

### 1.2 能力归纳（按优先级）

#### P0 — 必须具备（图中核心体验）
1. **3D 空间锚点**：蓝色圆点标记在 splat/3D 表面精确位置，点击可弹出详情
2. **设备层级树**：左侧可折叠树形列表（厂→车间→产线→设备），点击定位到对应锚点
3. **点检表单**：每个设备挂载检查项清单，支持 定性(正常/异常) + 定量(数值输入) 判定
4. **多面板布局**：同时展示 2-3 个面板（资料/表单/状态/履历），可切换/拖拽
5. **数据持久化**：保存按钮 → 写入数据库 → 成功提示

#### P1 — 重要增强
6. **传感器数据叠加**：温度/振动等 IoT 数据以圆圈/卡片形式绑定到 3D 锚点位置
7. **异常话术模板**：下拉选择常见异常类型（温度异常/漏油/振动/异音…）
8. **异常履历追踪**：时间线式异常记录（现象/来源/处理进度/责任人/附件）
9. **实时状态反馈**：关键 KPI 数字（如"伺服阀给定反馈 4.5%"）浮于场景中

#### P2 — 锦上添花
10. **3D→2D 弹窗**：点击锚点后弹出传统 2D 表单窗口（避免在 3D 中操作复杂表单）
11. **相机 flyTo 动画**：点击设备树项 → 相机平滑飞行到对应锚点
12. **处理进度统计**：顶部显示 "今日班次处理进度 1/108" 或 "287/492"

---

## 二、技术选型对比

### 2.1 候选方案总览

| 方案 | 类型 | Splat 支持 | 标注能力 | 与我们契合度 |
|------|------|-----------|---------|-------------|
| **A. viewer26 原生标注内核** | 自研(已有) | ✅ 原生 | ✅ 完整(hotspot+tooltip+sync) | ★★★★★ |
| B. 3D-Annotator | 开源(KIT) | ❌ 仅 mesh/点云 | ✅ 强(画笔/套索/多边形) | ★★☆☆☆ |
| C. SuperSplat Studio Annotations | PlayCanvas 官方 | ✅ 原生 | ⚠️ 基础(25个上限/仅Studio) | ★★★☆☆ |
| D. GaussianSplats3D + 自建 overlay | Three.js 库 | ✅ 原生 pick | ❌ 需全自建 | ★★☆☆☆ |
| E. Label3D | 开源 | ❌ 仅通用 3D | ✅ 强(标签工具) | ★★☆☆☆ |

### 2.2 详细评估

#### 方案 A：viewer26 原生标注内核（★★★★★ 推荐）

**已有代码资产（无需额外引入）：**

```
backend/static/supersplat-viewer26/mods/
├── m04-annotations.js    # 完整标注系统（640行）
│   ├── Annotation 类     # 单个标注实体
│   │   ├── 3D hotspot    # 圆形纹理热点，恒定屏幕尺寸
│   │   ├── depth clamping # 近/远平面不裁剪
│   │   ├── hover/click    # 悬停变色 + 点击弹出 tooltip
│   │   └── 背面遮挡       # 在几何体后方时降低透明度
│   └── Annotations 管理器
│       ├── syncFromData(list)  # ★ 运行时全量同步
│       ├── _build(list)        # 创建标注实体+DOM热点
│       └── _clear()            # 销毁所有标注
├── m09-pick.js          # Splat 表面拾取（1900行）
│   └── Picker 类
│       ├── pickSurface(x,y) → {position, normal}  # ★ 高斯溅射表面射线命中
│       └── pick(x,y) → position                   # 简化版
└── m12-entry.js         # 消息协议桥接
    ├── {type:'pick', enable:true}        # 进入拾取模式
    ├── {type:'pick:result', position, normal}  # 回传世界坐标+法线
    ├── {type:'pick:hover', position, screen}   # 实时 hover 坐标
    ├── {type:'annotation:sync', annotations[]}  # ★ 下发动态标注
    └── {type:'annotation:sync:done', count}     # 同步完成确认
```

**优势：**
- ✅ **零依赖引入**：代码已在我们仓库中，直接使用
- ✅ **Splat 原生表面拾取**：`Picker.pickSurface()` 是专门为高斯溅射实现的射线命中（不是包围盒！）
- ✅ **完整标注渲染管线**：像素级屏幕空间定位、深度感知、背面遮挡、tooltip 面板
- ✅ **运行时动态同步**：`syncFromData()` 支持前端随时增删改标注
- ✅ **法线回传**：`pick:result` 带 `normal` 字段，可用于贴墙倾斜
- ✅ **消息协议完备**：pick / hover / annotation-sync / camera-state 全套

**劣势：**
- ⚠️ 热点样式固定（圆形+数字标签），需扩展支持自定义图标/颜色
- ⚠️ tooltip 样式固定（黑底白字），需扩展支持自定义 HTML 模板
- ⚠️ 无设备树/表单/履历等业务层（需前端自建）

#### 方案 B：3D-Annotator（★★☆☆☆ 不推荐）

- MIT 开源，React + Three.js + Django 后端
- 支持网格语义分割标注（3D brush / lasso / polygon）
- **不支持 Gaussian Splatting 格式**
- 过于学术化，不适合工业巡检场景

#### 方案 C：SuperSplat Studio Annotations（★★★☆☆ 备选）

- PlayCanvas 官方功能，与 viewer26 同源
- 每个 annotation 有 position/title/text/camera/extras
- **限制**：最多 25 个、仅在 Studio 编辑器中添加、无程序化 API
- 我们的 `m04-annotations.js` 已经是这套系统的增强版（去掉了 25 个限制，增加了 `syncFromData`）

#### 方案 D：GaussianSplats3D + 自建（★★☆☆☆ 不推荐）

- mkkellogg/GaussianSplats3D 是基于 Three.js 的 3GS 渲染器
- **已停止维护**，作者推荐用 Spark 替代
- 仅有调试用的 mesh cursor（按 C 键），无公开 pick API
- 需从零构建 annotation overlay 系统

#### 方案 E：Label3D（★★☆☆☆ 不推荐）

- 通用 3D 标签工具，非 splat 特化
- 无 splat 表面拾取能力

---

## 三、推荐方案：基于 viewer26 内核 + React 业务层

### 3.1 架构分层

```
┌─────────────────────────────────────────────────────┐
│                  React 前端业务层                     │
│  ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌────────┐  │
│  │ 设备树   │ │ 点检表单 │ │ 异常履历 │ │传感器  │  │
│  │ 组件     │ │ 组件     │ │ 组件     │ │叠加    │  │
│  └────┬─────┘ └────┬─────┘ └────┬─────┘ └───┬────┘  │
│       │            │            │           │        │
│  ┌────▼────────────▼────────────▼───────────▼────┐  │
│  │           AnnotationEditorPage (协调层)         │  │
│  │  - 管理 annotations[] 状态                      │  │
│  │  - 通过 postMessage 与 viewer26 通信           │  │
│  └────────────────────┬──────────────────────────┘  │
├───────────────────────┼─────────────────────────────┤
│                  iframe (viewer26)                   │
│  ┌───────────────────▼───────────────────────────┐  │
│  │  m04-annotations.js  ← 3D 渲染层              │  │
│  │  m09-pick.js        ← 表面拾取                │  │
│  │  m12-entry.js       ← 消息桥接                │  │
│  └───────────────────────────────────────────────┘  │
├─────────────────────────────────────────────────────┤
│               FastAPI 后端                           │
│  model_annotations 表 ← PostgreSQL                   │
│  inspection_items 表   ← 点检项定义                  │
│  anomaly_records 表   ← 异常记录                     │
└─────────────────────────────────────────────────────┘
```

### 3.2 数据流

```
用户点击 3D 场景
    ↓
ShowcasePage 发送 {type:'pick', enable:true}
    ↓
viewer26 m09-pick → Picker.pickSurface() → {position:[x,y,z], normal}
    ↓
回传 {type:'pick:result', position, normal}
    ↓
前端创建 annotation 对象 → 存入 model_annotations DB
    ↓
发送 {type:'annotation:sync', annotations:[...]}
    ↓
viewer26 m04-annotations.syncFromData() → 重建 3D 热点
    ↓
用户看到蓝色圆点锚点 + 可点击弹出详情
```

### 3.3 viewer26 内核所需扩展点

| 扩展点 | 当前状态 | 需要改动 |
|-------|---------|---------|
| 热点图标自定义 | 固定圆形+数字 | 扩展 `_createHotspotTexture()` 支持自定义图标/颜色/大小 |
| 热点分类样式 | 无（统一灰色） | 按 annotation type(device/warning/sensor) 分色 |
| Tooltip HTML 模板 | 固定 title+text | 扩展 showTooltip() 支持自定义 React Portal 渲染 |
| 锚点数量限制 | 无（好） | 保持无限制 |
| 设备关联 | extras 字段预留 | 利用 extras.deviceId 关联设备树 |
| 传感器数据绑定 | 无 | 新增 sensor overlay 类型（温度圈/KPI 卡片） |

### 3.4 前端组件规划

```
src/
├── components/
│   └── annotation/
│       ├── DeviceTreePanel.tsx        # 左侧设备层级树
│       ├── AnchorOverlay.tsx          # 3D 锚点叠加层（CSS 3D 投影）
│       ├── InspectionFormPanel.tsx    # 点检表单面板
│       ├── AnomalyHistoryPanel.tsx    # 异常履历面板
│       ├── EquipmentQueryPanel.tsx    # 设备资料查询面板
│       ├── SensorOverlay.tsx          # 传感器数据叠加（温度圈等）
│       ├── AnomalyTemplateSelect.tsx  # 异常话术下拉选择
│       ├── TriplePanelLayout.tsx      # 三联屏布局容器
│       └── AnnotationEditorProvider.tsx # 标注状态管理 Context
├── pages/
│   └── AnnotationEditorPage.tsx       # 标注编辑主页面
└── stores/
    └── annotationStore.ts             # Zustand 标注状态
```

---

## 四、结论

### 最终推荐：**方案 A — viewer26 原生内核 + React 业务层扩展**

理由：
1. **我们的 viewer26 已经具备了图中 80% 的底层能力**（3D 锚点 + 表面拾取 + tooltip + 运行时同步）
2. **零额外依赖**，不需要引入任何第三方标注库
3. **Splat 原生表面拾取**是其他方案都不具备的核心竞争力
4. **消息协议已完备**，只需在前端构建业务 UI 层
5. 所缺的**设备树/点检表单/异常履历/传感器叠加**都是纯 React 组件工作，与 3D 引擎解耦

### 实施路径建议

| 阶段 | 内容 | 预估工作量 |
|-----|------|----------|
| Phase 1 | 锚点 CRUD 内核（pick → 创建 → sync → 显示 → 编辑 → 删除） | 3-5 天 |
| Phase 2 | 设备树 + 锚点联动（flyTo + 高亮） | 2-3 天 |
| Phase 3 | 点检表单面板（定性/定量判定 + 保存） | 3-4 天 |
| Phase 4 | 异常履历 + 话术模板 | 2-3 天 |
| Phase 5 | 传感器数据叠加（温度圈/KPI 卡片） | 2-3 天 |
| Phase 6 | 三联屏布局 + 3D→2D 弹窗 | 2-3 天 |
