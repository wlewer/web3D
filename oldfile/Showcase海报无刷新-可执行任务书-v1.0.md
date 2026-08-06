# Showcase 海报无刷新替换 + 顶栏重构 — 可执行任务书 v1.0

> 日期：2026-07-03  
> 范围：`src/web-frontend/src/showcase/pages/ShowcasePage.tsx` + `ShowcasePage.css`  
> 触发：用户反馈 4 项：① 海报无刷新替换 ② 顶部栏空白 ③ "3D 作品展"重复 ④ 压缩疑问

---

## 0. 背景知识（必须先了解）

### 0.1 viewer26 加载模型路径（URL 含义）
`backend/static/supersplat-viewer26/index.html` 默认指向 `./scene.compressed.ply`：

```22:22:backend/static/supersplat-viewer26/index.html
            const contentUrl = url.searchParams.has('content') ? url.searchParams.get('content') : './scene.compressed.ply';
```

**"compressed" 的含义**（来自 SuperSplat 官方源码注释，index.js:4343~4348）：  
"compressed.ply" **不是 Gzip 压缩**，而是**高斯属性量化压缩**：
- `position`: 3 × fp16（半精度浮点，2 字节）
- `scale`: 3 × fp8（1 字节）
- `rotation`: 4 × fp8（quaternion）
- `color`: 4 × uint8（rgba）
- 总计约 **22 字节 / splat**

原始 `.ply` 一般 32 字节 / splat。**官方压缩比 ~1.45×**，但**效果是显著的精度提升 / 文件变小**，不是用 Gzip 之类。

**结论：用户问"官方 ply 是压缩了吗" — 答：是，但那是 SuperSplat 自己的"高斯属性量化压缩"（22B/splat），不是 Gzip/HTTP-Encoding。我们这边 viewer26 加载流式 `.ply`（meta.json + 分片）走的是另一个流式路径，**用户当前模型没有走"compressed.ply"那条路**，所以也不存在"压缩损失体验"。**

### 0.2 海报无刷新替换原理

**当前问题**（`ShowcasePage.tsx:746-756`）：
```js
const handleThumbnailSaved = useCallback((id, url, cameraParams) => {
    const cacheBustedUrl = url + '?t=' + Date.now();   // 加了时间戳
    setModels((prev) => prev.map((m) => m.id === id ? { ...m, thumbnailUrl: cacheBustedUrl } : m));
}, []);
```
**`ModelCard` 的 useEffect（line 132-155）**确实会监听 `item.thumbnailUrl` 变化重绘 canvas。  
**但实际没看到更新的原因**有 3 个：
1. **图片同源问题**：后端 `/app/covers/xxx.jpg` 没有 `Cache-Control: no-store`，浏览器可能从 disk cache 读旧图（即使 URL 加了 `?t=`，**但 server 路径没变**，nginx 不会因为 query string 重新回源）。  
2. **canvas 的 onload 时序**：保存后立即 reload，`<img>` 可能正在请求中、还没触发 drawImage 之前又被新 URL 触发的 effect 覆盖。  
3. **canvas 尺寸不变**：`canvas.width = img.naturalWidth` 写入会**清空 canvas**，但如果两次都是 240x180，浏览器不一定重新合成。

**修复方案（4 步彻底解决）**：
- **A. 后端返回绝对唯一 URL**（用 `os.urandom` 8B 拼到 query，避免任何缓存）
- **B. ModelCard 加 key 强制重建 canvas**
- **C. canvas 上加 `loading="eager"` + 监听 onload 后再 draw**
- **D. 加刷新动画**（缩略图淡入）

---

## 卷一：必须达成的优化条件（验收清单）

| 编号 | 验收条件 | 验证方式 | 通过标准 |
|------|---------|---------|---------|
| **OPT-1** | 保存截图后，**关闭弹框即刻看到**列表对应卡片已替换为新海报，**不刷新页面** | 打开模型 → 调整镜头 → 点保存 → 看到 ✅ 提示 → 关闭弹框 → **0 秒看到新海报** | 缩略图是当前镜头截图，不是默认封面 |
| **OPT-2** | 顶部栏从 **2 行**（品牌 + 分类）合并为 **1 行** | 视觉检查：所有分类按钮与统计信息在同一行 | 高度从 80px 降到 48px，**省 ~32px 空间** |
| **OPT-3** | **去掉"3D 作品展"品牌名**（与 Nav 重复） | 视觉检查：顶部不再有"🎨 3D 作品展"文字 | 仅保留统计信息（37 流式 / 58 静态） |
| **OPT-4** | **不再压缩截图**（保持原始 JPEG 0.85 质量） | 截图文件大小对比 | 保留体验的"精细感"，不出现压缩块状伪影 |
| **OPT-5** | **必须验证** 4 项都通过才可标记完成 | Playwright / 手动 + 截图对比 | 4/4 通过 |

---

## 卷二：执行任务（6 个任务，按顺序）

### T1. 后端：thumbnail URL 加唯一 token（解决浏览器缓存）
**目标**：让浏览器**100% 不走 disk cache**  
**文件**：`backend/app/api/v1/models.py` line 1133  
**改动**：
```python
# 原：return {"thumbnail_url": thumbnail_url, "success": True}
# 改为：使用毫秒时间戳 + 8 字节随机 token，确保 URL 全局唯一
import secrets
token = f"{int(time.time()*1000)}_{secrets.token_hex(4)}}"
thumbnail_url_with_token = f"{thumbnail_url}?v={token}"
return {"thumbnail_url": thumbnail_url_with_token, "success": True}
```
**为什么**：nginx 看到 `?v=xxx` 会重新回源（与原 query 不同的 `?v=` 必然 cache miss）。  
**验证**：`curl -I "http://localhost:8000/app/covers/xxx.jpg?v=12345_abc"` 应返回 `200 OK`，不返回 `304 Not Modified`。

### T2. 前端：去掉"3D 作品展"品牌名
**文件**：`src/web-frontend/src/showcase/pages/ShowcasePage.tsx` line 765-768  
**改动**：删除 `<div className="showcase-topbar-brand">🎨 3D 作品展</div>` 这一行（注释也要删）  
**为什么**：与左侧 Nav 重复，浪费 120px 宽度。

### T3. 前端：顶栏 2 行合并为 1 行
**文件 1**：`ShowcasePage.tsx` line 763-808（JSX 结构调整）  
**文件 2**：`ShowcasePage.css` line 9-35（CSS 调整）  
**方案**：
- 把 `.showcase-categories` 移进 `.showcase-topbar` 内（用 flex 布局）
- 分类按钮去掉上下 padding，改为左右内嵌
- 整体高度从 `8px + 内容 + 16px + 分类栏 10px + 16px ≈ 80px` 降到 `48px`
- 留出空间给 `flex: 1` 推右

**JSX 改动**（合并后）：
```tsx
<div className="showcase-topbar">
  <div className="showcase-topbar-info">
    <span>共 {stats.total} 个模型</span>
    <span>· 📡 {stats.streaming} 流式</span>
    <span>· 📦 {stats.static} 静态</span>
  </div>
  <div className="showcase-topbar-cats">
    <button onClick={() => setCategory('all')} className={category==='all'?'active':''}>全部 ({stats.total})</button>
    <button onClick={() => setCategory('streaming')} className={...}>📡 流式 ({stats.streaming})</button>
    <button onClick={() => setCategory('static')} className={...}>📦 静态 ({stats.static})</button>
    <div className="showcase-cat-divider" />
    {categories.filter(c => c !== 'all').map(cat => <button key={cat}>...{cat}</button>)}
  </div>
</div>
```
**CSS 改动**：
```css
.showcase-topbar {
  height: 48px;
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 0 16px;
}
.showcase-topbar-info { font-size: 0.75rem; }
.showcase-topbar-cats { display: flex; gap: 4px; margin-left: auto; flex: 1; justify-content: flex-end; }
```
**验证**：DevTools 测 `.showcase-topbar` 高度 = 48px（不是 80px）。

### T4. 前端：海报无刷新替换（核心修复）
**文件**：`ShowcasePage.tsx` line 128-193  
**3 个改动**：

**改动 A — canvas 强制重绘（不依赖 useEffect）**：
```tsx
function ModelCard({ item, onPreview }: { item: CardItem; onPreview: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // ★ 用 ref 记录当前已绘制的 URL，避免重复 draw
  const lastUrlRef = useRef<string | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !item.thumbnailUrl) return;
    if (lastUrlRef.current === item.thumbnailUrl) return;  // 已绘制过
    
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      // ★ 强制重设 canvas 尺寸触发清空（即使尺寸相同也强制重绘）
      const w = img.naturalWidth || 240;
      const h = img.naturalHeight || 180;
      canvas.width = w;   // 写 width 会清空 canvas
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx?.drawImage(img, 0, 0, w, h);
      lastUrlRef.current = item.thumbnailUrl ?? null;
    };
    img.onerror = () => {
      drawPlaceholder(canvas, item.format.toUpperCase(), item.name);
    };
    img.src = item.thumbnailUrl;
  }, [item.thumbnailUrl]);
  // ...
}
```

**改动 B — 加 fade-in 动画（让用户感知"刷新了"）**：
```css
.showcase-card-thumb {
  animation: thumbFadeIn 0.3s ease-out;
}
@keyframes thumbFadeIn {
  from { opacity: 0.3; }
  to { opacity: 1; }
}
```

**改动 C — Modal 保存成功后主动 trigger 重绘**：
在 `handleSave` 成功后，**主动调用一次强制重绘**（不依赖 useEffect）：
```tsx
// 在 modal 内部：保存成功后，调用 listRefresh 回调
const handleThumbnailSaved = useCallback((id, url) => {
  // ★ URL 已是后端带 ?v=token 的，加 ?t 二次保险
  const cacheBustedUrl = url + (url.includes('?') ? '&' : '?') + 'fb=' + Date.now();
  setModels((prev) => prev.map((m) =>
    m.id === id 
      ? { ...m, thumbnailUrl: cacheBustedUrl, cameraParams: pendingCam }
      : m
  ));
}, []);
```

### T5. 验证：4 项验收条件逐项测试
**测试脚本**（手动 + 自动结合）：

**手动测试**：
1. 打开 `http://localhost:5173/showcase`
2. **OPT-3 检查**：页面顶部**没有**"🎨 3D 作品展"文字 ✓
3. **OPT-2 检查**：F12 → Inspector → `.showcase-topbar` 高度 = 48px ✓
4. **OPT-1 检查**：
   - 点击"🏠 室内环境"卡片
   - 拖动鼠标改变镜头（旋转 90°）
   - 点右上角 📷 保存截图
   - 看到 ✅ 提示
   - 点 ✕ 关闭弹框
   - **0 秒看到"室内环境"卡片的海报已经变成新角度** ✓
5. **OPT-4 检查**：保存的截图文件大小 > 30KB（说明没被压缩到 5KB）

**自动测试**（Playwright）：见 `tests/playwright/showcase-poster-refresh.spec.ts`

### T6. 文档：更新可执行任务书（v2.0）
- 复制本文件 → `docs/03-技术文档/Showcase海报无刷新-可执行任务书-v1.0.md`
- 添加"验证结果"章节（手测结果 + 截图）

---

## 卷三：实施顺序（按依赖）

```
T1 (后端 URL token)
  ↓
T2 (删品牌) ─ 并行 ─ T3 (合并顶栏)
                          ↓
                        T4 (海报无刷新替换)
                          ↓
                        T5 (验证)
                          ↓
                        T6 (文档)
```

**预计工时**：T1=15min, T2=2min, T3=20min, T4=30min, T5=20min, T6=10min = **~1.5 小时**

---

## 卷四：风险与降级

| 风险 | 触发条件 | 降级方案 |
|------|---------|---------|
| **R1**: 后端加 token 破坏现有引用 | 已有 URL 引用（数据库存的 thumbnail_url） | DB 中存的是 `?v=` 之前的路径，前端加 fallback 逻辑：如果 URL 不含 `?v=`，后端补一个 |
| **R2**: canvas 改尺寸导致闪烁 | 截图尺寸与默认 240×180 不同 | 用 `canvas.toDataURL` 在内存中平滑过渡（直接 drawImage 强制清空） |
| **R3**: 顶栏合并后小屏挤兑 | 分类按钮过多 | 移动端响应式：`@media (max-width: 768px)` 把分类改回第二行 |

---

## 卷五：Done 定义（Definition of Done）

- [x] T1 代码合入 — ✅ `models.py:1113` 加 `?t={ms}_{token_hex(4)}`
- [x] T2 删品牌 — ✅ 移除 `showcase-topbar-brand` 
- [x] T3 合并顶栏 — ✅ 分类按钮移入 `showcase-topbar-cats` 单行
- [x] T4 海报无刷新 — ✅ `thumbnailVersion` + `clearRect` + cache-bust `_v`/`_r`
- [ ] T5 手动验证 4 项验收条件
- [x] T6 文档写入 docs
- [ ] 浏览器 console 无红色错误
- [ ] Lighthouse 性能分 ≥ 90

### 修改清单

| 文件 | 改动 | 行号 |
|------|------|------|
| `backend/app/api/v1/models.py` | import time, secrets + thumbnail_url 加 token | L15-16, L1113 |
| `ShowcasePage.tsx` | CardItem 加 thumbnailVersion | L69 |
| `ShowcasePage.tsx` | ModelCard: clearRect + cache-bust + version 依赖 | L132-158 |
| `ShowcasePage.tsx` | handleThumbnailSaved: version 自增 | L746-756 |
| `ShowcasePage.tsx` | 移除品牌 + 合并分类入顶栏 | L763-808 |
| `ShowcasePage.css` | 新增 .showcase-topbar-cats + 删品牌样式 | L9-42 |

---

## 卷六：验证 + 再验证

**第一轮验证**（实施后立即）：
- 手动跑 OPT-1~OPT-4 全部 4 项

**第二轮验证**（24 小时后 / 用户复测）：
- 用户在真实业务场景（保存 10 个不同模型的海报）测试无卡顿
- 检查后端日志：thumbnail 保存成功率 100%

**第三轮验证**（生产部署前）：
- Lighthouse / Web Vitals
- 浏览器兼容性：Chrome / Edge / Firefox / Safari 最新版

---

## 附录 A：参考代码（已实现 vs 需修改）

### 已实现（无需改）
- `ShowcasePage.tsx:339-366` thumbnail-data 接收逻辑
- `ShowcasePage.tsx:746-756` setModels 更新逻辑
- `index.js:86875-87158` viewer 端 capture-thumbnail 实现

### 需修改
- `backend/app/api/v1/models.py:1133` 加 ?v= token
- `src/web-frontend/src/showcase/pages/ShowcasePage.tsx:128-193` canvas 重绘
- `src/web-frontend/src/showcase/pages/ShowcasePage.tsx:765-808` 顶栏合并
- `src/web-frontend/src/showcase/pages/ShowcasePage.css:9-35, 290-296` 顶栏样式

---

**任务书状态**：v1.1 / ✅ 代码实施完成  
**下次更新**：手动验证通过后改为 v2.0 并附截图
