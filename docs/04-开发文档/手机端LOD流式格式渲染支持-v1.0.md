# 手机端 LOD 流式格式（lod-meta.json）渲染支持 v1.0

> 日期：2026-10-12
> 范围：`mobile-apps/capacitor-app/www/viewer.html`、`backend/static/supersplat-viewer26/index.html`
> 性质：**渲染路线路由修复 + 残缺渲染显性化**（**不改任何引擎代码 / 不改 mods 一行逻辑**）

---

## 1. 结论先行

手机的 App 壳为了让四层微尘渐进生效，**默认强制 WebGL2**（红线 #9）；但 LOD 流式模型**只能由 WebGPU 的 `GSplatHybridRenderer`（WGSL）完整呈现**。两者叠加的结果是：

> **LOD 模型在手机端不是报错，而是"静默残缺"——画面缺一块，页面一句话都不说。**

本次把它从"静默残缺"变成"要么走对路线，要么说清楚为什么不行"。

## 2. 取证事实（scripts/_verify-lod-mobile.mjs，真实 LOD 资产 + iPhone 视口）

把 `lod-meta.json`（4739 点 / 3 层 LOD）喂给默认 WebGL2 路径，实测：

| 观测项 | 实测值 | 说明 |
|---|---|---|
| `__wbDiag.rendererName` | `GSplatQuadRenderer` | 走的是 GLSL quad 路线，不是 LOD 该走的 hybrid |
| `__wbDiag.fourLayer.reveal.count` | `2562` | **只有 2562 点**（= `counts[2]`），全模型 4739 点 ⇒ 只画了单个瓦片 |
| `__wbOctree` | `{installed:true, prefetched:2, totalNodes:2}` | m16 只预取到 2 个节点，流式细化没有发生 |
| `__wbOctreeFx` | `{active:false}` + 告警 `GSPLatHybridRenderer 不可见` | m27 的 LOD 特效完全未启用 |
| 页面可见提示 | **无** | 用户看到的是"模型缺一块 / 加载完很空"，无从判断原因 |

已排除的推测：**不是黑屏**（画布有内容），也**不是报错**（无 pageerror、无 console error）。这正是最难自查的一类问题。

## 3. 根因

引擎按 URL basename 分流（`vendor-engine.js:69602`）：

```
lod-meta.json / *.octree  → GSplatOctreeParser → GSplatOctreeResource
WebGPU 设备 → GSplatHybridRenderer(WGSL)  ← ✅ 能完整呈现 LOD
WebGL2 设备 → GSplatQuadRenderer(GLSL)    ← ⚠️ 只能画已就绪的那一个瓦片
```

而 App 壳 / H5 链的决策是 `has('webgpu') ? 'webgpu' : 'webgl'`（为规避 WGSL 零接管而写的默认值）。**LOD 因此被送进一条它渲染不出来的路径**，且引擎对此 fail-silent。

## 4. 修法（只加"Know-how"，不改引擎）

在**两处入口**（App 壳 `viewer.html`、H5 链 `index.html`）加同一条决策：

```js
const IS_LOD = /^lod-meta\.json$/i.test(CONTENT_BASE) || /\.octree$/i.test(CONTENT_BASE);
const GPU_PRESENT = !!navigator.gpu;
const renderer = has('webgpu')
    ? 'webgpu'
    : (IS_LOD && GPU_PRESENT && !has('webgl') ? 'webgpu' : 'webgl');
window.__wbLodRoute = { isLod: IS_LOD, gpuPresent: GPU_PRESENT, renderer };
```

三条硬约束：

1. **优先级不变**：显式 `?webgpu` / `?webgl` 永远压过自动判定（运维排查时不会被悄悄改写）；
2. **非 LOD 零影响**：普通模型（ply/spz/sog/splat）无论设备能力如何，都维持 WebGL2 ⇒ 四层渐进链路不被切成 WGSL 零接管（已有取证回归守着）；
3. **残缺必须说出来**：真正没跑成 WebGPU 时（`__wbDiag.isWebGPU === false`）弹出 `#wbLodNotice`，文案给出**可执行的出路**（换支持 WebGPU 的浏览器 / 改用单文件格式），且 `data-wb-lod-notice` 作为运行时锚点供取证。

> 为什么不能直接 `await navigator.gpu.requestAdapter()`：device 决策发生在同步构造 `sseConfig` 时，改成异步会动到启动流程。这里用"同步存在性 + 启动后据 `__wbDiag` 复查"的 fail-soft 组合，效果等价且不碰结构。

## 5. 验收

`scripts/_verify-lod-mobile.mjs` **13/13**：

- LOD 内容被识别；未跑成 WebGPU ⇒ 明确告知 + 文案含出路；
- 注入 `navigator.gpu` 桩 ⇒ 自动切 `webgpu`（App 壳与 H5 链**同款**，两条链一致）；
- **回归保护**：即使设备支持 WebGPU，普通模型仍走 WebGL2、不出现任何 LOD 提示；
- 阴性对照：把 `IS_LOD && …` 改成 `false` ⇒ 自动切换断言立刻失效（判据非永远绿），跑完自动还原源码。

回归：`_verify-mobile-create.mjs` 88/88；资源三处零漂移。

## 6. 已知边界

- 本机无可用 WebGPU adapter（Chromium headless 拿不到 adapter），因此**「LOD 在真 GPU 设备上的完整渲染」未能端到端实跑**，已验证的是：路由决策、降级告知、两条链一致、以及 m27 模块确实随 bundle 装载（`__wbOctreeFx` 可挂载）。真机/iOS Safari 17+ / Android Chrome 121+ 上需复跑一次本脚本确认 `isWebGPU === true`。
- `navigator.gpu` 存在 ≠ adapter 可用（本环境即如此）⇒ 提示层的 `fallback` 分支负责兜住这类谎报。
