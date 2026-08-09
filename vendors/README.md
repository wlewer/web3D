# 第三方开源研究代码目录（vendors）

本目录存放从 GitHub 克隆的**第三方开源项目**，用于本地研究、格式分析与技术验证。
与 `src/opensource/` 的区别：本目录**位于 `src/` 之外**，明确隔离，不进入生产构建与离线交付包。

## 包含项目

| 项目 | 路径 | License | 用途 |
|------|------|---------|------|
| TripoSplat | `./triposplat/` | MIT | 图片 → PLY 的 3DGS 生成（研究输出格式） |
| vid2scene | `./vid2scene/` | Apache-2.0 | 视频 → PLY/SPZ/SOG 的 3DGS 生成与格式转换 |

## 研究约定

1. **只做研究，不污染业务代码**：第三方代码保持原 repo 结构，不混入 `src/` 业务代码。
2. **不进交付包**：离线镜像（`backend/Dockerfile`、`.dockerignore`）不会 COPY 本目录；客户服务器拿不到这些研究代码。
3. **自主控制输出格式**：研究目标是对接自研 webp/SOG 流式格式（viewer26 引擎），需自行实现 PLY/SPLAT/SPZ → 自研格式的转换层，不被第三方格式绑架。
4. **版权合规**：各子目录自带 LICENSE / NOTICE，保留原始版权声明，研究用途遵守对应开源协议。

## 更新方式

```bash
git -C vendors/triposplat pull
git -C vendors/vid2scene pull
```

## 阅读重点

- `triposplat/triposplat.py` — 主推理逻辑与 PLY 输出结构
- `triposplat/run_example.py` — 单图推理示例
- `vid2scene/ply-to-sog/` — PLY → SOG 格式转换实现
- `vid2scene/spz/` — SPZ 格式编解码
- `vid2scene/vid2scene_core/` — 核心生成管线（C++/CUDA）

## 注意

本目录为第三方研究代码存放区，**不参与 `src/web-frontend` 构建，不进入 `release-offline/` 交付包**。
