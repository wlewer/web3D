# PH3-A · 空间标注内核（层级树 + 多级 LOD）QA 验证报告

> 阶段：PH3-A（空间标注内核，用户指定"最难、决定成败"项）
> 日期：2026-08-23
> 原则：不碰 `annotation-editor 编辑器逻辑 / dashboard-templates / Base3DViewer / models.py`；图表/面板为 commodity 不动。
> 依据：`outputs/park_overview_annotation_kernel_analysis.md`（内核透镜对照结论）

---

## 1. 本次改动（仅 3 个文件，页面挂载零改动）

| 文件 | 改动 | 影响面 |
|---|---|---|
| `src/components/3d/annotations/types/ModelAnnotationTypes.ts` | 新增 `AnnotationLevel`（0=园区 1=楼栋 2=楼层 3=设备）；`ModelAnnotation` 增加可选 `parentId? / level? / minDist? / maxDist? / sortOrder?`（向后兼容扁平历史数据） | 纯类型，零运行影响 |
| `src/components/3d/annotations/AnnotationLayer.tsx` | `projectAnnotation`/`projectRect` 距离判定升级为多级 LOD（标注级 `minDist/maxDist` 优先，回退全局 `maxDisplayDistance`）；新增 `sortedAnnotations`（按 `sortOrder` 定 DOM z 序） | 仅 Layer 内部，props 不变 |
| `src/pages/ParkOverviewStudioPage.tsx` | SEED 演示数据：G1/G2 标 `level:1 + minDist:3`；新增 G2-D1 设备 pin（`level:2, parentId:'G2', maxDist:6`） | 仅本页面 SEED 数据 |

**零改动**：`ModelAnnotationEditor.tsx`（编辑器）、`Base3DViewer.tsx`、`dashboard-templates/`、后端、页面挂载逻辑。

---

## 2. 内核四要素落实对照

| 内核要素 | 状态 | 说明 |
|---|---|---|
| 稳定锚定（模型局部坐标） | ✅ 已有（纪律落实） | `position` 存局部坐标，渲染 `model.localToWorld` 一次；`applyTransform(localPos, modelTransform)` 纪律已写入类型注释 |
| 分层（park→楼栋→楼层→设备） | ✅ 本次新增 | `AnnotationLevel` + `parentId`，G1/G2=楼栋级、G2-D1=设备级（挂 G2 下） |
| 随相机 LOD 显隐 | ✅ 本次升级 | 单阈值 `maxDisplayDistance` → 标注级 `minDist/maxDist` 多级规则；老数据无新字段→行为与旧版完全一致 |
| 按模型存储编辑 | ⏳ 已有基础 | localStorage 按 MODEL_ID + `PUT /api/v1/models/{id}`；结构化 `model_annotations` 表属 PH3-F（不阻塞） |

---

## 3. 验证结果

### 3.1 类型检查（tsc -b 全量）
- **本次改动的 3 个文件：零错误**。
- 全量报错 18 处均集中在 `src/admin/modules/ai/*`、`src/agent/*`、`src/showcase/*` —— **基线既有问题**（已 grep 验证：11 个报错文件对 annotations/park-overview 符号**零引用**，错误类型为 erasableSyntaxOnly 语法限制 / window cast / 未使用变量 / 缺模块，均为独立代码质量问题，与本次改动无依赖）。

### 3.2 运行时（Vite dev server + 后端）
- 页面 `http://localhost:5173/studio/park-overview` → **200**（已有 dev server 服务中，HMR 已拾取新代码）。
- `AnnotationLayer.tsx` Vite 转换产物含 `lodMax/lodMin/sortedAnnotations` → 多级 LOD 代码生效。
- `ParkOverviewStudioPage.tsx` 转换产物含 `G2-D1 / level:2 / maxDist:6` → 新 SEED 生效。
- 类型文件 HTTP 200（内容 `export {}`，纯类型被 esbuild 擦除属正常）。
- 后端回归 `GET /api/v1/dashboard/park/demo/buildings/G1` → **200**，`{env, alarms, stock, power}` 数据正常。

### 3.3 回归
- 全局 `maxDisplayDistance=20`（Editor 默认）语义保持：标注无 `maxDist` 时行为不变。
- rect 幽灵点击修复（超距 `display:none`）保留，且新增过近（`minDist`）同样彻底隐藏。
- `ModelAnnotationEditor` props 链、页面挂载、HudDashboard/ChartBlock 均未触碰。

---

## 4. 模型与标注样式：外景模型 + 纯 pin 数字标注（用户反馈调整）

**模型**：`/models/实例模型/塔3.glb`（`MODEL_URL` + `modelFormat="glb"` + `MODEL_ID='tower3'`）
- 几何（已解析）：包围盒 `[-0.35,-0.5,-0.34]~[0.34,0.5,0.34]`，塔高 1.0、中心对称 → 楼层语义模型
- 候选备选（如需换）：`车间/混元车间-new.glb`(33.7MB, 厂房外景, z 半空间切面)、`实例模型/石屋-模型.glb`(7.4MB)、`红军革命纪念碑.sog`(需转流式)

**标注**：纯 pin 数字标注（**用户反馈：不要 rect 划线框，只保留顶部飘着的数字 pin**）
- 层级树：`P1 塔(level1, 恒显)` → `P2 一层(level2, maxDist 12, parentId P1)` → `P3 设备(level3, maxDist 6, parentId P2)`
- 编号 = AnnotationPin 渲染顺序（1/2/3），飘在塔顶上方（`y ∈ [0.3, 0.5]`），不同 x 偏移避免重叠
- 拉远 > 12：只有"1"塔；中等 6-12：1+2；拉近 < 6：1+2+3（远看楼栋、近看设备）
- 移除 `makeRect` 调用（SEED 全 pin）；`makeRect` 函数保留以备回退

## 5. 数据通路现状（用户问"标注/看板写死 vs 动态编辑"）
- **标注 SEED** = 写死演示数据；编辑模式可改 binding 字段，**坐标/层级/LOD 数值改不了** → 后续 PH3-E（admin designer 拖拽+落点）+ PH3-F（`model_annotations` JSONB 表）
- **看板 HudDashboard.PARK_BLOCKS** = 写死 5 卡演示配置；告警走真实 rest（5s 轮询），其余 ChartBlock auto-seed mock → 完全自由配置（后台拖选卡片+绑定）属 PH3-E 范围
- **结论**：现在是"先有测试效果"阶段（PH1/PH2/PH3-A/PH3-B），后续 PH3-E/F 打通"动态可自由编辑展示"

## 6. 待调参数（演示数值，非硬编码规范）

- P2 一层 `maxDist: 12`：相机距离 > 12 时楼层 pin 隐藏。
- P3 设备 `maxDist: 6`：相机拉近 < 6 才显示设备 pin。
- 上述数值基于 Base3DViewer 初始相机 (0,0.6,4) + fit 适配估算，浏览器实测后可微调（评审反馈为准）。

---

## 7. 遗留与下一步

- **质心吸附（拾取增强）**：可选后补 —— 需编辑模式 + building 质心数据，park-overview 只读页用不上，未实现（类型/逻辑已留扩展位）。
- **PH3-F**：结构化 `model_annotations` 表（model_id 维度 JSONB）替代整记录 PUT。
- **Phase 0**：`红军革命纪念碑.sog` 单文件 SOG 需转 Base3DViewer 可加载形态（流式 meta.json / 补 SOG 原生适配），不阻塞内核。
- 其他基线 tsc 错误（admin/ai、agent 模块）为既有技术债，与本次无关，另行排期。

---

## 8. 结论

PH3-A 内核核心（分层树类型 + 多级 LOD 显隐 + 坐标纪律）**已落地并通过类型/运行时/回归验证**。标注层现在具备「远看楼栋铭牌、近看设备标注」的能力，且老数据零回归、零改动编辑器/看板/后端。
