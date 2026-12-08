# viewer26 官方升级与对账指南

> 回答一个反复被问的问题：**把官方 index.js 拆成 mods 之后，还能不能升级官方代码？**
> 能。拆分只是把「读写单位」从 3MB 单文件变成 m01..m32 + vendor-engine，
> 升级方式从「覆盖文件」变成「按锚点对账 + 人工合并 + 回归验证」。

## 1. 当前基线（2026-11-19 核对）

| 项 | 值 |
|---|---|
| 拆分来源 | `@playcanvas/supersplat-viewer` **1.29.0** 的 `dist/viewer.js` |
| 本地 npm 包 | `node_modules/@playcanvas/supersplat-viewer` = 1.29.0（`package.json` 声明 `^1.19.1`） |
| npm 最新 | **1.43.3** |
| 引擎内核 | `mods/vendor-engine.js` = PlayCanvas **2.20.6**（最新包内为 2.24.1） |
| 官方基线副本 | `backend/static/supersplat-viewer/index.js`（未拆分的原始 bundle，只读参照） |

**结论**：官方确实有更新（1.29 → 1.43），我们**没有**盲目跟进——因为 1.29→1.43 期间
我们做了大量产品级修改（拾取链、揭幕闸门、双击语义、截图协议、LOD 分块渲染）。
直接覆盖会一次性冲掉这些补丁。

## 2. 升级四步（每次官方发版照做）

```bash
# ① 对账：下载新版本并把关键锚点与本地 mods 并排打印（只读，不改文件）
node scripts/ops/viewer26-upstream-diff.mjs --version=<新版本>

# ② 人工比对：脚本会解包到系统临时目录，按需 diff
#    diff <临时目录>/package/dist/viewer.js backend/static/supersplat-viewer26/mods/*.js

# ③ 只合并「实现变化」，保留「产品口径」：见第 4 节差异表
#    新逻辑落到对应 mod（m05=相机控制器 / m08=交互 / m09=拾取与光圈 / m27=LOD 揭幕）

# ④ 回归（任一失败不得发布）
node scripts/viewer26-pick-guard.mjs
node scripts/_probe-pick-truth.mjs --match=文莱     # 落点 delta 应为 0
node scripts/_probe-orbit-dblclick.mjs             # 环绕双击不换工具
node scripts/_probe-lod-poster-pick.mjs --match=文莱 # 撤海报后不黑
```

改完 mod 必须同步版本戳：`index.html` 的 `?_cb=` 与 `ShowcasePage.tsx` 的
`VIEWER_VERSION` 保持一致（guard 会查）。

## 3. 锚点对账表（脚本自动输出）

脚本当前覆盖 8 个锚点，全部是「官方升级最容易悄悄改变、且一改就影响手感」的点：

| 锚点 | 官方 1.43.3 | 本地 | 说明 |
|---|---|---|---|
| 光圈世界外径 | 0.2 | 0.2 | 世界尺寸模式（walkAllowed 场景） |
| 光圈内外比 | 0.17/0.2 | 0.17/0.2 | 圆环粗细 |
| 光圈屏幕直径 | 48px | 48px | 小场景/无碰撞时 |
| 滚轮速度 | 0.06 | 0.06 | `OrbitController.wheelSpeed` |
| 控制器阻尼 | 0.95 | 0.95 | 可被后台 `dampingFactor` 覆盖 |
| 缩放范围 | (0.01, ∞) | (0.01, ∞) + 运行期按场景 `_lo/_hi` | 防塌/防丢的兜底 |
| 目标环收起 | 无（依赖 clearTarget） | **2s 定时收回（本项目）** | 见第 4 节 |
| 双击语义 | orbit/walk → fly | **orbit 保持轨道（本项目）** | 见第 4 节 |

## 4. 本项目与官方的「有意差异」（勿在升级时抹掉）

| 差异 | 位置 | 原因 |
|---|---|---|
| 目标环 2s 收回 | `m09-pick.js` `RING_HOLD_MS` | 用户口径：光圈不长期驻留挡视线；可用 `window.__wbRingHoldMs` 覆盖 |
| 环绕双击不换工具 | `m08-navigation.js` `_onInputEvent` | 产品口径：环绕态双击仍以点位为中心，只有 fly 双击切回 orbit |
| 单击只对准、不推进 | `m06-camera-mgr.js` | 自研「点击推进」无碰撞会穿模，已回滚 |
| 拾取链 collision → pickSurface → AABB | `m12-entry.js doPick` | 官方只有前两级；AABB 兜底保证永不「点了没反应」 |
| 截图/机位同源等待 | `m12-entry.js handleCapture` | 官方无 capture 协议 |
| LOD 揭幕像素闸门 | `m27-wb-octree-fx.js` | 官方无分块流式，此为本项目独有 |
| 光圈大小按 walkAllowed 而非模式 | `m09-pick.js screenPixelsForRing` | **与官方一致**，升级时不要改成按模式 |

完整清单以 `CUSTOM_PATCHES.md`（改动 1~20）为准；每条的「症状/根因/修复/日期」
同时登记在后台 `/admin/templates → 组件 → 问题册`。

## 5. 铁律

1. **不要**用新 bundle 直接覆盖 `backend/static/supersplat-viewer26/`。
2. **不要**在升级时删除第 4 节的差异项——它们是产品决策，不是历史残留。
3. 每改一个 mod，同步 `index.html` 的 `_cb` 与 `VIEWER_VERSION`。
4. 升级完成后，把新版本号与本文件第 1 节表格更新，并在后台问题册登记。
