# OpenSplat GPU 镜像构建与部署参考

> 版本：v1.1
> 日期：2026-08-02
> 状态：部署参考文档
> 用途：客户服务器（带 NVIDIA GPU）部署 OpenSplat GPU 加速渲染时，所需的镜像构建地址、命令和部署步骤。
>
> 更新记录：
> - v1.1：新增「离线构建」方式（复用本地已下载的 CUDA + libtorch），提供 `build_gpu_local.sh` 一键离线构建

---

## 一、关键下载地址（务必记录）

### 1. CUDA 工具链（NVIDIA 官方源）

```
# CUDA 12.1.1 本地安装包（Ubuntu 22.04 x86_64）
https://developer.download.nvidia.com/compute/cuda/12.1.1/local_installers/cuda-repo-ubuntu2204-12-1-local_12.1.1-530.30.02-1_amd64.deb

# CUDA apt 源 pin 配置
https://developer.download.nvidia.com/compute/cuda/repos/ubuntu2204/x86_64/cuda-ubuntu2204.pin

# 构建时通过 apt 安装的 CUDA 组件：
#   cuda-nvcc-12-1           （CUDA 编译器 nvcc）
#   cuda-libraries-dev-12-1  （CUDA 开发库）
#   cuda-command-line-tools-12-1（命令行工具）
```

### 2. CUDA 版 libtorch（PyTorch 官方源）

```
# libtorch 2.2.1 + CUDA 12.1（cxx11 ABI，含依赖，约 2GB）
https://download.pytorch.org/libtorch/cu121/libtorch-cxx11-abi-shared-with-deps-2.2.1%2Bcu121.zip
```

### 3. 基础镜像

```
ubuntu:22.04
```

### 4. 对比：CPU 版 libtorch（当前本地用的）

```
# libtorch 2.2.1 + CPU（cxx11 ABI，约 175MB，已本地缓存为 libtorch.zip）
https://download.pytorch.org/libtorch/cpu/libtorch-cxx11-abi-shared-with-deps-2.2.1%2Bcpu.zip
```

---

## 二、镜像现状（当前本地）

| 镜像 | 类型 | 大小 | 用途 |
|---|---|---|---|
| `opensplat:cpu` | CPU 版 | 4.26GB | 当前本机（无 NVIDIA GPU）渲染 |
| `colmap:cpu` | CPU 版 | 2.76GB | COLMAP SfM（本机） |
| `opensplat:cuda` | GPU 版 | 待构建 | **客户 GPU 服务器用** |
| `colmap:cuda` | GPU 版 | 待构建 | 客户 GPU 服务器用 |

**本机无 NVIDIA GPU，无法运行 GPU 镜像；但可以预先构建 + 导出镜像文件，供客户服务器使用。**

---

## 三、构建 GPU 镜像（在客户 GPU 服务器上执行，或本机预构建）

### 步骤 1：进入 OpenSplat 源码目录

```bash
cd vendors/openSplat
```

### 步骤 2：构建 GPU 版 OpenSplat 镜像

```bash
# 使用官方 CUDA Dockerfile 构建（默认 Ubuntu 22.04 + CUDA 12.1.1 + libtorch 2.2.1）
docker build -t opensplat:cuda -f Dockerfile .

# 如需自定义 CUDA/libtorch 版本：
docker build \
  -t opensplat:cuda \
  -f Dockerfile \
  --build-arg UBUNTU_VERSION=22.04 \
  --build-arg CUDA_VERSION=12.1.1 \
  --build-arg TORCH_VERSION=2.2.1 \
  --build-arg CMAKE_CUDA_ARCHITECTURES="75;80;86" \
  --build-arg CMAKE_BUILD_TYPE=Release .
```

> 说明：
> - 构建时需要从 NVIDIA / PyTorch 官方源下载约 3-4GB 依赖（见第一节地址）
> - 构建本身不需要真 GPU（只需 CUDA 编译器），运行才需要 GPU
> - `CMAKE_CUDA_ARCHITECTURES` 需按客户 GPU 型号调整（如 RTX 30 系=86，RTX 40 系=89）

### 步骤 2.5：离线构建（推荐，复用本地已下载资源）

**本地已下载的离线资源**（放在 `D:\docker\`）：

| 文件 | 大小 | 用途 |
|---|---|---|
| `cuda-repo-ubuntu2204-12-1-local_12.1.1-530.30.02-1_amd64.deb` | 3.1G | CUDA 12.1.1 本地安装包 |
| `cuda-ubuntu2204.pin` | 190B | CUDA apt 源 pin 配置 |
| `libtorch-cxx11-abi-shared-with-deps-2.2.1+cu121.zip` | 2.4G | CUDA 版 libtorch |
| `libtorch-cxx11-abi-shared-with-deps-2.2.1+cpu.zip` | 175M | CPU 版 libtorch（备用） |

**一键离线构建脚本**：

```bash
cd vendors/openSplat
bash build_gpu_local.sh
```

脚本会自动：
1. 检测 `D:\docker` 下的 CUDA deb + pin + CUDA libtorch
2. 通过 BuildKit 挂载进构建层（避免把 5.5G 塞进构建上下文）
3. 完全离线构建（不回退在线下载，除非本地文件缺失）
4. 产出 `opensplat:cuda` 镜像

> 对应专用 Dockerfile：`vendors/openSplat/Dockerfile.cuda-local`

### 步骤 3：构建 GPU 版 COLMAP（如需 GPU 特征加速）

```bash
docker build -t colmap:cuda -f docker/colmap/Dockerfile.cuda .
```

### 步骤 4：导出镜像为可移植 tar（本机预构建后，或用 `docker save` 迁移）

```bash
# 导出为 tar 文件，方便拷贝到目标服务器
docker save -o opensplat_cuda.tar opensplat:cuda
docker save -o colmap_cuda.tar colmap:cuda

# 压缩更省空间
gzip opensplat_cuda.tar
```

---

## 四、客户 GPU 服务器部署步骤

### 前置条件检查

```bash
# 1. 确认有 NVIDIA GPU
nvidia-smi

# 2. 确认 Docker 可用且支持 GPU（nvidia-container-toolkit 已装）
docker info | grep -i runtime

# 若没有 nvidia-container-toolkit：
# Ubuntu: sudo apt-get install -y nvidia-container-toolkit && sudo systemctl restart docker
```

### 导入镜像

```bash
# 解压并导入
gunzip opensplat_cuda.tar.gz
docker load -i opensplat_cuda.tar
docker load -i colmap_cuda.tar

# 确认镜像存在
docker images | grep -E "opensplat|colmap"
```

### 验证 GPU 可用（容器内）

```bash
# 测试容器能否访问 GPU（应显示 NVIDIA GPU 信息）
docker run --rm --gpus all nvidia/cuda:12.1.1-base nvidia-smi
```

### 配置后端启用 GPU

1. 后端环境变量设置：
   ```
   OPENSPLAT_REAL=1
   # 无需额外设置，后端会自动检测 GPU（device=gpu 生效）
   ```
2. 前端生成界面选择「运行设备：GPU」
3. 若后端检测到 NVIDIA CUDA → 自动用 `opensplat:cuda` 镜像 + `--gpus all`
4. 若无 GPU → 自动降级 `opensplat:cpu`

---

## 五、注意事项

1. **运行 GPU 镜像必须**：有 NVIDIA GPU + NVIDIA 驱动 + `nvidia-container-toolkit`（让容器访问 GPU）
2. **构建 vs 运行**：构建只需 CUDA 编译器（nvcc），不需要真 GPU；运行必须真 GPU
3. **镜像体积**：GPU 镜像约 6-8GB，导出 tar 后建议 gzip 压缩传输
4. **网络**：构建需能访问 `developer.download.nvidia.com` 和 `download.pytorch.org`，国内服务器可能需配置代理或镜像源
5. **版本一致性**：客户服务器 libtorch/CUDA 版本与构建时一致，避免运行时 ABI 冲突

---

## 六、相关文件

| 文件 | 说明 |
|---|---|
| `vendors/openSplat/Dockerfile` | 官方 CUDA 版 Dockerfile（GPU 构建） |
| `vendors/openSplat/Dockerfile.cpu` | CPU 版 Dockerfile（本机当前用） |
| `vendors/openSplat/docker-compose.splat.yml` | OpenSplat 容器编排参考 |
| `vendors/openSplat/train_pipeline.py` | 训练流水线（`OPENSPLAT_IMAGE` 选择镜像） |
