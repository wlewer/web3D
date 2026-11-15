# showcase 灰度方案：把部分入口切到 supersplat-viewer-next

> 前提：`docs/03-技术文档/升级影响评估-viewer26到官方1.29.md` 已完成影响登记；
> `docs/03-技术文档/资产转换流水线-SPZ到SOG与流式LOD.md` 已能产出官方原生格式。

---

## 一、现状（代码事实）

`src/showcase/pages/ShowcasePage.tsx`：

```ts
const VIEWER_HTML = `/app/supersplat-viewer26/index.html`;   // 默认 viewer
const VIEWER_VERSION = '20261106o';                          // iframe 缓存戳
// 另有 resolveViewer：menuEngine 命中时使用「引擎记录」的 viewer_path（如 /app/supersplat/index.html）
```

⇒ **展示页的 viewer 路径本来就支持"按引擎记录覆盖"**，这意味着灰度**可以不改代码**。

---

## 二、三种灰度方式（按推荐度）

| 方式 | 做法 | 改动 | 回滚 | 推荐度 |
| --- | --- | --- | --- | --- |
| **① 引擎记录绑定（推荐）** | 后台「引擎管理/菜单」把目标菜单的 `viewer_path` 指向 `/app/supersplat-viewer-next/index.html` | **零代码**（纯配置） | 改回原值即可 | ★★★★★ |
| ② URL 开关 | 给 ShowcasePage 加 `?viewer=next` 分支，仅对带参数的访问生效 | 约 5 行 | 删除参数 | ★★★★ |
| ③ 改默认常量 | 直接把 `VIEWER_HTML` 指向 next | 1 行 | 改回 1 行 | ★★（影响全量，不推荐先做） |

**建议**：先用 ① 选**一个低风险分类**（例如"3D-SOG"或单个测试模型）灰度。

---

## 三、灰度前置检查清单

| # | 检查项 | 判定 |
| --- | --- | --- |
| 1 | 该入口的资产已转为 `.sog` 或 `lod-meta.json` | 否则会 `No parser found`（next 不支持 .spz） |
| 2 | `settings.json` 存在 | 缺失会崩（`Cannot read properties of undefined (reading 'color')`） |
| 3 | 无 WebGPU 门禁通过 | `probe-webgl2-only.mjs`：首帧 ≤2s、fps ≥55、覆盖 ≥5%、0 错误 |
| 4 | 该模型**不依赖**四层/模板面板（`wb=1`） | next 无四层；若依赖则暂不切 |
| 5 | 该模型**不依赖** `camera=` 机位注入 | next 无此参数（会退化为默认取景） |
| 6 | 后台预览（`/admin/mobile`）若也切换 | 预览 URL 里有 `wb=1`/`webgl=1`，需确认不报错 |

---

## 四、灰度期间观察指标

| 指标 | 采集方式 | 期望 |
| --- | --- | --- |
| 首帧可见 | `probe-webgl2-only.mjs`（同资产同机位） | ≤ 2000 ms |
| 帧率 | 同上 | ≥ 55 fps |
| 控制台错误 | 同上（`errs`） | 0 |
| 画面覆盖 | 同上 | ≥ 5% |
| 用户可见差异 | 人工：四层面板是否缺失、取景是否可接受 | 记录 |

建议**每日跑一次门禁**，并保留报告（`test-artifacts/webgl2-only-*.json`）。

---

## 五、回滚

| 方式 | 步骤 | 生效时间 |
| --- | --- | --- |
| ① 引擎记录 | 后台把 `viewer_path` 改回 `/app/supersplat-viewer26/index.html` | 下次打开即生效 |
| ② URL 开关 | 去掉 `?viewer=next` | 立即 |
| ③ 常量 | 改回常量 + bump `VIEWER_VERSION`（破 iframe 缓存） | 刷新后 |

> 注意：改回后要 **bump `VIEWER_VERSION`**，否则 iframe 可能仍用缓存的 next 页面。

---

## 六、放量节奏建议

1. **第 1 周**：单个模型 + 内部账号；
2. **第 2 周**：整个「3D-SOG」分类；
3. **第 3 周**：观察无回滚需求后，再考虑把**默认常量**切到 next（全量）；
4. 四层/模板/相机注入若被产品依赖，需在放量前完成移植（否则体验回退）。
