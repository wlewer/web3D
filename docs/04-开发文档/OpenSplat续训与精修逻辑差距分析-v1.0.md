# OpenSplat 续训与精修逻辑差距分析（v1.0）

> 分析日期：2026-08-10
> 分析人：CodeBuddy
> 目的：梳理断点续训 / 迭代精修的真实逻辑与当前实现之间的差距，明确哪些功能真没达到 openSplat 要求、哪些是操作未测出。

---

## 一、当前已正确实现的逻辑（真达到要求）

### ✅ 真续训条件判定（后端 resume-resources）
源码实证于 `opensplat.cpp:114/125/139` + `colmap.cpp:23-25` + `input_data.cpp:36-43`：
- **Checkpoint-Resume（真续训）**：合格 PLY（行1 ply / 行2 binary_little_endian / 行3 iteration N≥1）+ 完整 COLMAP（database.db>1MB + sparse/0 三件套 + images/ 非空）
- **COLMAP-Resume（复用 SfM，非续训）**：仅完整 COLMAP，训练从 step=1
- **不可续训**：COLMAP 残缺 → Model 构造阶段 throw

判定代码（`experimental.py:2862-2907`）已正确分类，返回 `resume_mode` / `resume_mode_label`。

### ✅ 续训 uid 格式统一（v2.55 修复）
初训 store key = `opensplat_{uid}`，续训现已统一为 `store_uid = f'opensplat_{uid}'`，前端轮询 key 匹配。

### ✅ 阶段标记持久化（v2.32 _write_stage_marker）
`models/opensplat/_stage_{uid}.json` 指针式索引，断电可秒级判定。

### ✅ train_pipeline 精修步数陷阱修复（陷阱 A/B）
`effective_iters = source_step + refine_iters` 作为 `--iters`，避免 lr 钳到 lrFinal 空转。

---

## 二、当前逻辑缺陷（真没达到 openSplat 要求）

### ❌ 缺陷 1：进度条阶段是"假"的（硬编码百分比）
**位置**：`OpenSplatPage.tsx:2291-2308` PHASES 定义

```typescript
const PHASES = [
  { key: 'colmap_feature', range: [5, 12] },   // 假
  { key: 'colmap_matcher', range: [12, 20] },  // 假
  { key: 'colmap_mapper', range: [20, 25] },   // 假
  { key: 'opensplat', range: [25, 100] },      // 假
];
```

**问题**：
1. COLMAP 是独立 Docker 子进程（`train_pipeline.py` 先跑 feature→matcher→mapper），耗时占比**不固定**——小图集几秒、大图集几分钟，不可能是固定的 5~25%。
2. **续训跳过 COLMAP** → 前端仍从 25% 开始显示，但真实 step=0/7000 → 进度条显示 25% 但实际在 step 0 → **严重不一致**。
3. 后端 `_tail_opensplat_progress` 已返回 `phase='colmap:exhaustive_matcher'` 字段，但前端 `getPhaseStatus` **完全没用这个字段**，只用百分比硬推断。

**正确做法**：
- 阶段判定应基于后端返回的 `phase` 字段（real openSplat 阶段），而非前端百分比猜测
- 续训时 COLMAP 三阶段应直接标记为 `done`（已跳过），进度从 opensplat 训练阶段开始

### ❌ 缺陷 2：续训后进度条 0% 但实际在 step N
**位置**：`experimental.py:1119` `progress: 0`

**问题**：续训 Checkpoint-Resume 时：
- 后端 `step_label = f'{ckpt_step}/{iters}'`（如 `5600/7000`）
- 但 `progress` 初始化为 `0`
- 轮询从日志解析真实 step → 日志显示 `step=5601/7000` → 前端算 `5601/7000=80%`
- **过渡期**：续训启动后到首次日志输出前，前端显示 0%，用户以为卡住

**正确做法**：续训启动时 `progress` 应初始化为 `ckpt_step/iters*100`（如 80%），而非 0。

### ❌ 缺陷 3：续训选择器没显示"真续训 vs 复用SfM"标签
**位置**：`OpenSplatPage.tsx:2190-2230` renderResumeCard

**问题**：`resume-resources` 返回 `resume_mode_label`（真续训(Checkpoint) / 复用SfM(非续训) / 仅可抢救），但前端弹窗**只显示状态、PLY 数量、百分比**，没显示这个关键分类。

用户选了 `e4f2440c`（仅 COLMAP，复用SfM）以为是真续训，实际训练从 step=1 重来 → 浪费时间。

**正确做法**：弹窗明确标注「真续训(从 N+1 步继续)」vs「复用SfM(从 0 重训)」。

### ❌ 缺陷 4：精修轮次进度没有独立展示
**位置**：`OpenSplatPage.tsx` refine 逻辑

**问题**：迭代精修（refine）时 `progress` 被精修进度覆盖，与训练阶段混淆。用户说的"精度条有阶段"指的是精修的多轮次（每轮有 iters/gaussians/ssim），但进度条没有区分"初训阶段"和"精修轮次"。

**正确做法**：精修时进度条应显示「第 X/Y 轮 · step A/B」，而非与 COLMAP 阶段混在一起。

### ❌ 缺陷 5：LIVE_WINDOW=300s 太短
**位置**：`experimental.py:813` `_LIVE_WINDOW = 300`

**问题**：CPU 训练 COLMAP 阶段可能 >5 分钟无新日志（大图集 feature_extractor），误判 failed → 前端弹"训练失败"。

**正确做法**：COLMAP 阶段 LIVE_WINDOW 应更长（如 1800s），或基于 phase 动态调整。

---

## 三、环境考虑不周全的点

| 问题 | 影响 | 优先级 |
|:---|:---|:---|
| 续训前未检查同 uid 已有 running 容器 | CPU 争抢 / 重复训练 | P0（v2.55 已加清理） |
| LIVE_WINDOW 固定 300s | COLMAP 大图集误判 failed | P1 |
| 后端重启后 task_store 清空，轮询 404 | 前端误判 TASK_LOST | P0（v2.54 Docker 兜底已修） |
| 前端 uid 格式不匹配 | 续训 0% 卡住 | P0（v2.55 已修） |
| 进度条阶段硬编码 | 显示与实际不符 | P1 |

---

## 四、修复优先级建议

### P0（立即修，影响可用性）
1. ✅ 续训 uid 格式统一（v2.55 已完成）
2. ✅ 续训前清理僵尸容器（v2.55 已完成）
3. 🔲 续训启动 progress 初始化为 ckpt_step/iters%（避免 0% 假象）
4. 🔲 续训选择器显示真续训/复用SfM 标签

### P1（影响准确性）
5. 🔲 进度条阶段基于后端 phase 字段（去掉硬编码百分比）
6. 🔲 LIVE_WINDOW 按 phase 动态调整
7. 🔲 精修轮次进度独立展示

### P2（体验优化）
8. 🔲 续训完成后自动刷新选择器
9. 🔲 COLMAP 阶段实时显示当前子步骤（feature/matcher/mapper）

---

## 五、结论

| 功能 | 状态 | 说明 |
|:---|:---|:---|
| 真续训条件判定 | ✅ 真达到 | 源码实证，分类正确 |
| 续训 uid 匹配 | ✅ 已修复 | v2.55 |
| 进度条阶段显示 | ❌ 假 | 硬编码百分比，与实际不符 |
| 续训进度初始化 | ❌ 假 | 0% 假象 |
| 续训模式标签 | ❌ 缺失 | 用户不知道选的是真续训还是复用SfM |
| 精修轮次展示 | ❌ 缺失 | 与训练阶段混淆 |
| LIVE_WINDOW | ❌ 太短 | COLMAP 大图集误判 |

**核心结论**：续训/精修的**底层逻辑（条件判定、步数计算、PLY 校验）真达到 openSplat 要求**，但**前端展示层（进度条、标签、阶段同步）是假的**——这是"环境老出现没考虑周全"的根因。
