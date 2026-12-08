# 官方引擎自研改动记录（CUSTOM_PATCHES）

> **目的**：记录我们对官方 PlayCanvas supersplat viewer26 引擎的**自研改动**，便于官方升级时 diff 对比 + re-apply。
>
> **范式**：实验界面 / Showcase / SogLabView 等外层 UI 是**独立模块，只读调用官方引擎**。引擎本身有少量**直接改动**（标记为 `★`），本文件完整记录。
>
> **⚠ 物理模块化拆分（2026-08-25）**：`index.js` 已按原行号**物理拆为 `mods/` 下 13 个文件**（vendor-engine + M01~M12），由 `index.html` 用经典 `<script>` 顺序加载、共享全局作用域。**二开直接编辑对应 `mods/*.js` 即可，无需再跑 merge_back。** 旧单文件已重命名为 `index.bundle-legacy.js` 作回滚备份。

---

## 引擎版本基线

| 项目 | 值 |
|------|-----|
| 来源仓库 | `playcanvas/supersplat` |
| 克隆 commit | `b9e3cb6` (v2.32.3) |
| 引擎物理拆分产物 | `supersplat-viewer26/mods/` (vendor-engine.js + m01~m12，共 13 文件) |
| 引擎 HTML | `supersplat-viewer26/index.html` |
| 权威原始 bundle 备份 | `supersplat-viewer26/index - 副本.js`（拆分脚本输入源） |
| 文档创建日期 | 2026-08-04 |

---

## 模块物理拆分映射（自研改动落在哪个文件）

| 改动 | 落在模块文件 | 原始行号区间 | 说明 |
|------|------|------|------|
| 改动 1 相机提前 | `mods/m10-renderer.js` | 88483-88513 | M10 渲染后处理/主查看器 |
| 改动 2 LOD 锁定 | `mods/m10-renderer.js` | 88582-88597 | 同上 readyHandler 内 |
| 改动 3 postMessage 协议 | `mods/m12-entry.js` | 89735-90130 | M12 主入口/消息协议 |
| 改动 4 SplatParser | `mods/m10-renderer.js` | GSplatHandler 区 | 同上 M10 |
| 改动 5 桥接协议 | `mods/m12-entry.js` + `index.html` | main() 区 | M12 主入口 + html 缓存参数 |
| 改动 6 SPZ 解压 | `mods/m12-entry.js` | main() 内 app.start() 后 | M12 主入口 |

> 拆分边界：L0 内核(1~78330)→`vendor-engine.js`（基本不碰）；M01~M12(78331~90976)→`m01-input.js`~`m12-entry.js`。
> 各 `mods/*.js` 文件头注释标注「原始范围: index.js 第 X~Y 行」。

---

## 改动清单（共 15 处，全部带 `★` 标记；13~15 为 2026-11-06 增补）

### 改动 9：程序化飞行 `flyTo` + 父页点按定位协议 fly-to（★ 2026-10-06）

**文件**：`mods/m06-camera-mgr.js`（`flyTo` 方法）+ `mods/m12-entry.js`（`fly-to` 消息 + `__wbFlyTo`/`__wbCam` 直调入口）
**原因**：showcase 预览窗的相机被父页手势层接管，父页需要「单击切换聚焦 / 双击飞近」两种镜头操作。最初实现在**父页**用 `requestAnimationFrame` 做 tween + 逐帧 `restore-camera` 推送，结果在超大流式场景（1.8 亿点、渲染帧率 <1fps）下彻底失效：27 帧 tween 只发出 1~2 条推送（双击只推进 22%），落位兜底定时器同样被 rAF 队列吞掉，再叠加 `camera:state` 广播回灌旧位姿 ⇒ 飞行中途弹回。
**改动**：
1. `m06` 新增 `cameraManager.flyTo(pos, tgt, durSec)`：`camera.look()` → 切/保 orbit → `controllers.orbit.goto()` → `startTransition()`，由**渲染循环**驱动缓动（不受父页帧率影响）；`transitionSpeed` 改为 `let`，transition 结束后自动恢复默认（`update()` 内一行）。
2. `m12` 新增 `fly-to` 消息 `{type:'fly-to', content:{kind:'focus'|'fly', x, y}}`：
   - `focus`（单击）= **相机位置不动**，轨道中心 = 模型包围盒中心 `sceneBound.center`，点击射线方向决定方位/俯仰 —— 用户口径「以模型为中心，单击切换聚焦到点击的镜头」；
   - `fly`（双击）= 沿点击射线推进 65% 视距。
3. 暴露 `window.__wbFlyTo(kind,x,y)`（同源直调，父页优先走它）与 `window.__wbCam()`（只读位姿探针，回归闸门与排障用）。
4. `doPick()` 改为**返回**命中点 `{position, normal}`（父页 `pick:result` 协议不变），供将来精确点选复用。

**铁律（勿回退）**：
- **点击路径禁止调用 `viewer.picker.pickSurface`** —— 首调要为全部 splat 建拾取树，本项目超大模型实测**阻塞主线程 11.3s**，`Promise.race` 超时也拦不住（主线程被同步占满）。原先的 `__wbPickWarm` 预热同样造成「页面刚加载就卡十几秒」，已移除。
- **父页不得用 rAF tween 做相机动画** —— 低帧率下必被饿死；一律走 `flyTo` / 引擎原生 transition。
- 父页 `iframeCameraProxy` 在发 fly-to 后有 1.4s「引擎飞行窗口」，期间**忽略 `camera:state` 回灌**（广播滞后会经 `restore-camera` 抵消 flyTo），用户拖拽/滚轮立即让位。

**re-apply 提示**：升级 bundle 后若点按无反应 → 先查 `m06` 内 `this.flyTo =` 与 `m12` 内 `msgType === 'fly-to'` 是否存在，再查 `index.html` 的 `_cb` 缓存戳。

---

### 改动 10：环绕/飞行「模式按钮点到无效」根修（★ 2026-10-29）

**文件**：`mods/m08-navigation.js`（`PointerLockManager._activate`）、`mods/m12-entry.js`（模式广播）、`mods/m06-camera-mgr.js`（首人称/walk 回退）、父页 `ShowcasePage.tsx`（挂载即问一次）

**现象（用户实测 + 探针取证）**：在 Showcase 里按一下 WASD，模式被静默切成飞行且鼠标被夺；此后点右侧「环绕」按钮**完全没有反应**，看上去「两个按钮操控都变成飞行」。

**取证**（`scripts/_probe-orbit-wasd.mjs`，Chrome + 同卡片）：
- 环绕下按 1 次 W ⇒ `cameraMode: orbit→fly`、`gamingControls=false→true`、`pointerLockElement=CANVAS`；
- 锁定期点「环绕」⇒ 模式仍 fly，`cameraMode:changed` 日志为空（点击被指针锁吞掉，引擎根本没收到报文）；
- 解锁后点同一按钮 ⇒ `fly→orbit` 立即生效。

**根因**：官方的模式 UI 与画布同文挡；本项目三按钮在**父页**，画布在 iframe。`_onCameraModeChanged/_onGamingControlsChanged` 会立刻 `requestPointerLock()`，浏览器随即把后续所有点击投递给锁定的画布 ⇒ 父页按钮永久失联。

**改动**：
1. `m08` `_activate()`：`window.parent !== window`（嵌入 iframe）时**不夺指针锁**，只保留拖拽观察（m01 非锁路径）；独立打开本页仍走官方锁。
2. `m12` 新增 `_pushCameraMode`：监听 `cameraMode:changed` 主动广播 `wb:camera-mode`（含 `walkAllowed`），进场也推一次；父页高亮实时跟随，不再靠 1s 轮询猜。
3. `m06` `requestFirstPerson` 由写死 `'fly'` 改 `walkAllowed ? 'walk' : 'fly'`；`cameraMode:changed` 补记 `preWalkMode = prev`（外部切 walk 后回退正确）。
4. 父页 ShowcasePage 挂载即发一次 `wb:get-camera-mode`（原先只等 1s 轮询，进场高亮错 1s）。

**未改（有意保留）**：双击「飞近」（改动 9）保留 —— 它始终停在 orbit、不造成模式漂移，且是当时按用户反馈定下的产品行为。

**re-apply 提示**：升级 bundle 后若「按 W 后按钮失灵」复发 → 先查 `m08` `_activate()` 首行 `window.parent !== window` 守卫、`m12` `_pushCameraMode`。

---

### 改动 11：恢复保存机位时「环绕枢纽」对齐模型中心（★ 2026-10-29）

**文件**：`mods/m06-camera-mgr.js`（新增 `alignOrbitPivotToScene`）、`mods/m10-renderer.js`（`?camera=` 恢复后调用）、`mods/m12-entry.js`（`restore-camera` 后调用）

**现象（用户实测，宁夏大学）**：Showcase 里「环绕」一拖就整屏扫动、像飞行；同一模型在编辑器里环绕很稳。

**取证**（`scripts/_probe-orbit-pivot.mjs` / `_probe-ab-pivot-drift.mjs`，Chrome + 真实引擎）：
- 保存机位 `distance=1.249`，但相机到模型中心 2.718、包围盒半长 4.03 ⇒ 枢纽距模型中心 **1.624（0.40×半长）**，
  绕一个远离模型的半空点旋转 ⇒ 模型大幅扫屏。
- 同一 120px 拖拽下模型代表点的屏幕漂移：**中心 94px → 35px**、+x 半幅 169→120、+z 半幅 77→43（对齐后明显更接近转盘式）。
- 对照官方逻辑质量：把同一机位注入官方 viewer 后做同一拖拽，**角度增量逐位一致**（-28.01→-32.51 / 0.65→-17.33），
  相机位移 0.36 vs 0.71 恰与轨道半径 1.249 vs 2.527 成正比 ⇒ 控制数学与官方一致，差异只在「枢纽距离」这一个输入。

**改动**：`alignOrbitPivotToScene(cm, sceneBound)` —— 只把 `distance` 改成「模型中心在视轴上的投影」
（`t = dot(center - pos, fwd)`），`position / angles / fov` 一律不动 ⇒ 画面构图零变化，旋转中心落到模型上
（即官方 `frameScene` 的轨道语义）。模型中心在相机背后（内景/朝外取景）时 `t ≤ 0` ⇒ 保持原值，不强行翻转轨道。
只在 orbit/fly 模式下调用；`pick`（点击聚焦，官方语义：枢纽=点击点）与 `annotation.activate` 不走此路径。

**铁律（勿回退）**：
- **不要在恢复路径上改 `position/angles/fov`** —— 保存构图与海报缩略图必须逐像素一致（本改动只动 `distance`）。
- **不要把这个对齐塞进 `pick`/`annotation.activate`** —— 那两处「枢纽=点击点/标注目标」是官方交互语义。

**re-apply 提示**：升级 bundle 后若「环绕像飞行」复发 → 先查 `m06` 的 `alignOrbitPivotToScene`，再查 `m10` 两处 `restoreCameraState` 之后、`m12` `restore-camera` 分支是否仍在调用，最后核对 `index.html` 的 `_cb` 与父页 `VIEWER_VERSION`。

**配套改动（父页 ShowcasePage，★ 2026-10-29）**：`?camera=` 不再透传保存机位的交互模式 `mode` / 短键 `cm`。
库内实测（`/api/v1/models/public` 全量）：246 条有保存机位中 **30 条是 fly 时刻存的**（`cm:fly` 18 + `mode:fly` 12，室内场景居多）。
透传时 `restoreCameraState` 会直接 `state.cameraMode = 'fly'`：

| 症状 | 机制 |
|------|------|
| 打开就在飞行、环绕钮不亮 | 起始模式由保存时刻决定，而非 showcase 默认 orbit |
| 点过环绕后「又变回飞行」 | 切 L1↔L4 会重载 iframe ⇒ 重新按 `?camera=` 恢复 ⇒ 模式被打回 fly |
| 回到环绕时半径失真 | fly 下的 `distance` 是上一段轨道残留，绕它转仍像飞行 |

模式属**交互态**而非构图（构图 = `position/angles/fov`，仍原样透传）⇒ 父页删掉这两个键，引擎缺省即 orbit 并对齐枢纽。
取证（`scripts/_probe-cam-mode-passthrough.mjs` A/B 同一负载）：带 `mode:"fly"` ⇒ 引擎恢复后 `mode=fly, d=3.877`；去掉 ⇒ `orbit`。
`scripts/_probe-mode-flip.mjs` 全手势序列（拖拽/滚轮/单击/双击/空闲/`restore-camera`）引擎侧**零模式变化**，UI 高亮与真值恒一致。

**取证口径（★ 2026-10-29，勿再踩）**：判父页按钮高亮要读 `el.style.background`（React 写入的 inline 真值），
**不要读 `getComputedStyle().backgroundColor`** —— SwiftShader/重负载下 CSS 过渡会冻结在 `t=0`，
计算值长期停在旧色，会被误判成「引擎已 fly、UI 仍高亮环绕」。截图真值见
`src/web-frontend/tests/out/ui-zoom-before.png`（环绕橙）/ `ui-zoom-after-fly.png`（点飞行后橙圈移到飞行钮）。
相应探针（`_probe-uihighlight-sync.mjs` / `_probe-wbmode-reload.mjs`）已改为读 inline 样式。

**配套改动②（已实测否决，勿再尝试）**：曾把 `alignOrbitPivotToScene` 放进 `wb:set-camera-mode` 的 orbit 分支
（理由：双击飞近后枢纽落在命中点、半径 0.78 ⇒ 再点「环绕」仍像飞行）。实测否决，两条原因：
1. **违反项目不变量**：`_probe-two-buttons.mjs` 的「模式切换零跳变 / 重复点环绕无扰动 / 5 次往返 distance 不漂移」
   都以 Δdistance<0.01 为判据；按钮对齐会把 209.92→188.11（浙江科技），三项直接挂（7/10）。
   `distance` 还决定海报 overlay 的 target 与后续 `restore-camera`，跨会话漂移会污染揭幕构图。
2. **覆盖用户意图**：双击飞近＝「绕着这块看」，枢纽=命中点是 2026-10-07 用户实测认可的行为；
   按钮只应切模式，不应替用户重设焦点（官方 `src/ui/camera-controls.ts` 亦只赋值 `state.cameraMode`）。

---

### 改动 12：嵌入模式不夺 gamingControls，保住「单击走动」（★ 2026-10-31）

**文件**：`mods/m08-navigation.js`（`ModeShortcuts._onKeyDown` 的 WASD 分支）+ `mods/m12-entry.js`（`state` 初始化的 `gamingControls`）
**症状**：showcase 行走模式「点了地面不走」，且用户主观感受是「鼠标失灵，只有 WASD 能用」。
**机制（两处叠加，缺一不可）**：
1. 官方语义「按 WASD ⇒ 自动进入游戏操控」：`m08` WASD 分支会强制 `state.gamingControls = true`，并写进 `localStorage`。
2. `gamingControls = true` 后，单击走动的门禁 `walk && !gamingControls`（`m08` `_onPointerUp`/`canClickTarget`）被关掉；
   而嵌入 iframe 里指针锁已被 ★2026-10-29 早退（`PointerLockManager._activate`），锁式转向永远拿不到
   ⇒ 用户「走两步 W」就永久失去单击，且转向只剩父页不可见语义下的拖拽。
   官方 UI 也印证：`desktopClickToWalk` 帮助项在 `gamingControls` 为真时直接 `hidden`（`m03-ui`）。

**修复**：嵌入上下文（`window.parent !== window`）里 gamingControls 恒假 —— 初始化不被历史 `localStorage` 值锁死，
WASD 也不再自动置真。独立打开本页仍走官方行为。
gaming=false 不影响其余操控：拖拽转向走 `KeyboardMouseDevice.update` 的 mouse→rotate 通道（不受该开关门禁），
WASD/滚轮/空格照常。

**取证（同源探针 + 可信输入，2026-10-31 丽水世界摄影）**：
- 载入后 `localStorage.gamingControls='true'`（历史脏值）但 `state.gamingControls=false` ⇒ 初始化修复生效。
- 可信按 `W` 后 `gamingControls` 仍为 `false` ⇒ 自动夺开关被切断；同帧 `navigateCancel` 正常触发 ⇒ WASD 未坏。
- 切 walk ⇒ `canvas.style.cursor='pointer'`（单击目标可点态），相机 y 稳定 2.16（碰撞体地面托住，不再下坠）。
- 可信单击地面 ⇒ 事件总线出 `navigateTo target=(-14.68, 0.79, -32.45) normal=(0,0,1)`，相机由基线
  `(-14.39, 2.16, -29.53)` 实际走到 `(-14.66, 2.07, -32.25)`（位移 2.73m，y 随地面下降），随后 `navigateComplete`。
- 未实测项（量不到，不作达标结论）：本 MCP 无可信「同元素内按住左键拖」通道（`drag` 需两个 uid），
  拖拽转向仅由代码路径 + 早前多次拖拽后 angles 变化佐证，需用户手测一次。

**re-apply 提示**：升级 bundle 后若「单击不走」复发 → 先读 `state.gamingControls`（不是读 cursor），再查上述两处
`window.parent === window` 判据是否被覆盖，最后核对 `index.html` 的 `m08/m12` `_cb` 与父页 `VIEWER_VERSION`。

---

### 改动 13：拾取射线用「当前机位」的相机实体 + 碰撞命中形状归一化（★ 2026-11-06）

**文件**：`mods/m10-renderer.js`（新增唯一同步入口 `global.syncCamera()`）、`mods/m12-entry.js`（`doPick`）、`mods/m08-navigation.js`（`_pickCollision`）
**症状**：环绕模式下单击/双击聚焦「未命中」或落到远处错误点（观感=点一下镜头乱摆、像飞行）；有碰撞体的模型点击干脆无响应。
**机制（三层）**：
1. 按需渲染（`app.autoRender=false`）下，相机实体只在出帧的 `update` 里 `applyCamera`；两次出帧之间（对齐枢纽/切模式后）实体世界矩阵与裁剪面仍是旧值 ⇒ **拾取射线用的是旧矩阵**（实测射线起点从真实机位偏到 54,28,48）。
2. 碰撞体 `queryRay` 返回带 `x/y/z` 的命中点，旧代码只认 `hit.point` ⇒ 命中被丢弃、继续等 `pickSurface` 1.2s 超时 ⇒ 恒 null。
3. 本引擎 `BoundingBox.intersectsRay` 对确实相交的射线返回 false（标准 slab 算 t∈[-8.1,42.0]）⇒ 无碰撞体模型（如上海展览中心 .sog）聚焦永远未命中。
**修复**：`global.syncCamera()`（applyCamera + syncHierarchy）作为唯一同步入口，`doPick`/`_pickCollision` 拾取前调用；命中形状归一化；裁剪面安全兜底；补纯数学 slab 求交（相机在盒内时取「射线到盒心最近点」，盒心缺失用 min/max 中点）；`intersectsRay`/`queryRay` 各自 try/catch，异常不打断降级链；包围盒优先取带 `getMin/getMax` 的。
**验收**：`scripts/_probe-orbit-click-parity.mjs` 在上海展览中心（无碰撞）与千年处州（有碰撞）均 PASS —— 单击/双击终态角度差 0°、半径差 0、点击点重投影到画面中心误差 0px、无 `navigateTo`、模式保持 orbit；walk/fly 单击仍 `navigateTo`（`_probe-nav-modes.mjs`）。

### 改动 14：拍照离屏帧后立即回屏补帧，消除黑屏闪（★ 2026-11-06）

**文件**：`mods/m06-camera-mgr.js`（`Capture.grab`）
**症状**：点「📷 截图保存」画面黑屏闪一下。
**机制**：`grab` 把相机临时指向离屏 RT，原实现要等 GPU 降采样 + 读回全部做完（`finally`）才切回 ⇒ 实测相机被指向离屏 **4.4s / 22 个渲染帧**，这段时间 canvas 收不到帧。
**修复**：离屏那帧 `frameend` 一回来就恢复 aspect/fov + 屏幕目标并同步 `app.render()` 补一帧（失败退回 `renderNextFrame`），再做降采样/读回；`finally` 保持幂等。
**验收**：`_probe-photo-verify.mjs` / `_probe-photo-twice.mjs` —— 离屏重定向帧数 22→0；768² 产物正常、拍照前后相机位姿逐字节一致、连续两张均可。

### 改动 15：拾取只读排障句柄 `__wbSceneBoundLocal`（★ 2026-11-06）

**文件**：`mods/m12-entry.js`
`window.__wbSceneBoundLocal()` 暴露 viewer 侧取景盒（与 `__wbGlobal`/`__wbCam`/`__wbCollision` 同款只读句柄，仅排障用，不参与生产逻辑）。

**re-apply 提示**：升级后若「环绕点一下镜头乱摆」或「拍照黑屏」复发，先查 `m10` 的 `global.syncCamera` 是否还在初始化块里、`m12 doPick` 开头是否仍调用它，再核对 `index.html` 的 `m06/m08/m10/m12` `_cb` 与父页 `VIEWER_VERSION` 是否同步 bump。

---

### 改动 7：四层渐进渲染的 splat 显形水位闸门（★ 2026-09-28）

**文件**：`mods/m13-progressive.js`（新增）+ `index.html`（script 列表末尾插一行）
**位置**：`m13-progressive.js` 整体；`index.html` 第 610 行后
**背景**：方案 `04-开发文档/四层渐进渲染管线总设计方案` ★.17「引擎融合」要把四层渐进显形
（L1 骨架容器 / L2 微尘剪影 / L3 写实加密 / L4 色彩高斯填充）搬进 PlayCanvas 引擎。
前置假设是「引擎能被外部逐帧钳制成只绘制前 N 个 splat」，本改动即为该假设的可执行验证与成品。

**原因**：引擎原生只有两个「显形量」阀门，且它们**缺一不可**：
| 阀门 | 作用 | 代价 |
|------|------|------|
| `material.numSplats` → GLSL `if (source.order >= numSplats) return false` | VS 早退 | **只省顶点执行，不省光栅负载** |
| `meshInstance.instancingCount` | 真正的 draw 闸（`gl.drawElementsInstanced` 的实例数） | 只省 draw，不省 shader 判定 |

只设一个会出现「实例数对了但 shader 不裁」的浪费，或「反之」的画面缺内容。

**★ 最关键的一条工程约束**：`GsplatQuadRenderer.prototype.update()`（vendor-engine.js:59251）
**只在 `result.rebuilt === true` 时被调用**（三处调用点 62083 / 62091 / 62152 全在 `if (rebuilt)` 内）。
渐进放宽水位时若不再 rebuilt，单靠 `update` 会「卡住」甚至被别的路径覆盖。
因此本模块**同时**包装 `update`（立即生效）与 `frameUpdate`（引擎 59287，per-renderer 每帧，兜底重设）。

**自研代码块**（`m13-progressive.js`，不含任何 vendor-engine.js 改动）：
```js
// 依赖 vendor-engine.js 的顶层 class 声明：经典 <script> 共享全局词法作用域，
// 后续 mods 可直接引用（m10-renderer.js 跨脚本使用 GSPLAT_RENDERER_RASTER_CPU_SORT 同范式）。
const RENDERER = GSplatQuadRenderer;
const INSTANCE_SIZE = GSplatResourceBase.instanceSize;   // = 128

const applyLimit = (renderer) => {
    const count = renderer.__wbCount || 0;
    const target = wbLimit > 0 && count > 0 ? Math.min(wbLimit, count) : count;
    const applied = Math.max(0, Math.floor(target));
    if (applied === renderer.__wbApplied) return applied;
    renderer.__wbApplied = applied;
    renderer._material.setParameter('numSplats', applied);
    renderer.meshInstance.instancingCount = Math.ceil(applied / INSTANCE_SIZE);
    return applied;
};

// 钩子 A：立即生效
const origUpdate = RENDERER.prototype.update;
RENDERER.prototype.update = function (count, textureSize) {
    this.__wbCount = count || 0;
    origUpdate.call(this, count, textureSize);
    applyLimit(this);
};
// 钩子 B：每帧兜底（解决「不 rebuilt 时 update 不触发」）
const origFrameUpdate = RENDERER.prototype.frameUpdate;
RENDERER.prototype.frameUpdate = function (params) {
    origFrameUpdate.call(this, params);
    applyLimit(this);
};
```

对外 API：`window.__wbProgressive.setLimit(n)` / `setRatio(0~1)` / `disable()` / `state()`。

**re-apply 提示**：升级 bundle 后若四层渐进失效，依次检查
① `index.html` 是否仍加载 `m13-progressive.js`；
② 控制台是否出现 `[wb:progressive] ❌ 模块未激活`（表示 `GSplatQuadRenderer` 不再以全局形式暴露，需改用其他方式定位）；
③ 搜 `__wbProgressiveCheck` 确认模块仍被执行。

**实测结论（步骤 1 验收，脚本 `src/web-frontend/scripts/verify-pc-valve.mjs`）**：
模块激活 / 钩子真实调用 / 水位精确可控 / 画面随水位单调变少 / 静止 3s 保持 / 终态回到全量 —— 全部通过。
同时**实测确认了「order 前缀显形」的空间偏斜陷阱**：测试模型是 4 块「深度→色相」平行板，
水位 100%→25% 时画面暖度(r-b) 从 **+17.26 掉到 -37.45（偏移 54.7）**，
证明直接取 order 前缀显形 ≠ 均匀显形，**必须走 revealRank 与排序解耦的路线**。

---

### 改动 6：注册 .spz 压缩格式支持（★ 2026-08-25）

**文件**：`mods/m12-entry.js`
**位置**：`main()` 内 `app.start()` 之后、`loadGsplat()` 调用之前
**原因**：官方 SuperSplat 的 `GSplatHandler._getParser()` parsers 表只有 `ply/splat/sog/json/octree`，**缺少 `spz`**。`.spz` 文件（gzip 压缩的 splat 数据）fallback 到 PlyParser → `readPly()` 检查 PLY magic header → 不匹配 → **卡住 40% 进度条永远完成不了**。
**改动**：
1. 在 `GSplatHandler.parsers` 表中注册 `spz` 键
2. 包装 SplatParser：先通过 `DecompressionStream('deflate-raw')` inflate 解压，再用原始 SplatParser.load 处理解压后的数据
3. 解压过程分两段上报 progress（30% + 60%），避免进度条跳变

**自研代码块**：
```js
// ★ [PATCH] 在 app.start() 之后立即执行
(function _patchSpzSupport(_app) {
    const handler = _app.loader.getHandler('gsplat');
    if (!handler || !handler.parsers) return;
    const inflate = async (compressed) => {
        const ds = new DecompressionStream('deflate-raw');
        const out = new Blob([compressed]).stream().pipeThrough(ds);
        const ab = await new Response(out).arrayBuffer();
        return new Uint8Array(ab);
    };
    const splatParser = handler.parsers.splat;
    if (!splatParser) return;
    handler.parsers.spz = {
        ...splatParser,
        load: async function(url, callback, asset) {
            // fetch → inflate(解压) → 构造 fake Response → splatParser.load()
            // （完整实现见 m12-entry.js）
        },
        open: splatParser.open.bind(splatParser)
    };
})(app);
```

**re-apply 提示**：升级 bundle 后若 `.spz` 又卡 40% → 在 `m12-entry.js` 的 `main()` 函数内 `app.start()` 后搜索 `_patchSpzSupport` 确认存在。

---

### 改动 5：标注编辑器桥接协议（★ 2026-08-24）

**文件**：`mods/m12-entry.js` + `index.html`
**位置**：`main()` 内 message handler 附近 + 初始化流程末尾
**原因**：官方 viewer26 没有暴露相机矩阵/模型矩阵/鼠标拾取给父页面；标注编辑器需要在 iframe 外层用 three 投影渲染 pin，且鼠标点击模型表面时必须把三维局部坐标回传。
**改动**：
1. 新增 `broadcastCameraState()`：从 `camera.camera` 读取 `viewMatrix`、`projectionMatrix`、`position`，从 `viewer.modelEntity` 读取 `modelWorld` 矩阵，按 `camera:state` 消息 postMessage 给父页面。
2. 监听父页面 `camera:subscribe` 开关；开启后在 `framerender` 钩子里每帧广播。
3. `doPick()` 在 `pointerdown` 时做射线检测，把命中点从世界坐标转模型局部坐标，以 `pick:result` 回传。
4. 新增 `doHover()`：鼠标移动时持续射线检测，以 `pick:hover` 回传当前表面坐标（调试用）。
5. 启动后定时重发 `viewer:ready` 直到收到 `camera:subscribe`，防止父页面监听挂载晚于 iframe 加载。
6. `index.html` 各 `<script src="./mods/...?_cb=20260825">` 带 `_cb` 缓存击穿参数。

**关键注意**：`Viewer` 类只有 `global.app`，没有 `app`；所有 `viewer.app` 必须改为 `viewer.global.app`，否则 `TypeError: Cannot read properties of undefined (reading 'on')`。

**re-apply 提示**：升级 bundle 后搜索 `viewer.app` 并全部替换为 `viewer.global.app`；在新 `main()` 末尾保留 `camera:subscribe` / `pick` / `frame` message handler + `viewer:ready` 重发逻辑。

---

### 改动 4：补注册 Antimatter15 .splat Parser（★ 2026-08-24）

**文件**：`mods/m10-renderer.js`
**位置**：`GSplatHandler` 类定义前（~`class SplatParser` 起始） + `GSplatHandler.constructor` 的 `this.parsers` 表
**原因**：官方 SuperSplat **编辑器**通过 `@playcanvas/splat-transform` 支持 .splat（Antimatter15 32B/点），但 **viewer26 bundle 的 GSplatHandler 只注册了 ply/sog/json/octree 4 个 parser，漏了 splat** → `.splat` 文件落入 `parsers.ply` fallback（PlyParser 按 PLY 文本解析二进制 → 卡 40%~78% 进度条 → 黑屏）。
**改动**：
1. 新增 `class SplatParser`：`fetch(url.load)`（fetch 默认 arraybuffer，绕开 `Http._guessResponseType` 因 `.splat` 不在 `binaryExtensions` 而按 TEXT 请求的问题）→ 按官方 readSplat 语义解析 32B/点：
   - pos 3×f32 (offset 0-11) → `x/y/z`
   - scale 3×f32 (offset 12-23) → **`Math.log()` 转 log** → `scale_0/1/2`
   - rgba 4×u8 (offset 24-27) → `f_dc_0/1/2 = (c/255-0.5)/SH_C0` + `opacity = logit(a/255)`
   - rot 4×u8 (offset 28-31) → `(v/255)*2-1` 归一化四元数 → `rot_0..3`（长度 0 兜底 identity）
   - 构造 `GSplatData([{name:'vertex', count, properties}])` → `reorderData()` → `new GSplatResource(device, data, {prepareCenters:true})` → `callback(null, resource)`；`asset.fire("progress", size, size)` 让进度条走满
2. `this.parsers` 表插入 `splat: new SplatParser(app, 3)`（ply 之后）

**re-apply 提示**：升级后若 bundle 又出现 `.splat` 卡进度条黑屏 → 检查 `GSplatHandler.constructor` 是否缺 `splat:` 项；对照本改动 1 重新插入 SplatParser 类。

---

### 改动 1：相机第一帧提前应用（解决跳变）

**文件**：`mods/m10-renderer.js`
**位置**：`~88483-88513`（`this.cameraManager = new CameraManager(...)` 之后）
**原因**：原官方在 `readyHandler`（`loading===0`）才 `restoreCameraState` → 加载全程用 CameraManager 自动 fit 近景（萎缩一团），加载完硬跳到 DB 镜头 → 闪烁跳变。
**改动**：在 `cameraManager` 创建**后立即**同步应用 `config.camera`（来自 URL `?camera=` 参数），使第一帧即正确位姿。

**自研代码块**（需 re-apply）：
```js
// ★ Option A（提前应用镜头，复刻官方一致性）：
if (config.camera) {
  try {
    if (config.camera.p) {
      restoreCameraState(this.cameraManager, state, {
        position: config.camera.p, angles: config.camera.a ?? [0, 0, 0],
        distance: config.camera.d ?? 1, fov: config.camera.f ?? 60,
        mode: config.camera.cm ?? 'orbit'
      });
    } else if (config.camera.position && config.camera.angles && config.camera.distance) {
      restoreCameraState(this.cameraManager, state, {
        position: config.camera.position, angles: config.camera.angles,
        distance: config.camera.distance, fov: config.camera.fov ?? 60,
        mode: config.camera.mode ?? 'orbit'
      });
    } else if (config.camera.position && config.camera.target) {
      const _pos = new Vec3(...config.camera.position);
      const _tgt = new Vec3(...config.camera.target);
      this.cameraManager.camera.look(_pos, _tgt);
      this.cameraManager.snap();
    }
  } catch (e) {
    console.error('[engine] ❌ 提前应用 camera 失败:', e);
  }
}
```

**对应 URL 参数解析**（在 `index.html:48-60`）：
```js
// ★ Option A：读取 ?camera= 参数，在 viewer 初始化时恢复保存的镜头
camera: (() => {
  const v = url.searchParams.get('camera');
  if (!v) return null;
  try { return JSON.parse(v); } catch (e) { return null; }
})(),
```

---

### 改动 2：LOD 锁定参数（非流式模型直接渲染终态）

**文件**：`mods/m10-renderer.js`
**位置**：`~88582-88597`（`readyHandler` 内）
**原因**：非流式模型要求"直接渲染不要渐进 LOD"，需锁最高 LOD；流式模型绝不可锁（否则萎缩一团）。
**改动**：新增 `config.locklod`（来自 URL `?locklod`）分支控制。

**自研代码块**（需 re-apply）：
```js
// ★ LOD 锁定（仅非流式模型）：config.locklod 为真时才强制锁最高 LOD。
if (config.locklod) {
  const _lodLevels = results[0]?.gsplat?.resource?.octree?.lodLevels;
  if (_lodLevels) {
    gsplatComponent.lodRangeMax = gsplatComponent.lodRangeMin = _lodLevels - 1;
  }
} else {
  console.log('[engine] 🌊 不锁 LOD（流式/未请求 locklod），自然流式到终态');
}
```

**对应 URL 参数解析**（在 `index.html:64`）：
```js
locklod: url.searchParams.has('locklod'),
```

---

### 改动 3：postMessage 进度/截图协议（前端通信）

**文件**：`mods/m12-entry.js`
**位置**：`~89735-90130`（`_postToParent` 函数 + 引擎初始化内上报 + message handler）
**原因**：官方引擎只发基础事件，我们的 ShowcasePage / SogLabView 需要进度条、首帧通知、截图、镜头保存回传。
**改动**：新增 `_postToParent` 辅助函数，在引擎初始化流程中上报 `viewer-loaded` / `viewer:progress` / `viewer:first-frame` / `viewer:ready`，并监听父页面 `camera-saved:` / `thumbnail-captured:` 等协议。

**自研代码块**（需 re-apply，节选关键结构）：
```js
// ★ 引擎向父页面（ShowcasePage）上报进度的辅助函数。
const _postToParent = (msg) => {
  try {
    if (typeof msg === 'string') parent.postMessage(msg, '*');
    else parent.postMessage(msg, '*');
  } catch (e) { /* ignore */ }
};

// 引擎初始化内调用：
// _postToParent('viewer-loaded');
// _postToParent({ type: 'viewer:progress', progress: progress / 100 });
// _postToParent('viewer:first-frame');
// _postToParent('viewer:ready');

// 监听父页面协议：
window.addEventListener('message', (e) => {
  const data = e.data;
  if (typeof data === 'string') {
    if (data.startsWith('camera-saved:')) { /* 处理镜头保存 */ }
    if (data.startsWith('thumbnail-captured:')) { /* 处理截图 */ }
  }
});
```

**注意**：此协议是**自研扩展**，官方升级后可能需要在新 bundle 中重新定位上报点（`app.on('start')` 附近）和 message handler 注册点。

**海报编码（2026-11-03 · #66）**：`mods/m12-entry.js` 的截图上报原先是
`cv.toDataURL('image/png')`，把 1536² 超采样帧（带全不透明 alpha）原样编码后 POST 给
`/models/{id}/thumbnail`，后端按字节存成 `*_thumb.jpg` ⇒ 存量 260 张里 234 张是
「PNG 流 + .jpg 扩展名」，中位 420KB、最大 2.08MB、合计 162.4MB（画廊一页 24 卡 ≈ 10MB）。
现改为**最长边 1024 + JPEG 0.85**（卡片显示 ≤400px，仍有 2.5x 余量；抽样 alpha 恒 255，
去 alpha 不影响画面）。历史存量用 `py backend/scripts/shrink_cover_thumbs.py --dry-run`
评估、去掉 `--dry-run` 就地重编码（实测 162.4MB → 16.7MB，幂等、不碰模型源文件）。

---

## 本地二开即时生效流程（物理拆分后）

1. 直接编辑对应 `mods/*.js`（见上方映射表，如改相机就改 `mods/m10-renderer.js`）。
2. 浏览器**硬刷新** iframe（Ctrl/Cmd+Shift+R）；若后端静态服务有强缓存，可把 `index.html` 里各 `<script src>` 的 `?_cb=20260825` 自增一版号强制刷新。
3. **无需 merge_back、无需重建单文件**——`index.html` 直接分别加载每个模块，改一处即时生效。

---

## 升级同步操作流程（官方出新版本时）

1. **拉取官方新版本并构建 bundle** → 覆盖 `index - 副本.js`（权威输入源）：
   ```bash
   cd D:\HBuilderProjects\web3D\vendors\supersplat
   git fetch && git checkout <new-commit>
   # 重新构建 viewer26 bundle → 覆盖 supersplat-viewer26/index - 副本.js
   ```
2. **重新物理拆分**：
   ```bash
   python scripts/split-viewer26.py
   # 按原行号重新生成 mods/ 下 13 个文件（自动跳过 sourceMappingURL、配对跨模块注释）
   ```
3. **re-apply 自研改动**：按映射表在对应 `mods/*.js` 重新插入 5 处 ★ 改动（参考上方代码块）。
4. **验证**：访问 `http://localhost:5173/showcase` → 点"3D-SOG"，确认无跳转、相机第一帧正确、进度条推进、流式模型渐进清晰。

---

## 风险提示

| 风险 | 概率 | 缓解 |
|------|------|------|
| 官方重构 CameraManager 初始化流程 | 中 | 改动1需在 `new CameraManager` 后重新定位插入点（mods/m10-renderer.js） |
| 官方新增原生 postMessage 协议冲突 | 低 | 我们的协议前缀统一用 `viewer:` / `camera-saved:` / `thumbnail-captured:`，与官方区分 |
| 官方原生支持 `?camera=` / `?locklod` | 低 | 若官方原生支持，删除我们的自研解析，改用官方参数名 |
| `index.html` 参数解析逻辑变更 | 低 | 升级时 diff `index.html` 的 `new URL(location.href)` 段 |
| 跨模块注释被拆分边界切断 | 低 | `split-viewer26.py` 的 `fix_bounds` 已自动配对，重跑即可 |

---

*本文档由方案 Y（务实，当前现状）生成。未来若官方引擎能力覆盖自研需求，优先切换官方原生能力、移除自研 patch。*

---

### 改动 12：无碰撞体模型「单击聚焦」把轨道枢纽设在相机上（★ 2026-11-04）

**文件**：`mods/m12-entry.js`（doPick 的 AABB slab 兜底）；`index.html`（`m12-entry.js?_cb` 戳）

**现象（用户实测，办公楼/室内场景）**：没有碰撞体的模型点击后，"光圈"几乎贴在相机上、环绕轨道半径≈0，
左右拖动只是原地摇头（观感像飞行）；有碰撞体的模型点击时光圈落在真实表面、深度正常。

**根因**：官方原版点击链 = `collision.queryRay → picker.pickSurface`（真实表面深度，见纯官方
`backend/static/supersplat-viewer/index.js` 同段代码）。我们为超大模型点击不卡，加了 fast 通道
（跳过 pickSurface，2026-10-16）与 AABB slab 兜底（2026-11-06）。slab 兜底里：

```js
t = (盒心 - 相机) · 射线方向;
t = Math.max(0, Math.min(t, tmax));   // ← 盒心在射线“背后”时 ⇒ t=0
hit = 相机 + 射线 * t;                 // ⇒ 命中点 == 相机自身 ⇒ 枢纽设在相机上 ⇒ 半径 0
```

**修复**：相机在盒内且盒心投影 `t ≤ 0` 时，改取**出口面 `tmax`**（正对着的那面墙/天花板），
保证目标点永远在视线前方、且落在场景尺度上。有碰撞体的模型走 `queryRay`，根本进不到该分支。

**实测（2026-11-04）**：
- 正常路径零变化：赛博蛇女 fast 命中与 `pickSurface` 真值逐位一致（偏差 0.00m），点击后 d 8.359→6.904 与修复前完全相同；
- 手势回归：拖拽/滚轮/单击/双击/空闲 6s/`restore-camera` 全程 `mode=orbit` 不变、UI 高亮一致、位姿无异常；
- 已知局限：本机无头环境无法构造"相机在盒内且盒心在背后"的场景，该分支为**代码级修复 + 数学推导**，
  需在真实室内模型（办公楼等）上点远处墙面复核（约定：光圈应落在墙上、环绕应有视差）。

**铁律**：这是**点击取点深度**问题，与渲染/LOD/四层闸门/揭幕/相机三态**无关**；修它不得改动 m10/m13/m14/m06。
若将来做"预热拾取树"（`__wbPickWarm` 曾因超大模型同样卡而被移除），必须按点数阈值限流，禁止无条件预热。

---

### 改动 13：「环绕枢纽对齐」加退化闸门，保住「切模式零跳变」（★ 2026-11-04）

**文件**：`mods/m06-camera-mgr.js`（新增 `needsOrbitPivotAlign` + 收窄 cameraMode 切换处调用）；`index.html`（`m06-camera-mgr.js?_cb` 戳）

**背景**：c0adc89（2026-11-06）为了修「fly 切回 orbit 时枢纽落在旧半径、一拖整屏横扫」，
在**每次切入 orbit** 时无条件调用 `alignOrbitPivotToScene`（会把 `distance` 重算成
"模型中心在视轴上的投影"，偏离过大时还会 `look(center)` 改朝向）。

**问题（质量回归套件实测）**：飞行拖 6.6° 后切环绕，投影 `t` 从 209.92 变 188.11（比值 1.12），
旧行为把 `distance` 改成 188.11 ⇒ 违反「切模式零跳变」，且每次飞转都再偏一点
（5 次往返 `209.92 → 310.63`）。

**修复**：引入 `needsOrbitPivotAlign(cm, sceneBound)` 闸门，只在两类**退化**时对齐：
1. 视轴严重偏离模型中心：`t < 0.35·|camera→center|`（枢纽会贴到相机嘴边，千年处州实测 `d=11.700 / t=2.925`）；
2. 半径与投影严重不符：`d/t ∉ [0.4, 2.5]`（半径是上一段残留）。
边界：中心在相机背后（`t ≤ 0`）、无 center、NaN、`d ≤ 0` 一律不动。
**载入/恢复**（m10:797/812、m12:1270）的对齐保持无条件 —— 那里没有"前一姿态"要保护。

**实测（2026-11-04，真实模型 meta浙江科技）**：
```
飞转后: t=188.106  d=209.919  ratio=1.116  ctrDist=350.05  → need=false
切环绕后: d=209.92（修复前 188.11）✅ 零跳变恢复
```
另加零开销诊断口 `window.__wbNeedsPivotAlign()`（探针/回归用，返回 need/t/d/ratio/offAxis/badRadius）。

**已知未验**：`need=true` 分支（真退化）在本机无头环境未跑到（zoom 制造退化的探针因页面加载抖动超时），
逻辑上由 `d/t` 与 `t/ctrDist` 两个判据覆盖；真实退化样本可用「千年处州入画来」复验。

**铁律**：闸门阈值 `0.35 / 0.4 / 2.5` 是被两条实测数据夹出来的（1.116 必须不动、4.0 必须动），
调整前必须同时复核这两端，禁止只调一头。

---

### 改动 14：单击对焦回归官方语义「碰撞 → splat 表面 → AABB 兜底」，并修法线类型崩溃（★ 2026-11-15）

**文件**：`mods/m12-entry.js`（doPick 拾取链 + `normalToVec3`）；`index.html`（`m12-entry.js?_cb=20261115c`）；父页 `ShowcasePage.tsx`（`VIEWER_VERSION=20261115c`）

**症状（用户实锤，园博园花园系列）**：后台上传向导第 2 步预览里，白色"光圈"一直悬在空中，怎么点都进不到房子里面，
没法围绕室内中心环绕；重拍/换机位都无效。

**官方语义（来自纯官方 `backend/static/supersplat-viewer/index.js` 同段代码）**：
单击对焦 = `collision.queryRay`（有碰撞体）→ `picker.pickSurface`（splat 表面）→ 命中点即轨道枢纽；
**没有 AABB 兜底**（没命中就什么都不动）。

**我们的偏差（共 3 处，叠加成"永远悬空"）**：
1. `doPick(fast)` 里 `if (!fast && picker…)` ⇒ 导航型单击**直接跳过 splat 拾取**，只剩 AABB；
2. AABB slab 兜底取"盒**入射面**"（相机在盒外时 `t=tmin`）⇒ 目标点落在场景外层空气里，每次点击都停在同一张隐形墙上；
3. `worldNormalToLocal()` 返回**数组**，`m09.setTarget` 却调 `normal.clone()` ⇒ 一旦走到精准拾取就抛
   `TypeError: normal.clone is not a function`，`orbitTarget:set` 整条中断（光圈纹丝不动）。

**修复**：
- 顺序对齐官方：`collision.queryRay` → `pickSurface`（fast 450ms / 精确 1200ms 竞速）→ AABB；
  无碰撞体时在射线计算前先做 splat 拾取（省一次射线）；
- AABB 兜底深度由"入射面"改为"射线与**内容中心**最近点（夹在盒内）"——即使兜底也落进场景内部；
- `normalToVec3()`：内部事件消费的法线统一转 `Vec3`（`postMessage` 仍发数组，父页协议不变）；
- 冷建树保护：首调 >2500ms 记 `window.__wbPickSlow`，本会话导航改走 AABB 内容中心，避免每次点击卡死。

**实测（同一模型 园博园加拿大月亮花园，1000 万点，同一屏幕点）**：
```
旧 fast（AABB） : pos(3.22, 1.58, 3.57)  normal(0.67,0.33,0.67) ← 轴向=盒面
新 fast（splat）: pos(4.25, 2.09, 4.59)  normal(0.49,0.09,0.87) ← 真实表面
单击日志        : [m08] 已 fire orbitTarget:set + pick ⇒ 4.21 3.31 4.55（无 pageerror）
首点延迟        : 1699ms（冷建树）→ 413ms（树热）
```

**已知未验**：碰撞体模型（本项目仅 3 个）的 `collision → pickSurface` 先后顺序未逐一实点；
碰撞分支代码与原官方一致，属于"顺序还原"而非新逻辑。

**铁律**：
- 拾取链顺序不可再改回 `!fast` 跳过 splat（这就是"光圈悬空"的复发点）；
- 内部事件（`orbitTarget:set`/`navTarget:set`）传递的法线**必须是 Vec3**，数组只允许出现在 `postMessage` 里；
- 若将来恢复"预热拾取树"，必须按点数阈值限流（`__wbPickWarm` 曾因超大模型卡死被移除）；
- 改完 m12 必须同时 bump `index.html` 的 `_cb` 与父页 `VIEWER_VERSION`，否则浏览器吃旧缓存，看起来"没修好"。

**回归闸门**：`npm run guard:viewer-pick`（静态断言：表面优先 / 法线 Vec3 / AABB 内容中心 / 版本戳一致）
+ `node scripts/smoke-viewer-pick.mjs`（运行期：`/showcase` 点击必须出现 `已 fire orbitTarget:set` 且无 clone 崩溃）。
改 m12 后两个都跑一遍再提交。

---

### 改动 15：单击对焦 = 对准 + 自动推进一档（★ 2026-11-19，用户选定）

**文件**：`mods/m06-camera-mgr.js`（`events.on('pick')` 的 280ms 缓动）；`mods/m08-navigation.js`（双击传 `noDolly`）；
`index.html`（m06/m12 `_cb=20261119a`）；父页 `ShowcasePage.tsx`（`VIEWER_VERSION=20261119a`）。

**背景**：官方语义单击只把环绕中心落到点击点，**相机不动** ⇒ 用户反馈"光圈到了但镜头还在原处，
根本进不到房子深处"。用户拍板改为：**单击沿视线自动推进 40%（最少留 0.2m），枢轴仍落在点击点**。

**实现**：pick 缓动里把相机位置也插值——`p2 = target − u·dist2`（`u` = 相机→目标的单位向量，
`dist2 = max(0.2, dist×0.6)`，且不超过 dist），`distance` 同步到 `dist2`。

**双击语义（2026-11-19 二次核对官方源码后修正）**：官方 `_onInputEvent` 是
「fly ⇒ 转 orbit 对准；**orbit/walk ⇒ 切 fly + navigateTo 飞过去**」。此前我们写成"orbit/fly 都只对准"
与官方相反（遗漏），已按官方还原；同时单击改为延迟 230ms 执行、dblclick 时 `clearTimeout`，
避免双击先触发两次"单击推进"再飞。

**实测（园博园文莱花园，GPU 浏览器，读 `__wbGlobal().camera.position`）**：
```
before (85.46,41.03,94.57)  target (11.53,9.97,20.75)  d=108.997
after  (55.89,28.61,65.04)                             d=65.399   ratio=0.600
三连点：65.34 → 39.14 → 23.56（每档 0.60×）
双击位移 = 0.000（noDolly 生效）
（三点与 target 共线：各轴 0.400 插值 ⇒ 枢轴始终在点击点）
```

**铁律**：单击才有推进；双击必须保持 0 位移；`dist2` 的下限 0.2m 不得取消（近距离防贴脸）；
改 m06/m08/m12 后 `_cb` 与 `VIEWER_VERSION` 三处必须同版本（`npm run guard:viewer-pick` 会拦）。

### 改动 15 补记：双击 = 官方「切 fly 飞近」，单击延迟规避双推进（2026-11-19）

**文件**：`mods/m08-navigation.js`；`index.html`（m06/m08/m12 `_cb=20261119b`）；父页 `VIEWER_VERSION=20261119b`

**官方对照（backend/static/supersplat-viewer/index.js `_onInputEvent`）**：
```
fly          → fire pick + orbitTarget:set（pick 把模式切回 orbit）
orbit / walk → state.cameraMode='fly' + fire navigateTo(...)   ← 这才是官方"进到深处"的手势
```
**实测（园博园文莱花园，GPU 浏览器）**：
```
单击：orbit，ratio=0.600（85.5,41,94.6 → 55.9,28.6,65.1）
双击：orbit → fly → fly；0.6s 位移 0.74m、2.2s 位移 7.02m（持续飞行，未发生 0.6 倍推进）
```
**铁律**：双击必须切 fly 并 navigateTo；单击对焦必须延迟 ≥200ms 且 dblclick 取消；`noDolly` 只用于
fly→orbit 与双击路径，**不能**影响单击的推进。

---

### 改动 16：截图前等待「对焦/推进」落定——修「海报正常、重进却是萎缩一团」（★ 2026-11-19）

**症状（用户实锤）**：海报看着正常、DB 里 `camera_params` 也有值，重新打开模型却是糊成一团。

**根因（实测复现，园博园文莱花园）**：用户"点一下调好视角、马上按保存"时，单击对焦是**异步**的：
延迟 230ms → 拾取（最长 1.2s）→ 280ms 缓动。截图流程 `handleCapture()` 在这之前就同步读了
`captureCameraState()`，随后 `captureFrame()` 渲染的却是**落定后**的相机 ⇒
**海报与 camera_params 不同源**，重开自然对不上（实测旧机位 d=125.58 vs 落定 d=55.30）。
叠加 restore 侧把 d=1.58 的坏机位当成合法值使用，就出现"萎缩一团"。

**修复**：
1. m08 增加 `window.__wbFocusPending`（覆盖"延迟 + 拾取"整段，`finally` 清除）；双击取消时同步清除；
2. m06 在缓动期间置 `window.__wbFocusAnimating`（`finish`/取消时清除）；
3. m12 `handleCapture()` 在读取快照前等待二者落定（上限 2600ms），保证**快照 = 渲染帧**。

**实测（真机 5173 + 真保存接口拦截，不写库）**：
```
修前：POSTed (85.54,39.65,84.82) d=125.58 ｜ 引擎 (60.86,27.30,60.38) ｜ Δ=36.863m  ← 不同源
修后：POSTed (60.86,27.30,60.38) d=55.30   ｜ 引擎 (60.86,27.30,60.38) ｜ Δ=0.000m   ← 同源
```

**铁律**：任何"截图 + 机位"落库必须等 `__wbFocusPending/__wbFocusAnimating` 归零；
新增异步相机改动（缓动/飞行/对齐）都要登记这两个标志，否则会再次出现海报与机位不同源。

---

### 改动 17：回滚「单击自动推进」——无碰撞必然穿模（★ 2026-11-19）

**结论先行**：官方单击 = **只对准，相机位置不动**；要"走进去"只有两条官方通道：
① 滚轮朝枢轴 dolly；② 双击（orbit/walk → 切 fly + navigateTo，飞行器自带到达停距；
walk 模式还有碰撞体，不会穿墙）。

**为什么回滚**：改动 15 的"单击推进 40%"没有碰撞信息，只是沿视线插值相机位置。
实测用户连点几次后镜头会**穿过模型跑到外面/底部**（无碰撞的 spline 场景尤其明显），
这正是"点击直接击穿模型"的来源。

**改动**：`m06-camera-mgr.js` pick 处理恢复官方语义（只写 angles/distance，不写 position）；
`m08-navigation.js` 移除 `noDolly` 传参；保留 `__wbFocusPending/__wbFocusAnimating`（截图同源仍需要）；
版本戳 m06/m08/m12 + `VIEWER_VERSION = 20261119e`。

**实测（真机 5173，园博园文莱花园）**：
```
连点 5 次：moved = 0.000 / 0.000 / 0.000 / 0.000 / 0.000（相机位置不变，无击穿）
单击后立刻保存：POSTed == 引擎，Δ=0.000m（海报/机位仍同源）
双击：mode orbit → fly，2.5s 内位移 5.5m（官方飞近生效）
```

**铁律**：单击禁止改相机位置（guard 已加断言：m06 出现 DIST_STEP / p2x 即失败）。
"进入场景深处"只能走滚轮 / 双击飞近 / 步行模式，不得再自研"点击位移"。

### 改动 18：LOD「撤海报即黑屏」真因修复 + 环绕双击保持环绕 + 拾取真值验收（★ 2026-11-19）

**用户现象**：拍照保存后重进模型，海报撤掉后画布**黑一段**（截图里 L1~L4 徽章下全黑）；
另：环绕模式下双击应仍是环绕工具（只有飞行模式双击才切回环绕）。

**黑屏真因（探针实锤，园博园文莱花园 390MB / 1284 节点）**：
```
t=8.5s  粗层早揭闩锁（真完成 1 瓦片）→ 撤海报
t=8.5s  画布采样 lit=0.000 → 暂缓
t=9.3s  通过闸门撤海报，lit=0.22（画布已有完整内容）
t=10.1  lit 立刻掉回 0，持续到 t≈16s（截图 luma 0.1）
t≈27s   才回到 luma 95
```
- ① `revealNow()` 里的 `replay()` 把 `STATE.progress` 归零 ⇒ 四层从 L1 微尘重建，
  **演出自己把已经出好的画面清空了**；
- ② `STATE.coarseReady = true` 与 `fast-reveal` 内联淡出都发生在闸门之前 ⇒ 父页
  `startOctreeReadyPoll` 一读到 coarseReady 就直接揭海报，绕过了任何内容判据；
- ③ 父页 LOD 兜底 `POSTER_SETTLE_MAX_MS=12s` 无「下载活跃顺延」，会在 1 瓦片时强揭。

**修复（m27-wb-octree-fx.js）**：
1. 新增**画布像素闸门** `sampleLitNow()`：rAF 内读回画布中心 128×64，统计非黑占比；
   WebGL 用 `gl.readPixels`，WebGPU（本仓默认）用 `copyTextureToBuffer + mapAsync`
   （bgra8unorm，实测与截图亮度同步：0 / 0.168 / 0.25）。<1% ⇒ 暂缓，300ms 重试。
   ⚠️ 不能用 `app.once('frameend')` 采样：那时 swapchain 已 present，
   `getCurrentTexture()` 拿到新纹理 ⇒ 恒读回 0。
2. `revealNow()` 通过闸门后才：`STATE.coarseReady = true` → 内联淡出父页海报 →
   `replay()`。三处闩锁（早揭 / 直接闩锁 / 20s 钩子兜底）统一收敛到 revealNow。
3. showcase 首次揭幕**不跑 `replay()`**（`_hasPoster && _isLodContent`）：消费者是"看模型"，
   不需要"从尘到实"的演出；`STATE.progress` 初值=1 ⇒ 满态直出。图案面板切换/手动重播不变。
4. 不可测（读回异常）25s 后放行、60s 硬上限必揭——不会把旧行为改成永久挡海报。

**ShowcasePage.tsx**：LOD 分支兜底 12s → `armLodSettle(45000)`，且 `loadAlive()` 时
每 15s 顺延（与 hard-max 同口径）。

**m08-navigation.js**：双击按产品口径调整——`orbit` 双击 = 只把枢轴放到点位（`orbitTarget:set`
+ `pick`，不换工具）；`fly` 双击 = 切回环绕并对准；`walk` 双击保留官方「切 fly 走过去」。

**实测（真机 5173 + GPU，版本 20261119f）**：
```
撤海报后：luma 立即 72~126（此前 0.1 持续 8s+）
orbit 单击：mode orbit→orbit，位置 ∞0.00，angles -27.99→-29.87，d 12.46→12.00
orbit 双击：mode orbit→orbit，位置位移 0.00，d 12.0→10.4（以点位为环绕中心）
拾取真值（5 个采样点）：pickSurface == doPick 落点，delta 全 0.000，13~127ms
```

**铁律**：`coarseReady` / 父页海报淡出 / `replay()` 必须全部晚于内容闸门；
禁止用「N 个瓦片完成」当「画面已出」的判据。

### 改动 19：跳过四层演出的「灰屏 + 彩色硬颗粒」（★ 2026-11-19，用户实锤）

**现象**：加载后画面整体发灰、满屏大块彩色硬颗粒（截图红框内绿/红/蓝块），
同时模型本体像蒙了一层灰膜。

**根因**：改动 18 让 showcase 首次揭幕跳过 `replay()` 后，`TL.tone / TL.colorMix /
TL.skelScale` 仍是 `undefined`。主 uniform 推送通道直接
`clamp01(TL.tone)` / `clamp01(TL.colorMix)` 得 0（`wbColorMix=0` ⇒ 全灰），
`wbSmooth(undefined, …)` 得 NaN ⇒ `wbDustHard` 全开（彩色硬圆盘）；
只有 GLSL 回落分支写了 `running` 安全阀，WGSL 主通道没有。

**修复（m27-wb-octree-fx.js）**：
1. 主通道按 `_runningU` 统一取中性值（未起播 ⇒ p/tone/colorMix/skelScale 全 1）。
2. 跳过 replay 的分支显式钉终态：`TL.tone=1 / skelScale=1 / colorMix=1`、
   `STATE.progress=1 / phase='L4'`。
3. guard 新增断言：m27 出现裸 `m.setParameter('wbTone', clamp01(TL.tone))` 即失败。

**实测**：园博园文莱花园撤海报后 luma 稳定 96（此前灰屏期 luma 在 24~126 抖动），
截图色彩正常、无硬颗粒。版本戳 20261119g。

**铁律**：「不跑演出」不等于「不初始化」——任何跳过 replay 的路径都必须显式给出终态，
或依赖 pushUniforms 的中性安全阀；两条至少留一条。

### 改动 20：光圈停留 2s / 尺寸口径 / 官方升级对账（★ 2026-11-19）

**背景**：用户实测官方光圈「点击后约 2 秒消失、贴表面、以点位为中心环绕」，
并追问拆分 mods 后还能否升级官方代码。

**版本现状（2026-11-19 核对）**：
- 本地拆分来源：@playcanvas/supersplat-viewer **1.29.0**（npm 本地包 1.29.0）
- npm 最新：**1.43.3**；引擎 2.20.6 → 2.24.1
- 结论：官方确有更新，我们**未**盲目跟进（1.29→1.43 期间已有大量产品级补丁）

**改动**：
1. `m09-pick.js` 新增 `RING_HOLD_MS`（默认 2000ms，可用 `window.__wbRingHoldMs` 覆盖）：
   `setTarget` 起算 2s 后 `clearTarget`；导航中不抢，`navigateComplete` 仍立即收。
   ⚠️ 官方 1.29/1.43 的 NavCursor **没有**这个定时器（依赖 clearTarget），属本项目补充。
2. 光圈尺寸口径**保持官方**：`screenPixelsForRing()` = `walkAllowed ? null : 48px`，
   即「大场景/可走场景用 0.2m 世界环，小场景用 48px 屏幕环」，不按相机模式区分。
3. 滚轮速度**已与官方一致**：`wheelSpeed=0.06`、`zoomDamping=0.95`（默认）；
   额外的 `dampingFactor` 来自后台配置（m06 第 85 行），升级时**不得丢**。
   缩放范围官方 (0.01,∞)，本地运行期按场景设 `_lo=0.1 / _hi=max(20, 6×half)` 防塌防丢。
4. `m27-wb-octree-fx.js` 揭幕采样改为「镜头中心辐射」：只读视口正中 256×160
   （约 17%×19%），**不采四边四角**——周边偶发点不代表用户正看着的画面，
   用它判定会在中心仍黑时提前揭幕。
5. 新增 `UPSTREAM_SYNC.md` + `scripts/ops/viewer26-upstream-diff.mjs`：
   升级四步（对账 → 人工合并 → 回归 → 改版本戳），自动并排 8 个锚点。
6. guard 新增断言：缺 `RING_HOLD_MS`、按模式判光圈尺寸、采样非 256×160，任一即失败。
7. `NavCursor.destroy()` 补 `clearTimeout(_ringTimer)`，避免切模型后残留计时回调。
8. 版本戳升至 **20261119i**。

**实测**：
```
光圈：点击后 +1.8s 目标环可见（path inline），+3.0s 已收回（path none）
揭幕：中心采样在 t=7.0s 读到 lit=0.000 → 暂缓；t=8.8s lit=1 → 揭，撤海报后 luma 96
对账：8 项锚点中 5 项一致；差异 3 项均为「有意差异」（2s 收回 / orbit 双击 / 运行期 zoomRange）
```

### 改动 21：四层观感一致性校正 + 观赏性设计入库（★ 2026-11-19）

**本次不做观感优化**（用户要求先理解再评估），只做两件事：

1. **修正真实分叉**：`m15 SKEL_HANDOVER_P=0.60` 与 `m27=0.30` 不一致——
   两处注释明确要求「同值同改」，否则 quad 与 LOD 的「尘埃→写实」凝结节奏不同
   （LOD 提前 30% 就开始变实）。m27 统一为 0.60。
   guard 新增第 10 条断言：两文件数值不等即失败。
2. **把四层观感拆解入库**：后台新增 `viewer26-l1-l4-visual` 档案——
   相位/时长/点径/色调/掺色/透明度/密度硬顶/预算台阶 8 项参数，
   以及 10 条「优化候选（未实施）」分级清单（高/中/低/高成本）。

**四层参数速查（与代码同源）**：
```
L1 水位钳 0.35；最短 3s + 数据沉降 800ms；hold 上限 12s；点径 0.05；灰基掺色 35%
L2 水位 0.35→1（ease=k^0.9）；span=clamp(9s,34s,5s+count/18)
L3 tone=0.4+0.6·p^1.5；colorMix=0.35+0.65·toneP
交接 0.60 前纯尘埃，后 40% 用 smoothstep(0.60,0.95) 凝结
L4 全 1；LOD 相机停稳 700ms 抬预算（核显 4M / 独显 16M，20% 迟滞）
```

**实测**：SOG 仍走 L1 → L2 → L4（skelScale 0.05→1 / colorMix 0.47→1 / done=true）；
后台展开行已显示「优化候选」。版本戳 **20261119j**。

### 改动 22：raw SOG 大模型冷启动 + 世界网格自适应（★ 2026-11-22）

**背景**：车八岭 198MB/1500 万点 raw SOG 点击→首帧 18s、海报 27~31s 才撤；
后端 LOD 仍在转换，前端只能吃单级 SOG。另有上传第二步大场景网格只盖住模型一小块，
且模型加载完成后网格不重建。

**改动**：
1. vendor `SogBundleParser`：zip 内成员改 `Promise.all` 并行解压（原先逐个 await）；
   新增 `?wbsogt=1` 分段日志（download/inflate/textures/centers/resource）。
2. `m23` denseBox 分位：3×全量 `Float32Array.sort()`（15M×3 约 10s，发生在 poster-lifted
   之后，把父页 300ms 摘海报计时器饿死）→ 两级直方图（4096+16384、窗口外扩 2 粗桶、O(n)）；
   含 0.1% 1e6 离群点时相对误差 ≤4e-5。
3. `m12` 世界网格：半径按世界 AABB 水平半对角线自适应（unit=max(1, foot/160)）；
   局部盒缓存 + 当前姿态重算（拖动/旋转跟随）；sceneBound 晚到（向导先发 wb:grid）
   时 400ms 观察后自动重建；淡出起点 ≥0.9×foot。
4. `UploadWizard` 解码期遮罩：viewer:progress 真实百分比 + 首帧即撤；
   消息丢失时同源直读 contentFrame/liveSplats 双保险。

**实测**（车八岭 198MB/1500 万点，无 LOD）：
```
冷盘：firstCount 15.2→12.1~13.3s，firstFrame 18.0→13.9~16.4s，posterLift 24.9~31→15.6~20.4s
热缓存分段：download 2.2s / textures 2.0s / centers 1.6s / firstFrame 9.4~9.7s
?wfbo=0 对照：海报=首帧即揭（证明多出的 ~10s 来自序纹理前段）
向导：遮罩 0%→…、首帧撤；网格 footprint 0→459m、extent=517m
```
版本戳 **20261122q**；guard 新增第 26 条（并行解压/无排序分位/网格姿态重算/自适应）。

### 改动 23：LOD 清晰度——Iris Xe 预算 4M→8M + 拖动回落（★ 2026-11-22）

**现象**：车八岭吊桥清涧（19M 点 / 434MB LOD）画面碎叶颗粒明显、远景糊。
**实测根因**：不是 LOD 编码；是泼溅预算闸门。Intel Iris Xe 原档 2M 出厂 / 4M 上限，
可见区只驻留 3.71M 点（源 19%），59% 节点停在最粗档；同镜头 8M 后 live 7.7M、
可见细层 1743 节点，画面显著清晰；10M 在本次 Iris Xe 上出现 Frame detached（疑似渲染进程回收）。

**改动**：
1. `m10`：Intel 细分 —— Iris/Arc 上限 8M；UHD/HD/软渲染保持 4M。
2. `m27`：高预算只在停稳时保留 —— 持续拖动 >600ms 回落到出厂 2M，停稳 700ms 再抬；
   细层文件已缓存，重抬不产生二次下载尖刺。新增诊断口 `?wblodcap=8/10` 覆盖上限。
3. 视锥再分配（m27 FQ）保持：屏外节点最粗、屏内按预算升级；本次实测屏内 1620 节点、
   inSplats 3.71M（4M 档）/ 4.21M（8M 档），屏外仅 0.29M。

**实测**（SCENE=车八岭吊桥清涧，scripts/_probe-lod-fq.mjs）：
```
4M（旧）：live 3.90M；levels {L0:1134, L1:371, L2:115, 最粗:2317}
8M（新）：live 7.80M；levels {L0:1743, L1:2194}；画面明显清晰
拖动 >600ms：budget 8M → 2M；停稳 2.6s：→ 8M
10M：Frame was detached（本次 Iris Xe 上不可用）
```
版本戳 **20261122u**；guard 第 27 条锁死「Iris/Arc=8M」与「持续拖动回落」。
**官方对照**：splat-transform 3.12.0 默认 LOD 分块 512K/16m/8K；本模型为 64K/2m/8K（TDR 安全档）⇒ 2297 文件/3937 节点，8M 档收敛约 55s。版本无关：raw=v2、chunk=v3、SH 均 3 带。

### 改动 24：L4 恢复源文件原色——移除后加调色/暗角/颗粒（★ 2026-11-22）

**现象**：北京十三陵水库纪念碑（raw .sog，无 LOD）我方成片比官方 viewer 明显更暗
（整幅均亮 63.7 vs 122.1）、绿植过饱和（sat 0.379 vs 0.173），天空/水面发灰。
**根因**：与转换无关（该模型无 LOD）；是 L4 叠加了三层自定义观感：
1. `m33` inline filter `contrast(1.18) brightness(0.97) saturate(1.10)`；
2. `index.css` `body.wb-l4::after` 暗角（边缘 rgba(0,0,0,0.26)）+ `::before` 颗粒（overlay 0.06）；
3. `m34` 覆盖官方 CameraFrame：Bloom0.35/锐化1.0/暗角0.2 + colorEnhance
   dehaze0.35/vibrance0.35/highlights-0.1（dehaze 把远景雾气压暗）。
**改动**：
1. `m33`：`PRESETS.L4 = ''`（清空 inline filter，回落到 CSS none）；L1-L3 揭幕样式保留。
2. `index.css`：L4 画布 `filter: none`；删除 `body.wb-l4::after` / `::before`，L4 不再有暗角/颗粒覆盖。
3. `m34`：默认关闭（仅 `?wbpostfx=1` 时启用），保留排障/调档能力；默认严格等于 settings.json 官方档。
4. `effects_profile.BUILTIN_PROFILE`：L4 `grade=''`、移除 `postfx`；`ensure_default` 自动刷新未改动的
   version=1 种子（接口已复核返回 `grade='' / postfx=None`）。
**实测**（1280×720，DB camera `vfov=38.72` 同机位；scripts/_probe-tone-final.mjs / _probe-tone-official.mjs）：
```
修复前：用户我方 63.7 / sat 0.379   vs 官方源文件 122.1 / sat 0.173
修复后：我方 L4 113.2 / 0.226       vs 官方 viewer 115.3 / 0.224（亮度比 0.985、饱和差 0.9%）
L4 DOM：filter=none、grade=''、postfx default-off、::after content=""、::before none
LOD 真入口（车八岭吊桥清涧）：L4 同上，live 302,377；揭幕 L1-L3 逻辑未改
```
版本戳 **20261122v**；guard 通过（m12 `_cb`=父页 `VIEWER_VERSION`=v）。
