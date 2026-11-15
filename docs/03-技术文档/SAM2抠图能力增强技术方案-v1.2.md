# SAM2 抠图能力增强技术方案 v1.2（三区域模块化 · 先结构后功能）

> 生成日期：2026-08-08 | 状态：已实施（A/B/C 阶段文件已落地，主文件瘦身 + copy.tsx 清理待收口）
> 维护约定：**本文件是唯一可信源，后续迭代直接覆盖本文件，不再新建方案文档。**
> ⚠️ 跨主题例外：下游 `3DGS输入数据契约技术方案-v2.0.md`（G1~G4）独立成档，不在本文件覆盖范围内（见第十节）。
> v1.1→v1.2 核心变更：**按用户确认的三区域（上传/参数/结果）重新设计模块化边界**，不再只拆 matting 子簇。
> 铁律：先设计、后联调、不跳步、不边写改。

---

## 〇、现状审计（基于真实代码 + 截图验证）

### 0.1 界面三区域（用户截图确认）

| 区域 | 截图对应 | 当前代码位置 | 职责 |
|------|----------|-------------|------|
| **A. 视频上传模块** | 截图1：播放器 + 从设备/URL + 基本信息(时长/分辨率/帧数/大小) | ~262~700 行 | 视频 input / preview / meta 展示 |
| **B. 页签参数模块** | 截图2：5 Tab(频率/名称/格式/质量/自动抠图) + 抽帧模式 + 开始转换 | ~700~1192 行 | extractParams state + handleStartExtract |
| **C. 生成结果抠图列表模块** | 截图3：统计(10帧) + 工具栏(缓存/恢复/下载ZIP/清空) + 帧网格 | ~2288~2755 行 | results 渲染 + 分页 + matting 操作入口 |

> **关键事实**：三个区域在视觉上已经清晰分离（截图可证），但代码上全堆在一个 2755 行组件里。
> **模块化目标**：让代码结构与视觉结构一一对应，每个区域一个独立组件。

### 0.2 已落地资产（第三十三轮，不重做）
- ✅ `types.ts` — FrameItem/VideoSession/ExtractParams 类型 + STORAGE_KEYS/PAGE_SIZE
- ✅ `PolygonSelectModal.tsx` — 放大框选 Modal（960×720 canvas + 归一化坐标）

### 0.3 后端任务存储
- `_tasks` 纯内存字典，不落库；frame 字段：`name/url/sharpest/angle_deg/sharpness/dropped/matted_url`
- "导入高斯"走 `localStorage('vti_to_opensplat')` 桥接 OpenSplat，无需数据库

---

## 一、SAM2 × 抽帧 最强配合逻辑（核心设计 · 不变）

### 1.1 抽帧已具备的"时序+角度"资产
角度模式抽帧（`mode=angle`）：产出帧序列，文件名带 `xxxdeg`，frame 记录含 `angle_deg`（0°→360° 均匀）。本质是"同一主体、不同朝向"的理想重建输入。

### 1.2 之前错误 vs 正确解法
| 维度 | 之前（错） | 正确（本方案） |
|------|-----------|---------------|
| 批量抠图 | 同一坐标 box 套每帧 → 旋转必错位 | 视频传播 `propagate_in_video`，借帧间光流跟踪 |
| 抠图与抽帧 | 两模块割裂 | 抠图消费 angle_deg 序列，形成闭环 |

### 1.3 最强处理链路（设计目标）
```
视频上传(A区) → 抽帧(B区, angle模式) → 帧序列 S=[f0(0°),f1(20°),...,fn(340°)]
    → 进入 C区结果列表 → 用户切「传播模式」
        → 首帧 f0 框选/多边形主体 → 调 /matting/propagate(S, first_prompt)
            → SAM2VideoPredictor: init_state(f0) + add_prompt → propagate_in_video
                → 每帧 mask（跟踪不失准）→ mask_input 迭代精修 + label=0 排错
                → 返回 frames:[{name,matted_url,angle_deg,track_ok,candidates}]
        → track_ok=false 帧标红 → 点「精修」→ /matting/refine 补刀
        → 交付 matted_url(≥8张) → 「导入高斯生成」自然满足 ≥3
```

### 1.4 五大能力层级定位
| 层级 | 能力 | 定位 | 适用场景 | 前端落点组件 |
|------|------|------|----------|--------------|
| L2 | **视频传播 propagate_in_video** | 主路径（旋转视频正解） | angle/time 抽帧序列 | `PropagateRunner` |
| L1 | **mask_input 迭代精修** | 边缘质量放大器（所有路径共用） | 单图/传播每帧后处理 | `MaskRefinePanel` |
| L3 | **AMG 全自动** | 兜底（无提示单图） | 无人框选时自动找最大主体 | `MattingPanel`「自动找主体」 |
| — | **负样本 label=0** | 排错（所有 prompt 路径共用） | 主体与背景粘连处 | `NegPointsEditor` |
| — | **multimask 候选** | 交互暴露（紧/中/松可选） | 用户需控制松紧度 | `CandidateSwitcher` |

> **五大能力 → 组件映射闭环**：传播→PropagateRunner、精修→MaskRefinePanel、AMG→MattingPanel、负样本→NegPointsEditor、候选→CandidateSwitcher，全部有明确组件落点，无悬空能力。

### 1.5 SAM2 单向精修流水线（顶尖思路 · 避免组合爆炸）
> 候选 / 负样本 / 精修三者若自由组合会爆炸（3 候选 × 负样本有无 × 精修轮次）。规定**严格单向流水线**，用户只能顺序推进：

```
[框选/多边形 prompt]
   ↓
① 预测 multimask → 返回 3 候选(紧/中/松)，每候选带 mask_input_b64
   ↓ 用户选「中」(默认)
② 如需更准 → 加负样本点(label=0) → 重算候选(回到①但带 neg_points)
   ↓ 选定候选
③ mask_input 精修 → 把该候选的 mask_input_b64 回传 → 1~3 轮迭代 → refined:true
   ↓
最终 matted_url
```
- **顺序铁律**：①→②→③ 单向，不能③后再②（避免 mask_input 与 neg_points 互相污染）
- 传播模式：①在首帧做一次，②③逐帧可选（track_ok=false 帧才需②/③）

### 1.6 传播模式开放条件（顶尖思路 · 不浪费最强能力）
- **angle 模式**：均匀旋转，帧间光流最稳 → propagate 几乎不失准 → 默认推荐
- **time 模式**：任意运动视频 → propagate 仍可用（光流跟踪任意运动），只是个别帧可能漂移 → 同样开放，仅不"默认推荐"
- **开放条件统一**：`frames.length >= 2` 即开放传播入口，不绑定 `extractMode==='angle'`
- 理由：propagate_in_video 靠帧间光流，与是否匀速旋转无关；绑定 angle 会浪费 time 模式用户的最强能力

### 1.7 现状差距重申（联调前必读）
> 经代码核查，当前后端**仅有 `SAM2ImagePredictor`（单图）**，`matting_batch` 是"同一 box 套全部帧"（即 v1.2 所谓"旋转必错位"的旧法）；
> **尚无** `SAM2VideoPredictor`/`propagate_in_video`/`mask_input` 回传/`candidates`/`neg_points`/`track_ok`。
> 因此阶段 B/C 是**从 0 到 1 的真正新增**，不是改造；阶段 A 模块化重构（纯结构）与后端能力完全解耦，可先行。

---

## 二、字段 / 参数联调清单

### 2.1 后端 `_tasks[task_id]` 新增字段
| 字段 | 类型 | 用途 |
|------|------|------|
| `matting_mode` | str | `'independent'` / `'propagate'` |
| `propagate_task_id` | str? | 视频传播子任务 id（异步进度轮询） |
| `track_failed_count` | int | track_ok=false 帧数 |

### 2.2 frame 记录新增字段（现有 7 字段 + 以下）
| 字段 | 类型 | 用途 |
|------|------|------|
| `track_ok` | bool? | 该帧传播是否成功（前端标红） |
| `matted_candidates` | list? | 3 个候选 `[{url,score,tightness,mask_input_b64}]`（紧/中/松） |
| `refined` | bool? | 是否经 mask_input 迭代精修 |
| `mask_input_b64` | str? | 最终选定 mask 的 256×256 低分辨率 prompt（base64 PNG），供 refine 回传 |

### 2.3 端点参数契约
| 端点 | 新增参数 | 返回新增 |
|------|---------|---------|
| `/matting/interactive` | `neg_points:str?`(JSON label=0)、`candidate:int?`(0/1/2)、`mask_input:str?`(上一轮 mask_input_b64 回传) | `candidates:[{url,score,tightness,mask_input_b64}]`、`mask_input_b64`(选中候选的) |
| `/matting/batch` | `mode:str`(independent/propagate) | 同 2.1 task 字段 |
| `/matting/propagate`(新) | `task_id`, `first_prompt`(box/polygon/color_region), `prompt_type`, `neg_points?` | `frames:[{name,matted_url,angle_deg,track_ok,mask_input_b64}]`, `track_failed_count` |
| `/matting/refine`(新) | `task_id`, `frame_name`, `mask_input`(上一轮 mask_input_b64) | 单帧 `matted_url`, `refined:true`, `mask_input_b64` |

> `mask_input_b64` 格式：256×256 单通道灰度 PNG 的 base64（SAM2 要求低分辨率 mask prompt），前端精修面板直接回传，后端 decode 后作为 `predict` 的 `mask_input`，实现真正迭代而非重算。

---

## 三、前端三区域模块化设计（v1.2 核心 · 按截图边界拆分）

### 3.1 目标目录结构（与三区域一一对应）
```
src/admin/modules/media/
├── VideoToImgsPage.tsx          # 顶层编排层（≤150行）：三区域垂直堆叠 + 会话切换 + 会话态下传
│
├── types.ts                     # 【已有】补充 MattingCandidate/PropagateResult/MattingMode
├── PolygonSelectModal.tsx       # 【已有】复用不改
│
├── VideoUploadPanel.tsx         # 【新增】区域A：上传+播放器+基本信息
│   ├── 从设备 / 从 URL 切换
│   ├── video 元素 + 播放控制
│   └── 基本信息（时长/分辨率/帧数/文件大小/比特率）+ 保存本地开关
│
├── ExtractSettingsPanel.tsx     # 【新增】区域B：5 Tab 参数 + 抽帧执行
│   ├── 5 Tabs: 频率/图片名称/图像格式/质量过滤/自动抠图
│   ├── 抽帧模式切换（按时间 N 帧 / 按角度均匀环绕）
│   ├── 帧率/时间范围/角度步长 配置
│   ├── 替换视频 + 开始转换 按钮
│   └── Props: extractParams / onParamsChange / onStartExtract / videoInfo
│
├── FrameResultGrid.tsx          # 【新增】区域C：结果列表容器（读 results/resultTab）
│   ├── ResultToolbar.tsx        # 缓存/恢复/已保存时间/下载ZIP/清空当前视频
│   ├── FrameCard.tsx            # 单帧卡片（缩略图+文件名+状态徽标+操作按钮）
│   │   ├── 原始/matted 切换视图
│   │   ├── 单图抠图入口（框选/多边形）
│   │   └── matted 角标（已抠图/track_ok红标/refined标签/candidates预览）
│   ├── MattingOpsBar.tsx        # 导入高斯生成 + 应用到全部抠图 + 批量进度
│   ├── MattingPanel.tsx         # 【新增】SAM2 能力容器：默认嵌入 C 区顶部独立卡片，
│   │   │                         #         由 MattingOpsBar「传播/单图抠图」按钮展开 visible
│   │   ├── 子模式 Radio: 单图抠图 / 视频传播
│   │   ├── CandidateSwitcher.tsx    # 紧/中/松候选切换（消费 matted_candidates）
│   │   ├── PropagateRunner.tsx      # 首帧提示→/matting/propagate→track_ok红标+精修
│   │   ├── NegPointsEditor.tsx      # 背景点(负样本)添加/删除交互画布
│   │   └── MaskRefinePanel.tsx      # mask_input 迭代精修控制（轮次/预览/确认）
│   ├── 分页器
│   └── Props: frames / resultTab / onFrameUpdate / mattingModel / sessionTaskMeta ...
```

> **挂载位置铁律（消除含糊）**：
> - `MattingPanel` **默认嵌入 C 区（`FrameResultGrid`）顶部**，作为一个独立卡片常驻占位（折叠态只显示标题栏「SAM2 抠图」）。
> - 用户点 `MattingOpsBar` 的「单图抠图 / 视频传播」→ 通过 `onOpenMatting(mode)` 回调把 `visible=true` + `mode` 上提主文件 → 主文件把 `visible/mode` 作为 props 下传 `MattingPanel` 展开。
> - 不另开覆盖层（Modal/Drawer），避免遮挡结果网格、破坏三区域视觉结构。

### 3.2 各组件 Props 契约（精确到类型）

```tsx
// ===== 区域 A: VideoUploadPanel =====
interface VideoUploadPanelProps {
  videoFile: File | null;
  videoUrl: string;
  videoInfo: { duration: string; resolution: string; frameCount: number; fileSize: string; bitrate: string } | null;
  saveLocal: boolean;
  onVideoFileChange: (file: File) => void;
  onVideoUrlChange: (url: string) => void;
  onSaveLocalToggle: (v: boolean) => void;
}

// ===== 区域 B: ExtractSettingsPanel =====
interface ExtractSettingsPanelProps {
  params: ExtractParams;              // 来自 types.ts
  videoInfo: VideoUploadPanelProps['videoInfo'] | null;
  disabled: boolean;                  // 无视频时禁用
  onParamsChange: (params: ExtractParams) => void;
  onStartExtract: () => void;         // 触发 handleStartExtract
  onReplaceVideo: () => void;
}

// ===== 区域 C: FrameResultGrid =====
interface FrameResultGridProps {
  frames: FrameItem[];
  resultTab: 'raw' | 'matted';
  sessionTaskMeta: Record<string, any> | null;
  mattingModel: string;
  mattingLoading: boolean;
  batchMatting: boolean;
  batchProgress: { done: number; total: number } | null;
  // 回调
  onResultTabChange: (tab: 'raw' | 'matted') => void;
  onFrameUpdate: (idx: number, updater: (f: FrameItem) => FrameItem) => void;
  onBatchMatting: () => void;           // "应用到全部"抠图
  onImportGaussian: () => void;          // 导入高斯
  onOpenPolygonModal: (imageEl: HTMLImageElement) => void;  // 打开多边形框选
  onSingleMatting: (frameIdx: number) => void;              // 单图抠图
  onCache: () => void;
  onRestore: () => void;
  onDownloadZip: () => void;
  onClear: () => void;
}

// ===== SAM2 容器: MattingPanel =====
interface MattingPanelProps {
  visible: boolean;                      // 是否显示（默认隐藏，用户触发后展开）
  mode: 'single' | 'propagate';         // 当前子模式
  frames: FrameItem[];
  sessionTaskMeta: Record<string, any> | null;
  mattingModel: string;
  // 回调
  onClose: () => void;
  onFramesUpdate: (updater: (frames: FrameItem[]) => FrameItem[]) => void;
  onSetResultTab: (tab: 'raw' | 'matted') => void;
  getApiBase: () => string;
  getEffectiveTaskId: () => string | null;
}
```

### 3.3 数据流设计（单向，避免跨域混乱）
```
VideoToImgsPage (唯一 State 源)
  │
  ├─→ VideoUploadPanel (读 videoFile/videoUrl/videoInfo, 写 onVideoFileChange)
  │
  ├─→ ExtractSettingsPanel (读 extractParams/videoInfo, 写 onParamsChange/onStartExtract)
  │       └─ onStartExtract → 主文件 handleStartExtract → setResults
  │
  ├─→ FrameResultGrid (读 results/resultTab/matting*, 写 onFrameUpdate/onBatchMatting/...)
  │       ├─→ ResultToolbar (纯展示+回调透传)
  │       ├─→ FrameCard[] (每帧独立, 读 frame, 写 onFrameUpdate)
  │       ├─→ MattingOpsBar (导入高斯/批量抠图, 读 matting 状态, 写回调)
  │       └─→ MattingPanel (嵌入 C 区顶部, 读 frames/sessionTaskMeta/visible/mode, 写 onFramesUpdate)
  │             ├─→ CandidateSwitcher
  │             ├─→ PropagateRunner
  │             ├─→ NegPointsEditor
  │             └─→ MaskRefinePanel
  │
  └─→ 会话切换链路（关键补充）：
        onSwitchSession(videoId) → 主文件 setActiveVideoId
          → setResults(该会话帧) + setSessionTaskMeta(该会话 task_id)
          → 重算后下传 FrameResultGrid.frames / MattingPanel.frames+sessionTaskMeta
          → 若 MattingPanel 正在传播，因 visible 复位/组件卸载而丢弃 propagateProgress（见 6 节风险）
```

### 3.4 状态归属（谁管哪些 state）
| state 组 | 归属 | 说明 |
|----------|------|------|
| `videoFile/videoUrl/videoInfo/saveLocal` | VideoToImgsPage（传给 A） | A 区独占 |
| `extractParams` (6个Tab全部参数) | VideoToImgsPage（传给 B） | B 区独占 |
| `results/setResults` | VideoToImgsPage（传给 C） | **唯一数据源**，C/Matting 通过回调写回 |
| `resultTab` | VideoToImgsPage（传给 C） | C 区独占 |
| `mattingModel` | VideoToImgsPage（传给 C+Matting） | 共享读 |
| `mattingLoading/batchMatting/batchProgress/batchDone/batchTotal` | **MattingPanel 自管** | matting 操作状态不再堆主文件 |
| `polygonPoints/polygonClosed/showPolygonModal/polygonImage/polygonLoading` | **MattingPanel 自管** | 多边形状态收口 |
| `mattingSubMode/propagateProgress/negPoints/candidateIndex` | **MattingPanel 自管** | SAM2 新增状态 |
| `videoSessions/activeVideoId/sessionTaskMeta` | VideoToImgsPage | 会话管理，全局；切换会话时重算下传 C 区/MattingPanel |
| `mattingPanelVisible/mattingPanelMode` | VideoToImgsPage | 由 MattingOpsBar 回调上提，下传 MattingPanel 控制展开/子模式 |

### 3.5 拆分收益（回答"避免后期扩展困难"）
- 改上传逻辑 → 只动 `VideoUploadPanel`，不碰参数/结果
- 改抽帧参数 → 只动 `ExtractSettingsPanel`，不碰上传/结果
- 改结果展示 → 只动 `FrameResultGrid`，不碰上传/参数
- 加新抠图模式 → 只动 `MattingPanel` 及子组件，**零耦合其他区域**
- 加新的结果操作（如"批量重命名"）→ 只动 `ResultToolbar`/`FrameCard`
- 每个组件 ≤400 行，可独立阅读/测试/维护

---

## 四、能力 × 场景 × 字段 闭环映射

| 用户场景 | SAM2 能力 | 触发位置 | 端点 | 关键字段 |
|----------|-----------|---------|------|---------|
| 普通图去背景 | AMG + mask_input | MattingPanel-单图 | /matting/interactive | refined |
| 单图框主体 | box/polygon + label=0 + mask_input + 候选 | MattingPanel-单图+PropagateRunner | /matting/interactive | neg_points, candidates |
| 同色调区域抠 | color_region + 采样点 + mask_input | MattingPanel-单图 | /matting/interactive | refined |
| **旋转视频整段（核心）** | **视频传播 + mask_input 精修** | **MattingPanel-传播+PropagateRunner** | **/matting/propagate** | track_ok, track_failed_count |
| 跟踪失败补救 | mask_input 迭代补刀 | PropagateRunner-精修按钮 | /matting/refine | refined |
| 旧批量同坐标（兼容） | independent 模式 | MattingOpsBar-应用到全部 | /matting/batch?mode=independent | 无新增 |

---

## 五、实施步骤（严格顺序，禁止跳步）

### 阶段 A：三区域模块化重构（纯结构，行为不变）

#### 步骤 A1：types.ts 补全
- 补 `FrameItem.track_ok? / matted_candidates? / refined?`
- 补 `MattingCandidate{ url: string; score: number; tightness: 'tight'|'medium'|'loose' }`
- 补 `PropagateResult{ frames: FrameItem[]; track_failed_count: number }`
- 补 `MattingMode = 'single' | 'propagate'`
- 删除主文件内重复的 `VideoSession` 接口定义（统一用 types.ts 的）

#### 步骤 A2：新建 VideoUploadPanel.tsx（区域 A）
- 从主文件迁入：视频上传 JSX（从设备/URL 切换 + video 元素 + 基本信息展示 + 保存本地开关）
- 迁入 state：`videoFile/videoUrl/videoInfo/saveLocal`（通过 props 传入，或保留主文件只传值）
- ⚠️ 注意：`videoFile` 的 onChange 里调用了 `handleVideoUpload`（内部解析视频取 meta），这个函数也一并迁入

#### 步骤 A3：新建 ExtractSettingsPanel.tsx（区域 B）
- 从主文件迁入：5 个 Tab 表单（频率/名称/格式/质量/自动抠图）+ 抽帧模式切换 + 帧率/时间范围/角度步长 + 替换视频 + 开始转换按钮
- 迁入：`extractParams` 全部 6 个 Tab 的 JSX + 对应的 onChange 处理
- **不迁** `handleStartExtract` 函数体（它依赖 ~20 个 state），而是通过 `onStartExtract` prop 回调到主文件调用
- 这是**纯 UI 组件**，最安全

#### 步骤 A4：新建 FrameResultGrid.tsx（区域 C）
- 从主文件迁入：结果统计栏 + 工具栏（缓存/恢复/下载ZIP/清空）+ 帧缩略图网格 + 分页器
- 内部拆分：`ResultToolbar`（工具栏按钮组）、`FrameCard`（单帧卡片）、`MattingOpsBar`（导入高斯+批量抠图）
- 迁入：结果区的所有 JSX 渲染逻辑
- **不迁** `results` state 本身（保持主文件为唯一数据源，通过 props `frames` 传入 + `onFrameUpdate` 回调写回）

#### 步骤 A5：新建 MattingPanel.tsx（SAM2 容器，初始版只承载现有 matting 逻辑）
- 从主文件迁入：`clearPolygon/getEffectiveTaskId/getNormalizedPolygon/renderPolygonCanvas/executePolygonMatting/executeBatchPolygonMatting/handleBatchMatting`
- 迁入 matting 相关 state：`mattingLoading/mattingError/polygonPoints/polygonClosed/showPolygonModal/polygonImage/polygonImageEl/polygonLoading/batchMatting/batchProgress/batchDone/batchTotal`
- 复用 `PolygonSelectModal`（import 已有）
- 初始版：只把现有功能搬进来，**不加新 SAM2 功能**（那是阶段 C）
- **目录中子组件（CandidateSwitcher/PropagateRunner/NegPointsEditor/MaskRefinePanel）在阶段 A 只留空壳占位**，真正逻辑在阶段 C 填充，避免 A/C 纠缠
- A5 验收点：现有「单图框选/批量抠图/导入高斯」行为在 MattingPanel 容器内完全等价

#### 步骤 A6：主文件瘦身
- 删除所有已迁出的 state/函数/JSX
- 替换为三区域组件挂载：
  ```tsx
  <VideoUploadPanel ... />
  <ExtractSettingsPanel ... />
  <FrameResultGrid ... />
  {showMattingPanel && <MattingPanel ... />}
  ```
- 保留：`results/setResults/extractParams/handleStartExtract/upsertVideoSession/videoSessions` 等共享状态

#### 步骤 A7：编译验收
- `read_lints` 0 错误
- `npx vite build` exit 0
- 功能行为等价：上传/预览/抽帧/批量抠图/导入高斯/结果网格/会话切换全部不变
- 主文件目标 ≤200 行

### 阶段 B：后端 SAM2 能力（与前端结构解耦，可在 A 验收后并行评估）
1. 抽离 `_sam2_load_image_predictor` / 新增 `_sam2_load_video_predictor`（复用 predictor 实例，避免逐帧 rebuild）
2. `_predict_refined` 包 mask_input 迭代（1~3 轮，回传 `mask_input_b64`）；prompt 分支补 label=0 负样本
3. interactive 端点返回 candidates（紧/中/松，每项带 `mask_input_b64`）
4. `_auto_matting_video_prop` + `/matting/propagate` + `/matting/refine`（angle+time 都开放，见 1.6）

### 阶段 C：前端 SAM2 功能（在稳定的三区域 + MattingPanel 上生长）
> 严格按 **1.5 单向流水线**（候选→负样本→精修）实现，不自由组合。

1. `MattingPanel` 加子模式 Radio（单图/传播）— 默认单图；`frames.length>=2` 即开放传播（见 1.6，不绑定 angle）
2. `CandidateSwitcher`（紧/中/松，默认"中"）— 消费 `matted_candidates`，选定后将其 `mask_input_b64` 交给精修
3. `NegPointsEditor`（背景点添加/删除，label=0）— 触发「重算候选」（回到步骤①带 neg_points），不进入精修后
4. `PropagateRunner`（首帧提示→`/matting/propagate`→track_ok 红标；track_ok=false 帧走 ②/③ 补救）
5. `MaskRefinePanel`（mask_input 迭代）— 把选定候选的 `mask_input_b64` 回传 `/matting/interactive`(mask_input) 或 `/matting/refine`，1~3 轮递进预览，确认写回 `refined:true`
6. **AMG 全自动兜底**：`MattingPanel`「自动找主体」按钮（无 prompt 调 interactive 走 AMG）→ 返回最大主体 candidates
7. `FrameCard` 加 matted 角标（track_ok 红/绿、refined 标签、candidates 预览）
8. **阶段 C 验收**（见第七节）

---

## 六、风险与对策

| 风险 | 对策 |
|------|------|
| 三区域重构引入回归（迁移错漏） | 每个组件独立迁移+验收，不一次性大改；A2→A3→A4→A5 逐步替换 |
| `handleStartExtract` 依赖 ~20 state 无法迁入 B | B 通过 `onStartExtract` prop 回调，函数体留主文件 |
| `results` 是唯一数据源，C/Matting 都要读写 | C 通过 `onFrameUpdate(idx, updater)` 精确更新单帧；Matting 通过 `onFramesUpdate(batchUpdater)` 批量更新 |
| PolygonSelectModal 的 open/close 跨域 | MattingPanel 自管 `showPolygonModal` state，内部控制 Modal 显隐 |
| 视频传播 CPU 慢 | 仅用户主动触发；angle+time 都开放但按需；前端显示进度 |
| mask_input 迭代过拟合收缩 | 上限 3 轮，仅后几轮回传 |
| 旧 batch independent 兼容 | MattingOpsBar 的"应用到全部"保持原有 `/matting/batch` 调用不变 |
| 传播进行中用户切换会话 | MattingPanel 随 `visible` 复位/组件卸载而丢弃 `propagateProgress` 与首帧 prompt，下次进入重新发起；不残留半截状态污染新会话 |
| frames 引用在传播中失效 | MattingPanel 通过 `onFramesUpdate(batchUpdater)` 写回时以最新 `frames` 为准，不缓存旧引用；传播完成前禁用会话切换入口 |
| AMG 兜底误抠非主体 | 仅作无 prompt 兜底，返回 candidates 由用户确认选哪张；不自动套用 |

---

## 七、验收标准

### 阶段 A（三区域模块化重构）
1. 三区域视觉布局与截图一致（A 上传 / B 参数 / C 结果）
2. `read_lints` 0 错；`vite build` exit 0
3. 主文件 ≤200 行；每个子组件 ≤400 行
4. 功能行为完全等价：上传/预览/5Tab参数/抽帧/批量抠图/导入高斯/结果网格/会话切换/缓存恢复/下载ZIP/清空全部正常
5. 数据流单向：State 只在主文件，子组件通过 props 读 + 回调写

### 阶段 B/C（SAM2 功能）
6. 单图框选 → 3 候选（紧/中/松）可选，默认"中"
7. 背景点 label=0（前端交互 + 后端自动补）→ 粘连处不误抠
8. **视频传播（核心，angle+time 全开放）**：旋转视频 → 抽帧 → 传播模式 → 首帧框 → 全角度跟住 → 不失准
9. 导入高斯：≥8 张 matted_url → 按钮满足
10. 旧 batch independent 100% 兼容
11. **SAM2 五大能力均有明确组件落点**（传播→PropagateRunner / 精修→MaskRefinePanel / AMG→MattingPanel / 负样本→NegPointsEditor / 候选→CandidateSwitcher），无悬空能力、无功能遗漏

---

## 八、已确认决策（用户拍板，2026-08-08 第四十二~四十三轮）

1. **视频传播模式：angle + time 全开放**（最强效果）
2. **multimask 候选：默认"中"，提供紧/松选配**
3. **负样本点 label=0：前后端都做**（后端自动补 + 前端"加背景点"交互）
4. **先模块化重构（三区域拆分），再落地 SAM2 功能**（先结构后功能）
5. **界面必须组件模块化**（以后所有功能实现界面都必须组件化，避免单文件臃肿难维护）

---

## 九、从简到深实施地图（4 层递进 · 合并应对实现）

> 本节是全局总览：把"模块 / 字段 / 路径 / 阶段"压缩成一张可机械执行的递进地图。
> 核心思想：**合并应对** —— 不为每个场景各写一套调用链，而是把所有抠图收敛到
> 同一条单向流水线 + 同一个 `MattingPanel` 容器 + 同一套 frame 字段契约。

### 9.1 四层复杂度递进（每层独立交付、独立验收）

| 层 | 复杂度 | 阶段 | 目标 | 新增模块路径 | 字段/端点改动 |
|----|--------|------|------|------------|--------------|
| **L1 最简** | 纯结构 | A | 切开巨石，行为不变 | `VideoUploadPanel` / `ExtractSettingsPanel` / `FrameResultGrid`(+ResultToolbar/FrameCard/MattingOpsBar) / `MattingPanel`(空壳子组件) | 仅 `types.ts` 加类型，不接后端 |
| **L2 中等** | 后端从0到1 | B | 接 SAM2 视频预测器 | 后端 `_sam2_load_video_predictor` / `_predict_refined` / `_auto_matting_video_prop` | `_tasks`+3字段、`frame`+4字段、`/propagate`、`/refine`、`/interactive`改造 |
| **L3 较深** | 前端功能 | C | 5 能力落 4 子组件 | `CandidateSwitcher` / `NegPointsEditor` / `PropagateRunner` / `MaskRefinePanel` + AMG 兜底按钮 | 消费 L2 字段，无新端点 |
| **L4 最深** | 边界鲁棒 | 风险表(六节) | 防半截态/失效/误抠 | 无新模块，在 L3 组件内处理 | 无新字段 |

### 9.2 单向因果链（不可打乱的顺序）

```
抽帧(原料) → 传播(主干跟踪) → 候选(选松紧) → 负样本(纠错) → 精修(收口)
    L1产出       L2/L3主干       L3交互层       L3交互层        L3收口层
```
- 任何打乱顺序的设计都会产生组合爆炸 → 由 1.5 单向流水线铁律锁死。
- `propagate` 是唯一主干；`batch?mode=independent` 是旧法兼容，不进入此链。

### 9.3 合并应对矩阵（所有场景收敛到同一套端点+字段）

| 用户场景 | 是否新写逻辑 | 合并落点 |
|----------|------------|---------|
| 单图去背景 | 否 | `interactive` + 流水线 ①②③ |
| 旋转视频整段（核心） | 否 | `propagate`（首帧做①，逐帧②③补救） |
| 旧批量同坐标 | 否 | `batch?mode=independent` 原样保留 |
| 跟踪失败补救 | 否 | `refine`（流式③） |
| 无人框选兜底 | 否 | AMG 走同一条 `interactive` |

> 合并核心：所有"抠图"最终收敛到 `interactive / propagate / refine` 三端点 + 同一套 frame 字段
> （`track_ok / matted_candidates / refined / mask_input_b64`）；前端 4 子组件共享 `MattingPanel` 入参，不各自拉数据。

### 9.4 三层不可妥协原则（顶尖分界）

1. **单向数据流**：State 只在 `VideoToImgsPage`，子组件 props 读 + 回调写（3.3/3.4）。
2. **单向精修流水线**：候选→负样本→精修 顺序铁律（1.5），杜绝 3×2×3 组合爆炸。
3. **能力→组件→字段 三重闭环**：每能力唯一组件落点 + 唯一字段承载（1.4 + 验收第 11 条），无悬空、无遗漏。

### 9.5 每层验收闸门（不达标不进下一层）

- **L1 闸门**：主文件 ≤200 行、子组件 ≤400 行、`read_lints` 0 错、`vite build` exit 0、行为完全等价。
- **L2 闸门**：`/propagate` 返回每帧 `track_ok`、`/interactive` 返 3 候选带 `mask_input_b64`、`/refine` 写回 `refined:true`。
- **L3 闸门**：验收第 6~11 条全过（5 能力均有组件落点）。
- **L4 闸门**：风险表 9 行对策均可演示（传播中切会话不污染、frames 失效防护、AMG 需确认）。

---

## 十、2.0 续接契约（下游 3DGS 训练器消费字段 · 钉死）

> 本节回流自 `3DGS输入数据契约技术方案-v2.0.md`（第九节实施顺序第 5 步）。
> 目的：把 v1.2 产出字段显式声明为 2.0 正式输入契约，避免后续开发遗忘或破坏。

### 10.1 下游消费字段（铁律锁定，v1.2 改动不得删除/重命名）
| v1.2 字段 | 类型 | 2.0 消费方 | 续接方式 |
|-----------|------|-----------|----------|
| `matted_url` | str(RGBA PNG URL) | G1 images/ | 下载 → 存 images/{name}.png |
| `angle_deg` | float | G2 colmap/images.txt | 绕 Y 轴解析解 → 相机先验（**已产出但须保留，不得丢弃**） |
| `mask_input_b64` | str(base64 256×256) | G1 masks/ | 升采样 → 二值 masks/{name}.png |
| `track_ok` | bool | G4 闸门 | 统计 track_ok 占比 |
| `name` | str | G1/G2 全链路 | 文件名锚点（images/masks/colmap 同名） |

### 10.2 导出目录约定（2.0 G1 契约）
```
{dataset_root}/
├── images/{name}.png     # RGBA，与 v1.2 frame.name 同名
├── masks/{name}.png      # 二值，由 mask_input_b64 升采样或 alpha 兜底
├── manifest.json         # 每帧 {name, angle_deg, matted_url, track_ok, mask_coverage}
└── colmap/               # G2 产出 cameras.txt / images.txt
```

### 10.3 实施衔接顺序（v1.2 收口后）
1. v1.2 L1~L4 闸门验收（主文件≤200行、删 copy.tsx、5能力组件落点）
2. 2.0 G1+G4 先做（纯 Python，零 C++ 风险）：`/dataset/export` + 闸门自检
3. 2.0 G2 相机位姿（纯几何）：`pose_utils.py` angle_deg → COLMAP
4. 2.0 G3 折中路径（黑底 RGB 快速验证）→ G3 C++ fork（高成本独立排期）
5. 深度/超分/闭环留 v2.1+（不在本链路范围）

### 10.4 反向约束（1.2 改动前必读 2.0）
> ⚠️ **最重要**：v1.2 后续任何迭代，若触及以下字段/参数，必须先读 `3DGS输入数据契约技术方案-v2.0.md` 的 **第十~十四节**（反向参数契约 / 坐标系铁律 / 精度格式约束 / 偏离预警 / 链路复盘），并同步 bump `contract_version`。

### 10.5 已知偏差与修正计划（2026-08-08 核查）
> 核查 `src/web-frontend/src/admin/modules/media/` 真实代码后，发现 1.2 当前底座与 2.0 契约存在 3 处偏差，须修正后才算 2.0 合格底座：

| 编号 | 偏差 | 当前代码位置 | 2.0 要求 | 修正方案 | 优先级 |
|------|------|------------|---------|---------|--------|
| D1 | 文件名正则顺序反 | 后端 `media.py:226` `_{angle_deg:03d}deg_{seq:05d}` → `020deg_00001` | 2.0 §12 要求 `000_020deg` | 改为 `_{seq:03d}_{int(round(angle_deg)):03d}deg` | 高（G2 角度提取依赖） |
| D2 | frame 未预存 coverage | 后端 `media.py:218-330` 无 mask_coverage | 2.0 §10.1 P8 要求预存 | propagate/matting 后算 coverage 存入 frame | 中（性能损耗非阻断） |
| D3 | angle_step 默认 20° 视角数不足 | 前端 `VideoToImgsPage.tsx:301/537` 默认 20 | 2.0 G4 要求 ≥20 视角（360/step≥20 → step≤18） | 默认改 15（→24 视角）或 18（→20 视角） | 高（G4 闸门直接失败） |
| D4 | contract_version 缺失 | 无 | 2.0 §10.3 要求 | `/extract` 返回 + `/dataset/export` 校验 | 低（工程化防偏离） |
| D5 | L1 主文件未瘦身 | `VideoToImgsPage.tsx` 1694 行（验收≤200）；`copy.tsx` 2816 行冗余 | v1.2 L1 验收 | 删 copy.tsx + 主文件拆分 | 中（维护性） |

**修正顺序建议**：D3（一行改动影响最大）→ D1（G2 依赖）→ D2 → D4 → D5。

### 10.6 偏差修正状态（2026-08-08 已执行）
| 编号 | 状态 | 代码改动 |
|------|------|---------|
| D1 | ✅ 已修 | `media.py:226` suffix 改为 `_{seq:03d}_{angle:03d}deg`（如 `000_020deg`），与 2.0 P5 一致 |
| D2 | ✅ 已修 | `media.py:1992` frame 加 `mask_coverage`（=area_ratio 四舍五入4位）；fallback 路径加 `mask_coverage: None` |
| D3 | ✅ 已修 | `VideoToImgsPage.tsx:301/537` angleStep 默认 20→15（视角数 24≥20，G4 达标） |
| D4 | ✅ 已修 | `media.py:1357` `_tasks` 初始化加 `contract_version: "1.0"`；`/tasks/{id}` 自动返回 |
| D5 | ⏳ 待做 | 主文件瘦身 + 删 copy.tsx（维护性，不阻塞 2.0 接入） |

> 结论：D1~D4 已修正，1.2 现已是 2.0 的合格底座（G1~G4 输入契约全满足）。仅 D5 主文件瘦身待收口。

**1.2 侧强制约束速查（完整版见 2.0 第十~十二节）**：
| 字段/参数 | 1.2 强制约束 | 违反后果 |
|-----------|-------------|---------|
| `angle_deg` | 必须保留、非 null、精度≥0.1°、升序 | 丢弃→G2 退化、纯旋转重建失败 |
| `matted_url` | 必须 RGBA PNG 无损、长期可访问 | 改 RGB→G1 无法分离 alpha |
| `mask_input_b64` | 严格 256×256 单通道灰度 PNG base64 | 改尺寸→G1 mask 错位 |
| `name` | `^\d{3}_\d{3}deg$`、与 angle_deg 一致 | 重名/无角度→文件覆盖、colmap 错乱 |
| `angle_step` | 必须≤18°（保证≥20视角）、回传前端 | 改粗→G4 视角数不足 |
| `frame` 排序 | 按 angle_deg 升序 | 乱序→相机环绕方向错 |
| `track_ok` | propagate 必返、不恒 true | 不返→G4 闸门失效 |

**工程化防偏离**（2.0 第十三节）：PR 模板检查点 + `/dataset/export` 内置 `contract_check` 自检 + `pose_utils` 单测断言。即使 1.2 偏离，2.0 在导出第一步即报错阻断，不会让坏数据进训练器。

> **铁律**：v1.2 与 2.0 是上下游串联配合，不推倒重来。任何 v1.2 字段扩展须新增而非破坏上述契约；动 P1~P8 任一字段必须 bump `contract_version` 并评审 2.0。
