# 给 Web3D 作者的改动方案：录制 → 训练闭环（CPU 可跑）

> 目的：把「录制棚抽帧 → 导入 openSplat → 真训练 → 日志判读 → 优化素材」变成产品能力。
> 约束：**不改生成页现有行为**（官方页面保持原样），新增能力放在录制侧与后端；生成页只作为素材落点与日志查看。
> 本文按“可独立评审、可独立回滚”的粒度拆分；本地已有一版实现与实测数据，供参考 cherry-pick。

---

## 0. 现状与基线（2026-11-24）

- 本地 openSplat：`v1.1.4`（`vendors/openSplat/VERSION`），Docker 镜像 `opensplat:cpu` / `colmap:cpu`。
- 录制素材：专用舞台场景，24 机位 × 1920×1080（紧取景 `margin=0.35`）。
  - 锐度（拉普拉斯）中位 **35.5**（22.2–51.2）；主体占比 **46–100%**。
- 已知位姿 400 步冒烟：**572s**，PLY **745 KB**。
- 首跑 7000 步（已完成）：**13h53m**（49,981s），均值 **7.13 s/步**；分阶段：1–3000 步 ~1.45 s/步，3000 后 ~6.5 s/步，6000 后 ~25 s/步。4 线程 CPU 370–400%，容器内存 1.2–1.8 GiB。
- 产物：`opensplat_8b1b3748.ply` 4.85 MB / **19,566 高斯**；包围盒 **3.40×3.60×3.83 m**（紧取景 margin=0.35 下主体未全入画）。
- 模型列表可见（完成/CPU/7000 迭代/可精修）。
- 合成素材走 COLMAP 的实测结论：特征 200–1000/图 → `No good initial image pair`；**已知位姿直训是可靠路径**。
- 渲染帧被“照片模糊筛选”误杀：整图拉普拉斯 ≈16 < 阈值 30，24/24 被拒。

---

## 1. 建议纳入正式版的改动（按优先级）

### P0（不做就无法闭环）

| # | 改动 | 价值 | 要点 |
|:--:|---|---|---|
| 1 | **导入包接口**：`POST /generation/opensplat/import-frames`（frames + poses）、`GET .../imports/{uid}`、`GET .../imports/{uid}/frames/{name}` | 让录制素材有稳定的服务端落点，生成页可复用；避免 localStorage 塞大图 | 目录隔离 `models/opensplat/_imports/orbit_xxxxxxxx/`；严格校验 uid/basename；返回 `hasPoses` |
| 2 | **录制棚「导入训练」按钮** | 一键：导出帧 + 已知位姿/点云 → 上传 → 创建训练任务 → 给出任务 ID | 已实测：`opensplat_468c3cf1` 60 步 117s 完成；步数可编辑（默认 7000） |
| 3 | **训练任务关联素材** | 事后分析“哪次录制素材配什么参数” | 任务记录 `import_uid`、素材体检分数、参数快照（device/threads/iters/max_image_size/framingMargin） |
| 4 | **素材保留与清理** | 防磁盘无限增长 | `_imports` 保留期（如 7 天）、按用户配额、失败任务可一键清理 |

### P1（决定质量与可解释性）

| # | 改动 | 价值 | 要点 |
|:--:|---|---|---|
| 5 | **已知位姿直训**（`--poses_json` 或直接支持 nerfstudio `transforms.json`） | 合成/虚拟舞台不必依赖 COLMAP | 写 COLMAP 二进制（cameras/images/points3D）；点云来自网格采样；无点云时给降级策略 |
| 6 | **素材体检前置** | 训练前就知道“这轮素材值不值得跑” | 锐度、主体占比、机位覆盖（复用 P1b 的 `stageCoverage`）、遮挡；输出建议等级 |
| 7 | **渲染素材的筛选口径** | 避免照片阈值误杀 | 由录制侧在导入参数中声明 `source=render`，训练管线据此跳过/放宽模糊筛选；**不改生成页 UI 行为** |
| 8 | **任务详情可解释** | 回答“多久、什么参数、为什么慢/失败” | 阶段耗时（COLMAP/训练/落盘）、步进速率、容器 CPU/内存、失败码 |

### P2（性能与上限）

| # | 改动 | 价值 | 要点 |
|:--:|---|---|---|
| 9 | **升级 openSplat → 1.2.2** | 压缩图像缓存（降内存）、zip 输入、tile-bin 溢出修复、更轻构建 | 1.2.2 变更：#250/#246；1.2.0：#245（masks/zip/leaner） |
| 10 | **CPU 构建优化** | 同样的素材更快 | CMake fast-math（上游 #191）；本地已有 `cpu-pgo-gen` / `cpu-pgo-csr-v1` / `cpu-nopgo-baseline` 可 A/B |
| 11 | **masks 支持** | 屏蔽地面/背景，主体训练质量显著提升 | 合成场景可由几何/背景色直接生成 mask；导入包增加 `masks/` |
| 12 | **队列化训练** | 排队/重试/取消/配额 | 复用 `stage_jobs` 状态机；Worker 消费；失败码可聚合 |

---

## 2. 接口契约（建议）

### 2.1 导入包

```http
POST /api/v1/generation/opensplat/import-frames
Content-Type: multipart/form-data
files: <png/jpg>...     # ≥2（建议 24）
poses: "{...}"          # 可选：已知机位 + 点云
meta:  "{...}"          # 场景/演员/机位/分辨率/framingMargin
→ 200 { data: { uid, count, hasPoses, frames:[{name,url}] } }
```

```json
// poses 结构
{
  "images": [{ "name": "cam_00.png", "position": [x,y,z], "target": [x,y,z], "up": [0,1,0] }],
  "points": { "xyz": [x,y,z...], "rgb": [r,g,b...] },
  "width": 1920, "height": 1080, "fovDeg": 50
}
```

```http
GET  /api/v1/generation/opensplat/imports/{uid}
→ 200 { data: { uid, count, hasPoses, meta, frames:[{name,url}] } }

GET  /api/v1/generation/opensplat/imports/{uid}/frames/{filename}   # 受控读帧
```

### 2.2 训练提交（两种，建议并存）

```http
POST /api/v1/generation/opensplat
# A. 官方页面路径：files=...
# B. 录制侧路径：import_uid=orbit_xxxxxxxx（要求导入包含 poses.json）
+ device=cpu num_threads=4 max_image_size=2000 iters=7000
+ ai_enabled=0 ai_early_stop=0 ai_image_filter=0 ai_param_advisor=0
+ sh_degree_interval=1000 downscale_factor=1.0
→ { uid, status:"processing", device, ... }
```

---

## 3. 已知位姿 → COLMAP 二进制（实现参考）

字节布局以此仓库源码为准：
- `vendors/openSplat/colmap.cpp`（cameras/images 读取）
- `vendors/openSplat/point_io.cpp`（points3D 读取）

要点：
- `cameras.bin`：u64 数量 → u32 id、i32 模型（PINHOLE=1）、u64 w/h、double fx/fy/cx/cy。
- `images.bin`：u64 数量 → u32 id、4×double qvec(w,x,y,z)、3×double tvec、u32 相机 id、文件名 `\0`、u64 二维点数（可为 0）。
- `points3D.bin`：u64 数量 → u64 id、3×double xyz、3×uint8 rgb、double error、u64 track 数（可为 0）。
- 位姿为 world→camera（OpenCV：x 右、y 下、z 前）；相机中心 `C = -Rᵀt`。
- 参考实现：本地 `vendors/openSplat/known_poses.py` + 单测 `backend/tests/test_known_poses.py`（roundtrip 校验相机中心）。

---

## 4. 训练日志与判读

- 日志真源：`backend/logs/opensplat/<uid>.log`（步进、阶段、失败原因）。
- 前端：官方「模型日志」页签即可看到任务（已验证 `opensplat_8b1b3748` 可见）。
- 建议加入任务详情的指标：
  - 阶段耗时：导入 → 位姿/COLMAP → 训练 → 落盘；
  - 步进速率（s/step）与预计剩余；
  - 容器 CPU%/内存峰值；
  - 素材体检：锐度/主体占比/覆盖/遮挡 → 等级建议。
- 本地工具：`scripts/analyze-training-log.mjs`（六项体检）、`scripts/monitor-training.mjs`（整夜监控+报告）。

---

## 5. 验收标准（逐条可测）

1. 录制棚点「导入训练」后 60s 内返回任务 ID，`_imports/orbit_xxx` 含 24 帧与 `poses.json`。
2. 同素材用已知位姿直训，400 步内产出非空 PLY；失败时任务详情给出稳定失败码。
3. 「模型日志」能查到该任务与实时进度；日志文件包含每 10s 至少一条进度。
4. 素材体检输出 6 项指标并在 UI 可见；`lap<30 且 source=render` 不触发“无合格图片”。
5. 7000 步首跑在 4 线程 CPU 上完成并记录总耗时、峰值内存、参数快照。
6. 导入包过期/超额被拒绝且有明确错误；删除后取帧 404。

---

## 6. 风险与回滚

| 风险 | 缓解 |
|---|---|
| 位姿约定错 → 训练崩/质量差 | 单测 roundtrip + 400 步冒烟闸门；错误码区分“位姿非法” |
| 点云来自网格采样，遮挡/颜色近似 | 首版接受；P2 用 masks/渲染深度改进 |
| 磁盘膨胀 | 保留期 + 配额 + 批量清理；失败任务独立清理 |
| 改动生成页逻辑 | **不做**：录制侧提交任务，生成页仅作为素材落点与日志查看 |
| 升级 1.2.2 破坏现有管线 | 独立镜像 tag（如 `opensplat:cpu-1.2.2`）+ A/B 通过再切默认 |

---

## 7. 本地实现清单（可参考/择优合并）

- 后端：`backend/app/api/v1/generation.py`（import-frames/imports/import_uid；注意 `files` 改为 Optional）
- 训练：`vendors/openSplat/known_poses.py`、`train_pipeline.py --poses_json`
- 测试：`backend/tests/test_known_poses.py`
- 录制侧：`StageMultiViewport.tsx::exportRigData`、`ModelHubModal.tsx`（导入训练按钮）、`i18n.ts`
- 脚本：`scripts/e2e/orbit-training-loop.mjs`、`scripts/e2e/opensplat-logs-visible.mjs`、`scripts/analyze-training-log.mjs`、`scripts/monitor-training.mjs`、`scripts/bench-cpu-images.mjs`
- 文档：`docs/04-开发文档/录制到训练闭环-openSplat-CPU.md`
- 提交：dev-one `f6755fc`、`0231387`、`e83c607`、`02dec10`（vendors 未入库）

---

## 8. 对 Web3D 的长期价值

1. **数据闭环**：每轮录制都能直接产出训练素材与训练结果，参数/日志可追溯。
2. **素材质量反馈**：训练前体检 + 训练后体检，能反向指导“取景/机位/纹理/遮挡”怎么改。
3. **CPU 可跑**：无 GPU 也能出结果，成本可控；GPU 可用时同一套接口直接切。
4. **不侵入官方生成页**：作者可独立维护生成算法，录制侧只负责“喂素材 + 记录参数”。
