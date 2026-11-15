# SuperSplat 编辑器升级可行性分析报告 v1.0

> 版本：v1.0
> 日期：2026-08-06
> 分析目标：`/admin/experimental/supersplat` 官方编辑器（`backend/static/supersplat/`）升级到开源最新版本（v2.32.3）
> 状态：✅ **可行**（源码已就绪，仅需重新构建 + 覆盖部署）

---

## 1. 现状盘点（深入代码核查）

### 1.1 涉及目录与版本

| 目录 | 实际版本 | 类型 | 用途 |
|---|---|---|---|
| `backend/static/supersplat/` | **v2.27.3**（sw.js 写死） | 完整编辑器部署 | `/admin/experimental/supersplat` 的 iframe src |
| `src/supersplat/` | package.json **v2.32.3**，但 dist/sw.js **v2.27.3** | 源码 + 旧构建产物 | 编辑器源码（构建源） |
| `vendors/supersplat/` | **v2.32.3**（纯源码，无 dist） | 官方源码副本 | 学习/对照 |
| `backend/static/supersplat-sog/` | **v2.32.3** + 3 处自研 patch | 实验引擎（SOG） | ShowcasePage / SogLabView |
| `backend/static/supersplat-viewer26/` | **v2.32.3** + 3 处自研 patch | 查看器 | ShowcasePage 默认引擎 |

### 1.2 核心发现（矛盾点）

1. **源码已是 v2.32.3，但部署的编辑器是 v2.27.3**
   - `src/supersplat/package.json` = `2.32.3`
   - 但 `src/supersplat/dist/sw.js` = `2.27.3` ← **dist 是旧版本构建的，源码 checkout 到 v2.32.3 后未重新 build**
   - `backend/static/supersplat/` = 直接复制 `src/supersplat/dist/` → 所以部署的是 v2.27.3

2. **SOG 实验引擎（supersplat-sog/viewer26）已经是最新 v2.32.3**
   - `CUSTOM_PATCHES.md` 明确记录：克隆 commit `b9e3cb6 (v2.32.3)` + 3 处自研 patch
   - 这 3 处 patch：相机第一帧提前应用 / LOD 锁定 / postMessage 进度协议

### 1.3 三个目录的关系（关键）

```
vendors/supersplat (v2.32.3 官方源码)
        │ git checkout b9e3cb6
src/supersplat (v2.32.3 源码 + 旧 dist)
        │ npm run build  → 生成 dist/
backend/static/supersplat/ (部署 = dist 复制)
        │  → /admin/experimental/supersplat iframe 加载
```

**重要**：`supersplat-sog` 与 `supersplat-viewer26` 是**同一构建的副本**（index.js 大小完全一致 2,947,834 字节），与 `supersplat/`（完整编辑器，5,608,213 字节）是**两个独立构建产物**。

---

## 2. 升级可行性结论：✅ 可行

**升级 = 重新构建 `src/supersplat` 的 dist → 覆盖 `backend/static/supersplat/`**。影响可控。

### 2.1 为什么可行

| 条件 | 是否满足 | 说明 |
|---|---|---|
| 源码是否就绪 | ✅ | `src/supersplat` 已 checkout 到 v2.32.3 |
| 是否有构建工具 | ✅ | `src/supersplat/node_modules` 已安装，`npm run build` 可用 |
| 是否影响 SOG 实验引擎 | ✅ 不影响 | supersplat-sog 是独立构建，升级编辑器不会动它的 3 处 patch |
| 是否影响查看器 viewer26 | ✅ 不影响 | 同样独立 |
| 是否影响其他页面 | ✅ 低风险 | 详见 §3 |

---

## 3. 升级影响面分析

### 3.1 引用 `/app/supersplat/`（完整编辑器）的页面

以下页面 iframe 加载 `/app/supersplat/index.html`，升级会**统一受益**（都用新版本）：

- `SplatEditorPage.tsx`（主编辑入口，`/admin/experimental/supersplat`）
- `SuperSplatPage.tsx`（实验页）
- `ModelPreviewModal.tsx`（模型预览弹窗）
- `ModelConvertPage.tsx`（转换页）
- `StreamingTestPage.tsx`（流式测试）
- `UnifiedSplatPreview.tsx`（统一预览）
- `StreamModelCard.tsx`（流式卡片）
- `AnnotationLayer.tsx`（标注层，可能嵌入编辑）
- `SuperSplatGalleryPage.tsx`（SS 画廊）
- `GalleryPage.tsx`（画廊）
- `ShowcasePage.tsx`（3D 展厅，SOG 模式）
- `resolveViewer.ts`（引擎解析）

**这些都是「只读 iframe 加载」**，升级编辑器 = 换新 bundle，**URL 参数协议（?load= / ?camera= / ?locklod）若官方未变则无需改代码**。

### 3.2 风险点

| 风险 | 等级 | 影响 | 缓解 |
|---|---|---|---|
| **官方 URL 参数协议变更** | 中 | 高 | 升级前对照官方 changelog，确认 `?load=` / `?camera=` 参数兼容 |
| **Service Worker 缓存旧版** | 中 | 中 | 升级后 SW cacheName 会随版本号变化自动失效，但需清浏览器缓存 |
| **官方新增自定义 patch 丢失** | 无 | 无 | supersplat-sog/viewer26 的 3 处 patch 在**独立目录**，不随编辑器升级覆盖 |
| **构建产物体积变大** | 低 | 低 | v2.32.3 增加功能，bundle 可能略大，影响加载时间 |
| **编辑器内部 API 变更** | 低 | 中 | 若我们用 postMessage 与编辑器通信，需验证协议兼容 |

### 3.3 SOG 实验室（supersplat-sog）独立确认

`CUSTOM_PATCHES.md` 已明确：SOG 引擎是 **v2.32.3 + 3 处 patch**。本次升级编辑器**不影响** SOG 实验界面（两个独立 bundle）。

---

## 4. 升级操作步骤（未来执行时参考）

```bash
# 1. 备份当前部署
cp -r backend/static/supersplat backend/static/supersplat.bak-v2.27.3

# 2. 重新构建 v2.32.3 dist
cd src/supersplat
npm run build   # 生成 dist/

# 3. 确认 dist 版本
grep 'var version' dist/sw.js   # 应为 2.32.3

# 4. 覆盖部署
rm -rf backend/static/supersplat
cp -r dist backend/static/supersplat

# 5. 清理浏览器 SW 缓存 + 验证
#   访问 http://localhost:5173/admin/experimental/supersplat
#   确认 ?load= 模型加载正常、编辑器 UI 完整
```

---

## 5. 结论

1. **可以升级，且源码已就绪**（`src/supersplat` = v2.32.3）
2. **升级动作简单**：重新 build dist → 覆盖 `backend/static/supersplat/`
3. **影响可控**：SOG 实验引擎、viewer26 查看器、3 处自研 patch 都在独立目录，**不受影响**
4. **唯一需验证**：升级后 `/app/supersplat/` 的 URL 参数协议（?load= / ?camera= / ?locklod）是否兼容 v2.32.3 官方行为

**建议**：升级收益明显（v2.27.3 → v2.32.3 含 Downloadable Splats、Licenses、Walk Mode、Streamed LOD、Easy Upload、Collision Generation、GPU Histogram 等大量新功能）。若需执行，按 §4 步骤操作并在 §3.2 风险点做回归验证。

---

# 附录 A · 实际执行记录：v2.32.5 → v3.7.0（2026-11-03）

> 上面 §1–§5 是当初 2.27.3 → 2.32.x 的分析。本附录是**本次跨大版本升级的实测记录**，
> 结论与 §2「影响可控」有一处**必须修正的关键差异：v3 是 WebGPU-only**。

## A.1 执行动作（全部可复现）

```bash
git -C src/supersplat fetch --tags origin          # 非 shallow，直接拿到 v3.7.0
git -C src/supersplat checkout -q v3.7.0           # 原 HEAD=v2.32.5(e060989)，工作树干净
cd src/supersplat && npm ci && npm run build       # rollup 产出 dist（1m02s，0 error）
cp -r dist/. ../../backend/static/supersplat/      # 整目录覆盖（部署目录 30 个文件全部受 git 跟踪）
rm -f backend/static/supersplat/sw.js{,.map}      # 见 A.3：3.x 已删除 service worker
```

依赖变化：playcanvas `2.23.3`、@playcanvas/splat-transform `3.10.2`、@playcanvas/pcui `6.1.4`、typescript `6.0.3`。
产物差异：新增 `spz-e5Ws0702-*.js(+map)` 2 个分块；删除 `sw.js(+map)` 2 个（3.x 源码里已无 sw 文件，
旧 dist 里那份是 2.32.5 构建残留 —— **dist 是 gitignore 的，不会自动清理，重构建后必须核对文件清单**）。

## A.2 升级后实测（脚本 `src/web-frontend/scripts/_probe-editor-pose-baseline.mjs`）

| 检查项 | 结果 |
|---|---|
| 版本徽标 | `SUPERSPLAT v3.7.0` ✅ |
| `?load=/static-models/ztx/11/3/赛博蛇女.sog` | ✅ 场景管理器显示该文件，**高斯点 1,857,454 与源 meta 完全一致** |
| `window.scene` | ✅ 仍在（`src/main.ts:280`） |
| `scene.events.invoke('pivot')` 初值 | ✅ `[0, 0, 180]` —— **与 v2 同一基线**，姿态桥接语义跨版本不变 |
| 左侧变换面板 | 位置 0/0/0、旋转 0/0/180、缩放 1（与 pivot 读数一致） |
| service worker / CacheStorage | 实测 `getRegistrations()=[]`、`caches.keys()=[]`，且全仓 `serviceWorker.register` **0 命中** |

## A.3 三条必须记住的结论（都推翻/修正了本文件正文的假设）

1. **v3 需要 WebGPU，v2 有 WebGL 回退。**
   软件渲染环境（`--use-angle=swiftshader`）下 3.7.0 直接报
   `Unable to retrieve a WebGPU adapter`、`window.scene` 不生成，编辑器**起不来**；
   同一探针在 `adapter=intel`（真实 GPU）下完全正常。
   ⇒ 任何没有 WebGPU 的管理机（老 Chrome / 无 D3D12 / GPU 被 blocklist）升级后打不开编辑器。
   上线前需在真实浏览器逐机确认一次。

2. **不要为这个部署写「注销 SW / 清缓存」的自愈代码。**
   3.x 的 `index.html` 自带清理逻辑，但**本部署从来没有注册过 SW**（全仓 0 命中），
   所以不存在 cache-first 卡旧版本的问题；在父页调 `getRegistrations().unregister()`
   反而会波及同源其他应用的 service worker。（本次曾写下这段代码，实测证据不足已回退。）

3. **3.x 里 `app.root.findComponents('gsplat')` 读数不可靠**（实测返回 0，数据改为
   chunked GPU 存储 + per-gaussian instance）。姿态一律从 `pivot.transform` 取，
   与面板同源，不要用 entity/components 反推。

## A.4 已知遗留（未动，需单独决策）

- `release-offline/backend/static/supersplat/` 仍是 **v2.32.3**（离线包比线上旧 2 个版本 → 本次线上已到 3.7.0，差距扩大）
- `backend/static/_clones/supersplat-copy/`、`backend/static/supersplat-sog/`（v2.32.3 + 3 处自研 patch）未动
- `src/main.ts:59 getURLArgs()` 在 3.7.0 **仍把所有 URL 参数当 sceneConfig 覆盖项**塞进配置，
  而我们的 `SuperSplatPage.tsx:32` 会拼 `?token=<JWT>` ⇒ JWT 进入编辑器配置（历史行为，非本次引入）。
  编辑器并不需要这个参数，建议后续单独去掉。

## A.5 回滚

```bash
git -C src/supersplat checkout -q v2.32.5
git checkout -- backend/static/supersplat
git clean -fd backend/static/supersplat        # 清掉本次新增的 spz-* 分块
```

---

# 附录 B · viewer30 安全骨架（新版本并存，2026-11-04）

> 目的：验证「复制官方新版本 → 后台登记 → `?engine=` 灰度」的升级路径**不动老版本 26**。

## B.1 已落地

| 项 | 值 |
|---|---|
| 目录 | `backend/static/supersplat-viewer30/`（官方 **@playcanvas/supersplat-viewer@1.42.0** 的 `public/` 全量：index.html/css/js/map + gsaf-decoder.wasm，**零 mods**） |
| 补件 | `settings.json`（从 viewer26 复制；原因见 B.3-①） |
| 版本表 | `render_engines`：`engine_key=iframe30`、`version=v1.0.0`、`engine_kind=iframe`、`viewer_path=/app/supersplat-viewer30/index.html`、`status=stable`、`priority=5`、`is_bindable=1`、`display_name=Viewer30 (官方1.42+自研)` |
| 回滚 | `delete from render_engines where engine_key='iframe30'` + 删目录（**不影响** 26） |

## B.2 实测

- 直连：`/app/supersplat-viewer30/index.html?content=<模型meta.json>` → 正常渲染（截图 `src/web-frontend/tests/out/viewer30-boot2.png`）；
  无头环境无 WebGPU 时控制台打印 `Renderer: webgl2` ⇒ **官方 1.42 的 WebGL 自动回退生效**（与 3.x 编辑器 WebGPU-only 不同）。
- 分配链：`/showcase?engine=iframe30` → iframe 命中 `/app/supersplat-viewer30/index.html`；无 `?engine=` 仍为 viewer26 ✅

## B.3 三个必须记住的坑（都是这次踩出来的）

① **官方 npm 包不自带 `settings.json`**：`index.html` 默认 `settings=./settings.json`，缺文件 ⇒ 404 ⇒
   初始化读 `background.color` 抛 `TypeError` ⇒ **整页白屏**。新版本目录必须补 settings。
② **`?engine=` 只认 `status='stable'`**（`resolveViewer.ts:308-314` 用 `pickStable`；beta 会被跳过、直接落内置兜底 viewer26）。
   故骨架期用 `stable + priority=5`：`pickGlobalStable` 取 priority 最高（iframe@100），它**永远不会**成为全局默认。
③ **带 `modelTransform` 的模型会被强制钉回 viewer26**（`ShowcasePage.tsx:911`，因为旧查看器不认该参数）。
   ⇒ viewer30 若要承载这类模型（库里 74 个），**最小 mods 必须先补 `modelTransform` 解析**。

## B.4 下一步（最小 mods，尚未做）

消息桥（`?camera=`/`camera-mode`/`save-camera`/`pick`/`annotation`/揭幕上报）+ `modelTransform` + 相机三态手感，
验收用 `_probe-two-buttons.mjs`（我方 10 项）+ `?engine=iframe30` 灰度单菜单。

## B.5 2026-11-09 复验与放开（探针化）

`scripts/_probe-viewer30.mjs`（可复现，10/10 通过）：
```
✅ showcase 列表含卡片 ｜ ✅ ?engine=iframe30 命中 30 ｜ ✅ 父页揭幕（viewer-loaded 打通）
✅ 引擎 loaded(progress=100) ｜ ✅ 点「飞行」→ fly ｜ ✅ 点「环绕」→ orbit
✅ 父页高亮跟随 orbit ｜ ✅ modelTransform 已应用(splat 实体) ｜ ✅ ?camera= 已应用(相机实体) ｜ ✅ 无 pageerror
```

据此放开一处限制：**`ShowcasePage` 允许带 `modelTransform` 的模型落到 viewer30**
（原逻辑只认 viewer26）。实测「赛博蛇女」库内校正 `[-153.2°, 69.71°, -62.29°]`：
iframe 命中 30、splat 实体欧拉逐位一致、画面正立清晰。
其它引擎（sog / supersplat-viewer）仍钉回 26 —— 它们没有 `modelTransform` 参数处理。

**仍保留的限制**（见 B.3/B.4）：LOD+WebGL2 只出粗层；软件 GL 下大模型渲染预算偏低。
版本表登记（`iframe30`）已补全描述字段并过健康检查：`status=OK / viewer 静态文件存在`。

### B.6 探针扩到「第二入口」（2026-11-10）

`_probe-viewer30.mjs` 现覆盖 **12 项**，新增两条并**修正一处假通过**：
- 第二入口 `/supersplat-gallery?engine=iframe30` → 实测自动挂载 **6 个** iframe，**全部**为 `/app/supersplat-viewer30/`；
- 同一入口默认（不带参数）→ 6 个 iframe 全部为 `viewer26`（未受影响）；
- 修正：旧版本把「没挂载 iframe」当成通过；现改为**空列表即 invalid**，并注明 `/gallery` 当前是**纯海报卡**
  （0 个 stream 卡 / 0 iframe），不能用来验证引擎分配。
