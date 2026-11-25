# 引擎升级交付 · upgrade/main-2026-11（OpenSplat 1.2.2）

> 对应规范：[生成高斯界面与OpenSplat引擎升级规范-v1.0](./生成高斯界面与OpenSplat引擎升级规范-v1.0.md)
> 目标：`WebODM/OpenSplat main` 升级 + P0 重放，**不改生成页契约**，默认镜像切换前必须通过 A/B 闸门。

## 1. 分支与提交

- 引擎仓：`gitee.com/kk357924266/OpenSplat`
- 分支：`upgrade/main-2026-11`
- HEAD：`aa9c285 fix(cpu): P0 NaN guard under NoGradGuard [HONGYANG]`（P0 重放 `91db38d`）
- 基线：`WebODM/OpenSplat main @ 2b90bb4`（2026-11）
- 说明：GitHub 浅克隆历史补全失败（`Empty reply from server`），故以**源码快照**方式在内部仓库落分支（commit 信息标注上游 SHA），不影响源码内容复核。

## 2. P0 反证（终端输出）

```text
$ grep -c mip rasterizer/gsplat-cpu/gsplat_cpu.cpp
3
$ grep -c nan_to_num model.cpp
2
$ grep -c "eval-every" opensplat.cpp
2
```

- Mip 2D：`rasterizer/gsplat-cpu/{gsplat_cpu.cpp,bindings.h}` + `project_gaussians.*`（默认开启，保持旧口径）。
- NaN/Inf 守卫：`Model::optimizerStepCadence` 内梯度 `nan_to_num + clamp(±10)`，步进后参数再清一次。
- best checkpoint：`--eval-every`（默认 1000，仅当提供 `--val/--val-render` 生效），末步 PSNR 落后时用最优检查点覆盖产物。
- optimizer-state reset：上游重构了 densify/优化器调度，**未直接重放**；现由 `afterTrain` 的新调度承担，旧参数 `--reset-alpha-every` 无替代（见 §4）。

## 3. 构建

- 环境：Docker Desktop（Linux engine），基础镜像 `colmap:cpu`，libtorch **2.2.1+cpu**（本地 zip，cxx11 ABI），C++20。
- Dockerfile：`Dockerfile.cpu`（引擎分支内，tag 语义保持 `opensplat:cpu`）。
- 产物 tag：`opensplat:cpu-upgrade`（纯 1.2.2）与 `opensplat:cpu-upgrade-p0`（1.2.2+P0），均 5GB。
- 旧镜像已保留：`opensplat:cpu-old`（= 1.1.4+P0），**默认 `opensplat:cpu` 尚未切换**。

## 4. 参数映射（§5.2）

| 旧参数 | 1.2.2 状态 | 处置 | 影响 |
|---|---|---|---|
| `--warmup-length` | 已删除 | 映射 `--densify-from 0`（续训立即允许分裂） | 仅续训/精修路径使用；初训不受影响 |
| `--densify-grad-thresh` | 已删除，改为 `--loss-thresh`+边缘引导 | 建议 `0.0001 → loss-thresh≈0.1`，需 A/B | 未改造前**不得**用 1.2.2 跑续训/精修 |
| `--reset-alpha-every` | 无直接替代 | 废弃；观察 floater 数量 | 可能需在精修阶段补 opacity 重置 |
| `--split-screen-size` | 无直接替代 | 废弃；由新 densify 重要性机制替代 | 画质需 A/B |
| `--stop-screen-size-at` | 无直接替代 | 映射 `--densify-until`（近似） | 同上 |

> `train_pipeline.py` 属维护者范围：初训链路只传仍然存在的参数（本次已验证可解析）；**续训/精修路径仍传 5 个被删参数，切默认镜像前必须由维护者改造**。

## 5. 冒烟与 A/B（同一导入包 orbit_0f0342db，400 步，CPU/4 线程）

| 镜像 | 耗时 | PLY | 退出码 | 备注 |
|---|---:|---:|---:|---|
| `opensplat:cpu`（1.1.4+P0，基线） | 718s | 4,961,578 B | 0 | `opensplat_poses400_031710`；验证损失 0.2657（该镜像不打印 PSNR） |
| `opensplat:cpu-upgrade`（1.2.2） | **572s（−20.3%）** | 4,961,578 B | 0 | 峰值内存 ≈1.03 GiB；**PSNR 16.4708**；验证损失 0.1810（−31.9%）；`ab400_upgrade_041232` |
| `opensplat:cpu-upgrade-p0`（1.2.2+P0） | **581s（+1.6% vs 纯 1.2.2）** | 4,961,578 B | 0 | **PSNR 16.4710（+0.0002dB）**；best-checkpoint 实测 @50/100/150/200 = 15.57/16.40/16.43/16.47，末步即最优（无需覆盖） |

- PSNR 验证方式：直接用两轮训练产出的 `nerf_project` 以 `--val --val-image cam_00.png` 跑 200 步（未改 `train_pipeline`）。
  - 1.1.4 镜像不打印 PSNR，仅记录验证损失 0.2657；
  - 1.2.2 为 16.4708、1.2.2+P0 为 16.4710，均满足「≥基线−0.2dB」的口径（以可得数据计）。
  - 注意：MSYS/Git Bash 下 docker `-v` 需 `MSYS_NO_PATHCONV=1`，否则路径被改写（本次已踩坑）。
- 峰值内存采样：1.2.2 运行期 1.022–1.041 GiB（`.workbuddy/ab400-res.log`）；旧版同期未采样，7000 步基线曾见 1.2–1.8 GiB。

## 5.1 7000 步候选评测（未通过）

- 运行：`opensplat:cpu-upgrade-p0`，同导入包，7000 步，2026-11-25 05:14 起。
- 结果：**4542/7000 处容器被 SIGKILL（exit 137）**，pipeline 记录失败；最终 PLY 未产出。
- 已产出检查点：`upgrade7000_051356_2333.ply`（**28,712 高斯 / 7.12MB**）；死亡前容器内存采样 **1.34 GiB / 3.83 GiB**，未见高斯数量爆炸。
- 段速率：1–1000 1.71s/step，1000–2000 2.38，2000–3000 2.85，3000–4000 3.29（旧版 7000 步此前为 25s/step 量级，本次前 4500 步明显更快）。
- 判断：**不算通过**。exit 137 原因未定（宿主/Docker VM 内存或外部 kill 均可能）。
- 重试：已用 `--max-gaussians 500000 --densify-until 5000` 重新启动 7000 步（容器 `U7r_*`），5 分钟粒度记录 CPU/内存，另行归档。
- 闸门状态：§7 的“7000 步 A/B”仍 **未完成**；默认镜像保持 1.1.4。

## 6. 变更说明

- 上游新增：masks（`masks/` 自动识别、`--no-masks`）、`.rad/.spz` 输出、压缩图片缓存、tile-bin 溢出修复、剔除无可见点相机、`--max-gaussians`、`--densify-from/until`、`--loss-thresh`、`--no-edge-guidance`、ZIP 输入。
- 构建：CPU 光栅器重写；C++20；libtorch 2.2.1+cpu 仍可编译通过。
- 前端契约：`generation.py`/轮询/产物命名未改；`<uid>.ply` 与 `_<step>.ply`、`PROGRESS=` 保留。

## 7. 回退

```bash
docker tag opensplat:cpu-old opensplat:cpu     # 切回 1.1.4+P0
# 源码回退：引擎分支回到 0af473d（dev）
```

## 7.5 masks 试点（1.2.2 自动识别）

- 用 24 帧合成图按背景阈值生成 `masks/`，引擎输出：`Found 24 masks`（识别成功）。
- 同素材 200 步验证相机对比：
  - 无 mask：PSNR **16.4708**、loss 0.1810
  - 有 mask（粗阈值）：PSNR **14.3933**、loss 0.2730
- 结论：**masks 默认必须关闭**；粗阈值掩码会误删地面/背景中可提供光度约束的区域，反而降质。正式接入需要高质量掩码（抠图产物或渲染深度/实例掩码），并做 A/B 后再开。

## 8. 待维护者确认

1. 续训/精修参数映射（§4）由维护者改造 `train_pipeline.py` 后再切默认镜像；
2. 补 `--val` 验证相机后执行 §6.4 的 PSNR A/B；
3. masks 接入：抠图产物复制到 `masks/`（默认关，需显式开关）。
