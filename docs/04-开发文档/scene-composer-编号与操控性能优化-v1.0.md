# Scene Composer 编号与操控性能优化 v1.0

> 日期：2026-10-28
> 范围：只改 Scene Composer 编辑器的编号展示与渲染/拖拽性能；
> **不新增**多选、框选、批量变换、屏幕空间 pivot、右键对象菜单。

---

## 1. 编号处理：画布不再把 01 贴到商品模型上

### 结论

- **编辑器画布上的 01…N 编号胶囊已移除**，商品模型本体不再叠数字；
- **左栏序号 01…N 保留**，用于商品顺序、列表定位和发布前检查；
- `hotspot` 数据、`seq` 自动重排、服务端发布、前台展厅编号**全部保留**；
- 不再保留“显示编号热点”设置开关，避免用户误开后又把 01 贴回模型上。

### 数据语义没有改变

- `hotspot.seq` 仍是发布数据的一部分；
- `store.commit → resequence` 仍按列表顺序自动写 `seq = 1..N`，不会重复；
- 左栏 `01` 与发布编号一致；
- 移除的只是编辑器 3D 画布上的屏幕投影胶囊。

### 实测

```json
{
  "pins": 0,
  "leftSeq": "01",
  "settingsHotspot": false
}
```

---

## 2. 性能优化：拖拽从约 8fps 提升到约 27fps

### 2.1 根因

本场景底模约 **800 万高斯**。基线实测：

- 拖动视图时 rAF 仅约 **8.2fps**；
- 每次拖拽几乎都在触发 SparkRenderer 的 GPU 排序/深度回读；
- 此外还有两个无效开销：
  1. `useHotspotProjection` 每帧做相机投影 + `getBoundingClientRect`；
  2. 每次实例变化都计算所有 hotspot 的 `Box3.setFromObject` 坏锚点检查。

### 2.2 改动

1. **移除编辑器热点投影**
   - 删除 `useHotspotProjection` 调用与 `sc-pins` DOM 叠加层；
   - 删除 `staleHotspots` 的每实例 Box3 计算；
   - 前台 Showroom 仍保留同一投影 Hook，不影响观众端。

2. **拖拽时动态放宽 Spark 排序间隔**
   - 静止：`minSortIntervalMs = 120`；
   - 指针按下 / 滚轮后 260ms 内：`minSortIntervalMs = 240`；
   - 松手 260ms 后自动恢复 120ms，半透明排序精度不长期降级。

3. **编辑器渲染提交约 30fps**
   - `perfProfile='editor'` 时，相机移动/视频/环绕按 ~33ms 节奏提交，避免控制器、Spark 排序和 React 更新互相挤压；
   - 非编辑器 `quality` 档行为不变。

4. **Gizmo 拖拽写 React 文档限制在 30fps**
   - 画面本体由 three 对象每帧直接更新，保持原生拖拽手感；
   - `silent()` 写文档、右栏和 HUD 更新限制为 30fps；
   - 松手仍一次 `commit`，撤销栈语义不变。

### 2.3 实测对比

同一台机器、同一场景、1680×950：

| 指标 | 优化前 | 优化后 |
|---|---:|---:|
| 拖动时 rAF | 8.2fps | **29.6fps** |
| 拖动 2s 内实际渲染帧 | 18 帧（≈9fps） | **55 帧（≈27.5fps）** |
| 静止/动画 rAF | 31.5fps | **44.0fps** |
| 拖拽时排序间隔 | 120ms | **240ms** |
| 松手后排序间隔 | 120ms | **120ms（自动恢复）** |

> 说明：`rAF` 是浏览器动画循环频率；实际渲染帧来自 Base3DViewer 的 `__scRenderStat`。编辑器提交约 30fps，因此拖动时实际渲染稳定在 ~27.5fps，较基线 ~9fps 提升约 3 倍。

---

## 3. 内容面板 XYZ 移动：镜头保持不动

覆盖：**海报 / 视频 / 展签 / 看板** 等全部内容面板。

### 改动

1. 画布点选面板时，增加 `clearSelection()`：
   - 清掉商品/底模选中，但不递增 `selectSeq`；
   - 右栏只进入 PanelInspector，Gizmo 只归面板。
2. 选中面板时取消任何在途的“聚焦 / 回到机位”相机动画：
   - 避免用户在相机动画还没结束时拖面板 XYZ，画面继续飞。
3. 保留面板 Gizmo 原有 S3.8/S3.21 相机守卫：
   - 拖拽期间冻结 OrbitControls 的 `update` 与相机位姿。
4. 面板位置输入补 `aria-label`，并明确坐标系：
   - 场景级面板 = 世界坐标；
   - 挂商品的面板 = 实例局部坐标；
   - 移动面板只改 `panels[].anchor`，不改相机。

### 实测

模型完全加载后，选中内容面板，修改 X：

```text
编辑前 camera [34.4406, 14.1174, -6.8653] target [13.4751, 1.0171, -2.8124]
编辑后 camera [34.4406, 14.1174, -6.8653] target [13.4751, 1.0171, -2.8124]
```

位置值从 `-2.5886` 变为 `-2.3386`，**camera/target 一位不差**，镜头不跟、不乱跑。

证据：`tests/data/composer-audit/verify-panel-camera.mjs`

---

## 4. 版本冲突：改成顶部 5 秒通知，不再常住横幅

### 改动

- 删除占布局高度的常驻 `Alert` 冲突横幅；
- 冲突发生时只在**顶部**弹一次通知：
  - 标题：`版本冲突：该场景已被他人更新`
  - 描述：服务端版本 vs 本地基线
  - 操作：`载入服务端版本`
  - **5 秒后强制销毁**（显式定时器，不完全依赖 AntD 自动关闭）；
- 工具栏保存状态保留一个很小的可点击 `版本冲突` 文本：
  - toast 消失后仍可点击载入服务端版本；
  - 不占额外布局空间。

### 实测

- 1.4s：顶部通知存在，页面无冲突 `Alert` 横幅；
- 6.2s：通知数量 `0`，正文不再包含冲突提示；
- 工具栏状态仍为 `版本冲突`，可点击恢复。

证据：`tests/data/composer-audit/conflict-toast-result.json`

---

## 5. 编辑器画质对齐官方 viewer26（不再降清晰度）

### 背景

`viewer26` 是展示端的官方 iframe 渲染器；编辑器不能直接把 iframe 换进来，因为 Gizmo、拾取、面板/标注都依赖可读写的 three 场景。因此做法是：**保留编辑器 three 内核，但把关键画质参数对齐 viewer26 默认值**。

### 改动

只在 `perfProfile='editor'` 路径生效：

| 参数 | 旧编辑器 | 现编辑器（对齐 viewer26） |
|---|---|---|
| toneMapping | ACESFilmic | **ACESFilmic（保留高光层次）** |
| post sharpness | 0.6 | **0.3（viewer26 默认）** |
| blurAmount | 0.12 | **0（源模型不加模糊）** |
| maxStdDev | √5 | **√8（Spark 默认，不裁大核）** |
| minAlpha | 0.008 | **0.5/255（Spark 默认，不裁弱 alpha）** |

兼容说明：

- 前台 Showroom 的 `quality` 档仍保留原有 0.6 增强，观众端观感不变；
- 编辑器不再用 `NoToneMapping` 的偏暗路径，恢复 ACES 高光层次；
- Spark 使用默认核/alpha，不再以“去噪”为名砍掉细节。

### 加载链路同步修复

同时修复了“海报出来、进度条不见”：

- 海报层 `zIndex=10`，加载指示器原来没有 `zIndex`，会被海报盖住；
- 现在检查器 `zIndex=15`、`flexDirection:column`；
- 加载卡增加半透明深色背景，文案明确显示 `步骤 1/4 · 初始化场景` 等阶段；
- 进度条、百分比、阶段提示在同一张卡内，海报不再遮挡；
- 加载完成仍用 500ms 海报淡出露出真实 3D，保持无缝衔接。

证据：`tests/data/composer-audit/verify-loading-ui.mjs`、`loading-progress.png`、`color-official-1680.png`

---

## 6. 这次没有做什么

按你的要求，明确不做：

- 多选 / 框选；
- 批量变换；
- 屏幕空间 pivot 手柄；
- 右键对象菜单。

本轮只做**编号展示收敛 + 面板 XYZ 镜头稳定 + 版本冲突提示收敛 + 现有操控路径性能提升**。

---

## 7. 质量门

| 项目 | 结果 |
|---|---|
| `tsc -b` | 0 错误 |
| scene-composer 单测 | 21 文件 / 254 用例通过 |
| 生产构建 | 成功 |
| 浏览器运行时异常 | 无（仅既有 AntD static message 警告） |
| 画布 01 胶囊 | 0 个 |
| 左栏编号 | 保留 |
| 编辑器画质 | ACES + sharpness 0.3 + blur 0 + Spark 默认核 |
| 面板 XYZ | camera/target 完全不变 |
| 冲突通知 | 5 秒后 0 条，无常驻横幅 |

---

## 8. 后续可考虑，但不属于本轮

- 8M 高斯的加载阶段细分 / LOD；
- 编辑器动态分辨率；
- 场景对象树的子标注层级；
- 深色主题。

---

## 9. 证据

- `tests/data/composer-audit/perf-before.json`（基线：拖动 8.2fps）
- `tests/data/composer-audit/perf-after.json`（官方画质下：拖动 rAF 29.6 / 实际渲染 ≈27.5fps）
- `tests/data/composer-audit/verify-no-pins.mjs`（`pins=0`，左栏 `01`）
- `tests/data/composer-audit/verify-panel-camera.mjs`（面板 X 改变，camera/target 不变）
- `tests/data/composer-audit/conflict-toast-result.json`（5 秒后通知 0 条，无冲突横幅）
- `tests/data/composer-audit/final-1680x950.png`
- `tests/data/composer-audit/final-1366x768.png`
