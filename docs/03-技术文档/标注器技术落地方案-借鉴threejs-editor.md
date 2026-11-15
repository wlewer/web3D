# 3D 高斯模型标注器 — 技术落地方案（借鉴 three.js Editor）

> 文档目标：给出一份**可靠、技术真实、可执行**的方案，把成熟的编辑器范式借用到咱们的高斯模型标注器上，
> 让"好的标注数据动态嵌入模型"成为对 3D 高斯模型最好的呈现方式。
> 仅做方案设计与规划，**不修改任何源码**（用户要求：先排查/规划，后确认再动）。

生成日期：2026-08-17
参考链接：
- https://threejs.org/editor/ （three.js 官方场景编辑器）
- https://z2586300277.github.io/threejs-editor/ （国内 fork：低代码 + AI 3D 编辑器，含标签/测量/内嵌网页/组件模板）

---

## 0. 一句话结论

**不要换 3D 引擎，也不要纯自研。** 咱们标注器早就把 3D 地基架在 `supersplat-viewer` 引擎上了（iframe + postMessage 拾取 + 原生 Pin 系统）。
真正该借鉴 three.js Editor 的，是它的**编辑器外壳范式**：场景树(Outliner) / 属性面板(Inspector) / 变换微操 / 序列化(JSON) / 撤销重做，
以及那个 fork 的**高价值标注原语**：标签编辑、三维测量、内嵌网页、组件模板。
把这些范式套在"标注层"上（而非 splat 体上），标注器即可快速成熟，且标注数据能**随模型动态嵌入任意展示场景**。

---

## 1. 两个参考编辑器的可借鉴点（对照映射）

### 1.1 three.js 官方编辑器（编辑器外壳范式）
| 能力 | 在编辑器里的形态 | 对咱们的借鉴 |
|---|---|---|
| **Outliner 场景树** | 左侧对象树，层级/折叠/选中 | 标注图层树：按 category 分组、折叠、搜索过滤、点击聚焦 |
| **Inspector 属性面板** | 选中对象→右侧编辑 position/rotation/scale/material | 选中标注→右侧编辑 title/text/color/size/可见/锁定/QC 字段 |
| **Transform Gizmo** | 平移/旋转/缩放手柄（T/R/G） | splat 不是 mesh，不能直接套；改用「点表面重定位 + 数值坐标微调」替代 |
| **Script 附着对象** | 给对象挂自定义脚本/数据 | 标注 = 挂在 model 节点上的自定义数据（即 metadata_json.annotations） |
| **Scene 序列化为 JSON** | 整个场景导出 .json | 标注工程 = 模型的 metadata_json.annotations（已具备） |
| **Undo/Redo** | Ctrl+Z / Ctrl+Shift+Z | 咱们已有 undo/redo 栈，需统一快捷键 + 边界保护 |
| **Add/Library 模板** | 添加预设对象 | 标注类型预设模板（pin/text/measure/shape 默认值） |

### 1.2 国内 fork（z2586300277）额外可借鉴
| 能力 | 形态 | 对咱们的直接映射 |
|---|---|---|
| **标签编辑** | 给 3D 对象挂标签/文字说明 | 咱们的 `text` 类型 + `title`/`description`/`richContent` |
| **三维测量** | 两点测距、显示数值 | 咱们的 `measure` 类型（**当前缺距离计算，需补**） |
| **内嵌网页** | 标注里嵌 URL/iframe | 咱们的 `links`/`image` 字段 → 弹窗内嵌链接/图片 |
| **组件系统 + 配置案例** | 场景存为 JSON 模板可复用 | 标注**类型模板**（DEFAULT_TOOL_DEFAULTS 正式化） |
| **自定义操作和事件** | 快捷键/事件系统 | 键盘微调（Q/W/E/A/S/D 轴移、Shift+X 旋转 90°）→ 标注锚点微调 |
| **AI-3D 编辑器** | 自然语言生成场景 | 后续可接 DeepSeek/Qwen 生成标注建议（非本期） |

> 关键认知：**fork 证实"标签 + 测量 + 内嵌 + 模板"是高频刚需**，而这些咱们 schema 里已有雏形，只需落地。

---

## 2. 咱们现状与缺口（基于真实代码核对）

### 2.1 已有的地基（保留，不要动）
- **渲染/拾取**：`src/supersplat-viewer/src/index.ts` 的 `doPick`（484–531 行）+ `collision.queryRay` + 包围盒 fallback；发 `pick:result`/`pick:error`。
- **原生 Pin 渲染**：`src/supersplat-viewer/src/annotations.ts` 的 `Annotations` 类，`syncFromData(list)` 全量重建标注，`_build` 用 PlayCanvas Entity 做世界坐标锚定 + 背面遮挡。
- **桥接协议**：`index.ts:551` 的 `window.addEventListener('message')` 已处理 `pick` / `annotation:sync` / `focus` / `worldToScreen` / `background` / `decoration`。
- **React 业务层**：`src/web-frontend/src/pages/Annotation/AnnotationEditorPage.tsx`
  - 类型 `AnnotationType = 'pin' | 'text' | 'measure' | 'shape'`（41 行）
  - 工具默认值 `DEFAULT_TOOL_DEFAULTS`（75–80 行）
  - undo/redo 栈（322–323 行，476–492 行）
  - 保存：PUT `/models/{id}` 写入 `metadata_json.annotations`（723–768 行）
  - QC 字段已定义：category/severity/status/owner/dueDate/priority/tags（739–740 行）

### 2.2 真实缺口（导致"不成熟"的根因）
1. **拾取失败当成功**：`doPick` 在相机未就绪时返回 `[0,0,0]`（`index.ts:501–504`），点击空/无碰撞数据时落到包围盒或相机近平面（`522–524`）→ 标注跑到原点/贴不准表面。
2. **React 1.5s 原点兜底**：拾取无回时直接在原点建标注（约 610 行 `setTimeout`），掩盖上面的问题 → 体验"标注乱跑"。
3. **桥接是 fork 层**：`index.ts:400` 注释"引擎之前完全没有任何 postMessage handler"——是给上游 viewer 加的定制层，需隔离维护。
4. **两套 annotation 组件重复**：`components/annotation`（当前，引擎原生）与 `components/3d/annotations`（旧 DOM overlay Pin），双份维护。
5. **`measure` 类型只有字段、没有距离计算**：`measureValue` 存了但无"两点拾取→算距"流程。
6. **Inspector 未结构化**：属性编辑散在面板，未形成"选中即编辑"的稳定 schema 驱动表单。
7. **动态嵌入未闭环**：gallery/showcase 用的是同一引擎，但加载模型时**没有下发 `annotation:sync`**，标注只在编辑器里可见、展示页不显示。

---

## 3. 总体架构（贴地设计）

```
┌─────────────────────────────────────────────────────────────┐
│  React 标注编辑器 (AnnotationEditorPage)  —— 借鉴编辑器外壳     │
│  ┌──────────┬───────────────────────────┬──────────────────┐  │
│  │ Outliner │     3D 画布 (iframe)        │   Inspector      │  │
│  │ 标注树    │  supersplat-viewer 引擎     │   属性/QC/媒体    │  │
│  │ 分组/搜索 │  (splat 渲染 + 原生 Pin)    │   表单( schema驱动)│  │
│  └──────────┴───────────────────────────┴──────────────────┘  │
│  工具条(pin/text/measure/shape) | 撤销/重做 | 模板库 | 保存     │
│  状态: annotations[] + undo/redo + selectedIds  (单一数据源)    │
└───────────────────────────┬─────────────────────────────────┘
                            │ postMessage 桥接 (typed)
        ┌───────────────────┼───────────────────────────┐
        │  pick → doPick(collision.queryRay)             │
        │  annotation:sync → syncFromData(list)          │
        │  focus → 相机聚焦某标注                          │
        └───────────────────────────────────────────────┘
                            │
        ┌───────────────────┴───────────────────────────┐
        │  supersplat-viewer 引擎 (iframe)               │
        │  - splat/网格渲染 + orbit 相机                  │
        │  - 原生 Pin 渲染(世界锚定 + 遮挡)               │
        │  - 拾取collision                               │
        └───────────────────────────────────────────────┘
                            │
        ┌───────────────────┴───────────────────────────┐
        │  模型 = 数据载体 (gaussian .ply/.splat/.spz)     │
        │  metadata_json.annotations = 动态嵌入的标注数据  │ ◀── 关键
        │  (同一模型在 gallery/showcase 加载时下发同步)     │
        └───────────────────────────────────────────────┘
```

**动态嵌入的核心**：标注数据不再属于"编辑器"，而属于"模型"。模型文件/元数据中携带 `annotations`，
任何使用同引擎的展示页（gallery、showcase、分享页）加载模型即 `annotation:sync`，Pin 自动浮现。
这才是"对 3D 高斯模型最好的呈现"。

---

## 4. 分阶段可执行方案

### 阶段 0 — 先让地基可靠（必做，最小改动，低风险）
**目标：消除"标注乱跑"，让拾取可信。**

- **0.1 修 `doPick` 兜底**（文件 `src/supersplat-viewer/src/index.ts:501–524`）
  把"无命中→返回原点成功"改为"无命中→返回 `pick:error`"。区分真命中与包围盒命中：
  ```ts
  // 现状（错）：无命中也回 pick:result:[0,0,0]
  // 改为：
  if (!from || !to || from.x === undefined) {
    window.parent.postMessage({ type: 'pick:error', message: 'camera not ready' }, '*');
    return;
  }
  // ... collision 命中 → pick:result(+flag surface:true)
  // 包围盒 fallback 命中 → pick:result(+flag surface:false, hint:'bounding box')
  // 两者皆无 → pick:error（不再回原点）
  ```
- **0.2 去掉 React 1.5s 原点兜底**（`AnnotationEditorPage.tsx` 约 610 行）：
  改为只在收到显式 `pick:result` 时建标注；超时/错误则提示用户"未命中表面，请对准模型"。
- **0.3 收敛两套组件**：删除旧 `components/3d/annotations`（DOM overlay Pin），统一用引擎原生 `components/annotation`。
- **0.4 桥接协议类型化**：新建 `src/web-frontend/src/pages/Annotation/engineBridge.ts`，
  集中定义 `pick` / `pick:result` / `pick:error` / `annotation:sync` / `focus` 的消息契约（TS 类型 + 收发函数），隔离 fork 维护负担。
- **验收**：点空/点背景不再生成原点标注；无碰撞模型提示而非乱放；控制台无"pick 失败"刷屏。

### 阶段 1 — 借鉴编辑器外壳（Outliner + Inspector + 快捷键）
**目标：编辑体验对齐专业编辑器。**

- **1.1 Outliner 标注树**（左侧）
  - 数据：由 `annotations[]` 派生，按 `category` 分组（已有 category 字段）。
  - 功能：折叠/展开、搜索过滤（已有 `searchQuery`）、点击树项 → 发 `focus` 给引擎聚焦 + 选中。
  - 借鉴：`three.js` Outliner 的"分组 + 选中联动"。
- **1.2 Inspector 属性面板**（右侧，schema 驱动）
  - 选中标注即渲染结构化表单：基础(title/text/color/size/opacity/visible/locked) + 媒体(image/images/links/richContent) + QC(category/severity/status/owner/dueDate/priority/tags)。
  - 借鉴：`three.js` Inspector 的"选中对象→编辑其全部属性"。
- **1.3 键盘微操**（替代 mesh Gizmo）
  - splat 无 mesh 变换手柄，改用：**点表面重定位**（重新 pick）+ 数值坐标编辑 + 借鉴 fork 的 `Q/W/E/A/S/D` 轴移微调、`Shift+X/Y/Z` 90° 旋转（作用于标注朝向/引线）。
  - 统一快捷键：`Ctrl+Z` 撤销、`Ctrl+Shift+Z`/`Ctrl+Y` 重做（已有栈，绑定全局键）。
- **验收**：树↔画布↔属性面板三者选中态一致；改属性实时反映到 Pin；快捷键生效。

### 阶段 2 — 动态嵌入闭环（核心交付）
**目标：标注随模型在任意展示页浮现。**

- **2.1 版本化标注 Schema**
  在 `metadata_json.annotations[]` 每个元素加 `$schema` / `version` 字段，定义稳定结构（见第 5 节）。
- **2.2 展示页下发同步**
  - gallery / showcase / 分享页加载模型时，读取 `metadata_json.annotations`，向引擎发 `annotation:sync`（引擎 `syncFromData` 已支持）。
  - 展示态默认只读（不进入 `pick` 模式），点击 Pin 弹 tooltip（引擎原生已支持 `annotation.activate`）。
- **2.3 导出/导入侧车文件**
  - 导出 `.annotations.json` 侧车（与模型解耦，便于分享/版本管理）；导入时 merge 到当前 `annotations[]`。
  - 借鉴 fork「场景 JSON 模板」思路，但粒度细化到"标注集"。
- **验收**：在 gallery 点开一个已标注模型，Pin 自动显示；编辑器中新增标注→保存→gallery 刷新即见。

### 阶段 3 — 补齐高价值标注原语（对齐 fork 刚需）
- **3.1 测量距离（measure）**：两点拾取流程（第一次 pick 设起点，第二次 pick 设终点），React 端用欧氏距离算 `measureValue`，`measureUnit` 单位换算（cm/m/mm）。引擎 `pick` 已返回世界坐标，无需改引擎。
- **3.2 富文本标签（text）**：`richContent` 支持简单 HTML/markdown 渲染到 tooltip；借鉴 fork「标签编辑」。
- **3.3 内嵌网页/媒体（links/image）**：Pin tooltip 内嵌链接与图片预览；借鉴 fork「内嵌网页」。
- **3.4 标注类型模板库**：把 `DEFAULT_TOOL_DEFAULTS` 升级为可保存/加载的"标注模板"（如"设备点检""缺陷标红""尺寸标注"），借鉴 fork「配置案例」。
- **验收**：measure 显示正确距离；text 富文本渲染；link/image 在弹窗内可点可看；模板一键套用。

### 阶段 4 — 可靠性硬化
- **4.1 碰撞保证**：上传/转换模型时确保生成 collision（体素/网格），否则拾取退化到包围盒并提示"精度受限"。
- **4.2 坐标校验**：`annotation:sync` 前校验 `position` 为合法 `[number,number,number]`，过滤 NaN/Infinity。
- **4.3 离线/导入导出测试**：侧车 JSON 往返一致性测试。
- **4.4 自动化验证**：参考 `web3d-testing` 技能，给 `doPick` 修复与 `syncFromData` 加单测（mock collision）。
- **验收**：异常模型不崩；坏数据被过滤；导入导出无损。

---

## 5. 标注数据 Schema（动态嵌入核心）

存于 `models.metadata_json.annotations[]`，版本化：

```ts
interface AnnotationV1 {
  $schema: 'web3d.annotation/v1';
  id: string;                 // uuid
  type: 'pin' | 'text' | 'measure' | 'shape';
  position: [number, number, number];   // 世界坐标（引擎原生锚定）
  // 显示
  title: string;
  description?: string;
  color?: string; size?: number; opacity?: number;
  animation?: 'pulse' | 'none'; shadow?: boolean;
  strokeColor?: string; strokeWidth?: number;
  visible?: boolean; locked?: boolean; order?: number;
  icon?: string; number?: number;
  // 媒体（对齐 fork 内嵌网页/图片）
  image?: string; images?: string[];
  links?: { label: string; url: string }[];
  richContent?: string;       // 简单 HTML/markdown
  // 质控工作流（QC）
  category?: string; severity?: 'low'|'mid'|'high';
  status?: 'open'|'doing'|'done'; owner?: string;
  dueDate?: string; priority?: number; tags?: string[];
  // 测量
  points?: [number,number,number][];  // measure: 起止点
  measureValue?: number; measureUnit?: 'mm'|'cm'|'m';
  quantity?: number; rating?: number; standardValue?: number;
  // 装饰
  decorBg?: string; decorLeader?: string; decorBorder?: string;
  decorRadius?: number; decorFontSize?: number; decorIcon?: string;
  createdAt: string; updatedAt: string;
}
```

> **引擎侧待补**：`annotations.ts` 的 `syncFromData`/`_build` 目前只读 `position/title/text`，
> 需扩展为读取上述 `color/size/visible/type` 等字段（小改动，`_build` 内赋值即可），
> 否则新字段保存了也不在画布上呈现。**这是阶段 2 的硬依赖。**

---

## 6. 风险与验收总表

| 项 | 风险 | 缓解 |
|---|---|---|
| doPick 改 error 语义 | React 超时兜底移除后，拾取失败需有 UI 提示 | 0.2 配套提示文案 + 重试引导 |
| 引擎 _build 扩展 | 改 supersplat-viewer fork，追上游有负担 | 阶段 0.4 类型化桥接隔离；改动集中、可回滚 |
| 动态嵌入性能 | 标注过多时 syncFromData 全量重建卡顿 | 分批同步 / 增量更新（后续优化，先全量跑通） |
| 坐标系不一致 | 编辑器与 gallery 相机/单位不同导致 Pin 偏移 | 统一世界坐标 + 单位；4.2 坐标校验 |
| 数据兼容性 | 旧标注缺新字段 | Schema 带 version，读取时做字段默认值回填 |

**阶段完成判据**：阶段 0 解决"标注乱跑"（最高优先）；阶段 2 打通"模型携带标注、展示页浮现"（核心卖点）。

---

## 7. 任务清单（供确认后执行）

- [ ] 阶段0：修 `doPick` 兜底为 `pick:error`，区分 surface/bbox 命中
- [ ] 阶段0：移除 React 1.5s 原点兜底，改为显式结果驱动
- [ ] 阶段0：删除旧 `components/3d/annotations`，统一引擎原生
- [ ] 阶段0：新建 `engineBridge.ts` 类型化桥接
- [ ] 阶段1：Outliner 标注树（分组/搜索/聚焦联动）
- [ ] 阶段1：Inspector schema 驱动属性表单
- [ ] 阶段1：键盘微操 + 撤销/重做全局快捷键
- [ ] 阶段2：版本化 Schema + 引擎 `_build` 读扩展字段
- [ ] 阶段2：gallery/showcase 加载模型下发 `annotation:sync`
- [ ] 阶段2：侧车 `.annotations.json` 导入/导出
- [ ] 阶段3：measure 两点测距 + text 富文本 + links/image 内嵌 + 模板库
- [ ] 阶段4：碰撞保证 + 坐标校验 + 单测

---

## 8. 结论重申

你直觉对了一半：**"站在成熟可靠工具肩膀上"是对的，但对象应是轻量的 `supersplat-viewer` 引擎（咱们已在用），而非完整的 `supersplat` 编辑器（无标注原语、框架更重）。**
three.js Editor 与那个 fork 真正值得"借"的是**编辑器外壳范式 + 标签/测量/内嵌/模板这些高频标注原语**，
套在咱们已有的引擎原生 Pin 系统之上，并用"标注数据属于模型"的架构实现动态嵌入——
这就是对 3D 高斯模型最好的呈现方式，且完全可执行、风险可控。

下一步建议：先只做**阶段 0**（最小改动、低风险），跑通后你确认，再推进阶段 1–2（核心卖点）。
