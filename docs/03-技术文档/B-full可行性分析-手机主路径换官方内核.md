# B-full 可行性分析：手机主路径换用官方 1.29 内核

> 起因：用户问"手机端用的是我们提升上来的版本吗"。答：**不是**——App 主路径仍是 viewer26。
> 本文是把手机主路径切到官方 1.29 的**可行性分析与改造清单**（含证据）。

---

## 一、结论先说（比预期便宜很多）

**官方 1.29 与手机端当前内核的入口 API 完全一致**：

| 位置 | 调用方式 |
| --- | --- |
| 手机 `www/viewer.html:1133` | `const viewer = await main(canvas, settingsJson, config);` |
| 官方 `supersplat-viewer-next/index.html:679` | `const viewer = await main(canvas, settingsJson, config);` |
| 官方 `supersplat-viewer-next/index.js:92467` | `export { main };` |

⇒ **不需要重写应用外壳**，只要：
1. 换引擎包（`www/index.js` + `index.css`）；
2. 适配 **4 个**差异点（见第三节）。

工作量估计：**0.5–1 天**（含真机验证），而不是原估的 2–3 天。

---

## 二、代码事实（证据）

| 项 | 现状 |
| --- | --- |
| 手机引擎包 | `www/index.js`（2.55MB）+ `www/index.css` |
| 另有整页副本 | `www/viewer26/`（5.6MB，独立页面，App 未直接用） |
| App 外壳 | `www/viewer.html`（207KB，含相机代理/快照/标注/海报/引擎切换） |
| 官方内核包 | `backend/static/supersplat-viewer-next/`（index.js 2.9MB + index.css + settings.json） |

---

## 三、四个适配点（逐条）

### ① 机位（camera）——必须改

- 手机现在：`config.camera = JSON.parse(urlParams.camera)`（viewer26 私有字段）
- 官方 1.29：**不读 `config.camera`**，只认 `settingsJson.cameras[0].initial`
- 改法：在 `viewer.html` 调 `main()` 前，把 camera 写进 settings：
  ```js
  const cam = JSON.parse(url.searchParams.get('camera') || 'null');
  if (cam) {
    const initial = toInitial(cam);            // position/angles/distance → position/target/fov
    settingsJson.cameras = [{ initial }];
  }
  ```

### ② modelTransform —— 必须改（否则倒立/偏斜）

- 官方 1.29 不应用模型变换 ⇒ 把变换**预乘到相机**（逻辑已在适配层 `viewer-bridge` 实现，可直接复用同一段代码）。

### ③ 事件与进度 —— 需要核对，非阻塞

- App 依赖引擎事件做"进度→海报淡出→就绪"（`viewer.html:1839+`）。
- 若事件名不同，退化表现只是"海报撤得早/晚"，**不影响出画**；可用我们 `poster-guard.js` 兜底。
- 建议：切换后用真机看一次"从海报到实时"的过渡是否正常。

### ④ 私有增强 —— 主动放弃（不是缺陷）

| 能力 | viewer26 | 官方 1.29 | 处置 |
| --- | --- | --- | --- |
| 相机代理（`camera:subscribe`） | 有 | 无（自带轨道控制） | **删掉接管**，交互交给内核 |
| L1→L4 四层渐进 | 有 | 无（原生流式） | 保留 viewer26 作"观赏模式"入口 |
| 标注 / 快照回传 | 有 | 无 | 暂保留 viewer26 路径，或在 next 侧后置 |
| `.spz` 解析 | 有 | 无（仅实验桥） | 灰度阶段排除 .spz |

---

## 四、分阶段方案（推荐）

| 阶段 | 内容 | 风险 | 可回滚 |
| --- | --- | --- | --- |
| **B1（已做）** | App 内置 next 引擎 + 桥接页 `viewer-next.html`，引擎切换器可选 | 零（默认不改） | 切回 Viewer26 |
| **B2（下一步）** | 新增 `viewer-next-shell.html`：复制 `viewer.html` 结构，改 ①②，指向 `www/engine-next/` | 中（新文件，不动原路径） | 删除新文件即可 |
| **B3** | 灰度：新装用户默认 next（LOD/SOG 模型），其它格式仍 viewer26 | 中 | 配置开关一键切回 |
| **B4** | 老用户迁移 + 观察 2 周（fps/崩溃率/黑屏率） | 低 | 复用 B3 开关 |

**红线**：B2/B3 期间 `viewer.html` 原文件**不允许删改**，新内核走新文件，保证随时能回退。

---

## 五、验收标准（B2 完成时）

| 项 | 判据 |
| --- | --- |
| 出画 | LOD 模型首帧 ≤ 3s（真机 4G） |
| 帧率 | 冰河期 200 万预算 ≥ 45fps；核桃 ≥ 55fps |
| 黑屏/黑洞 | 加载期必须显示海报（`posterguard`），稳含 0 黑屏 |
| 交互 | 拖拽/双指缩放/平移到有反应 |
| 机位 | 与库机位一致（PSNR ≥ 22dB，参考适配层已验证 78dB） |
| 崩溃 | 连续开 10 个模型无标签页崩溃（配合内存护栏） |

---

## 六、B2 已落地（2026-11-12 夜）——官方内核外壳跑通

### 做法（关键结论：**不要自建极简外壳**）

第一版我自建了极简 HTML（canvas + main），结果报
`TypeError: Cannot set properties of null (setting 'textContent')` —— 官方内核会操作用户界面 DOM（loading/poster/controls）。

⇒ 正确做法：**复制官方入口页 `index.html` 整页**，只做 4 处最小改造：

| # | 改造 | 说明 |
| --- | --- | --- |
| 1 | `import { main } from './engine-next/index.js'` | 指向 App 内置内核 |
| 2 | settings 默认 → `./engine-next/settings.json` | 官方必需完整 settings（缺字段会崩） |
| 3 | `settings` 的 Promise 里**注入机位**：`camera`（angles/distance→target）+ `modelTransform` 预乘 | 官方不认这两个参数 |
| 4 | 追加 `poster-guard.js` / `telemetry.js` | 防黑洞 + 真机遥测 |

### 产物

| 文件 | 说明 |
| --- | --- |
| `www/viewer-next-shell.html` | 官方内核外壳（复制官方页 + 4 处改造） |
| `www/engine-next/` | 内置官方内核（index.js 2.9MB + css + settings + 守卫/遥测） |
| `www/viewer-next.html` | 旧桥接页（保留，作回退） |
| `www/engine-core.js:198` | 引擎表「官方 1.29」→ `viewer-next-shell.html` |

**`www/viewer.html`（viewer26 主路径）一个字节都没改** —— 随时可回退。

### 实测（模拟真机 390×844@2，Android UA，无 WebGPU）

| 时刻 | 亮度 | 覆盖 | 说明 |
| --- | --- | --- | --- |
| 2.0s | 0.155 | 34.8% | 已出画（海报→实时过渡中） |
| 6.0s | 0.192 | 35.6% | 稳定 |
| 13.0s | 0.213 | 34.7% | 稳定（核桃模型，机位与库机位一致） |

| 交互 | 结果 |
| --- | --- |
| 拖拽旋转 | **28.2% 画面变化 ✅ 有反应** |
| 页面错误 | **0** |

### 下一步（B3）

1. 灰度：LOD/SOG 模型默认走 `viewer-next-shell.html`，其它格式仍 `viewer.html`；
2. 重新打包 APK（含 `engine-next/` 2.9MB + shell）；
3. 真机验证清单见第五节验收标准。
