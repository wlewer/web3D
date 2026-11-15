# park_overview_full_design.md「空间标注内核」节 对照分析

> 透镜：用户指定——**最难、决定成败的是空间标注内核（稳定锚定 + 分层 + LOD + 按模型存储），不是图表/面板**。
> 本文只评估该文档（154–178 行）对我们内核工作的**真实增益**，并标注仍需规避的冲突。
> 核对基准：我们当前已验收 PH1/PH2/PH3-B，代码状态见各节"现状"。

---

## 1. 一句话结论

**有帮助，但仅限于"内核的数据模型与规则层"**——它补上了我们两个真缺口（层级树、多级 LOD），并明确了坐标存储纪律。
**但它没有实现代码**（无树渲染、无拾取吸附、无迁移脚本），且文档其余 Phase 1/2/3 仍与我们已验收的 PH1/PH3-B 重叠、ChartBlock 抽取仍违反硬约束。
→ **采纳它的内核提案，否决它的阶段重排与 ChartBlock 抽取。**

---

## 2. 文档内核节（154–178）到底给了什么

- **"为什么难"（158–164）**：6 条——3DGS 无干净表面、无 Scene Graph、坐标帧一致性、遮挡/深度、格式耦合、iframe 不可标注。✅ 这 6 条准确，且与我们踩过的坑一致（SOG 单文件走 iframe 即黑盒、Base3DViewer 才能标注）。
- **"攻坚方案"（166–173）**：
  1. 统一 Base3DViewer + Spark（标注类禁用 iframe）—— 我们已遵守。
  2. **坐标存储规范**：`pos` 存模型局部坐标，渲染 `worldPos = applyTransform(localPos, modelTransform)`，后台改朝向标注自动跟随。
  3. **层级数据模型 `AnnotationNode`**：`{ id, modelId, parentId, level, pos, type, label, binding, minDist, maxDist, sortOrder }`，park→building→floor→device 逐级 parent。
  4. **LOD 显隐**：按 `camera.distance` 与 `level/minDist/maxDist` 决定显示哪一层（远看楼栋、近看设备）。
  5. **拾取增强**：splat 用 `pickPoint` 近似 + 吸附到最近 `building` 质心。
  6. **后台按模型存储**：`model_annotations` 表（model_id 维度）；admin 编辑元数据/绑定，坐标由 Studio 点击落点回写。

---

## 3. 文档内核提案 vs 我们现状（逐条核对）

| 文档内核提案 | 我们现状 | 判定 |
|---|---|---|
| 统一 Base3DViewer + Spark（禁 iframe） | PH1 起即用 Base3DViewer 暴露 `AnnotationViewerHandle` | ✅ 已有 |
| `pos` 存局部坐标 + modelTransform 联动 | `AnnotationLayer` 渲染期用 `getModel()` 做 localToWorld，**但无"存局部"的显式纪律/类型约束** | ⚠️ 机制有、纪律缺 |
| `AnnotationNode` 层级树（parentId/level） | `ModelAnnotation` **扁平**，无 parentId/level/tree（已 grep 确认 types:26） | 🆕 **真缺口** |
| 多级 LOD（level/minDist/maxDist） | `AnnotationLayer` 仅单阈值 `maxDisplayDistance`（已 grep 确认） | 🆕 **真缺口** |
| 拾取吸附到 building 质心 | 仅有 `pickPoint` 近似，无质心吸附 | 🆕 新增强点 |
| `model_annotations` 表（model_id 维度） | 现用 `localStorage` 按 `MODEL_ID` + `PUT /api/v1/models/{id}` 整记录 | ⚠️ 可优化，非阻塞 |

**结论**：文档在内核上补了 **2 个结构性缺口（层级树、多级 LOD）** + **1 个纪律澄清（存局部坐标）** + **1 个增强点（质心吸附）**。其余（Base3DViewer 统一、按模型存储理念）我们已具备。

---

## 4. 它能帮上忙的 3 个真增量（建议吸收）

1. **层级树 `AnnotationNode`**：把扁平 `ModelAnnotation` 升级为带 `parentId/level` 的树。这是所有"park→楼栋→楼层→设备"导航的底座，我们目前完全没有。
2. **多级 LOD**：把单 `maxDisplayDistance` 升级为 `level + minDist/maxDist` 规则，远看楼栋铭牌、近看设备标注。和我们现有距离淡出一脉相承，是平滑演进。
3. **坐标存储纪律**：明确"`pos` 一律存模型局部坐标 + 随 modelTransform 联动"，避免后台纠正模型朝向后标注漂移。把现有 localToWorld 机制上升为存储规范。

---

## 5. 它帮不上的（不要误以为照做就完事）

- **无实现**：树怎么渲染、`AnnotationLayer` 怎么消费 `parentId`、质心吸附怎么算——文档只给字段，没给代码。这部分得我们自己设计（且必须守住"不碰 Base3DViewer/annotation-editor/dashboard-templates"硬约束）。
- **拾取吸附**需预存 building 质心，涉及模型空间预处理，文档未给方法。
- **`model_annotations` 表**需新后端 + 迁移，属于 PH3-F（JSONB 持久化）范畴，非内核阻断项。

---

## 6. 仍需规避的冲突（与内核无关，但别踩）

- **Phase 1/2/3 重排**：≈ 我们已验收的 PH1/PH3-B +（左栏图表）。照做=返工。→ 跳过已完成项。
- **ChartBlock 抽取（方案 A）**：把 `ChartBlock` 挪公共目录 → 违反"dashboard-templates 不动"硬约束，且与我们已落地的直接 import 冲突。→ **否决**，保留 `import ChartBlock from '../../../admin/modules/dashboard-templates/...'`。
- **右栏双实现**：他要新建 4 张定制卡，我们 PH3-B 已有 `HudDashboard`。→ 保留我们的、扩展 `PARK_BLOCKS`。

---

## 7. 据此收敛的 PH3-A 内核范围（最小偏差、不碰禁区）

在现有 `AnnotationViewerHandle` 硬契约之上，只做内核增量，**图表/面板一律不动（commodity 已就绪）**：

1. **类型层**：`ModelAnnotationTypes.ts` 增加 `AnnotationNode`（`parentId/level/minDist/maxDist/sortOrder`），`ModelAnnotation` 增加可选 `parentId?/level?`（向后兼容，扁平数据仍可渲染）。
2. **LOD 层**：`AnnotationLayer` 将单 `maxDisplayDistance` 升级为"按 `level` + `minDist/maxDist` 决策显隐"，旧单阈值作为 `level=0` 退化兼容。
3. **坐标纪律**：渲染期统一 `worldPos = applyTransform(localPos, modelTransform)`；若 `modelTransform` 后端未下发则用 identity（不阻塞）。
4. **拾取增强（可选）**：`pickPoint` 落点后吸附最近 `level=building` 节点质心（需先有质心数据，可后补）。
5. **不涉及**：图表、面板、Phase 重排、ChartBlock 抽取、后台表（留待 PH3-F）。

**验收**：标注可分层显示（远楼栋近设备）、模型换朝向标注不漂、现有红框/文字标注零回归。

> 注：内核是**格式无关的**（靠 `AnnotationViewerHandle` 解耦）。先在当前能原生加载的模型（butterfly/GLB）上把内核跑通；`红军革命纪念碑.sog` 等单文件 SOG 需先转成 Base3DViewer 可加载形态（流式 meta.json 或补 SOG 原生适配），那是 Phase 0 模型底座问题，不阻塞内核开发。
