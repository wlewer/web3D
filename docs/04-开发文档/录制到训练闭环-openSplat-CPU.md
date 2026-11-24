# 录制 → 训练闭环（CPU / openSplat）

目标：把录制棚的多机位素材**一键**送进 openSplat 训练，并留下可判读的日志与参数，回答“这次录制素材到底有没有效”。

## 一键路径

1. 录制棚 `/admin/media/orbit-capture` → 模型中心 →「多演员」→ 载入场景。
2. 点 **导入训练**：
   - 按 24 机位导出 1920×1080 帧（训练紧取景 `margin=0.35`，主体填满画面）；
   - 同时导出**已知机位 + 网格点云**；
   - 上传到 `/api/v1/generation/opensplat/import-frames`，生成 `orbit_xxxxxxxx` 导入包；
   - 自动打开 `/admin/opensplat/generation?frames=orbit_xxxxxxxx&type=raw`。
3. 生成页自动装载帧，并对渲染素材**自动关闭「照片模糊筛选」**（渲染图整图拉普拉斯 ≈16 < 照片阈值 30，否则 24 张会被全数误杀）。
4. 点「开始生成」（默认 CPU / 4 线程 / max_image_size 2000 / 7000 步；AI 关闭）。

> 导入包带已知位姿时，提交走 `import_uid`，跳过二次上传；后端用 `--poses_json` **跳过 COLMAP SfM**，直接写 `cameras.bin / images.bin / points3D.bin` 后训练。

## 为什么合成素材要跳过 COLMAP

- 24 张渲染帧在旧口径下：SIFT 特征仅 200–500/图，mapper 直接
  `ERROR: failed to create sparse model -> No good initial image pair found`。
- 紧取景后特征提升到 ~1000/图，仍可能失败——合成图纹理平滑、背景均匀，COLMAP 自估不稳。
- 录制时本来就握有精确机位，用已知位姿直训才是正确工程路径。
- 实现：`vendors/openSplat/known_poses.py`（字节格式对齐 `colmap.cpp` / `point_io.cpp`），
  `train_pipeline.py --poses_json`；单测 `backend/tests/test_known_poses.py`。

## 关键参数（第一次实跑）

| 参数 | 值 |
|---|---|
| 设备 | cpu |
| 线程 | 4 |
| 迭代 | 7000 |
| max_image_size | 2000 |
| 帧数/分辨率 | 24 × 1920×1080 |
| AI（早停/筛图/顾问） | 全关（渲染素材） |
| sh_degree_interval | 1000 |
| downscale_factor | 1.0 |

早期基线：400 步已知位姿训练总耗时 **572s**（含容器启动与落盘），产物 745 KB PLY。

首跑素材（`orbit_0f0342db`，24 帧）：拉普拉斯中位 **35.5**（min 22.2 / max 51.2），主体占比 **46–100%**（紧取景已生效）。
首跑任务：`opensplat_8b1b3748`，CPU/4 线程/7000 步，日志 `backend/logs/opensplat/opensplat_8b1b3748.log`。

## 日志与体检

- 训练日志：`backend/logs/opensplat/<uid>.log`（COLMAP/步进/AI 决策/阶段进度）。
- 进度监控：`node scripts/monitor-training.mjs <uid>`（每分钟落盘，终态自动体检）。
- 素材体检：`node scripts/analyze-training-log.mjs <uid>` →
  `.workbuddy/training-audit-<uid>.json`（特征/内点/注册相机/稀疏点/步数/PLY 六项）。
- 前端：生成页轮询 `/api/v1/experimental/task/<uid>`，模型日志页签可看同任务。

## 接口

- `POST /api/v1/generation/opensplat/import-frames` — frames + `poses`(JSON) → `orbit_uid`
- `GET  /api/v1/generation/opensplat/imports/{uid}` — 帧清单 + `hasPoses`
- `GET  /api/v1/generation/opensplat/imports/{uid}/frames/{name}` — 受控取帧
- `POST /api/v1/generation/opensplat` — `import_uid`（必带 poses.json）或 files

## 已知边界

- 导入包目前无过期清理策略（需后续加保留期）。
- 点云来自可见网格顶点采样（最多 2 万点），颜色取顶点色或材质基色；不含遮挡剔除。
- 前端提交该任务时仍未把 uid 写进生成页地址，查看进度请用“模型日志”页签。
