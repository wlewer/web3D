# Scene Composer 顶尖水准提升实施记录 v1.0

> 日期：2026-10-28
> 范围：**只改 Scene Composer 编辑器**（左栏对象树、工具栏、右栏检查器、画布 HUD、编辑器状态与键盘交互）。
> **未动**：Spark/Three 渲染内核、前台 Showroom、模型库、发布接口、场景数据契约。
> 基线评估：`scene-composer-顶尖水准评估-v1.0.md`
> 操控专项补充：`scene-composer-底模与小模型操控优化-v1.0.md`

---

## 1. 本轮解决的问题

按“顶尖编辑器”最缺的 6 个产品层能力落地：

1. **视口布局没有韧性**：HUD 固定 661px，1680 就压相机按钮，1366 压住整组，1024 画布只剩 222px。
2. **对象不可枚举**：场景有内容面板/航点，但左栏只列空间底模+商品；体检能报面板错误，用户却找不到面板。
3. **发布状态三种口径**：右栏“必须处理”、发布弹窗“仍要发布”、面板错误无修复入口。
4. **无障碍基线不足**：图标按钮读作 `drag/tag/dashboard`，HUD 数字输入无名字，状态标签不可键盘操作。
5. **离页数据风险**：900ms 自动保存防抖窗口内关页/刷新没有拦截。
6. **基础编辑动作缺失**：Delete 不删除、无 Ctrl+D 副本、无保存状态反馈。

---

## 2. 具体改动

### 2.1 响应式 HUD 与视口布局

**改动文件：**
- `components/SceneCanvas.tsx`
- `pages/SceneComposerPage.tsx`
- `styles.css`

**做了什么：**
- HUD 从“7 个固定 52px 输入 + `nowrap`”改为 **position / rotation / scale / ground 四个语义分组**；
- 加 `max-width: calc(100% - 24px)` + `flex-wrap`，用 `@container canvas` 在画布 ≤760px / ≤420px 两级收窄；
- 相机模式按钮从右下移到 **右上角**，彻底避开底部 HUD；
- SceneComposerPage 用 `ResizeObserver` 监听主体宽度：
  - 主体 < 1080px 时左右栏默认折叠为 **24px 轨道**，画布拿回空间；
  - 用户仍可点轨道展开，且不会改写宽屏下的持久化偏好；
- 折叠轨道从 18px 提升到 24px，满足最小点击目标；
- 窄屏工具栏允许换行，保存态在中窄屏自动隐藏，优先保留工具/发布入口；1024 下主栏高 76px、总工具栏 156px，无横向溢出。

**实测对比（1680×950 / Chrome / Intel Iris Xe）：**

| 视口 | 改造前画布 | 改造后画布 | HUD 与相机重叠 |
|---|---:|---:|---:|
| 1680×950 | 878px | 878px | 15px → **0** |
| 1440×900 | 638px | 638px | 135px → **0** |
| 1366×768 | 564px | 564px | 172px → **0** |
| 1280×800 | 478px | **960px**（双栏自动折叠） | 210px → **0** |
| 1024×768 | 222px | **704px**（双栏自动折叠） | HUD 横跨两栏 → **0** |
| 768×900 | 2px | **448px** | 无重叠、无横向溢出 |

HUD 在 1440/1366 自动变成两行（63px 高），1680/1280/1024 为单行；均不越出画布。

### 2.2 右栏“清除机位”裁切

**改动文件：**
- `components/RoomPanel.tsx`
- `styles.css`

`记录机位` 独占一行，`回到机位 / 清除` 各半行；默认 280px 右栏下：
- `scrollWidth = clientWidth = 254`；
- 三个按钮全部落在 1445–1643px，视口 1680 内；
- 无横向滚动/裁切。

### 2.3 发布状态统一：`summarizeHealth` 单一真源

**改动文件：**
- `types.ts` 新增 `summarizeHealth()`
- `RoomPanel.tsx` 改用状态胶囊
- `HealthIssues.tsx` 风险用橙色 warning，不再一律红色 error

语义现在四态一致：

| tone | 文案 | 发布行为 |
|---|---|---|
| `blocked` | N 项阻断 | 不能发布 |
| `risk` | N 项风险 | 可发布，二次确认 |
| `todo` | N 项可补 | 可发布，不进入阻断计数 |
| `ok` | 可以发布 | 直接发布 |

- 面板错误（如海报缺素材）现在带 `panelId`；
- `HealthIssues` 对面板错误生成 **“定位面板”** 按钮，不再出现“看得到、到不了”的死告警；
- 右栏状态胶囊从 `Tag onClick` 改为 **真 `<button>`**，支持 Tab/Enter/Space，带 `aria-label`；
- 顶部发布按钮增加 **状态圆点**，即使不在“空间底模”页签也能看到阻断/风险/可补/可发布状态。

### 2.4 左栏对象清单（Outliner v1）

**改动文件：**
- 新增 `components/SceneObjectList.tsx`
- `components/InstanceList.tsx`

新增两个可枚举区块：

- **内容面板**：数量、搜索、类型、缺素材红标、选中高亮、定位、删除；
- **巡航航点**：数量、坐标、选中；
- 面板行主按钮负责选中；定位/删除为独立按钮，避免交互嵌套；
- 选中面板会清空实例/底模选中（新增 store `clearSelection()`，不递增 `selectSeq`，因此不会被右栏的 `selectSeq` effect 反清）；
- 体检“定位面板”与对象清单“定位”共用同一个 `locatePanel`：选中面板 + 沿正面法线平滑飞近 + 右栏进入 PanelInspector。

> 数据说明：评估基线时场景 API 返回 12 块面板；本轮复测时现场数据已变为 8 块。对象清单不写死数量，12 块时同样滚动/搜索/定位。

### 2.5 操作能力：Delete / Ctrl+D / 副本 / 撤销

**改动文件：**
- `types.ts` 新增 `copySceneInstance()`
- `store.tsx` 新增 `duplicateInstance()`
- `SceneCanvas.tsx` 键盘处理
- `InstanceList.tsx` 单行“更多操作”菜单

行为：

- `Delete` / `Backspace`：删除当前选中商品或面板，可 `Ctrl+Z` 撤销；底模永不删；
- `Ctrl+D` / `⌘D`：复制选中商品（新实例 id、新 note id、位置轻移 0.35m、hotspot seq 归零后由列表重排）；
- 左栏原来 3 个常驻小图标改为 **一个“更多操作”菜单**（上移/下移/创建副本/删除），减少名称被挤压；
- 临时场景端到端验证：`1 → Ctrl+D=2 → Delete=1 → Ctrl+Z=2`，无 console error。

### 2.6 无障碍与可发现性

**改动文件：**
- `CanvasToolbar.tsx` / `CanvasTabs.tsx` / `InstanceList.tsx` / `SceneObjectList.tsx` / `RoomPanel.tsx` / `InspectorPanel.tsx` / `PanelInspector.tsx` / `SettingsDrawer.tsx` / `SceneCanvas.tsx`
- `styles.css`

- 主工具 `Segmented` 现在读屏为：**选择 / 落子标注 / 落内容面板 / 轨道**（旧：drag/tag/dashboard/node-index）；
- 撤销/重做为“撤销/重做”；
- HUD 7 个 `spinbutton` 有中文名：`位置 X/Y/Z`、`旋转 X/Y/Z`、`缩放`；
- 实例、底模卡、面板行、航点行改为可键盘触发的主按钮；
- 图标按钮补 `aria-label`：更换底模、移除底模、上移/下移、创建副本、删除、定位面板、删除面板、更多操作等；
- Switch 补 `aria-label`：吸附、自转、自转循环、颗粒分解整合、实体下钻、语音导览、巡航开关等；
- 状态胶囊/发布按钮有 `aria-label` 与状态圆点；
- 次要文本 token 从 `#8c8c8c`（3.36:1）改为 `#5f6778`（5.68:1）；
- 折叠栏从 18px 提升到 24px；增加 `prefers-reduced-motion` 适配；
- 设置 → 帮助补齐：`G/R/S`、`X`、`F`、`Ctrl+D`、`Delete`、右键落点、双击设原点、Alt 拖动、飞行键位。

### 2.7 数据安全与保存状态

**改动文件：**
- `pages/SceneComposerPage.tsx`
- `CanvasToolbar.tsx`

- `dirty` 时注册 `beforeunload`，浏览器会拦截关页/刷新；
- `visibilitychange → hidden` 时主动 `flush`，降低切后台/合盖丢最后一次编辑的概率；
- 顶部新增安静但常驻的保存状态：`已保存 / 保存中… / 未保存 / 本地暂存 / 保存失败`，并带最近保存时间 tooltip；
- 保留原有 900ms 防抖、串行保存、乐观锁、离线本地暂存和发布前 `flush`。

---

## 3. 质量门

| 项目 | 结果 |
|---|---|
| `npm run typecheck -w src/web-frontend` | **0 错误** |
| scene-composer 全量单测 | **21 文件 / 254 用例全部通过** |
| `npm run build -w src/web-frontend` | **成功** |
| 浏览器运行时异常 | **0**；仅既有 AntD static `message` context 警告 |
| 临时场景 Delete/Ctrl+D/Undo | `1 → 2 → 1 → 2` |
| 1680/1440/1366/1280/1024/768 布局 | HUD 不重叠、不越界；1280/1024/768 自动折叠 |
| 右栏 280px | 无横向 overflow |
| 无障碍快照 | 工具/按钮/输入/开关均有中文名；仅剩隐藏的 Input 清除按钮无名字 |

新增/更新的测试：
- `publishGate.test.ts`：`summarizeHealth` 四态 + 面板错误 `panelId`
- `copySceneInstance.test.ts`：副本 id/note id/位置/可变字段隔离
- `HealthIssues.test.tsx`：面板错误“定位面板”入口

---

## 4. 仍未完成的“顶尖”项

这轮解决的是“编辑器外壳”的硬伤；以下仍是下一轮 P1：

1. **多选 / 框选 / 批量对齐**：当前仍是单主选中；结构上建议引入 `selectedIds` + 批量变换代理，不建议把多选硬塞进现有单 Gizmo。
2. **右键上下文菜单**：对象级“对准/复制/隐藏/删除/加标注”仍未有统一菜单；本轮先做了左栏“更多操作”。
3. **对象显隐 / 锁定**：底模有“世界基准锁定”，商品/面板还没有。
4. **性能**：本轮复测首载约 13.6s（缓存热）、构建主包 13.1MB gzip 4.08MB；8M 高斯场景的编辑器档仍需 LOD/降分辨率/加载阶段细分。
5. **深色主题**：composer 仍有大量硬编码浅色底；Admin 切深色时会割裂。
6. **移动端 375px**：当前编辑器是桌面工作台，768px 可用，375px 仍不适合作为编辑入口。
7. **场景树层级**：当前 Outliner v1 只列面板/航点，子标注仍挂在商品行内，未做成可展开树。

---

## 5. 本轮结论

从“能完成业务”到“专业编辑器”，这轮把最影响判断的 6 个硬伤做掉了：

- 视口布局从“只有 1920 才舒展”变为 **768–1680 均可用**；
- 发布状态从“三种口径”收敛为 **publishGate 单一真源**；
- 12/8 块面板从“只能在画布碰运气”变为 **可搜索、可定位、可删除**；
- 键盘从“只能拖”补到 **Delete / Ctrl+D / 撤销**；
- 无障碍从“读屏不可用”补到 **工具/输入/开关/状态有中文名**；
- 离页从“静默丢 900ms”补到 **浏览器拦截 + 切后台 flush + 保存状态可见**。

底层 three/Spark 内核没有动，改动集中在编辑器产品层，符合“在当前代码设计基础上提升”的约束。

---

## 6. 验收截图与数据

- `tests/data/composer-audit/final-1680x950.png`
- `tests/data/composer-audit/final-1366x768.png`
- `tests/data/composer-audit/final-768x900.png`
- `tests/data/composer-audit/final-shots.json`
- `tests/data/composer-audit/improvements2.json`
- `tests/data/composer-audit/delete-duplicate-result.json`
