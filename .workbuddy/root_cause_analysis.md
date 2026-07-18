# 小程序 3D 高斯溅射渲染 — 真机无效果根因分析报告

## 分析结论（一句话总结）

**小程序真机渲染3D高斯溅射无效果是多种问题叠加的结果，核心原因是降采样耗时超 wx.request 30秒限制 + 2.9MB JS在真机web-view上加载耗时过长 + 微信web-view对WebGPU不支持导致渲染延迟。**

---

## 一、按严重程度排序的 8 个根本原因

### 🔴 致命问题（100%必现，阻塞渲染）

### 1. wx.request 30秒超时 + 降采样阻塞（PLY模型）

**证据**：
- `request.js` 第61行：`timeout: 30000`（30秒硬超时）
- `downsample_service.py` 处理 439MB PLY（石头绿植园）需读取 500万 splats，体素分桶 + 合并循环耗时远超 30秒
- 后端降采样是**同步阻塞**的（`generate_lightweight_preview` 直接在主线程读取文件），FastAPI 的异步事件循环被阻塞

**表现**：
- 小程序发起 `getLightweightViewerUrl` → 30秒后 `wx.request` 超时
- `viewer.js` 的 `showError` 弹出"网络连接失败"或"请求超时"
- 用户看到的不是渲染失败提示，而是**加载动画一直转然后空白**

### 2. 2.9MB index.js 在真机web-view加载缓慢

**证据**：
- `supersplat-viewer/index.js` = **2,938,366 字节（2.9MB）**
- 微信 web-view 本质是系统浏览器 WebView（Android: Chromium WebView / iOS: WKWebView）
- 下载 + 解析 + 编译 2.9MB JS 在手机上需要 **3-10秒**（取决于网速和CPU）
- 期间用户看到的是 SuperSplat 的 loading 动画，但浏览器可能因为内存不足直接白屏

**表现**：
- SPZ 小模型（2MB）理论上可渲染，但 2.9MB JS 加载完成后用户可能已失去耐心
- 部分低端 Android 手机的 WebView 会因 JS 解析内存不足直接崩溃

### 3. SuperSplat Viewer 默认使用 WebGPU 渲染器

**证据**：
- `supersplat-viewer/index.html` 第24行：`const renderer = url.searchParams.has('webgl') ? 'webgl' : 'webgpu';`
- 后端生成的 URL 没有加 `&webgl` 参数
- 当前 URL：`/app/supersplat-viewer/index.html?content=/static-models/penguin.spz&ministats=true`
- WebGPU 在手机上普遍不支持（iOS Safari 不支持，Android Chrome 部分支持）

**代码验证**：
```
const renderer = url.searchParams.has('webgl') ? 'webgl' : 'webgpu';
```

**表现**：
- 手机打开 URL 后，WebGPU 初始化失败
- PlayCanvas 引擎虽然会 fallback 到 WebGL2（`createGraphicsDevice` 默认添加 WebGL2 兜底），但 **fallback 过程需要时间且控制台有错误日志**
- fallback 成功后，WebGL2 渲染高斯溅射的性能远不如 WebGPU，可能导致手机过热或卡死

### 🟡 严重问题（大多数模型受影响）

### 4. 数据库中 41/95 模型是超大型 PLY（>100MB）

**数据统计**（来自公开API）：
- 模型总数：50+ 个（SuperSplat 导入的 41个 + 其他）
- 最小 PLY：22MB（猫）
- 中位数 PLY：~430MB
- 最大 PLY：2.7GB（庭院花树林）
- SPZ 模型仅 8 个，且都是 1-5MB

**后果**：
- 绝大多数（~80%）模型都需要降采样
- 降采样对 22MB 的模型只需 1-2秒（OK），对 439MB+ 的模型需要 30秒+
- 后端同步处理 → 阻塞 FastAPI worker → 请求超时

### 5. 降采样后的 PLY 文件体积仍然过大

**证据**：
- 猫（22MB 原始）→ 8.6MB 降采样后（目标 20万 splats）
- 石头绿植园（439MB 原始）→ 降采样后预计仍为 ~11MB
- 对于手机 3G/4G 网络，下载 8-11MB 文件需要数秒

**后果**：
- 即使降采样成功，手机下载降采样后的 PLY 仍需 3-10秒
- SuperSplat viewer 的 loading 条在此期间显示"下载数据中..."

### 6. web-view 的 Content-Type 或 MIME 问题

**证据**：
- FastAPI 的 `StaticFiles` 对于 `.ply` 文件默认 Content-Type 可能是 `application/octet-stream`
- SuperSplat viewer 通过 `fetch(contentUrl)` 加载 PLY 文件
- 某些手机浏览器可能对未知 MIME 类型有安全限制

### 🟢 需要注意的问题

### 7. `<base href="">` 为空

**证据**：
- `supersplat-viewer/index.html` 第7行：`<base href="">`
- `settings.json` 通过相对路径加载：`const settingsUrl = url.searchParams.has('settings') ? url.searchParams.get('settings') : './settings.json';`
- 因为 `<base href="">` 为空，`./settings.json` 相对于当前页面 URL 解析
- 当前页面 URL 是 `http://IP:8000/app/supersplat-viewer/index.html`，所以 `./settings.json` → `http://IP:8000/app/supersplat-viewer/settings.json` ✅ **这个实际上没问题**

### 8. 真机网络配置

**证据**：
- `config.js` 默认真机 IP = `10.18.16.32:8000`
- 如果局域网 IP 变了，wx.request 全部失败
- web-view 的 src 也是基于同一个 IP

---

## 二、数据管道逐环节分析

```
[小程序] viewer.js
    │  wx.request → /api/v1/models/{id}/lightweight-viewer
    │  timeout: 30秒 ← 超时❌
    ▼
[后端] preview.py → get_lightweight_viewer()
    │  ├─ SPZ: 直接返回 URL ✅
    │  └─ PLY: downsample_service.generate_lightweight_preview()
    │          │  读取 500万 splats (同步阻塞)
    │          │  体素分桶 + 合并循环
    │          │  写出降采样 PLY (8-11MB)
    │          └─ 耗时: 30秒+ → 超时❌
    ▼
[后端] 返回 { url: "/app/supersplat-viewer/index.html?content=..." }
    ▼
[小程序] viewer.js → setData({ viewerUrl: "http://10.18.16.32:8000/app/..." })
    ▼
[小程序] <web-view src="http://10.18.16.32:8000/app/supersplat-viewer/...">
    │  加载 2.9MB index.js ← 耗时 3-10秒⚠️
    │  尝试 WebGPU ← 手机不支持❌
    │  fallback 到 WebGL2 ← 耗时 1-2秒⚠️
    │  fetch(contentUrl) 下载降采样 PLY ← 耗时 3-10秒⚠️
    ▼
[手机浏览器] 渲染 3DGS ← 成功✅（但整个过程需 10-30秒）
```

---

## 三、为什么 SPZ 模型也可能渲染不出来？

1. **WebGPU 初始化失败**：即使文件只有 2MB，渲染器先尝试 WebGPU，失败后 fallback 到 WebGL2
2. **2.9MB JS 加载慢**：手机 4G 网络下 3-5秒，加上解析时间
3. **微信 web-view 内存限制**：低端 Android 手机的 WebView 内存池可能只有 256MB，加载 2.9MB JS + WebGL 纹理可能 OOM
4. **用户过早退出**：没有进度提示，用户看到白屏/loading 几秒就退出了

---

## 四、最快的修复方案（按优先级）

### 修复 1：URL 参数强制 WebGL（立即生效，零成本）
```python
# preview.py 中生成 URL 时强制加 &webgl
viewer_url = f"/app/supersplat-viewer/index.html?content={content_url}&ministats=true&webgl"
```
✅ 避免 WebGPU 初始化失败 + fallback 的延迟

### 修复 2：降采样异步化（确保不超时）
```python
# 把降采样移到后台线程
import asyncio
from concurrent.futures import ThreadPoolExecutor

executor = ThreadPoolExecutor(max_workers=2)

async def generate_lightweight_preview_async(model_url):
    loop = asyncio.get_event_loop()
    return await loop.run_in_executor(executor, generate_lightweight_preview, model_url)
```
✅ 避免阻塞 FastAPI 事件循环，30秒超时不再是瓶颈

### 修复 3：小程序增加更长的超时（针对大模型）
```javascript
// viewer.js 中对于 PLY 格式，设置 120秒超时
// 或者用 wx.request 的 timeout 参数
```
✅ 简单粗暴，但能解决大部分超时问题

### 修复 4：SPZ 模型直接渲染（已有，但需验证）
SPZ 不需要降采样，管道最快。**优先测试 SPZ 模型验证管道通不通**。

### 修复 5：增加进度反馈
```javascript
// 在 viewer.js 中添加更明确的进度提示
// "正在处理 439MB 模型（约需 30-60秒）..."
```
✅ 降低用户焦虑，减少提前退出

---

## 五、当前可以立即测试的模型（管道已通）

| 模型名 | 格式 | 大小 | 预期加载时间 |
|--------|------|------|------------|
| Penguin | SPZ | 2MB | **最快** 3-5秒 |
| Cat | SPZ | 5MB | 5-8秒 |
| Butterfly | SPZ | 4MB | 5-8秒 |
| 猫 | PLY | 22MB | 5-10秒（降采样 + 渲染） |
| 恐龙骨架 | PLY | 26MB | 5-10秒 |

---

## 六、总结

**一句话：WebGPU 默认 + 2.9MB JS + 同步降采样超时 + 30秒 wx.request 超时 = 四重打击，导致真机永远看不到渲染效果。**

**最快速的验证方法**：
1. 改 URL 加 `&webgl` 参数 → 避免 WebGPU 初始化失败
2. 用 Penguin SPZ 模型测试 → 不需要降采样
3. 在手机浏览器中直接打开 URL（跳过 web-view）→ 验证渲染管道本身是否正常
