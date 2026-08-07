# OpenSplat 迭代精修 UI 设计 v1.0

> 设计日期：2026-08-07
> 基于页面：`src/web-frontend/src/admin/modules/opensplat/OpenSplatPage.tsx`
> 目标：在现有「3D高斯生成」页面的"预览结果"阶段，无缝嵌入**迭代精修操控面板**，
> 让用户在训练完成后能一键触发多轮 resume 精修，体验符合"链式累积提升"的技术逻辑。

---

## 一、现有界面结构（基线）

### 1.1 当前三步流程

```
┌─────────────────────────────────────────────────────┐
│  ① 上传输入  │  ② 高斯训练 CPU  │  ③ 预览结果       │
├──────────┬──────────────────────────┬────────────────┤
│ 输入与配置│                          │ 高斯模型预览   │
│ ┌──────┐ │                          │ ┌────────────┐ │
│ │上传区│ │   [开始生成高斯泼溅]      │ │            │ │
│ │图片/ │ │                          │ │ 3D 预览    │ │
│ │视频  │ │                          │ │ (Universal │ │
│ └──────┘ │                          │ │ GaussianV3)│ │
│          │                          │ │            │ │
│          │                          │ └────────────┘ │
└──────────┴──────────────────────────┴────────────────┘
```

### 1.2 关键现状（源码实证）

- **完成状态**：`status === 'completed'` 时右侧显示 `UniversalGaussianCardV3` 预览 PLY 模型
- **无精修入口**：训练完成后只有"重置"按钮，无法基于当前结果继续精修
- **已有数据**：`taskId`（uid）、`resultUrl`（PLY URL）、`device`（cpu/gpu）、`trainIters`（迭代次数）
- **缺失数据**：source_step（初训实际步数，需从后端返回或 PLY header 解析）

---

## 二、UI 设计方案：精修操控面板

### 2.1 核心设计原则

1. **不破坏现有流程**：精修是"预览结果"阶段的**增强**，不是新步骤
2. **链式累积**：每轮精修基于上一轮结果，支持多轮（I → II → III…）
3. **参数透明**：用户能看到每轮精修用了什么参数、效果如何
4. **状态清晰**： idle / refining / refined / error 四态明确

### 2.2 界面布局变更

#### 变更点总览

| 区域 | 变更 | 说明 |
|------|------|------|
| 步骤条 | ③ 拆分为 ③a + ③b | ③a=预览结果, ③b=迭代精修（新增） |
| 右侧预览卡 | 底部追加"精修操作栏" | 精修按钮 + 参数 + 历史 |
| 左侧配置卡 | 训练完成后变为"精修参数面板" | 复用同一区域，切换内容 |
| 新增 | 精修历史时间线 | 显示多轮精修记录 |

#### 完整布局（训练完成后）

```
┌─────────────────────────────────────────────────────────────┐
│  ① 上传输入 ✓ │  ② 高斯训练 CPU ✓  │  ③ 预览结果 ●  │ ④ 精修  │
├────────────┬───────────────────────────┬────────────────────┤
│            │                           │  📦 高斯模型预览    │
│  精修参数  │                           │  ┌────────────────┐ │
│  ┌───────┐ │                           │  │                │ │
│  │本轮   │ │                           │  │  3D 预览       │ │
│  │迭代   │ │  （左侧区域复用为精修     │  │  (不变)         │ │
│  │[5000] │ │   参数面板）              │  │                │ │
│  └───────┘ │                           │  ├────────────────┤ │
│  ────────  │                           │  │ ⚡ 精修操作栏   │ │
│  精修强度: │                           │  │ [开始精修] [对比]│ │
│  ○ 轻度   │                           │  │ 进度: ████████░ │ │
│  ● 标准   │                           │  └────────────────┘ │
│  ○ 深度   │                           │                     │
│  ────────  │                           │  📜 精修历史        │
│  SSIM权重: │                           │  ┌────────────────┐ │
│  [0.3]    │                           │  │ #1 精修 ✓ 5000步│ │
│            │                           │  │ #2 精修 ✓ 5000步│ │
│  [⚡ 开始  │                           │  └────────────────┘ │
│   精修]    │                           │                     │
│            │                           │                     │
│  ────────  │                           │                     │
│  精修历史  │                           │                     │
│  #1 初训   │                           │                     │
│   7000步 ✓ │                           │                     │
│  #2 精修I  │                           │                     │
│   5000步 ● │                           │                     │
└────────────┴───────────────────────────┴─────────────────────┘
```

---

## 三、详细组件设计

### 3.1 步骤条扩展（4 步）

```tsx
// 原 3 步 → 扩展为 4 步（第 4 步仅在 completed 后显示）
const steps = [
  { key: 'upload', label: '① 上传输入' },
  { key: 'train', label: '② 高斯训练' },
  { key: 'preview', label: '③ 预览结果' },
  // 仅 status === 'completed' || refineHistory.length > 0 时显示：
  { key: 'refine', label: '④ 迭代精修', highlight: true },  // 紫色高亮
];
```

**视觉**：第 4 步用渐变紫色边框（`#818cf8`）+ 脉冲动画提示"可操作"，与其他 3 步的灰色/绿色区分。

### 3.2 精修操作栏（右侧预览卡底部）

位置：`UniversalGaussianCardV3` 下方，固定高度 ~120px 的操作区。

```
┌─────────────────────────────────────────────────────────┐
│  ⚡ 迭代精修                              第 N 轮 / 上限 5 │
├─────────────────────────────────────────────────────────┤
│                                                         │
│  ┌──────────────────────────────────────────────────┐   │
│  │  🎯 本轮精修:  迭代 [5000] 步   强度 [标准 ▼]    │   │
│  └──────────────────────────────────────────────────┘   │
│                                                         │
│  ┌────────────────┐  ┌────────────┐  ┌──────────────┐  │
│  │  ⚡ 开始精修    │  │  🔍 对比   │  │  ⬇️ 下载PLY   │  │
│  │  (基于上一轮)  │  │  精修前后  │  │              │  │
│  └────────────────┘  └────────────┘  └──────────────┘  │
│                                                         │
│  ════════════════════════════════════════════════════   │
│  进度: ████████████████████░░░░  68%  (预计剩余 12min)  │
│  日志: step 11800/17000 | loss=0.0234 | gaussians=245K  │
└─────────────────────────────────────────────────────────┘
```

**组件元素说明**：

| 元素 | 类型 | 行为 |
|------|------|------|
| **本轮迭代数** | InputNumber | 默认 5000，范围 1000~20000，步长 1000 |
| **精修强度** | Segmented（轻度/标准/深度） | 预设组合参数（见 §3.4） |
| **开始精修** | Button primary large | 调用 POST `/api/v1/generation/opensplat/refine` |
| **对比** | Button | 左右分屏显示精修前后的 3D 模型 |
| **下载 PLY** | Button | 下载当前最新精修产物 |
| **进度条** | Progress with info | 精修进行时显示，含百分比+预计时间 |
| **实时日志** | Text mono | 轮询 task API 返回的 step/loss/gaussians |

### 3.3 精修强度预设（Segmented 三档）

对应 §1.5.7.1 原生参数的不同组合：

| 强度 | iters | refine-every | ssim-weight | densify-grad-thresh | 适用场景 |
|------|-------|-------------|-------------|---------------------|---------|
| **轻度** 🔒 | 3000 | 100 | 0.2 | 0.0002 | 快速微调，去模糊 |
| **标准** ⚡（默认） | 5000 | 50 | 0.3 | 0.0001 | 推荐日常使用，平衡质量与时间 |
| **深度** 🔬 | 10000 | 30 | 0.4 | 0.00005 | 最终输出，最大化细节 |

> 切换强度时自动联动更新下方滑块数值；用户也可手动微调覆盖预设。

### 3.4 左侧精修参数面板（训练完成后自动切换）

当 `status === 'completed'` 且用户未手动点"精修"时，左侧"输入与配置"卡变为：

```
┌─────────────────────────────────┐
│  ⚙️ 精修参数          [🔄 重置]  │
├─────────────────────────────────┤
│                                 │
│  源模型信息                      │
│  ┌───────────────────────────┐  │
│  │ 初训: uid_abc123          │  │
│  │ 步数: 7000 | 高斯: 180K   │  │
│  │ 格式: PLY (OpenSplat)     │  │
│  └───────────────────────────┘  │
│                                 │
│  ─────────────────────────      │
│                                 │
│  本轮精修设置                    │
│                                 │
│  迭代步数                        │
│  ├──────────●────────────┤ 5000 │
│  1000               20000       │
│  💡 基于 source_step 续训         │
│                                 │
│  分裂/剪枝频率                    │
│  ├────────●──────────────┤ 50   │
│  100               20          │
│  💡 越密越高斯越多但越慢           │
│                                 │
│  SSIM 结构权重                   │
│  ├───────●──────────────┤ 0.3   │
│  0.1                0.5        │
│  💡 越高越保几何结构              │
│                                 │
│  ─────────────────────────      │
│                                 │
│  ☑️ 自动下载精修产物              │
│  ☑️ 精修完成后自动预览            │
│                                 │
│  [⚡ 开始本轮精修]  [📊 高级选项] │
│                                 │
└─────────────────────────────────┘
```

**关键交互**：
- "高级选项"展开后显示：`warmup-length`(固定0)、`stop-screen-size-at`(自动计算)、`densify-size-thresh`、`sh-degree`
- 所有参数都有 tooltip 解释，默认值标注"推荐"
- "重置"恢复为"标准"强度预设值

### 3.5 精修历史时间线（右侧预览卡下方或独立区域）

```
┌─────────────────────────────────────────────────────────┐
│  📜 精修历史（链式累积）                       共 3 轮    │
├─────────────────────────────────────────────────────────┤
│                                                         │
│  ●━━━━━●━━━━━●━━━━━○                                    │
│  │      │      │      │                                  │
│ 初训   精修I  精修II 精修III(待)                         │
│ 7000步 5000步 5000步                                     │
│ 180K   245K   298K   高斯                                │
│ 2.1h   1.5h   1.6h   耗时                               │
│                                                         │
│  ┌──────┐ ┌──────┐ ┌──────┐                            │
│  │ 缩略 │ │ 缩略 │ │ 缩略 │  ← 点击缩略图切换预览        │
│  └──────┘ └──────┘ └──────┘                             │
│                                                         │
│  当前预览: 精修II (最新)    [←切到初训] [→切到精修I]     │
│                                                         │
└─────────────────────────────────────────────────────────┘
```

**行为**：
- 点击任意节点 → 右侧 3D 预览切换到该轮产物
- "对比"模式 → 左右分屏：选中轮 vs 上一轮
- 每个节点悬停显示完整参数快照（iters/ssim/refine-every/耗时）
- 最多支持 **5 轮精修**（超出提示"建议重新初训更高 iters"）

### 3.6 状态流转图

```
                    ┌──────────┐
                    │  idle    │ 无文件/初始
                    └────┬─────┘
                         │ 上传+开始生成
                         ▼
                    ┌──────────┐
                    │ uploading│ 文件上传中
                    └────┬─────┘
                         ▼
                    ┌──────────┐
                    │processing│ 训练中(轮询)
                    └────┬─────┘
                         │ completed
                         ▼
                    ┌──────────┐
              ┌────►│completed │◄─── 预览初训产物
              │     └────┬─────┘
              │          │ 点击"开始精修"
              │          ▼
              │     ┌──────────┐
              │     │ refining │ 精修训练中(轮询)
              │     └────┬─────┘
              │          │ completed
              │          ▼
              │     ┌──────────┐
              │     │ refined  │ 精修完成，可继续或停止
              │     └────┬─────┘
              │          │ 再次"开始精修"(链式)
              │          └────→ refining (下一轮)
              │
              │     ┌──────────┐
              └─────│  error   │ 任何阶段失败
                    └──────────┘
```

**新增状态**：`refining`（精修训练中）、`refined`（精修完成，可继续）
这两个状态是原有 `idle/uploading/processing/completed/error` 的扩展，不破坏原有逻辑。

---

## 四、交互细节

### 4.1 精修启动前的校验流程

用户点击"开始精修"→ 前端执行以下校验 → 通过后才发 API：

```
1. 检查 taskId 是否存在（必须有初训完成的 uid）
2. 检查 resultUrl 是否有效（必须有可用的 PLY）
3. 检查精修轮次 < 5（上限保护）
4. 弹出确认框：
   ┌─────────────────────────────────────┐
   │  确认开始第 N 轮精修？               │
   │                                     │
   │  源模型: 初训 (7000步, 180K高斯)    │
   │  本轮参数: +5000步 | 标准强度        │
   │  预计耗时: ~1.5h (CPU)              │
   │  产出: uid_refined_vN.ply           │
   │                                     │
│  [取消]  [⚡ 确认精修]                  │
   └─────────────────────────────────────┘
```

### 4.2 精修中的实时反馈

复用现有的 `startPolling()` 机制（`generation.py` 已有 task 轮询），额外展示：

- **step 进度**：`current_step / total_iters`（如 11800/17000）
- **loss 曲线**（可选）：最近 10 个采样点的 loss 趋势
- **gaussians 数量**：当前高斯数（应持续增长）
- **预计剩余时间**：基于线性外推

### 4.3 精修完成后的体验

1. **自动切换预览**：右侧 3D 视图自动加载最新的 `_refined.ply`
2. **历史记录追加**：时间线新增一个节点
3. **对比提示**：弹出 Toast "精修完成！点击「对比」查看提升效果"
4. **按钮状态变化**："开始精修" → "继续精修（第 N+1 轮）"
5. **下载可用**："下载 PLY" 按钮激活

### 4.4 错误处理

| 场景 | UI 反应 |
|------|---------|
| 检查点缺失 | 提示"初训时未启用检查点保存，请用 --save-every 重训" |
| PLY 校验失败 | 提示"源模型文件损坏或不兼容，请重新初训" |
| 精修超时 | 提示"精修超时（>24h），建议减少 iters 或使用 GPU" |
| 精修 loss 不降 | 提示"loss 未收敛，可能已过拟合，建议降低 iters" |
| 轮次超限 | 提示"已达 5 轮上限，建议重新初训并提高基础 iters" |

---

## 五、API 对接设计（供后端参考）

### 5.1 精修请求

```
POST /api/v1/generation/opensplat/refine
Content-Type: multipart/form-data

字段:
  uid: string          // 初训任务 ID（必填）
  source_step: number  // 初训步数（可选，后端自动从 PLY header 解析）
  refine_iters: number // 本轮新增迭代数（默认 5000）
  warmup_length: number// 固定 0（前端强制）
  refine_every: number // 分裂频率（默认 50）
  ssim_weight: number  // SSIM 权重（默认 0.3）
  device: string       // cpu | gpu（继承初训设备）
  num_threads: number  // CPU 线程数（继承初训）

响应:
  {
    "uid": "abc123_refined",
    "task_id": "abc123_refined",
    "source_step": 7000,
    "effective_iters": 12000,
    "status": "processing",
    "message": "精修任务已启动，基于 abc123_7000.ply"
  }
```

### 5.2 精修轮询（复用现有接口）

```
GET /api/v1/experimental/task/{refine_uid}
// 复用现有 task 轮询接口，返回 progress/status/result_url
// 区分：response 中增加 refine_round 字段标识当前轮次
```

---

## 六、CSS 样式补充（注入到现有 injectCSS）

以下样式追加到 `OpenSplatPage.tsx` 的 `injectCSS()` 中：

```css
/* ====== 精修相关样式 ====== */

/* 步骤条第4步高亮 */
.os-step.refine {
  background: linear-gradient(135deg, #eef2ff, #ede9fe);
  border-color: #818cf8;
  color: #4338ca;
  font-weight: 600;
  animation: os-pulse-border 2s ease-in-out infinite;
}
@keyframes os-pulse-border {
  0%, 100% { box-shadow: 0 0 0 0 rgba(99,102,241,0.3); }
  50% { box-shadow: 0 0 0 4px rgba(99,102,241,0); }
}

/* 精修操作栏 */
.os-refine-bar {
  margin-top: 14px; padding: 16px; border-radius: 12px;
  background: linear-gradient(135deg, #f8fafc, #f1f5f9);
  border: 1px solid #e2e8f0;
}
.os-refine-header {
  display: flex; justify-content: space-between; align-items: center;
  margin-bottom: 12px;
}
.os-refine-title { font-weight: 600; font-size: 14px; color: #334155; }
.os-refine-round { font-size: 12px; color: #64748b; }
.os-refine-params {
  display: flex; gap: 16px; align-items: center;
  padding: 10px 12px; background: white; border-radius: 8px;
  border: 1px solid #e5e7eb; margin-bottom: 12px;
}
.os-refine-actions { display: flex; gap: 10px; }

/* 精修历史时间线 */
.os-refine-timeline {
  margin-top: 16px; padding: 14px; border-radius: 12px;
  background: #fafbff; border: 1px solid #eef2f7;
}
.os-timeline-track {
  display: flex; align-items: center; gap: 4px; margin: 12px 0;
  position: relative;
}
.os-timeline-track::before {
  content: ''; position: absolute; left: 0; right: 0; top: 50%;
  height: 3px; background: #e2e8f0; z-index: 0;
}
.os-timeline-node {
  width: 28px; height: 28px; border-radius: 50%;
  display: flex; align-items: center; justify-content: center;
  font-size: 11px; font-weight: 700; z-index: 1;
  border: 3px solid; background: white;
}
.os-timeline-node.done { border-color: #22c55e; color: #22c55e; }
.os-timeline-node.current { border-color: #818cf8; color: #818cf8; box-shadow: 0 0 0 4px rgba(99,102,241,0.2); }
.os-timeline-node.pending { border-color: #cbd5e1; color: #94a3b8; }
.os-timeline-labels { display: flex; justify-content: space-between; }
.os-timeline-label { font-size: 11px; color: #64748b; text-align: center; }
.os-timeline-stats { font-size: 10px; color: #94a3b8; }
.os-timeline-thumbs { display: flex; gap: 8px; margin-top: 10px; }
.os-timeline-thumb {
  width: 64px; height: 64px; border-radius: 8px; border: 2px solid #e2e8f0;
  overflow: hidden; cursor: pointer; transition: all .2s;
}
.os-timeline-thumb:hover { border-color: #818cf8; transform: scale(1.05); }
.os-timeline-thumb.active { border-color: #4338ca; box-shadow: 0 0 0 2px rgba(67,56,202,0.2); }

/* 精修参数面板（左侧替换） */
.os-refine-panel { padding: 4px 4px 20px; }
.os-source-info {
  background: linear-gradient(135deg, #ecfdf5, #f0fdf4);
  border: 1px solid #a7f3d0; border-radius: 10px; padding: 12px; margin-bottom: 14px;
}
.os-source-row { display: flex; justify-content: space-between; font-size: 13px; margin-bottom: 4px; }
.os-source-label { color: #047857; font-weight: 600; }
.os-source-value { color: #065f46; }

/* 精修强度预设标签 */
.os-intensity-tag {
  display: inline-flex; align-items: center; gap: 4px;
  padding: 3px 10px; border-radius: 20px; font-size: 12px; font-weight: 600;
}
.os-intensity-light { background: #dbeafe; color: #1d4ed8; }
.os-intensity-normal { background: #ede9fe; color: #6d28d9; }
.os-intensity-deep { background: #fef3c7; color: #92400e; }

/* 对比模式 */
.os-compare-wrap {
  display: grid; grid-template-columns: 1fr 1fr; gap: 2px;
  height: 480px; border-radius: 12px; overflow: hidden;
  margin-top: 12px;
}
.os-compare-side { position: relative; }
.os-compare-label {
  position: absolute; top: 8px; left: 8px; z-index: 10;
  padding: 3px 10px; border-radius: 6px; font-size: 12px; font-weight: 600;
  background: rgba(0,0,0,0.5); color: white;
}
```

---

## 七、实施优先级

| 阶段 | 内容 | 复杂度 |
|------|------|--------|
| **P0 必须** | 右侧精修操作栏（开始精修按钮 + 进度 + 强度选择） | 低 — 在现有 Card 内追加 JSX |
| **P0 必须** | 左侧精修参数面板（训练完成后切换显示） | 低 — 条件渲染替换内容 |
| **P0 必须** | 步骤条扩展为 4 步 | 极低 — 加一个 div |
| **P1 重要** | 精修历史时间线（2+ 轮后出现） | 中 — 需新 state 管理 history 数组 |
| **P1 重要** | 精修前后对比（左右分屏） | 中 — 两个 UniversalGaussianCardV3 并排 |
| **P2 锦上添花** | 实时 loss 曲线图 | 高 — 需图表库或自绘 canvas |
| **P2 锦上添花** | 精修确认弹窗（参数回显） | 低 — Modal 组件 |

---

## 八、与后端 P0 的对接关系

本 UI 设计直接对应「3DGS迭代精修技术方案-v1.1.md」的 P0 后端实现：

| UI 元素 | 对接后端 | 对应技术方案章节 |
|---------|---------|----------------|
| "开始精修"按钮 | `POST /api/v1/generation/opensplat/refine` | §3.3 精修命令 + §5 opensplat_refine() |
| 迭代步数/强度参数 | 表单字段 → `train_pipeline.py` 参数拼装 | §1.5.7.1 原生参数表 |
| 进度轮询 | `GET /api/v1/experimental/task/{uid}`（复用） | §5 Refine API |
| 源模型信息 | 从初训完成响应 + PLY header 解析 | §3.3 陷阱 A/B 处理 |
| 精修历史 | `refine_history` 数组（task_store 或内存） | §7 P0.5/P1 |

> **先 UI 后端**：本设计可先用 mock 数据跑通前端交互，等后端 P0 API 就绪后切换真实接口。
