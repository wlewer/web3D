# 官方引擎自研改动记录（CUSTOM_PATCHES）

> **目的**：记录我们对官方 PlayCanvas supersplat viewer26 引擎的**自研改动**，便于官方升级时 diff 对比 + re-apply。
>
> **范式**：实验界面 / Showcase / SogLabView 等外层 UI 是**独立模块，只读调用官方引擎**。引擎 `index.js` / `index.html` 本身有少量**直接改动**（标记为 `★`），本文件完整记录。

---

## 引擎版本基线

| 项目 | 值 |
|------|-----|
| 来源仓库 | `playcanvas/supersplat` |
| 克隆 commit | `b9e3cb6` (v2.32.3) |
| 引擎 bundle | `supersplat-viewer26/index.js` (~92万行压缩代码) |
| 引擎 HTML | `supersplat-viewer26/index.html` |
| 文档创建日期 | 2026-08-04 |

---

## 改动清单（共 5 处，全部带 `★` 标记）

### 改动 5：标注编辑器桥接协议（★ 2026-08-24）

**文件**：`index.js` + `index.html`
**位置**：`main()` 内 message handler 附近 + 初始化流程末尾
**原因**：官方 viewer26 没有暴露相机矩阵/模型矩阵/鼠标拾取给父页面；标注编辑器需要在 iframe 外层用 three 投影渲染 pin，且鼠标点击模型表面时必须把三维局部坐标回传。
**改动**：
1. 新增 `broadcastCameraState()`：从 `camera.camera` 读取 `viewMatrix`、`projectionMatrix`、`position`，从 `viewer.modelEntity` 读取 `modelWorld` 矩阵，按 `camera:state` 消息 postMessage 给父页面。
2. 监听父页面 `camera:subscribe` 开关；开启后在 `framerender` 钩子里每帧广播。
3. `doPick()` 在 `pointerdown` 时做射线检测，把命中点从世界坐标转模型局部坐标，以 `pick:result` 回传。
4. 新增 `doHover()`：鼠标移动时持续射线检测，以 `pick:hover` 回传当前表面坐标（调试用）。
5. 启动后定时重发 `viewer:ready` 直到收到 `camera:subscribe`，防止父页面监听挂载晚于 iframe 加载。
6. `index.html` 加 `_cb` 缓存击穿参数；JS import 也加 `_cb`。

**关键注意**：`Viewer` 类只有 `global.app`，没有 `app`；所有 `viewer.app` 必须改为 `viewer.global.app`，否则 `TypeError: Cannot read properties of undefined (reading 'on')`。

**re-apply 提示**：升级 bundle 后搜索 `viewer.app` 并全部替换为 `viewer.global.app`；在新 `main()` 末尾保留 `camera:subscribe` / `pick` / `frame` message handler + `viewer:ready` 重发逻辑。

---

### 改动 4：补注册 Antimatter15 .splat Parser（★ 2026-08-24）

**文件**：`index.js`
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

**文件**：`index.js`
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

**文件**：`index.js`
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

**文件**：`index.js`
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

## 升级同步操作流程

1. **拉取官方新版本**：
   ```bash
   cd D:\HBuilderProjects\web3D\vendors\supersplat
   git fetch && git checkout <new-commit>
   # 重新构建 viewer26 bundle → 覆盖 index.js / index.html
   ```

2. **diff 对比**：
   ```bash
   # 升级前先备份当前自研版
   cp index.js index.js.bak-before-upgrade
   cp index.html index.html.bak-before-upgrade
   # 覆盖后对比自研改动是否保留
   ```

3. **re-apply 改动**：
   - 搜索新 bundle 中 `CameraManager` 创建位置 → 插入改动1
   - 搜索新 bundle 中 `readyHandler` / `lodRangeMax` → 插入改动2
   - 搜索新 bundle 中 `app.on('start')` / 引擎初始化末尾 → 插入改动3（`_postToParent` + handler）
   - 更新 `index.html` 的 `?camera=` / `?locklod` 解析

4. **验证**：
   - 访问 `http://localhost:5173/showcase` → 点"3D-SOG"
   - 确认：无跳转、相机第一帧正确、进度条推进、流式模型渐进清晰

---

## 风险提示

| 风险 | 概率 | 缓解 |
|------|------|------|
| 官方重构 CameraManager 初始化流程 | 中 | 改动1需在 `new CameraManager` 后重新定位插入点 |
| 官方新增原生 postMessage 协议冲突 | 低 | 我们的协议前缀统一用 `viewer:` / `camera-saved:` / `thumbnail-captured:`，与官方区分 |
| 官方原生支持 `?camera=` / `?locklod` | 低 | 若官方原生支持，删除我们的自研解析，改用官方参数名 |
| `index.html` 参数解析逻辑变更 | 低 | 升级时 diff `index.html` 的 `new URL(location.href)` 段 |

---

*本文档由方案 Y（务实，当前现状）生成。未来若官方引擎能力覆盖自研需求，优先切换官方原生能力、移除自研 patch。*
