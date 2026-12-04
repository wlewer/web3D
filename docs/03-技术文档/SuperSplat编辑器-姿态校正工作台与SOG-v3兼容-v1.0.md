# SuperSplat 编辑器 · 姿态校正工作台与 SOG v3 兼容 v1.0

> 状态：已落地（2026-11-24）｜适用：后台「模型列表 → 编辑（姿态校正）」与 `backend/static/supersplat`
> 相关规范：`docs/09-规范标准/官方代码对接与升级规范-v1.0.md`（登记表 `official-integrations.json`，守卫 `npm run guard:official`）
> 结论先说：**编辑器仍是官方 3.7.0 源码（未改源码），只把其依赖 `@playcanvas/splat-transform` 从 3.10.2 升到 3.12.0**；
> 我们的「一键导入纠正 + 坐标系回填」全部在**编辑器之外**（后台页面 + 同源桥接），所以升级不会覆盖、也不需要重打补丁。

## 1. 这个功能是什么（是否有记录在册）

有实现、有注释，但此前**没有正式文档**；本文即正式在册记录。

- 入口：后台「模型列表」每行的「编辑」按钮（`ModelList.tsx`）
  → 打开 `/admin/experimental/supersplat?model=<模型id>&load=<源文件URL>`
- 源文件选择优先级（与后端同口径）：上传的**原始源**（`.ply/.spz/.splat/.ksplat/.lcc` 或 `/uploads/`）
  → 单级 3D 文件 → 非 lod-meta/non-webp → 单级 `meta.json` → 兜底。
  给转换碎片（webp / 单级 meta.json）会出现「WebP decode failed / 姿态条一直未加载」，故不优先。
- `model` 参数**只给后台页用，绝不透传**给编辑器：编辑器 `getURLArgs()` 会把所有 URL 参数当 sceneConfig 覆盖项。
- 管理员在官方 gizmo 里摆正后，后台页**同源直读** `window.scene` 中 splat 图层的 `entity` 姿态，
  一键回填到 `metadata_json.renderConfig.modelTransform`（`{rotation:[x,y,z], position, scale}`）。
- 坐标系契约（v3.7.0 实测，见 `poseBridge.ts` 头部注释）：
  - 读 `entity.getLocalPosition()` / `getLocalRotation().getEulerAngles()`（度）/ `getLocalScale()`；
  - **不要**读 `entity.localEulerAngles`（真值 180° 时返回 0）、`findComponents('gsplat')`（恒 0）、变换面板 DOM；
  - 姿态存在 `renderConfig.modelTransform`，引擎 `viewer26/mods/m12-entry.js` 与碰撞烘焙
    （`collision_convert.py` 的 euler 反推）都按它消费 ⇒ 编辑器里“看着正”，引擎与碰撞才一致。

## 2. SOG v3 打不开的真因与修法

- 现象：SuperSplat 打开 `.sog` 报 `Unsupported SOG meta version: 3`。
- 真因：源文件 meta 为 **version 3**（`splat-transform v3.11.2` 产出）；编辑器 3.7.0 依赖的
  `@playcanvas/splat-transform@3.10.2` 只认 v1/v2。
- 修法（**官方代码合并**）：编辑器源码保持官方 3.7.0 不动，仅升级依赖到 **3.12.0**
  （其读取逻辑为 `version !== 2 && version !== 3` 才报错 ⇒ v3 与 v2 同一原生解码路径），重构建并部署。
- 复现命令：`node scripts/build-supersplat-editor.mjs`（安装依赖 → `npm run build` → 复制 `dist` 与 `dist/static` 到 `backend/static/supersplat`）。
- 校验：`npm run guard:editor`（源码依赖版本、产物含 v3 分支、后台入口与姿态桥接契约均在）。

## 3. 验证记录（2026-11-24）

| 项 | 证据 |
|---|---|
| 编辑器版本 | 控制台 banner：`SuperSplat v3.7.0 | SplatTransform v3.12.0 | Engine v2.23.3 | PCUI v6.1.4` |
| v3 源加载 | `江山如此多娇.sog`（meta v3，4,968,585 点，73MB）`?load=` 后 **4s** 出现 1 个 splat 图层，零 `Unsupported` 报错 |
| 姿态读取（坐标系） | 同源直读 `entity`：`pos=[0,0,0] euler=[0,0,180] scale=[1,1,1] hasLocalFrame=false layers=1`（与 poseBridge 契约一致） |
| 一键导入 | 后台 URL `?model=…&load=<原始 .sog>` → 编辑器 `?load=&filename=` 正常导入；`model` 不透传 |
| 回填链路 | 代码路径未改动（`modelApi` 更新 `renderConfig.modelTransform`）；升级只动编辑器依赖，不触及后台保存逻辑 |

## 4. 注意

- `src/supersplat` 是**上游子模块**（gitlink 固定 b89029d = 3.7.0）；本次对子模块工作区的改动只有
  `package.json/package-lock` 的依赖版本与 `node_modules`（不提交子模块指针）。部署产物
  `backend/static/supersplat/*` 在父仓库内受版本控制。
- 未来若把编辑器整体升级到新的官方版本：只需复核本文件 §1 的三条契约
  （`window.scene.getElementsByType('splat')`、entity 读法、`?load=&filename=`），
  后台与桥接代码不需要跟着改；若契约变化，`poseBridge.detectPoseSource` 会返回 `ok:false` 并自动退化为手填。
