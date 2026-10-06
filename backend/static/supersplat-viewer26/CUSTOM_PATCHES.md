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

## 改动清单（共 9 处，全部带 `★` 标记）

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
