# 数字舞台 · 技术实现与实施路线图

> 2026-11-22 · v1.2 · 面向产品 / 前端 / 后端 / 算法 / 运维
>
> 关联文档：[DESIGN.md](./DESIGN.md)、[TRAINING-DATA-SPEC.md](./TRAINING-DATA-SPEC.md)、[INTEGRATION.md](./INTEGRATION.md)、[DB-CHANGES.md](./DB-CHANGES.md)、[RELEASE-NOTES.md](./RELEASE-NOTES.md)
>
> 阶段验收与门禁：[DIGITAL-STAGE-ACCEPTANCE.md](./DIGITAL-STAGE-ACCEPTANCE.md)。**每阶段没有 Gate Report，不得进入下一阶段。**
>
> 说明：本文是**规划与设计文档**，不代表对应能力已全部实现。涉及新表/新接口的部分均标注阶段、迁移与回滚；未标注的均复用现有能力。

---

## 0. 一句话结论

**方向正确，但产品边界必须收紧：**

> 不做“又一个 3D 建模器”，做 **3D/4DGS 的数字录制棚 + 素材工厂 + 训练反馈闭环**。
>
> 已有静态 3D 单独复录价值低；把它作为舞台里的演员/道具，叠加环境、灯光、动作与多机位，才产生训练价值。
>
> 近期优先做 **P1 数字舞台 MVP**；视频驱动角色第二；真实多机位接入最后。

### 0.1 本轮代码审查修正（v1.1）

对照真实代码后发现原文有 4 个会误导开发的假设，已修正：

1. **演员不能写 `instance.data.stageActor`**：前端 `SceneInstance` 没有 `data` 字段；应扩展 `SceneInstance.stageActor`，由后端把整个实例序列化进 `scene_instances.data`。
2. **`SceneDataShape` 没有 `stage` 字段**：P1 零迁移≠零类型改动；必须显式扩展 `SceneDataShape.stage` 并补归一化。
3. **`CaptureViewport` 只接受单模型**：不能直接拿来做多演员舞台采集；必须新增 `StageCaptureAdapter`，复用 orbit-capture 的相机/质检/打包核心，而不是复用它的单模型视图。
4. **Scene Composer 只有 `room.defaultCamera`**，没有多机位 preset 体系：`StageConfig.cameraPresets` 是新增设计；P1 先接 1 个默认机位 + 现有 4D 阵列，不能宣称已有“多机位预设”。

---

## 1. 当前能力基线（代码证据）

| 能力 | 现有落点 | 现状 |
|:--|:--|:--|
| 场景编排 | `scene-composer`：`SceneDocument { room, instances, panels, cruise }`；`/api/v1/scenes` CRUD、`/manifest`、发布 | 可承载舞台环境、多实例、机位；没有“演员/表演时间线”语义 |
| 图片→3D | `GenerationPage` / `ProfessionalGenerationPage`：Hunyuan3D、TripoSR、SF3D、InstantMesh、TRELLIS 等入口；`/api/v1/generation/*/upload`、`/api/v1/generation/status/{task_id}` | 生成能力已有，但产物未自动进入舞台/录制 |
| 3D/4D 录制 | `orbit-capture`：3D 环绕、4D 多机位阵列、480 帧上限、训练等级、质检、ZIP/COLMAP | 已成型；当前一次只服务一个模型，且采集在浏览器端 |
| 档案/反馈 | `orbit_capture_profiles.snapshot.work` + `AssetLibrary`；知天下作品 iframe 预览、素材诊断 | 已有闭环雏形；诊断仍以人工复查 + 规则为主 |
| 任务基础设施 | FastAPI `BackgroundTasks` + Redis/Celery 配置存在；没有统一的 GPU 任务表/队列 | 长任务、取消、进度、重试与成本统计不足 |

### 1.1 明确还没有的能力

1. 舞台演员槽位、表演时间线、多人同场；
2. 单视频 → 可动数字人；
3. 真实多机位视频的标定、同步、导入与 4D 重建；
4. 多实例场景一次多机位采集；
5. 统一 GPU 任务编排、成本与失败观测；
6. 将“作品缺陷”自动映射回素材参数并回写。

---

## 2. 产品与素材定位

### 2.1 定位

| 维度 | 定位 |
|:--|:--|
| 产品 | 虚拟数字录制棚 / 训练素材工厂 |
| 核心产物 | 可训练、可复现、可评估的 3D/4DGS 素材包 |
| 不是 | 通用 3D 建模器；通用 AI 视频生成器；电影级成片工具 |
| 差异化 | 机位/时间/光照可复现 + 训练门禁 + 作品反馈闭环 |

### 2.2 已有静态 3D 的价值

| 场景 | 价值 |
|:--|:--|
| 只做静态展示 | 低：再录一遍不会提升原模型精度 |
| 作为舞台演员/道具 | 高：叠加环境、灯光、动作、多机位，可产出 4D/多视角训练素材 |
| 作为 3DGS 微调底模 | 中：可做多视角数据增强、重打光、重取景 |

### 2.3 AI 短剧/大片

可行定位是 **AI 虚拟制作 + 数字资产工厂**，不是“一键电影级成片”：

- 适合：数字人、预演、短片段、舞台化内容、资产批量生产；
- 不适合：当前 4DGS 直接承诺写实长镜头电影级质量；
- 最终写实成片仍需要真实多机位采集或高端生成视频模型。

---

## 3. 高端能力差距

| 能力 | 当前 | 目标 | 优先级 | 开源候选（许可证需复核） |
|:--|:--|:--|:--:|:--|
| 舞台/演员/时间线 | 场景多实例，但无演员语义 | 舞台 DCC：环境 + 演员槽 + 时间线 + 机位预设 | P1 | SceneComposer 自研；参考 Blender/Godot 场景图 |
| 多实例一次采集 | 单模型采集 | 一个舞台、多演员/道具一次 4D | P1 | 复用 Three.js 渲染与现有 CaptureViewport |
| 图片→3D | 已有生成入口 | 产物自动入舞台、自动缩放/贴地/朝向 | P1 | TRELLIS、Hunyuan3D、TripoSR、SF3D、InstantMesh |
| 单视频→数字人 | 无 | 10–30s 视频生成可动 avatar，进舞台 | P2 | GaussianAvatar、GAGAvatar、FHAvatar、IDOL |
| 真实多机位 4D | 无 | 12–24 机位导入、标定、同步、4DGS | P3 | EasyVolcap、4K4D 相关采集/重建管线、COLMAP |
| 长任务编排 | BackgroundTasks | 队列、进度、取消、重试、成本 | P1.5 | Redis + ARQ/Celery；对象存储 |
| 训练反馈自动化 | 人工绑定/诊断 | 缺陷标签→参数建议→自动重录 | P2.5 | 规则引擎先行，视觉模型后置 |
| 生成资产优化 | 原始生成网格 | 重拓扑、UV、PBR、LOD | P2 | Blender headless、InstantMeshes、xatlas 等 |

---

## 4. 目标架构

```
┌──────────────────────────────────────────────────────────────────┐
│ Web 前端                                                         │
│  Scene Composer（舞台）  Orbit Capture（导播/录制）  Asset Library │
│      │                         │                         │        │
│      └─────────────┬───────────┴─────────────┬───────────┘        │
│                    ▼                         ▼                    │
│              StageDoc / Take            Capture Pack              │
└────────────────────┬─────────────────────────┬────────────────────┘
                     │ API                     │ API
┌────────────────────▼─────────────────────────▼────────────────────┐
│ FastAPI 后端                                                       │
│  StageService   GenerationService   CaptureService                 │
│  AvatarService  TrainingService     WorkFeedbackService            │
│  JobOrchestrator（Redis + ARQ/Celery）                             │
└───────┬──────────────────┬──────────────────┬─────────────────────┘
        │                  │                  │
        ▼                  ▼                  ▼
  对象存储/模型库      GPU Worker         外部平台
  (帧/视频/模型)     (生成/重建/训练)     (知天下/4DGS/云生成)
```

### 4.1 分层原则

1. **Scene Composer 升为舞台主界面**；
2. **orbit-capture 抽成“虚拟录制引擎”**：机位、轨迹、4D、质检、导出；
3. **单资产快速录制保留**，不强迫所有流程进舞台；
4. **长任务全部走队列**，不阻塞 FastAPI 请求；
5. **采集可以继续在浏览器端**（当前保真、零同步误差），未来再评估 GPU 渲染农场；
6. **多实例采集必须新增 `StageCaptureAdapter`**：`CaptureViewport` 当前只接受单模型，不能直接复用为多演员舞台采集。

### 4.2 采集端选择

| 方案 | 优点 | 缺点 | 阶段 |
|:--|:--|:--|:--|
| 浏览器 WebGL 采集（现状） | 与预览同源、零同步误差、实现成本低 | 受本机 GPU/内存限制；480 帧上限 | P1 |
| 后端 GPU 渲染农场 | 可长序列、批量、无人值守 | 需要 GPU/Chromium/D3D11 或 Vulkan 环境；成本高 | P3 评估 |

---

## 5. 数据模型设计

### 5.1 P1：复用 `scenes.data`，零迁移

不新建舞台表。把舞台语义写进 `SceneDocument.data.stage`（现有 JSON 扩展位），并同步扩展前端类型 `SceneDataShape.stage` 与 `SceneInstance.stageActor`：

```ts
// 单一真源：演员就是 SceneDocument.instances 里的一个实例，
// 舞台元数据挂在 instance.stageActor（前端类型扩展），后端随 scene_instances.data 持久化。
// 禁止另存一份 actors[]。
interface StageConfig {
  version: 1;
  environment: {
    presetId: string;
    floor: 'none' | 'studio' | 'stage' | 'outdoor';
    background: '#000000' | string;
    lightingPreset: 'training' | 'showcase' | 'dramatic';
  };
  timeline: {
    durationSec: number;
    fps: number;
    takes: StageTake[];
  };
  /** P1 先只接 1 个默认机位；多机位 preset 是 P1b/P2 新增能力 */
  cameraPresets: StageCameraPreset[];
}

interface StageActorMeta {
  source: 'model_library' | 'ai_generated' | 'video_avatar';
  /** 采集时动态来源；不要和 SceneInstance.motion（展示自转）混用 */
  motion?: { kind: 'clip' | 'procedural' | 'none'; clip?: string; spin?: number };
  visible: boolean;
}

interface StageTake {
  id: string;
  instanceId: string;   // 指向 SceneDocument.instances[].instanceId
  motion: StageActorMeta['motion'];
  startSec: number;
  durationSec: number;
}
```

必须同步的前端类型（P1 强制）：

```ts
// scene-composer/types.ts
interface SceneInstance {
  // …现有 model/alias/transform/motion/fit/hotspot/notes/info/posterImage…
  /** 数字舞台演员元数据；旧文档缺省 = 普通展厅实例 */
  stageActor?: StageActorMeta;
}

interface SceneDataShape {
  // …现有 audioGuide/panel/cards/overlay/twin/fences/orbitBound…
  /** 数字舞台环境/时间线/机位；旧场景缺省 = 普通展厅 */
  stage?: StageConfig;
}
```

- 复用现有 `/api/v1/scenes` 的保存/发布/版本控制；
- 后端 `scene_instances.data` 是整条实例 JSON 的权威载荷，`stageActor` 随它落库，**不需要加列**；
- 演员模型、位置、缩放走现有 `SceneInstance.model/transform`；
- `environment` / `floor` / `lightingPreset` / `cameraPresets` 都是**新增舞台语义**，当前 Scene Composer 只有 `room.defaultCamera` 与基础渲染，不存在现成舞台预设；P1 先做最小 studio 地面/背景/光照，不要宣称“已有完整舞台 DCC”；
- 旧场景无 `data.stage` 时按“展厅”处理；
- 不新增列、不做 Alembic；
- 回滚：忽略 `data.stage` / `instance.stageActor` 即可。

### 5.2 P2/P3：新增任务与作品表（需要迁移）

仅在设计评审通过后实施；全部为**新增表**，不改既有列。

```sql
-- 长任务统一表（也可拆分为 avatar_jobs / training_jobs）
CREATE TABLE stage_jobs (
  id VARCHAR(36) PRIMARY KEY,
  tenant_id VARCHAR(36),
  created_by VARCHAR(36) NOT NULL,
  kind VARCHAR(24) NOT NULL,          -- avatar / training / capture / analysis
  status VARCHAR(16) NOT NULL,        -- queued / running / succeeded / failed / cancelled
  progress REAL NOT NULL DEFAULT 0,
  payload JSON,
  result JSON,
  error TEXT,
  cost_cents INTEGER,
  created_at TIMESTAMPTZ,
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ
);
CREATE INDEX ix_stage_jobs_owner_created ON stage_jobs (created_by, created_at DESC);

-- 训练作品归一化（当前 snapshot.work 仍是真源；此表用于跨模型分析）
CREATE TABLE trained_works (
  id VARCHAR(36) PRIMARY KEY,
  tenant_id VARCHAR(36),
  created_by VARCHAR(36) NOT NULL,
  profile_id VARCHAR(36),
  model_key VARCHAR(512),
  platform VARCHAR(32) NOT NULL,      -- zhitianxia / other
  work_url TEXT NOT NULL,
  work_id VARCHAR(128),
  status VARCHAR(16),
  metrics JSON,
  defects JSON,
  note TEXT,
  bound_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
);
CREATE INDEX ix_trained_works_owner_model ON trained_works (created_by, model_key);
```

- 迁移：只新增表/索引，无破坏性变更；
- 回滚：停用相关服务并保留表；前端回退后忽略新表；
- 如果暂不引入新表：作品继续写 `orbit_capture_profiles.snapshot.work`，分析字段写 `snapshot.work.analysis`。

---

## 6. 接口设计

### 6.1 复用现有接口

| 用途 | 现有接口 |
|:--|:--|
| 场景 CRUD / 发布 | `/api/v1/scenes*` |
| 图片→3D | `/api/v1/generation/upload`、`/generation/triposr/upload`、`/generation/sf3d/upload`、`/generation/instantmesh/upload`、`/generation/status/{task_id}` |
| 录制档案/会话 | `/api/v1/orbit-capture/profiles`、`/orbit-capture/state` |
| 模型库 | 现有模型列表/上传接口 |

### 6.2 新增接口（P1/P2/P3）

| 方法 | 路径 | 阶段 | 说明 |
|:--|:--|:--:|:--|
| POST | `/api/v1/avatar/jobs` | P2 | 上传视频创建数字人任务 |
| GET | `/api/v1/avatar/jobs/{id}` | P2 | 进度/结果/错误 |
| POST | `/api/v1/training/jobs` | P2.5 | 提交训练包到平台或本地训练 |
| GET | `/api/v1/training/jobs/{id}` | P2.5 | 训练状态与指标 |
| POST | `/api/v1/works` | P2.5 | 绑定训练作品 |
| GET | `/api/v1/works/{id}/analysis` | P2.5 | 作品→素材诊断 |
| POST | `/api/v1/capture/jobs` | P3 可选 | 后端 GPU 采集任务（浏览器采集不需要） |

### 6.3 契约原则

- 所有接口 `get_current_user`，按 `created_by` 隔离；
- 长任务返回 `202 + job_id`，前端轮询或 SSE；
- 大文件走对象存储/预签名 URL，不塞 JSON；
- 任务幂等键：`userId + kind + inputHash`；
- 统一错误码：`GPU_BUSY`、`MODEL_LICENSE`、`INPUT_INVALID`、`TRAINING_FAILED`、`PLATFORM_AUTH`。

---

## 7. 开发执行代码逻辑

### 7.1 场景 → 演员

```ts
async function addActorFromGeneration(sceneId: string, jobId: string) {
  const job = await getGenerationJob(jobId);
  if (job.status !== 'succeeded') throw new Error('GENERATION_NOT_READY');

  const model = await registerModelAsset(job.result.modelUrl); // 现有模型库
  const scene = await getScene(sceneId);

  // 演员 = 普通 SceneInstance + stageActor 元数据（不另建 actors[]）
  // 必须走 createInstance：补齐 fit/hotspot/notes/info/posterImage/shotCamera 等必填字段
  const instance: SceneInstance = {
    ...createInstance(model, model.name, autoPlaceOnFloor(model.bounds)),
    stageActor: {
      source: 'ai_generated',
      motion: { kind: 'none' },
      visible: true,
    } satisfies StageActorMeta,
  };

  scene.instances.push(instance);
  await saveScene(scene); // PUT /scenes/{id}
  return instance;
}
```

### 7.2 舞台 → 4D 采集

```ts
async function captureStage(sceneId: string, takeId: string) {
  const scene = await getScene(sceneId);
  const stage = scene.data?.stage;
  if (!stage) throw new Error('NOT_A_STAGE');

  const actors = scene.instances.filter((it) => it.stageActor?.visible !== false);
  // P1：浏览器渲染舞台，复用 orbit-capture 的相机/质检核心
  const renderer = createStageRenderer(scene);
  const rig = buildRig(stage.cameraPresets, actors);
  const frames: CapturedFrame[] = [];

  for (const t of momentTimes(rig)) {
    for (const camera of rig.cameras) {
      const frame = await renderer.render({ time: t, camera, scene, actors });
      frames.push(await analyzeFrame(frame)); // 现有 quality.ts
    }
  }

  const pack = await buildRigDatasetZip(frames, {
    sceneId, takeId, rig, quality: QUALITY_4D,
  });
  await writeProfile(pack); // 现有模型档案
  return pack;
}
```

`StageCaptureAdapter` 的职责边界：

- 输入是整个 `SceneDocument`（包含 `instances[]`），不是单个 `modelUrl`；
- 复用 orbit-capture 的 `buildRig / momentTimes / runRigCapture / quality / zip`，**不复用 `CaptureViewport` 的单模型加载与 setMotion 逻辑**；
- 渲染端必须使用能承载多实例的 Stage Root（SceneCanvas/独立 Three.js 场景），冻结时间后逐机位出帧；
- 输出仍是现有 4D 包契约，保证训练侧零改动。

### 7.3 单视频 → 数字人

```ts
async function createAvatarJob(video: File, options: AvatarOptions) {
  const asset = await uploadToObjectStore(video);
  const job = await db.stageJobs.create({
    kind: 'avatar',
    status: 'queued',
    payload: { videoUrl: asset.url, options },
  });
  await queue.enqueue('avatar.reconstruct', { jobId: job.id });
  return job;
}

// worker
async function runAvatarJob(jobId: string) {
  const job = await db.stageJobs.get(jobId);
  try {
    await update(job, { status: 'running' });
    const video = await download(job.payload.videoUrl);
    const masks = await sam2.segment(video);          // 可选
    const smpl = await fitSMPLX(video, masks);        // 姿态/形状
    const avatar = await gaussianAvatar.train(video, smpl);
    const glb = await exportAvatar(avatar);
    const url = await uploadToObjectStore(glb);
    await update(job, { status: 'succeeded', result: { modelUrl: url } });
  } catch (e) {
    await update(job, { status: 'failed', error: String(e) });
  }
}
```

### 7.4 训练 → 作品 → 诊断

```ts
async function bindWork(profileId: string, url: string) {
  const work = parseWorkUrl(url); // 知天下 ID / URL
  await orbitProfiles.setWork(profileId, work); // 现有 snapshot.work
  await queue.enqueue('work.preview', { profileId, workId: work.id });
}

async function diagnoseWork(profileId: string) {
  const [profile, work, metrics] = await Promise.all([
    getProfile(profileId),
    getWork(profileId),
    fetchPlatformMetrics(work),
  ]);

  const defects = classifyDefects(metrics, work); // 视觉模型/人工标签
  const advice = recommendMaterialChanges(profile, defects);

  await saveWorkAnalysis(work.id, { defects, advice });
  return { defects, advice };
}
```

### 7.5 前端接入点

| 模块 | 改造 |
|:--|:--|
| `scene-composer` | 增加“舞台模式”：环境预设、演员槽、时间线、机位预设 |
| `orbit-capture` | 抽出 `CaptureEngine`（rig/trajectory/quality/zip），供舞台与单资产共用 |
| `AssetLibrary` | 作品绑定扩展为“作品 + 训练任务 + 诊断结论” |
| 新舞台页 | 或直接在 Scene Composer 增加“舞台/录制”抽屉，避免新壳重复 |

---

## 8. 实施路线图

> 每阶段进入/退出、量化指标、证据、回滚与签核见 [DIGITAL-STAGE-ACCEPTANCE.md](./DIGITAL-STAGE-ACCEPTANCE.md)。未过 Gate 不得启动下一阶段。

### P0 · 基础确认（1 周）

- 确认 P1 只复用 `scenes.data`，不建新表；
- 定义 `StageConfig` / `StageActorMeta` / `StageTake` schema；
- 选定 1 个 AI 生成引擎（建议 TripoSR CPU 或 Hunyuan 云，按 GPU 条件）；
- 验收：schema 评审通过，能用现有场景保存/恢复。

### P1 · 数字舞台 MVP（4–6 周，拆两段）

**P1a · 单演员基础舞台（1–2 周）**

- 前端：`SceneDataShape.stage` / `SceneInstance.stageActor` 类型扩展；训练背景/灯光预设；AI 生成角色入实例；
- 采集：复用现有单模型 `CaptureViewport`，只录 1 个演员 + 纯色/训练灯光，**不含 3D 舞台环境组**；
- 验收：1 演员 + 训练背景 → 24 机位 / 480 帧 / 1080p / 4D / T1 / 100% 质检。
- 风险：低；可先验证“舞台保存→录制”主链路。

**P1b · 多演员/3D 舞台（2–4 周）**

- 新增 `StageCaptureAdapter`：读取整个 `SceneDocument.instances`，逐实例渲染并复用 orbit-capture 的相机/时间轴/质检/ZIP 核心；
- 新增最小 studio 地面/环境/灯光组；
- 不允许直接把 `CaptureViewport` 的单模型逻辑硬套多实例；
- 验收：1 个 3D 舞台环境 + 2–3 演员同场 → 24 机位 / 480 帧 / T1 / 100%；
- 风险：多实例渲染性能、内存、遮挡；必要时先降演员数或分辨率。

> **P1b 技术进度（2026-11-23）**：专用测试场景 3 演员 → 24 机位×20 时刻 1920×1080、QC 100%、**T1**（Idle 142–164s / ZIP ≈50MB，含遮挡元数据）；`StageCaptureAdapter` 已归位（4 项单测）。动作取景为**显式开关**（默认关=静态包围盒，保持既有等级）；遮挡按机位写入 metadata（`occlusion` + 逐帧 `occluded_actors`）；异单位资产可“按声明身高校正”（本机保存，不改场景）。E2E 冒烟入库 `scripts/e2e/p1b-smoke.mjs`（含 480 帧打包与 ZIP 元数据断言）。G1b 为 Owner 单签**条件通过**，frontend/backend/qa 三方签核仍缺；真实 Fox 类资产尚未实测。证据：[stage-gates/p1b-progress-2026-11-23.json](./stage-gates/p1b-progress-2026-11-23.json)。

> P1 总计 4–6 周；若只追求“先有舞台 Demo”，P1a 可独立交付。

### P2 · 视频驱动角色（6–10 周）

- 单视频上传、掩码、SMPL-X 拟合、GaussianAvatar/GAGAvatar 训练；
- 产物 GLB/GS 进入舞台演员槽；
- GPU Worker（建议 ≥16GB 显存；当前 GTX 960M 4GB 不够）；
- 验收：10–30s 视频 → 可动角色 → 舞台 → 2s 4D 包；明确质量等级（可用/预演/精品）。

### P3 · 真实多机位接入（8–12 周）

- 多机位视频上传、COLMAP/标定、同步、4D 重建（EasyVolcap/4DGS 路线）；
- 先支持短片段 2–5s，再评估长序列；
- 验收：12–24 机位、1080p、T1/T2 包；
- 风险：硬件、标定、存储、重建时长。

### P4 · AI 导演与自动调优（持续）

- 作品缺陷标签、素材参数归因、自动建议/重录；
- 训练任务看板、成本/时延/合格率；
- 验收：同一模型迭代 2 轮，作品缺陷率可量化下降。

---

## 9. 关键决策与风险

| 决策/风险 | 建议 |
|:--|:--|
| GPU | 不在本机硬扛 TRELLIS/Hunyuan 大模型；优先云 API 或专用 GPU Worker |
| 采集端 | P1 保持浏览器采集；P3 再评估后端渲染农场 |
| 数字人路线 | 先接单视频 GaussianAvatar/GAGAvatar，不先做全身多机位 |
| 开源许可证 | 每个候选必须核对 LICENSE；SMPL-X、3DGS 原实现等可能限制商用 |
| AI 成片预期 | 对外表述为虚拟制作/预演/资产工厂，不承诺电影级成片 |
| 数据隐私 | 真实演员视频/多机位素材必须按用户隔离、加密存储、可删除 |
| 长任务 | 必须有取消、重试、超时、成本上限与失败原因 |

---

## 10. 验收指标（KPI）

- 舞台包：24 机位 / 480 帧 / 1080p / 4D / 合格率 100%；
- 训练包：T1 达成率、T2 尝试率、训练失败原因可解释；
- 效率：从舞台保存到训练包下载 ≤ 5 分钟（本机 1080p）；
- 质量：作品复审缺陷分类覆盖边缘漂浮、纹理糊、空洞、重影、底部/背面缺失；
- 成本：单模型生成/训练成本、GPU 时长、失败重试成本；
- 闭环：同一模型 2 轮迭代后，缺陷率下降可度量。

---

## 11. 开源社区参考（选型前必须核对 LICENSE 与商用条款）

| 方向 | 项目 | 用途 | 备注 |
|:--|:--|:--|:--|
| 3DGS 训练/渲染 | [gsplat](https://github.com/nerfstudio-project/gsplat) | CUDA 加速训练/渲染 | 先核对许可证与 CUDA 版本 |
| 3DGS 原实现 | [gaussian-splatting](https://github.com/graphdeco-inria/gaussian-splatting) | 基线/对照 | 原实现商用条款需核对 |
| 4D 动态场景 | [4DGaussians](https://github.com/hustvl/4DGaussians) | 4DGS 基线 | 研究代码，工程化需重构 |
| 多机位体视频 | [EasyVolcap](https://github.com/zju3dv/EasyVolcap) | 多机位 4D 重建/渲染 | 数据格式与标定需验证 |
| 数字人（单视频） | [GaussianAvatar](https://github.com/aipixel/GaussianAvatar) | 单视频可动高斯人体 | 依赖 SMPL-X，许可证需核对 |
| 数字人（单图/头肩） | [GAGAvatar](https://github.com/xg-chu/GAGAvatar) | 可动高斯头像 | 研究级，适合预研 |
| 图片→3D | [TRELLIS](https://github.com/microsoft/TRELLIS) | 单图→3D 资产 | 显存/依赖门槛高 |
| 图片→3D | [Hunyuan3D](https://github.com/Tencent-Hunyuan/Hunyuan3D-2) | 高质量生成 | 腾讯社区许可证 |
| 图片→3D | [TripoSR](https://github.com/VAST-AI-Research/TripoSR) | 快速概念验证 | 适合 CPU/低门槛试验 |
| 图片→3D | [InstantMesh](https://github.com/TencentARC/InstantMesh) | 网格生成 | 需验证质量/许可 |
| 多机位采集 | [4K4D](https://github.com/zju3dv/4K4D) | 4K 动态人体采集/渲染 | 硬件与数据门槛高 |
| 标定/SfM | [COLMAP](https://github.com/colmap/colmap) | 相机标定/稀疏重建 | BSD，工程成熟 |
| 掩码 | [SAM 2](https://github.com/facebookresearch/sam2) | 视频分割 | 许可证需核对 |
| 人体参数模型 | [SMPL-X](https://github.com/vchoutas/smplx) | 人体姿态/形状 | **通常非商用**，必须核对 |

---

## 12. 结论与下一步

1. **方向判断：正确。** 竞争点不在“生成一个 3D 模型”，而在“把资产/表演组织成可训练素材”的舞台与反馈闭环。
2. **P1 先做舞台 MVP，不先做真棚和电影级生成。** 这是投入产出比最高、且能复用现有代码的路径。
3. **P2 再补视频驱动角色。** 这是从“已有资产”走向“真人表演”的关键一跳。
4. **P3 最后接真实多机位。** 成本最高，但决定最终写实上限。
5. **所有新增表/接口按本文第 5/6 节执行；P1 零迁移，P2/P3 只增不删，保留回滚路径。**


---

## 13. 后端落地文件清单（按现有工程结构）

### 13.1 直接复用（P1 不改后端表）

| 现有文件 | 用途 |
|:--|:--|
| `backend/app/api/v1/scenes.py` | 场景 CRUD / manifest / 发布；P1 舞台复用 |
| `backend/app/models/scene.py` | `scenes` / `scene_instances`；舞台只写 `data` JSON |
| `backend/app/schemas/scene.py` | SceneDocument 请求/响应 |
| `backend/app/services/scene_service.py` | 场景保存、实例同步、发布快照 |
| `backend/app/api/v1/generation.py` | 图片→3D 上传/状态查询 |
| `backend/app/services/generation/*` | 各生成引擎适配 |
| `backend/app/api/v1/orbit_capture.py` | 录制档案/会话 |
| `backend/app/models/orbit_capture.py` | profiles / user_state |
| `backend/app/services/orbit_capture_service.py` | 档案隔离、乐观锁、墓碑 |
| `backend/app/dependencies.py` | `get_current_user` |

### 13.2 拟新增（P2/P3，评审通过后）

| 拟新增文件 | 责任 |
|:--|:--|
| `backend/app/models/stage_job.py` | `stage_jobs` 任务表 |
| `backend/app/models/trained_work.py` | `trained_works` 归一化作品表 |
| `backend/app/schemas/stage_job.py` | 任务请求/响应/状态机 |
| `backend/app/schemas/trained_work.py` | 作品绑定/诊断响应 |
| `backend/app/api/v1/avatar.py` | `/avatar/jobs` |
| `backend/app/api/v1/training.py` | `/training/jobs` |
| `backend/app/api/v1/works.py` | `/works` 绑定/诊断 |
| `backend/app/services/stage_job_service.py` | 任务 CRUD、幂等、取消 |
| `backend/app/services/avatar_service.py` | 预处理、SMPL-X、avatar 训练编排 |
| `backend/app/services/training_service.py` | 平台/本地训练适配 |
| `backend/app/services/work_feedback_service.py` | 作品指标、缺陷归因、素材建议 |
| `backend/app/services/object_storage.py` | 预签名 URL/生命周期（若尚无统一封装） |
| `backend/app/workers/arq_app.py` | 队列入口（ARQ/Celery 二选一） |
| `backend/app/workers/avatar_worker.py` | GPU avatar 任务 |
| `backend/app/workers/training_worker.py` | 训练任务 |

### 13.3 注册与配置

- `backend/app/models/__init__.py`：import 新模型，确保 `create_all` 能建表；
- `backend/app/api/v1/__init__.py`（或 main 路由注册处）：挂载 `avatar/training/works`；
- `backend/app/config.py`：新增 `DIGITAL_STAGE_ENABLED`、`STAGE_QUEUE_URL`、`OBJECT_STORAGE_*`、`AVATAR_GPU_POOL`、`TRAINING_PROVIDER`；
- 默认关闭新能力，按用户/租户灰度；P1 不依赖任何新开关。

### 13.4 迁移与回滚

- P1：不迁移；前端写 `Scene.data.stage` 与 `SceneInstance.stageActor`，后端分别落 `scenes.data` / `scene_instances.data` JSON；
- P2/P3：只新增表/索引；由现有 `schema_sync` 建表，生产如禁用自动建表则按 §5.2 DDL 手工执行；
- 回滚：关闭 feature flag → 前端回退 → 保留新表（不删数据）；确认无引用后再按运维流程归档；
- 禁止在回滚时删除 `orbit_capture_profiles.snapshot.work`；它是作品绑定真源。

---

## 14. 接口示例与任务状态机

### 14.1 创建 avatar 任务

```http
POST /api/v1/avatar/jobs
Content-Type: application/json

{
  "videoAssetId": "asset_xxx",
  "options": { "target": "full_body", "quality": "preview" }
}
```

```json
202 Accepted
{ "jobId": "job_xxx", "status": "queued" }
```

### 14.2 查询任务

```http
GET /api/v1/avatar/jobs/job_xxx
```

```json
{
  "id": "job_xxx",
  "kind": "avatar",
  "status": "running",
  "progress": 0.42,
  "stage": "smplx_fit",
  "error": null,
  "result": null
}
```

状态机：

```
queued → running → succeeded
   │        ├──→ failed
   │        └──→ cancelled
   └──────────────→ cancelled
```

约束：同一用户同一 `inputHash` 7 天内复用成功结果；取消只终止排队/可中断阶段；失败必须落结构化 `errorCode`。

### 14.3 作品绑定/诊断

```http
POST /api/v1/works
{ "profileId": "p_xxx", "platform": "zhitianxia", "url": "https://3d.explorerglobal.cn/model/gx4o8v42" }
```

```json
{
  "id": "w_xxx",
  "status": "bound",
  "analysis": {
    "defects": ["edge_floating", "texture_blur"],
    "materialAdvice": [
      "提高相邻视角重叠，优先补拍边缘",
      "检查出帧分辨率与 PNG 无损"
    ]
  }
}
```

---

## 15. 测试与上线检查

### 15.1 后端

- 单测：任务状态机、幂等键、租户隔离、乐观锁；
- 集成：scenes 保存 `data.stage` 后读回一致；旧场景无 stage 不报错；
- 迁移：新表 create/drop 演练；回滚后旧接口不受影响；
- 安全：越权 404、上传类型/大小限制、预签名 URL 过期。

### 15.2 前端

- 舞台：多实例增删改、保存/刷新恢复、旧场景兼容；
- 类型/归一化：`SceneDataShape.stage` 与 `SceneInstance.stageActor` 经保存/回读/`normalizeSceneData` 后不丢；
- 采集：多实例舞台一次 4D 输出、QC、ZIP、档案；
- 反馈：作品绑定、iframe 预览、诊断结论持久化；
- E2E：一条完整链路（AI 角色→舞台→4D→训练包→作品绑定）。

### 15.3 上线顺序

1. 后端 feature flag 默认关；
2. 前端舞台入口灰度；
3. 小流量验证任务队列与 GPU 成本；
4. 开启训练反馈归一化表双写；
5. 稳定后再评估关闭 `snapshot.work` 兼容读取。

---

## 16. P1 文件级任务清单（可直接排期）

> **执行进度（2026-11-22）**：第 1–4 项技术实现与验证已完成（G1a 技术检查全过，待产品/前端/后端/QA 签核）；第 5 项起受 G1a 签核门禁阻塞，未开工。证据：[stage-gates/p1a-progress-2026-11-22.json](./stage-gates/p1a-progress-2026-11-22.json)、[gate-G1a-2026-11-22.json](./stage-gates/gate-G1a-2026-11-22.json)。

| # | 阶段 | 任务 | 文件 | 验收 |
|:--:|:--:|:--|:--|:--|
| 1 | P1a | `SceneDataShape.stage` + `SceneInstance.stageActor` 类型与归一化 | `scene-composer/types.ts` | 旧场景兼容单测 |
| 2 | P1a | 舞台环境/演员槽 UI | `scene-composer/components/*` | 可保存/刷新恢复 |
| 3 | P1a | AI 生成结果入舞台 | `ModelHub` / `GenerationPage` 适配 | 生成→实例→贴地 |
| 4 | P1a | 单演员采集复用 | `orbit-capture/CaptureViewport.tsx` | 1 演员 480 帧/100% |
| 5 | P1b | StageCaptureAdapter（多实例） | 新增 `orbit-capture/StageCaptureAdapter.tsx` | 2–3 演员同场出帧 |
| 6 | P1b | 4D 包与 QC 复用 | `orbit-capture/core/*` | 480 帧/100% 合格 |
| 7 | P1b | 档案/作品绑定回归 | `orbit-capture/AssetLibrary.tsx` | 作品不丢、诊断可用 |
| 8 | P1b | 队列骨架（可选） | `backend/app/workers/*` | 任务可排队/查询/取消 |

> 原则：P1 不新增数据库表；P2 起才引入 `stage_jobs` / `trained_works`。任何提前建表都必须单独评审并补迁移/回滚。

---

## 17. 虚拟人 / 动作库（独立功能，不占 G0–G4 门禁）

- 技术路线与候选清单：[research/virtual-human/TECH-PLAN.md](../../../../../../../research/virtual-human/TECH-PLAN.md)
- 核心判断：LongCat 是音频驱动 **2D** 数字人视频，不是带骨骼的 3D 资产；最快闭环是「rigged humanoid + 动作库 → 现有 24 机位 T1」。
- 阶段：V1 动作库/clip → V2 LongCat 云 2D → V3 视频→4D 重建；均需单独许可与 GPU 评审。
- 仪表盘待办已拆分：核心「虚拟演员 · 动作驱动」与研究「数字人视频/4D重建（研究）」；研究线不阻塞 G2。
