---
name: l1-fast-loading-tech-plan
overview: 根治 showcase 模型加载慢（海报等待 3-5 秒+才出 L1）：基于 PlayCanvas 官方 splat-transform 的多 LOD 流式 SOG（lod-meta.json）管线，让 L1 剪影在 1 秒内毫秒级出现；配缓存预取与 Worker 化解码作辅助，形成三套技术方案对比与分阶段落地路线。
todos:
  - id: plan-doc
    content: 将三方案对比与选型结论落库为 docs/03-技术文档/模型加载提速-StreamedSOG技术方案-v1.0.md
    status: completed
  - id: convert-poc
    content: Use [subagent:web3d-3d-pipeline-expert] 验证 splat-transform 对扎尕那单模型生成 lod-meta.json 分片包，实测最粗层体积与首帧时延是否达标（≤1.5s）
    status: completed
    dependencies:
      - plan-doc
  - id: backend-meta
    content: Use [subagent:web3d-backend-dev] 后端新增 stream_format=lod-sog 元数据与模型目录产物路由，model_convert/pipeline 挂载转换步
    status: completed
    dependencies:
      - convert-poc
  - id: frontend-route
    content: Use [subagent:web3d-frontend-dev] showcase 前端按 stream_format 路由 lod-meta URL，揭幕信号切换为 octree 最粗层首帧（保留双通道兜底）
    status: completed
    dependencies:
      - backend-meta
  - id: m17-wgsl
    content: 开发 m17-wb-octree-fx.js：WGSL uniform 注入补齐 octree 路线微尘收细与 tone 渐变（fail-soft，异常回退引擎原生）
    status: completed
    dependencies:
      - frontend-route
  - id: prefetch-cache
    content: 方案 C：卡片可见即预取 meta+最粗层（IntersectionObserver）+ Cache Storage 瓦片缓存（二次打开毫秒级）
    status: completed
    dependencies:
      - frontend-route
  - id: gate-batch
    content: 新增 L1 时延回归闸门脚本（点击→首帧剪影 ≤1.5s）并批量转换存量 STREAMING 模型，手机端验收
    status: completed
    dependencies:
      - m17-wgsl
      - prefetch-cache
---

## 需求：showcase 模型加载提速——L1 动态效果 1 秒内毫秒级出现（三方案对比 + 根治方案）

### 现状痛点（本会话多轮取证实锤）

- 现有"STREAMING"模型（扎尕那 110MB、真珠 779 万点）实为 **SOG zip 一次性下载**：`SogBundleParser`（vendor-engine.js:69146）`downloadArrayBuffer` 全量下载 → 主线程解压 → 6 张 webp 纹理解码 → 797 万点 GPU 上传，**独占主线程 ~15s**，期间海报盖住、揭幕消息/轮询全部冻结。
- 引擎内 L1 起跑最早 4.5s（早期播种已生效），但受限于"数据全部就绪才能建渲染数据"，物理上无法更快。
- 手机端同链路更慢（网络 + 移动 CPU 解码）。

## 补充调研（2026-10-07 第二轮：格式转换代价 + 官方代码完整性 + 本地版本盘点）

### 1. 官方工具链状态（实证）

- **PlayCanvas 官方 `splat-transform` CLI（MIT，npm @playcanvas/splat-transform）最新 3.10.0**：
- **`lod-meta.json` 作为输出格式完整支持**（多 LOD 分块流式 SOG bundle），参数 `--lod-chunk-count`（默认 512K）/`--lod-chunk-extent`/`--lod-chunk-min`；官方文档有 "Generating Streamed SOG" 与 "LOD Streaming" 指南 → **真流式 LOD 代码已真实发布、可直接下载使用**。
- SOG 读写完整双向（WebGPU 加速编码）；输入支持 PLY/SPZ/SPLAT/SOG/meta.json/LCC/LCC2。
- **本地版本盘点（三处不一致，需统一升级）**：
- `services/splat-convert-service/package.json`：`@playcanvas/splat-transform: ^2.4.0`（**旧版，无 lod-meta 写出**）
- 全局 CLI：`splat-transform v2.4.0`（同上）
- `node_modules/@playcanvas/splat-transform`：3.2.0（仅 lod-meta **读取**路由，无写出）
- ⇒ **升级到 3.10.0 是方案 A 的第一块基石**。
- **转换基础设施已存在（零新建）**：`services/splat-convert-service/`（Express :3001）已有 `POST /ply-to-sog`（splat-service.js plyToSog）与 `POST /build-lod`；后端 `model_convert.py` 调用链：ModelConvertPage → settings/model-convert/* → splat_client → :3001，**CLI 回退已内置**（splat-convert-service 未启动时自动回退 splat-transform CLI）。
- **引擎侧就绪**：supersplat-viewer26 内置 `GSplatOctreeParser`（basename===lod-meta.json 自动路由）+ `GSplatOctreeResource`；`m16-wb-octree.js` 已实现"首帧自动预取全树最粗 LOD"（HKU streaming 实证）+ Morton 空间交错消除扫掠锋面。**已知缺口：hybrid 材质是 WGSL，四层微尘收细/tone 渐变的 GLSL 注入不覆盖 octree 路线（m16 头注释已规划 m17）。**

### 2. 源格式 → lod-meta 转换代价对比（回答"哪种格式最快转、避免 SOG 再转卡死"）

| 源格式 | 转换路径 | 速度 | 画质损失 | 推荐度 |
| --- | --- | --- | --- | --- |
| **PLY（原始高斯）** | 分块 → SOG 编码（WebGPU 加速），一步到位 | 最快 | 无（仅一次量化） | ★★★★★ **上传即转的黄金源** |
| **SPZ** | 量化解码 → 分块 → SOG 编码 | 快 | 无额外 | ★★★★★ |
| **SPLAT** | 读浮点 → 同上 | 快 | 无 | ★★★★ |
| **SOG（已压缩）** | **webp 解码 → 反量化 → 分块 → 重编码** | 慢一倍以上（多整轮解码+编码） | **二次量化损失** | ★★ 仅存量无原始文件时用 |
| **meta.json（非打包 SOG）** | 同 SOG（webp 纹理） | 慢 | 有 | ★★ |
| LCC/LCC2 | splat-transform 只读不写 | — | — | 不适用 |


**结论（直接回答用户担忧）**：绝不做"SOG → lod-meta"作为主路径——SOG 是 webp 压缩产物，再转要完整解码重编码（慢且有二次量化损失）。正确姿势是**上传/入库时从原始 PLY/SPZ 一步生成双产物**：`.sog`（现有管线/兼容）+ `lod-meta.json` 分片包（快速加载）。存量只有 SOG 的旧模型：用 splat-transform 读 SOG 转（可行但慢、有损），或保留原始 PLY 的重新转。

### 3. 社区开源参照（实证）

- **Aholo Viewer**（群核科技 2026-05 开源，github.com/manycoretech/aholo-viewer）：chunk-level LOD + 流式调度 + Morton Sort，自带 LOD 生成/格式转换工具，兼容 ply/spz/sog/splat，手机端 10 亿级"首屏 10 秒内"。
- **Spark 2.0**（World Labs）：splat-based LOD + progressive streaming + 虚拟内存。
- **Gaussian-Splat-Lite**（WilliamLiu-1997）：three.js WebGPU/WebGL2，支持 Streaming LOD 含 SOG/RAD——与本项目 SOG 同源。

### 三种技术方案对比（维持第一轮结论，补充落地事实）

|  | 方案 A：Streamed SOG 分片流式（根治·推荐） | 方案 B：骨架预烘焙双通道（过渡） | 方案 C：预取+缓存（辅助） |
| --- | --- | --- | --- |
| 原理 | splat-transform 3.10.0 生成 lod-meta.json 多 LOD 分块包；GSplatOctreeParser + m16 首帧预取最粗 LOD 直接消费 | 转换时烘焙 `<model>.skel.sog`（35% 抽样 1~3MB），与主包并行下载，先到先渲 | 卡片可见即预取 + Cache Storage 瓦片缓存 |
| L1 时延 | ≈0.8~1.2s | 首次 2~3s | 首次无改善；二次 ≈0.5s |
| 落地事实 | 转换服务已存在仅需升级依赖+加端点；引擎+ m16 已就绪 | 全走现有管线，改动最小 | 纯前端 |
| 风险 | m17 WGSL 四层观感补齐 | 双份存储、切换衔接 | 仅二次访问 |


### 选型结论（不变，落地事实更硬）

**A 为主根治 + C 同步辅助 + B 过渡**。A 的全部构件已验证存在：官方 CLI 3.10.0（lod-meta 写出）+ 引擎 GSplatOctreeParser + m16 预取 + convert-service 基础设施——缺的只是**依赖升级 + 一个转换端点 + 管线挂载**。

## 技术方案（A 主线 + C 辅助）

### 架构

```mermaid
flowchart LR
  A[上传 PLY/SPZ 原始模型] -->|splat-transform 3.10.0<br/>convert-service 新端点| B1[.sog 单文件<br/>现有管线兼容]
  A --> B2[lod-meta.json<br/>+ 分层分块 SOG 瓦片]
  B1 --> C[(模型目录)]
  B2 --> C
  C -->|meta+最粗瓦片 ≤1MB| D[GSplatOctreeParser]
  D --> E[m16 首帧预取全树最粗 LOD<br/>= L1 剪影 ~1s]
  C -->|视锥优先级并发| F[细层瓦片渐进 = L2/L3/L4]
  D --> G[m17 WGSL 注入：微尘收细+tone]
```

### 可执行步骤（成套）

1. **依赖升级**：splat-convert-service `@playcanvas/splat-transform` ^2.4.0 → 3.10.0；同步升级全局 CLI 回退路径（splat_client 的 CLI fallback）。
2. **新端点**：convert-service 新增 `POST /ply-to-lod-meta`（input: .ply/.spz/.sog，output: lod-meta.json + tiles/*.sog 到模型目录；参数 --lod-chunk-count 262144 起步，实测调优）。
3. **管线挂载**：model_convert.py / pipeline.py 在现有 ply-to-sog 成功后追加 lod-meta 生成步（原始 PLY 优先；无原始文件的存量 SOG 走 sog→lod-meta 降级转换）。
4. **元数据**：models 表/接口加 `stream_format='lod-sog'`；模型详情接口返回 lod-meta URL。
5. **前端路由**：ShowcasePage 按 stream_format 把 iframe URL 指向 lod-meta.json（引擎 `_getParser` 自动路由，零适配）；揭幕信号新增"octree 最粗层首帧"（m16 prefetch 完成事件暴露给父页），与现有 startPhasePoll 双通道并存。
6. **m17-wb-octree-fx.js**：WGSL uniform 注入补齐 octree 路线微尘收细/tone 渐变（fail-soft：异常回退引擎原生局部渐显）。
7. **方案 C**：IntersectionObserver 卡片可见即预取 meta+最粗层；Cache Storage 缓存瓦片（二次打开毫秒级）。
8. **闸门与批量**：新增 L1 时延闸门脚本（点击→首帧剪影 ≤1.5s）；批量转换存量 STREAMING 模型（优先有原始 PLY 的）；手机端验收。

### 分阶段

- 阶段 1：依赖升级 + 单模型 PoC（扎尕那/纳玛象出 lod-meta 包，实测最粗层体积与首帧时延 ≤1.5s）
- 阶段 2：管线/端点/元数据/前端路由（单模型端到端）
- 阶段 3：m17 WGSL 四层观感补齐 + 批量转换
- 阶段 4：方案 C 预取/缓存 + 手机端验收

### SubAgent

- **web3d-3d-pipeline-expert**：splat-transform 3.10.0 升级验证、lod-meta 转换端点、单模型 PoC 实测报告（最粗层体积/首帧时延）
- **web3d-backend-dev**：stream_format 元数据、静态路由、convert/pipeline 挂载
- **web3d-frontend-dev**：lod-meta URL 路由、揭幕信号、预取/缓存、回归闸门更新