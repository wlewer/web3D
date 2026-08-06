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
