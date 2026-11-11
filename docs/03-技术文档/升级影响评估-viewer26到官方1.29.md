# 升级影响评估：viewer26 → 官方 supersplat-viewer 1.29（next 基线）

> 用户要求：升级前先**记录清楚影响面**，判断"是否值得/能否安全地修复 showcase 的 viewer26"。
> 结论先行：**升级可行且收益明确（WebGL2 下 LOD 可跑、60fps），但需补 3 项适配**；
> 其中 **SPZ 支持** 建议改为**离线转换**（而非运行期注入）。

实测环境：本机（无 WebGPU，`navigator.gpu = undefined` 模拟）+ 本地 dev/prod 静态服务。

---

## 一、已建立的 next 基线

| 项 | 内容 |
| --- | --- |
| 位置 | `backend/static/supersplat-viewer-next/` → `/app/supersplat-viewer-next/` |
| 来源 | `node_modules/@playcanvas/supersplat-viewer` **1.29.0** 的 `public/`（官方构建） |
| 文件 | `index.html` · `index.js`(2.9MB) · `index.css` · `settings.json`（从 viewer26 复制）· `spz-bridge.js`（实验） |
| 与 viewer26 关系 | **完全独立**，showcase 不受影响 |

---

## 二、实测收益（无 WebGPU，同一 LOD 资产 核桃）

| 查看器 | 首帧 | fps | 覆盖 | 错误 |
| --- | --- | --- | --- | --- |
| 官方 1.29.0（next） | **1273 ms** | **60.5** | 23.3% | 0 |
| 官方 1.29.0 | 1203 ms | 60.1 | 23.3% | 0 |
| 我们的 viewer26 fork | 1867 ms | **41.0** | 23.3% | 0 |

⇒ **WebGL2（大众浏览器、无 GPU 要求）即可 60fps**；比我们这版快 **47%**、首帧早 **36%**。
1920×1080 下官方版仍有 **55.6 fps**。

---

## 三、升级影响清单（重要）

### 3.1 会**丢失**的能力（必须补）

| 能力 | viewer26（我们） | 官方 1.29 | 影响 | 处置 |
| --- | --- | --- | --- | --- |
| **`.spz` 解析** | ✅ 自研补丁（`m12-entry.js` 的 `_patchSpzSupport`） | ❌ 无（只认 ply / sog / compressed.ply / meta.json / lod-meta.json） | 所有 SPZ 资产**直接加载失败**（`No parser found`） | **建议：入库/转换阶段统一转成 SOG/PLY**（见 §4） |
| **四层渐进 + 模板面板**（`wb=1` 的 m14/m23/m24 等 Mod） | ✅ | ❌ | 后台手机预览、showcase 的"四层/模板"观感消失 | 作为**可选 Mod**按需移植（工作量中等） |
| **相机/状态注入**（`camera=` / `restore-camera` / `__wbCam`） | ✅ | ❌（官方只有 `noanim`） | 后台预览/回归门禁的"同机位对比"失效 | 需要时再移植；短期用官方默认取景 |
| **walk/collision/trace 等产品化 Mod** | ✅ | ❌ | 对应功能不可用 | 按产品优先级择机移植 |

### 3.2 会**改善**的（收益）

| 项 | 说明 |
| --- | --- |
| WebGL2 下的 LOD 完整性 | 官方两路渲染一致；我们的旧版 WebGL2 路径残缺（13.8% vs 23.3% 覆盖差异） |
| 帧率 | 同资产 WebGL2：41 → 60.5 fps |
| 首帧 | 1867 → ~1270 ms |
| 维护成本 | 跟官方主线（engine 2.19+ compute WebGPU、Streamed SOG） |

### 3.3 参数/接口差异（迁移时要改的调用方）

| 参数 | viewer26 | 官方 1.29 | 备注 |
| --- | --- | --- | --- |
| `content` | ✅ | ✅ | 一致 |
| `noui` / `noanim` | ✅ | ✅ | 一致 |
| `settings` | ✅ | ✅ | 官方默认 `./settings.json`，**缺失会崩**（`Cannot read properties of undefined (reading 'color')`）——next 基线已补 |
| `poster` / `skybox` / `collision` | ✅ | ✅ | 一致 |
| `wb=1`（四层） | ✅ | ❌ | 无此参数 |
| `camera=`（机位注入） | ✅ | ❌ | 无 |
| `webgl=1`（强制 WebGL） | ✅（我们加的） | ✅（官方原生） | **官方支持**，用于无 WebGPU/XR |

---

## 四、SPZ 的技术结论（本轮验证过程）

**运行期注入失败**，原因明确：

1. 官方 `GSplatHandler` 用的是 `addParser(new PlyParser(app))`，**没有** `parsers` 对象表；
2. 试图用 `window.app` 作为注入点，但实测 **该构建里 `window.app` 恒为 false（不存在）**；
   bundle 中虽有 `window.app = app;` 文本，但那是**未执行到的分支**（可能是编辑器版代码）。
3. 因此**没有稳定的运行期注入点**，除非改官方 bundle（违背"不动核心"）。

**推荐方案：离线转换（与现有上传/转换流程一致）**

```
上传 .spz → 转换服务（已有 splat-transform 3.10.3）
        → 输出 .sog / .lod-meta.json（Streamed SOG）
        → 前端只下发 SOG/LOD，官方 viewer 原生支持，零补丁
```

我们仓库**已经有** `@playcanvas/splat-transform`（3.10.3）与转换路由，成本很低；
且转换后还能**顺带生成 LOD**，直接获得官方的"先粗后精"流式能力。

> 备选方案：Service Worker 拦截 `*.spz` 请求、内存转换为 PLY 再返回（可做到零改引擎），
> 但需要为每个访问带 SW 注册，复杂度高于离线转换，**不推荐作为首选**。

---

## 五、是否值得修复 showcase 的 viewer26？

| 判断项 | 结论 |
| --- | --- |
| 修复是否有**破坏性** | **低**——next 是新增目录，可并行部署；showcase 切不切由 `VIEWER_VERSION`/路径决定，随时回滚 |
| 修复的**前置条件** | ① 资产统一为 SOG/LOD（否则 SPZ 会 404）② 四层面板/相机注入若有依赖需移植 |
| **推荐灰度方式** | 让 showcase 的**部分入口**（如"3D-SOG"分类）先指向 next，观察一周；无异常再全量 |
| **不建议** | 直接替换 showcase 主入口（四层/模板/相机注入依赖尚未移植） |

---

## 六、下一步（建议顺序）

1. **资产转换**：把现有 `.spz` 批量转 `.sog`/`.lod-meta.json`（用 splat-transform），验证 next 基线加载正常；
2. **四层/模板 Mod**：评估移植工作量（目标：做成 `?wb=1` 可选，默认关）；
3. **相机注入**：把 `camera=` 支持做成 next 的一个小补丁（不涉及解析器，风险低）；
4. 三项完成后，用 `probe-webgl2-only.mjs` 做门禁，再灰度到 showcase。
