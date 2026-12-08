# vendors/ 学习库 — 下载来源备忘录 (SOURCES)

> 用途：统一管理本项目 vendored 开源学习库的**官方下载地址与克隆命令**。
> 规则：`vendors/` 为只读学习参考区，**禁止删除已有仓库**、禁止含糊表述的清理动作。
> 运行时依赖：实际跑训练/抠图仍走已安装的 pip 依赖（sam2 / opencv / pillow / rembg 等），
> 此处 vendored 副本仅作**源码学习、对照、本地改写基线**。

---

## 新增（2026-11-15，可交互 3D 资产专项）

| 库 | 用途 | 官方仓库 | 克隆命令 |
|----|------|----------|----------|
| **PhysAg3D** | 单图 → 带物理交互的 3D 资产（铰链/滑块/软垫）：VLM 智能体 + TRELLIS.2 生成器 + 几何/仿真工具 + 渲染观测修订闭环 | https://github.com/Supra-3D/PhysAg3D | `git clone --depth 1 https://github.com/Supra-3D/PhysAg3D.git PhysAg3D` |

> 状态：**✅ 已于 2026-11-15 克隆完成**（约 30MB，MIT License，commit 3b0dab9）。
> 论文：arXiv:2610.39924（北大/华为/武大，2026-10-29）｜项目页：https://supra-3d.github.io/PhysAg3D/
> 学习重点：`method/WORKER_PROMPT.md`（智能体工作协议）、`method/trellis2-native-refine/`（TRELLIS.2 精修客户端——咱们已有同款底座）、分层交互表示与修订预算机制。
> 硬件门槛：生成主机需 ≥28GiB 显存 Linux NVIDIA GPU（TRELLIS.2 原生要求，权重不含在仓库内）；控制器需 Blender 5.2.1 + Codex CLI（其 gpt-6-astra 依赖需替换为自有智能体体系）。

---

## 新增（2026-08-14，预处理流水线提质专项）

| 库 | 用途 | 官方仓库 | 克隆命令 |
|----|------|----------|----------|
| **segment-anything-2 (SAM2)** | 视频时序传播抠图 `propagate_in_video`，逐帧内容对齐 | https://github.com/facebookresearch/segment-anything-2 | `git clone --depth 1 https://github.com/facebookresearch/segment-anything-2.git segment-anything-2` |
| **rembg (U²-Net)** | 快速自动去背景，单图抠图兜底引擎 | https://github.com/danielgatis/rembg | `git clone --depth 1 https://github.com/danielgatis/rembg.git rembg` |

> 状态：**✅ 已于 2026-08-14 克隆完成**（SAM2 597 文件 / rembg 145 文件，已就位 vendors/）。

### 实测可用的克隆命令（解决沙箱坑点）

本环境直接 `git clone` 会报 `fatal: fetch-pack: invalid index-pack output`（git index-pack 内存超限被沙箱杀掉）。
必须使用内存限制参数；**且不要加 `rm -rf` 前缀**（沙箱安全删除机制会拦截并中断整条命令）。

```bash
cd D:/HBuilderProjects/web3D/vendors
GIT_PACK_THREADS=1 git -c pack.windowMemory=50m -c pack.packSizeLimit=50m \
  -c core.compression=0 -c core.packedGitLimit=128m \
  clone --depth 1 https://github.com/facebookresearch/segment-anything-2.git segment-anything-2

GIT_PACK_THREADS=1 git -c pack.windowMemory=50m -c pack.packSizeLimit=50m \
  -c core.compression=0 -c core.packedGitLimit=128m \
  clone --depth 1 https://github.com/danielgatis/rembg.git rembg
```

> 注：若目录已存在残留空壳，先手动删空目录（不要 `rm -rf` 串联），再单独跑上面的 clone。

---

## 既有学习库（节选，按需补全）

| 库 | 官方仓库 | 备注 |
|----|----------|------|
| **openSplat** | github: `mureva/openSplat` / gitee: `kk357924266/OpenSplat` | 已含 P0 修复（Mip/NaN护栏/best-ckpt/梯度裁剪）；gitee `dev` 分支为内部改动，`main` 保留开源原样 |
| **supersplat** | https://github.com/playcanvas/supersplat | 3DGS 编辑查看 |
| **vid2scene** | https://github.com/.../vid2scene | 视频转场景参考 |
| **triposplat** | https://github.com/.../triposplat | 单图/多图转 3DGS 参考 |
| **splat-transform** / **pcui** / **model-viewer** / **LichtFeld-Studio** / **editor** / **engine** | 见各目录内 `.git` / README | 前端/引擎参考 |

> ⚠️ 上表「既有库」中未标注完整 URL 的，请以各目录内原始 README / `.git/config` 的 `remote.origin.url` 为准，
> 不要凭记忆补全，避免写错地址。如需我补全，可让我逐一 `git -C <dir> remote -v` 读取真实地址后回填。

---

## 标准化克隆模板

```bash
cd D:/HBuilderProjects/web3D/vendors
git clone --depth 1 <官方仓库URL> <目录名>
```

新增库时：1) 在此文件加一行；2) 不改动其他已有目录；3) 不删除任何内容。
