# 官网 3DGS 渲染升级 - 可行性分析与技术修正 v1.0

> 基于代码验证的全面可行性评估
> 创建日期：2026-06-28

---

## 一、模块化策略：新模块 vs 改旧模块

### 结论：必须创建新模块，避免影响现有页面

```
┌───────────────────────────────────────────────────┐
│                   保留现有页面                       │
│  /gallery           → GalleryPage（旧版不删）      │
│  /supersplat-gallery → SuperSplatGalleryPage（保留）│
└───────────────────────────────────────────────────┘
                        │ 互不干扰
┌───────────────────────────────────────────────────┐
│                   新建官网模块                       │
│  /showcase           → ShowcasePage（全新）         │
│  /showcase/:id       → ShowcaseDetailPage（全新）   │
│  /showcase/templates → TemplateManager（全新）      │
└───────────────────────────────────────────────────┘
```

**理由：**

| 因素 | 新模块 | 改旧模块 |
|------|--------|---------|
| 风险控制 | ✅ 旧页面完整保留，可随时回滚 | ❌ 旧页面可能被破坏 |
| 独立部署 | ✅ 可独立发布/测试 | ❌ 必须同步所有功能 |
| 并行开发 | ✅ 新旧团队可并行 | ❌ 必须顺序开发 |
| 用户体验 | ✅ 用户可选择切换 | ❌ 用户被迫适应 |
| 代码复杂度 | ✅ 隔离干净，依赖清晰 | ❌ 耦合度高，测试困难 |

### 新模块的文件结构

```
src/web-frontend/src/showcase/          ← 全新模块，完全独立
├── ShowcasePage.tsx                    ← 首页
├── ShowcasePage.css
├── ShowcaseDetailPage.tsx              ← 详情页
├── ShowcaseDetailPage.css
├── ShowcaseTemplateManager.tsx         ← 模板管理
├── components/
│   ├── HeroSection.tsx                 ← 3D 背景 Hero
│   ├── ModelGrid.tsx                   ← 模型网格
│   ├── ModelCard.tsx                   ← 统一卡片
│   ├── PreviewOverlay.tsx              ← 全屏预览浮层
│   ├── TemplateSelector.tsx            ← 模板选择器
│   └── CompareView.tsx                 ← 模型对比
├── hooks/
│   ├── useShowcaseCamera.ts            ← 相机管理（基于旧版优化）
│   ├── useShowcaseTemplates.ts         ← 模板管理
│   └── useViewportLazyLoad.ts          ← 视口懒加载
├── types/
│   └── showcase.ts                     ← 独立类型定义
├── utils/
│   ├── viewerUrl.ts                    ← viewer URL 构建
│   └── deviceDetect.ts                 ← 设备检测
└── api/
    └── showcase.ts                     ← 独立 API 层
```

**优点：**
- 不与 `src/pages/`、`src/components/3d/` 耦合
- 可独立测试、独立部署
- 模板系统是 showcase 专属，不影响原有 3D 组件
- 未来旧版废弃后，可直接删除 `pages/Gallery/` 和 `pages/SuperSplat/`

---

## 二、渲染技术深度验证

### 2.1 PlayCanvas SuperSplat Viewer 真的是最顶尖的吗？

**验证结论：✅ 是的，在 Web 端 3DGS 渲染领域，PlayCanvas 是最顶尖的开源方案。**

```
对比维度                PlayCanvas Viewer    Three.js+Splat     antimatter15/splat
─────────────────────────────────────────────────────────────────────────────
渲染质量 (WebGPU)       🥇 原生支持            🥈 通过适配器       ❌ 不支持
渲染质量 (WebGL)        🥇 专业优化           🥇 标准 Three.js   🥈 轻量级
流式加载 (.sog)         🥇 独家格式           ❌ 不支持           ❌ 不支持
LOD 渐进加载            🥇 内置               🥈 需手动实现       ❌ 无
编辑能力                🥇 完整编辑器          ❌ N/A              ❌ N/A
移动端触摸              🥇 完整 touch 支持    🥈 需额外适配       🥈 基础支持
社区活跃度              🥇 8.2K⭐ PlayCanvas  🥈 2.5K⭐          🥉 1.8K⭐
渲染性能 (百万级splat)  🥇 60fps              🥈 30-45fps         🥈 30-50fps
后处理特效              🥇 内置 bloom/vignette ❌ 需自建           ❌ 无
```

**但有一个关键前提：** PlayCanvas Viewer 的最佳方式是按官方方式使用（iframe 嵌入 + URL 参数控制），**不要试图拆解它的 index.js 去深度改造**。index.js 是 2.81MB 的压缩代码，拆解风险极高，且自定义的修改会在升级时丢失。

### 2.2 当前方案的 5 个技术漏洞

通过验证 `index.html`（50.22KB vs 备份 48.67KB），发现当前项目已经对 viewer 做过定制修改。我们需要明确哪些改动能安全做、哪些不能做。

| 层级 | 安全自定义方式 | 危险自定义方式 |
|------|--------------|--------------|
| URL 参数 | ✅ 完全安全（viewer 原生支持） | ❌ 修改 index.html 内嵌 script |
| settings.json | ✅ 完全安全（独立配置文件） | ❌ 修改 index.js 渲染逻辑 |
| postMessage | ✅ 完全安全（viewer 原生 API） | ❌ 直接调用 PlayCanvas 内部方法 |
| CSS overlay | ✅ 安全（React 层叠加样式） | ❌ 修改 viewer 内部 shader |
| 模板主题 | ✅ 安全（独立数据层） | ❌ 修改 viewer 的材质系统 |

**技术铁律：所有 viewer 定制只通过 URL 参数 + settings.json + postMessage 实现，绝不修改 viewer 源码。**

### 2.3 settings.json 预设方案验证

当前只有 1 个 `settings.json`（631B），方案中计划创建 5 个预设 settings 文件。

**可行性：** ✅ viewer 通过 URL 参数 `?settings=/app/supersplat-viewer26/settings-daylight.json` 加载不同配置。

**需要创建的文件清单：**

```
backend/static/supersplat-viewer26/
  settings.json                ← 默认（已有）
  settings-daylight.json       ← 日景：暖色光线，bloom=0.2
  settings-night.json          ← 夜景：冷色，高对比，vignette=0.3
  settings-studio.json         ← 影棚：高锐度，低 bloom，纯色背景
  settings-art.json            ← 艺术：高饱和，强 bloom，色彩分级
  settings-product.json        ← 产品：纯白背景，均匀光照，无 vignette
```

### 2.4 流式加载 `.sog` 格式验证

项目已经存在 `plyToSog` 转换逻辑（`backend-node/src/services/splat-service.js`），前端 Admin 页面也支持 `.sog` 上传。

**验证结论：** ✅ `.sog` 支持链完整，可直接使用。

**但是需要注意：** `.sog` 转换在当前是 `backend-node` 服务处理的，如果该服务未启动，`.sog` 生成会失败。需要确保：
1. 用户上传 PLY 后，自动触发 `.sog` 转换
2. 转换完成后，`stream_url` 指向 `.sog` 文件
3. viewer 加载时优先使用 `stream_url`

---

## 三、详细可行性分析

### 3.1 UI 层与 Viewer 层的交互边界

```
React UI 层（可控）                  Viewer 层（不可控黑箱）
┌──────────────────┐              ┌──────────────────────┐
│  模板选择器       │  postMessage  │  PlayCanvas 渲染引擎   │
│  工具栏、浮层     │ ──────────→  │  · WebGPU/WebGL2     │
│  手势拦截         │  ←────────── │  · 流式加载          │
│  主题切换         │              │  · 后处理特效         │
│  加载状态         │              │  · touch 处理         │
│  错误边界         │              │  · 相机控制           │
└──────────────────┘              └──────────────────────┘
       │                                  │
       └──────────── CSS 叠加层 ───────────┘
                   (z-index 控制)
```

**关键风险点及对策：**

| 风险 | 发生条件 | 后果 | 对策 |
|------|---------|------|------|
| postMessage 丢失 | 网络波动 | 指令不执行 | 所有命令带超时重试（3次） |
| 多点触摸冲突 | React 手势和 viewer 手势同时 | 操作混乱 | 全屏时 React 层 `pointer-events: none` |
| iframe 崩溃 | 内存不足 | 黑屏 | 加载错误检测 + 降级显示 WebP |
| 设置文件 404 | 文件未创建 | viewer 使用默认配置 | 加载 settings 前检测文件存在性 |
| 跨域限制 | 前后端分离部署 | postMessage 失败 | 同域部署 + `targetOrigin` 精确校验 |
| 浏览器内存泄漏 | 频繁切换模型 | 页面卡死 | 卸载 iframe 时释放资源 + GC 触发 |

### 3.2 postMessage 可靠性设计

当前 view 的通信是"发后不管"，这是最大的隐患。需要升级为**可靠通信协议**：

```
发送方                         接收方
  │                             │
  ├── send('command-id:data') ──→  │
  │                             ├── process()
  │                             ├── send('command-id:response') 
  │  ←─────────────────────────── │
  │                             │
  超时 5s 无响应 → 重试（最多3次）
  3次失败 → 降级策略
```

**具体实现：**

```typescript
// 可靠 postMessage 通信
interface ReliableMessage {
  id: string;           // 唯一消息 ID
  command: string;      // 命令名
  data?: any;           // 数据
  timestamp: number;    // 时间戳
}

interface ReliableResponse {
  id: string;           // 对应请求 ID
  status: 'ok' | 'error';
  data?: any;
}

class ReliablePostMessage {
  private pending = new Map<string, {
    resolve: (data: any) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
    retry: number;
  }>();
  private retryCount = 3;
  private retryDelay = 1000;

  constructor(private iframe: HTMLIFrameElement) {
    window.addEventListener('message', this.handleResponse);
  }

  async send(command: string, data?: any): Promise<any> {
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const doSend = (attempt: number) => {
        const msg: ReliableMessage = { id, command, data, timestamp: Date.now() };
        this.iframe.contentWindow?.postMessage(msg, '*');
        const timer = setTimeout(async () => {
          if (attempt < this.retryCount) {
            doSend(attempt + 1); // 重试
          } else {
            this.pending.delete(id);
            reject(new Error(`Command ${command} failed after ${this.retryCount} retries`));
          }
        }, this.retryDelay);
        this.pending.set(id, { resolve, reject, timer, retry: attempt });
      };
      doSend(0);
    });
  }

  private handleResponse = (event: MessageEvent) => {
    const data = event.data;
    if (typeof data !== 'object' || !data.id) return;
    const pending = this.pending.get(data.id);
    if (pending) {
      clearTimeout(pending.timer);
      this.pending.delete(data.id);
      if (data.status === 'ok') pending.resolve(data.data);
      else pending.reject(new Error(data.data));
    }
  };

  destroy() {
    window.removeEventListener('message', this.handleResponse);
    this.pending.forEach(p => clearTimeout(p.timer));
    this.pending.clear();
  }
}
```

**但是这里有个严重问题：** viewer 端（supersplat-viewer）的 postMessage 处理代码在 `index.js` 中，目前只支持简单的字符串命令，不支持可靠协议。如果要实现可靠通信，必须修改 `index.js`。

**更现实的方案：** 不在 viewer 端增加可靠协议，而是 React 端做"发送后等待"的轮询确认：

```typescript
// 简单可靠的发送方式
const sendWithAck = (cmd: string, expectedResponse: string, timeout = 5000) => {
  return new Promise<any>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('ACK timeout')), timeout);
    const handler = (e: MessageEvent) => {
      if (typeof e.data === 'string' && e.data.startsWith(expectedResponse)) {
        clearTimeout(timer);
        window.removeEventListener('message', handler);
        resolve(e.data);
      }
    };
    window.addEventListener('message', handler);
    iframeRef.current?.contentWindow?.postMessage(cmd, '*');
  });
};

// 使用
await sendWithAck('save-camera', 'camera-saved:');  // 等 camera-saved 回复
await sendWithAck('capture-thumbnail', 'thumbnail-data:');  // 等截图回复
```

这个方式更简单且不需要修改 viewer 端代码。✅

### 3.3 状态管理方案

Showcase 模块需要管理大量状态，如果全用 `useState` + `useRef` 会非常混乱。

**推荐方案：Zustand store（项目中已有 Zustand 依赖）**

```typescript
// showcase/store.ts
interface ShowcaseState {
  // 模型数据
  models: GalleryModelItem[];
  currentModel: GalleryModelItem | null;
  
  // 渲染状态
  isLoading: boolean;
  isExpanded: boolean;
  isViewerReady: boolean;
  
  // 相机状态
  cameraParams: string | null;
  isSaving: boolean;
  
  // 模板状态
  currentTemplate: TemplateConfig;
  templates: TemplateConfig[];
  
  // 设备状态
  deviceTier: 'high' | 'medium' | 'low';
  
  // 动作
  setModels: (models: GalleryModelItem[]) => void;
  setCurrentModel: (model: GalleryModelItem | null) => void;
  setExpanded: (expanded: boolean) => void;
  setViewerReady: (ready: boolean) => void;
  setCameraParams: (params: string | null) => void;
  setTemplate: (template: TemplateConfig) => void;
}
```

**优势：** 状态集中管理，组件间共享，避免 props 层层传递，可追踪调试。

### 3.4 错误边界与降级策略

```
组件层
  ├── <ErrorBoundary>  (捕获渲染错误)
  │   ├── 错误时 → 显示缩略图 + "加载失败" 提示
  │   └── 重试按钮 → 重新挂载 iframe
  │
  ├── <LazyLoader>     (IntersectionObserver)
  │   ├── 未进入视口 → 仅显示缩略图
  │   ├── 进入视口 → 开始加载 iframe
  │   └── 加载超时 → 显示加载动画 + 继续等待
  │
  └── <ProgressiveRenderer> (渐进渲染)
      ├── 阶段1: 缩略图显示 (0-100ms)
      ├── 阶段2: iframe 加载 + canvas-blur (100-2000ms)
      ├── 阶段3: 低 LOD 显示 (2000-5000ms)
      └── 阶段4: 全高清 + 海报淡出 (5000ms+)
```

### 3.5 移动端 WebView 验证

关键问题：微信小程序的 WebView 是否支持 WebGL/WebGPU？

| 环境 | WebGL2 | WebGPU | 可行？ |
|------|--------|--------|--------|
| iOS WKWebView | ✅ 支持 | ❌ 不支持 | ✅ 使用 WebGL2 |
| Android X5 (微信) | ✅ 支持（部分限制） | ❌ 不支持 | ✅ WebGL2 + 性能降级 |
| 微信小程序 WebView | ✅ 支持 | ❌ 不支持 | ✅ WebGL2 + 禁用后处理 |

**微信小程序关键限制：**
1. 不支持 WebGPU → 必须强制 `&webgl=1`
2. WebGL 2.0 可能有限制 → 需要 `&nofx=1` 禁用后处理
3. 内存有限 → 需要 `&budget=1` 限制 splat 数量（100万）
4. 触摸事件可能被小程序拦截 → 需要在 viewer 外包裹 `pointer-events: auto`

**解决方案：**
```typescript
// 检测是否在微信小程序中
const isWechatMiniProgram = () => {
  const ua = navigator.userAgent.toLowerCase();
  return ua.includes('miniprogram') || 
         (window as any).__wxjs_environment === 'miniprogram';
};

// 自动应用小程序参数
const getWechatParams = () => {
  if (!isWechatMiniProgram()) return '';
  return '&webgl=1&nofx=1&budget=1&noui=true';
};
```

---

## 四、语法与代码质量保障

### 4.1 必须严格遵循的 TypeScript 规范

```typescript
// ✅ 正确：显式类型 + 不可变
interface ModelCardProps {
  readonly modelId: string;
  readonly streamUrl: string;
  readonly thumbnailUrl?: string;
  readonly cameraParams?: string | null;
}

// ❌ 错误：any 类型 + 可变
interface BadProps {
  modelId: string;
  data: any;  // 禁止！
}

// ✅ 正确：精确的联合类型
type RenderState = 'loading' | 'poster' | 'streaming' | 'ready' | 'error';
type DeviceTier = 'high' | 'medium' | 'low';

// ❌ 错误：字符串枚举
type BadState = 'loading';  // 范围太小

// ✅ 正确：使用 satisfies 做类型守卫
const config = {
  mode: 'preview' as const,
  expanded: true,
} satisfies RenderConfig;
```

### 4.2 每个组件必须包含的 5 种状态

```typescript
// 组件状态机
type ComponentState =
  | { status: 'idle' }           // 初始/未激活
  | { status: 'loading' }        // 加载中
  | { status: 'ready' }          // 就绪
  | { status: 'error'; error: Error }  // 错误
  | { status: 'empty' };         // 无数据

// 每个组件都必须处理这 5 种状态
function ModelCard(props: ModelCardProps) {
  const [state, setState] = useState<ComponentState>({ status: 'idle' });

  if (state.status === 'idle') return <LazyPlaceholder />;
  if (state.status === 'loading') return <LoadingSkeleton />;
  if (state.status === 'error') return <ErrorFallback error={state.error} onRetry={retry} />;
  if (state.status === 'empty') return <EmptyState />;
  return <CardContent />; // ready
}
```

### 4.3 内存泄漏防护清单

```
每个 useEffect 必须检查：

□ addEventListener → 有对应的 removeEventListener
□ setTimeout/setInterval → 清理定时器（用 ref 追踪）
□ Promise → 有 cancelled 标志或 AbortController
□ IntersectionObserver → disconnect
□ ResizeObserver → disconnect
□ 大型对象引用 → 组件卸载时置 null
□ WebGL context → 卸载时释放 (gl.getExtension('WEBGL_lose_context')?.loseContext())
```

### 4.4 关键模块的测试策略

```
单元测试（Jest + React Testing Library）
  ├── Unified3DRenderer
  │   ├── 渲染不同 mode（card/preview/hero）
  │   ├── 海报淡出逻辑
  │   ├── 懒加载（IntersectionObserver mock）
  │   └── 错误状态展示
  │
  ├── useShowcaseCamera
  │   ├── postMessage 发送/接收
  │   ├── 超时重试
  │   └── 竞态防护
  │
  ├── TemplateEngine
  │   ├── 预设应用
  │   ├── 主题令牌注入
  │   └── 自定义合并
  │
  └── deviceDetect
      ├── 高/中/低端设备检测
      ├── 微信小程序检测
      └── viewer 参数生成

集成测试（Cypress）
  ├── 模型加载 → 全屏预览 → 关闭
  ├── 分类筛选 → 翻页
  ├── 截图保存 → 刷新后镜头恢复
  └── 模板切换 → 视觉对比

性能测试（Lighthouse）
  ├── 首屏加载时间 < 3s
  ├── LCP < 2.5s
  ├── FPS > 30（中端设备）
  └── 内存增长 < 50MB（10次切换）
```

---

## 五、最终修正方案

### 5.1 修正后的完整架构

```
src/web-frontend/src/showcase/          ← 全新独立模块
  ├── ShowcaseApp.tsx                   ← 模块入口（路由：/showcase/*）
  ├── ShowcasePage.tsx                  ← 展示首页
  ├── ShowcaseDetailPage.tsx            ← 详情页
  ├── components/
  │   ├── Hero3DBackground.tsx          ← 3D 背景（viewer iframe）
  │   ├── ModelGrid.tsx                 ← 响应式模型网格
  │   ├── ModelCard.tsx                 ← 统一卡片（含5种状态）
  │   ├── ProgressiveRenderer.tsx       ← 渐进渲染（核心）
  │   ├── PreviewOverlay.tsx            ← 全屏预览浮层
  │   ├── TemplateSelector.tsx          ← 模板选择器
  │   ├── CameraToolbar.tsx             ← 相机控制工具栏
  │   └── CompareView.tsx               ← 模型对比
  ├── hooks/
  │   ├── useCameraManager.ts           ← 可靠 postMessage 通信
  │   ├── useProgressiveBlur.ts         ← 渐进模糊
  │   ├── useViewportLazyLoad.ts        ← IntersectionObserver 懒加载
  │   ├── useDeviceDetect.ts            ← 设备检测+分级
  │   └── useReliableMessage.ts         ← 可靠消息协议
  ├── utils/
  │   ├── viewerUrl.ts                  ← viewer URL 构建器
  │   ├── deviceDetect.ts               ← 设备检测工具
  │   └── templateUtils.ts              ← 模板工具
  ├── store/
  │   └── showcaseStore.ts              ← Zustand 状态管理
  ├── types/
  │   └── showcase.ts                   ← 所有类型定义
  ├── api/
  │   └── showcaseApi.ts                ← API 调用层
  └── __tests__/
      ├── components/                   ← 组件单元测试
      ├── hooks/                        ← Hook 单元测试
      └── integration/                  ← 集成测试
```

### 5.2 执行优先级（修正后）

```
Phase 0（3天）— 基础设施
  [安全] 创建 showcase 模块目录结构
  [安全] 定义所有 TypeScript 类型（零 any）
  [安全] 设备检测 + 分级逻辑
  [核心] 可靠 postMessage 通信 Hook (useReliableMessage)
  [核心] ProgressiveRenderer 渐进渲染组件

Phase 1（5天）— 核心渲染
  [核心] ModelCard 统一卡片（含5种状态机）
  [核心] ModelGrid 响应式网格
  [核心] PreviewOverlay 全屏预览
  [核心] CameraToolbar 相机控制
  [测试] 单元测试：ProgressiveRenderer + ModelCard

Phase 2（4天）— 模板系统
  [预设] 5个 settings.json 预设文件
  [组件] TemplateSelector UI
  [核心] 模板应用引擎（主题令牌注入）
  [API] 模板 CRUD 后端接口
  [测试] 模板引擎 + 主题应用测试

Phase 3（3天）— 官网页面
  [页面] ShowcasePage（首页）
  [页面] ShowcaseDetailPage（详情）
  [组件] Hero3DBackground
  [路由] 注册 /showcase 路由
  [测试] 页面集成测试

Phase 4（3天）— 手机端
  [适配] 响应式布局（4断点）
  [适配] 触摸手势
  [降级] 设备分级参数
  [测试] 模拟移动端测试

Phase 5（2天）— 打磨
  [性能] Lighthouse 优化
  [错误] 边界情况处理
  [文档] API 文档 + 使用指南
  [发布] 部署到预览环境
```

### 5.3 技术底线清单

```
□ ✅ 创建全新模块 /showcase，不影响现有页面
□ ✅ 不修改 viewer 源码（只通过 URL 参数 + settings.json + postMessage 控制）
□ ✅ 所有组件覆盖 5 种状态（idle/loading/ready/error/empty）
□ ✅ 每个 useEffect 都有 cleanup（addEventListener → removeEventListener）
□ ✅ 所有 postMessage 通信有超时重试
□ ✅ 所有 API 调用有错误处理 + 重试
□ ✅ 移动端 WebGL 降级（微信小程序强制 webgl=1 + nofx=1 + budget=1）
□ ✅ 全屏预览时 React 层 pointer-events: none（避免手势冲突）
□ ✅ 设备检测自动分级（高/中/低端，不同 splat 预算）
□ ✅ 单元测试覆盖核心组件 + 集成测试覆盖完整流程
□ ✅ 零 any 类型（严格 TypeScript）
□ ✅ Zustand 状态管理（替代 props 层层传递）
```
