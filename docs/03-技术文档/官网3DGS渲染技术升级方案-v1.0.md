# 官网 3DGS 渲染技术全面升级方案 v1.0

> 基于社区最佳实践的 Web + Mobile 3DGS 渲染架构
> 创建日期：2026-06-28

---

## 一、核心理念

### 1.1 技术选型定位

```
渲染引擎选择（已确定）：
  PlayCanvas SuperSplat Viewer v1.26.0（supersplat-viewer26）
  └── 理由：最高渲染质量、WebGPU/WebGL2 双支持、流式加载 .sog、
           8.2K Stars、MIT 开源、移动端性能最优
```

### 1.2 整体架构

```
┌──────────────────────────────────────────────────────────┐
│                    React 前端层                           │
│  ┌─────────────┐  ┌──────────────┐  ┌──────────────────┐ │
│  │ 官网首页     │  │ 作品展示页   │  │ 模板系统         │ │
│  │ Hero 3D背景 │  │ 模型网格     │  │ 灯光/背景/相机   │ │
│  │ 精选作品轮播 │  │ 全屏预览     │  │ 预设/自定义保存  │ │
│  └──────┬──────┘  └──────┬───────┘  └────────┬─────────┘ │
│         └────────────────┼───────────────────┘           │
│                          ▼                               │
│              ┌─────────────────────┐                     │
│              │  统一渲染适配层     │                     │
│              │  Unified3DRenderer  │                     │
│              └─────────┬───────────┘                     │
│                        │                                 │
│              ┌─────────▼───────────┐                     │
│              │ iframe 嵌入层       │                     │
│              │ postMessage 协议     │                     │
│              └─────────┬───────────┘                     │
└────────────────────────┼─────────────────────────────────┘
                         │
┌────────────────────────▼─────────────────────────────────┐
│              PlayCanvas SuperSplat Viewer                 │
│  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌──────────┐ │
│  │ WebGPU   │  │ WebGL2   │  │ 流式加载 │  │ 渐进渲染 │ │
│  │ 渲染器   │  │ 回退     │  │ .sog     │  │ canvas-  │ │
│  │          │  │          │  │ 格式     │  │ blur     │ │
│  └──────────┘  └──────────┘  └──────────┘  └──────────┘ │
└──────────────────────────────────────────────────────────┘
```

---

## 二、Web 端详细方案

### 2.1 统一渲染层 Unified3DRenderer

将现有 `Hover3DPreviewCard` 和 `GalleryStreamCard` 合并为统一的 `Unified3DRenderer` 组件。

```typescript
// 统一渲染组件接口
interface Unified3DRendererProps {
  // 模型数据
  modelUrl: string;        // 模型 URL
  streamUrl?: string;      // 流式 URL（优先使用）
  thumbnailUrl?: string;   // WebP 缩略图 URL（海报）
  cameraParams?: string;   // 保存的镜头参数
  name: string;            // 模型名称

  // 渲染模式
  mode: 'card' | 'preview' | 'hero';  // 卡片/全屏/Hero背景
  expanded: boolean;       // 是否展开全屏

  // 交互控制
  enableControls?: boolean;
  autoRotate?: boolean;
  showUI?: boolean;        // 是否显示 viewer UI
  showPoster?: boolean;    // 是否显示缩略图海报

  // 事件回调
  onReady?: () => void;
  onCameraSaved?: (data: CameraData) => void;
  onScreenshot?: (dataUrl: string) => void;
}

// 实现方案：
// 1. 始终使用 iframe 嵌入 supersplat-viewer26
// 2. 使用 URL 参数控制 viewer 行为
// 3. postMessage 双向通信
// 4. WebP 缩略图叠加在 iframe 上方，加载完成后淡出
```

**URL 参数映射表：**

| 参数 | card 模式 | preview 模式 | hero 模式 |
|------|-----------|-------------|-----------|
| `content` | streamUrl | streamUrl | streamUrl |
| `noui` | true | false | true |
| `noanim` | true | false | false |
| `autoplay` | true | true | true |
| `webgl` | 1 | 0(自动) | 1 |
| `ministats` | false | false | false |
| `camera` | 有则传 | 有则传 | 不传 |

### 2.2 模板系统架构

```
模板系统（TemplateEngine）
  ├── 场景模板（SceneTemplate）
  │   ├── 灯光预设：日景 / 夜景 / 舞台 / 艺术 / 产品
  │   ├── 背景预设：纯色黑 / 纯色白 / 渐变蓝 / HDR环境
  │   └── 相机预设：环绕 / 飞行 / 特写 / 全景 / 自定义路径
  │
  ├── 展示模板（DisplayTemplate）
  │   ├── 卡片模式：网格(2/3/4列) / 列表 / 瀑布流
  │   ├── 详情模式：全屏 / 弹框 / 分屏
  │   └── Hero模式：全屏3D背景 / 半屏视差
  │
  ├── 交互模板（InteractionTemplate）
  │   ├── 用户控制：自由漫游 / 受限轨道 / 自动导览
  │   ├── 点击反馈：聚焦 / 高亮 / 信息浮层
  │   └── 手势映射：单指旋转 / 双指缩放 / 双击重置
  │
  └── 主题模板（ThemeTemplate）
      ├── 设计令牌：色板 / 间距 / 圆角 / 字体 / 阴影
      ├── 品牌色：主色 / 辅色 / 强调色 / 背景色
      └── 动效：加载 / 悬停 / 切换 / 滚动触发
```

### 2.3 渐进加载方案

```
用户打开页面
  │
  ├── 1. 立即显示 WebP 缩略图（< 100ms）
  │     └── 从 API 获取 thumbnail_url
  │
  ├── 2. 加载 iframe（懒加载，视口内触发）
  │     └── IntersectionObserver 检测视口
  │
  ├── 3. iframe 内 viewer 启动（~500ms）
  │     ├── 创建 PlayCanvas App
  │     ├── 设置 canvas 模糊（--canvas-blur: 20px）
  │     └── 发送 viewer-loaded 消息
  │
  ├── 4. 流式加载高斯泼溅（1-5s）
  │     ├── 低 LOD 快速显示（模糊）
  │     ├── 逐步加载高 LOD
  │     └── canvas-blur: 20px → 10px → 5px → 0px
  │
  └── 5. 完全就绪
        ├── WebP 缩略图淡出（opacity 1→0, 300ms）
        ├── canvas 完全清晰
        └── 恢复保存的镜头 / 自动居中
```

### 2.4 官网首页设计

```
Hero Section（全屏）
  ├── 背景：自动旋转的 3DGS 精选作品（viewer iframe）
  ├── 标题：项目品牌 Slogan + 副标题
  ├── CTA：探索作品 / 开始创建
  └── 底部：品牌标识 + 滚动指示器

最近作品（网格 Section）
  ├── 4-6 个精选模型卡片
  ├── 每个卡片带缩略图 + 标题 + 点赞数
  └── 点击进入详情

技术展示（对比 Section）
  ├── 实时 3DGS 交互演示（嵌入 viewer）
  ├── 技术特性列表（高画质/实时/跨平台）
  └── "了解更多" 链接

模板展示（模板 Section）
  ├── 预设模板预览（灯光/背景/交互）
  ├── 点击可切换查看不同模板效果
  └── "自定义模板" 入口

底部（Footer）
  ├── 导航链接
  ├── 社交链接（GitHub/Discord）
  └── 版权声明
```

### 2.5 作品展示页设计

```
├── 顶部导航栏（sticky）
│   ├── Logo + 页面标题
│   ├── 搜索框
│   ├── 排序（最新/最热/名称）
│   ├── 分类标签（All/Scene/Character/...）
│   ├── 视图切换（网格/列表）
│   └── 模板切换（预设模板选择器）
│
├── 模型网格（主体内容）
│   ├── 响应式网格（CSS Grid）
│   ├── 每个卡片包含：
│   │   ├── WebP 缩略图（海报）
│   │   ├── iframe（hover 时显示/视口内加载）
│   │   ├── 3DGS 标签
│   │   ├── 模型名称 + 作者
│   │   └── 点赞数 + 观看数
│   └── 分页 / 无限滚动
│
└── 全屏详情（点击卡片后展开）
    ├── iframe 全屏展示（CSS position:fixed）
    ├── 顶部浮层工具栏
    │   ├── 模型名称
    │   ├── 作者信息
    │   ├── 点赞/分享/下载
    │   ├── 保存截图（save-camera → capture-thumbnail）
    │   ├── 镜头复位
    │   └── 关闭按钮
    ├── 底部浮层
    │   ├── 模板选择器（灯光/背景快捷切换）
    │   ├── 模型信息（面数/大小/格式）
    │   └── 交互提示（拖拽旋转/滚轮缩放）
    └── 遮罩层（半透明，穿透点击）
```

---

## 三、手机端详细方案

### 3.1 技术选型

```
移动端渲染方案：
  微信小程序 WebView 嵌入 supersplat-viewer26（同 Web 方案）
  └── 理由：
      1. 同一套渲染引擎，维护成本最低
      2. WebView 性能足够（WebGL2 兼容）
      3. supersplat-viewer 原生支持触摸手势
      4. 渐进加载确保低端设备也能流畅
      5. 不需要额外开发原生渲染层
```

### 3.2 移动端差异适配

```
Web → Mobile 差异映射：

┌────────────────────┬──────────────────────┐
│ Web 端             │ 移动端                  │
├────────────────────┼──────────────────────┤
│ 鼠标 hover 交互    │ 触摸点击替代            │
│ 键盘快捷键         │ 手势代替               │
│ 宽屏多列布局       │ 单列全宽卡片            │
│ 全屏展开预览       │ 全屏（SWIPE 关闭）       │
│ 精确点击按钮       │ 大按钮（>=44px）        │
│ 复杂浮层工具栏     │ 简化浮动操作栏          │
│ 桌面端 viewer UI   │ 精简移动端 UI           │
│ HDR 高色域         │ sRGB 色彩空间           │
└────────────────────┴──────────────────────┘
```

### 3.3 移动端渲染性能策略

```
设备检测 → 分级降级：

高性能设备（iPhone 15 Pro / 骁龙8 Gen3+）
  ├── 全量 splat 渲染（100%）
  ├── WebGPU 渲染器
  ├── 60fps 目标帧率
  └── 全尺寸分辨率

中端设备（iPhone 12-14 / 骁龙8 Gen1-2）
  ├── 降采样 splat（70%）
  ├── WebGL2 渲染器
  ├── 30fps 目标帧率
  └── 0.8x 分辨率缩放

低端设备（iPhone 11- / 骁龙7系列）
  ├── 降采样 splat（40%）
  ├── WebGL2 渲染器
  ├── 25fps 目标帧率
  ├── 0.6x 分辨率缩放
  └── 禁用后处理特效

检测方式：
  const deviceTier = () => {
    const gpu = renderer.info?.render?.device || 'unknown';
    if (/Adreno 7[45]0|Apple [A-Z][0-9]+/.test(gpu)) return 'high';
    if (/Mali-G|Adreno 6[0-9]{2}/.test(gpu)) return 'medium';
    return 'low';
  };
```

### 3.4 移动端触摸交互

```
触摸手势映射：

┌──────────────┬────────────────┬─────────────────────┐
│ 手势         │ 3D 场景操作    │ UI 操作              │
├──────────────┼────────────────┼─────────────────────┤
│ 单指拖动     │ 轨道旋转       │ 页面滚动（非3D区域）    │
│ 双指缩放     │ 镜头缩放       │ —                    │
│ 双指拖动     │ 平移场景       │ —                    │
│ 单击         │ 设置焦点       │ 按钮/链接点击         │
│ 双击         │ 飞行聚焦       │ —                    │
│ 长按         │ —             │ 弹出操作菜单          │
│ 上滑         │ —             │ 关闭全屏预览           │
│ 下滑         │ —             │ 刷新列表               │
└──────────────┴────────────────┴─────────────────────┘
```

### 3.5 移动端小程序页面结构

```
┌──────────────────────────────┐
│        首页（推荐）           │
│  ┌── 精选 Banner（3D背景）──┐ │
│  │  自动旋转模型展示         │ │
│  └──────────────────────────┘ │
│  ┌── 分类快捷入口 ──────────┐ │
│  │  [全部][场景][角色][物体]  │ │
│  └──────────────────────────┘ │
│  ┌── 最近作品 ──────────────┐ │
│  │  卡片列表（图片+标题）     │ │
│  │  点击 → 全屏 3D 预览      │ │
│  └──────────────────────────┘ │
└──────────────────────────────┘

┌──────────────────────────────┐
│        分类页                  │
│  ┌── 顶部导航 ─────────────┐ │
│  │  分类 Tabs（横向滚动）    │ │
│  └──────────────────────────┘ │
│  ┌── 作品列表 ─────────────┐ │
│  │  瀑布流 / 列表           │ │
│  │  每个卡片含缩略图+标题    │ │
│  │  点击 → 全屏 3D 预览     │ │
│  │  上拉加载更多            │ │
│  └──────────────────────────┘ │
└──────────────────────────────┘

┌──────────────────────────────┐
│        3D 全屏预览            │
│  ┌── 3D Viewer (全屏) ─────┐ │
│  │  iframe 嵌入 viewer      │ │
│  │  手势：旋转/缩放/平移    │ │
│  └──────────────────────────┘ │
│  ┌── 底部操作栏 ───────────┐ │
│  │  模型名称 | 作者         │ │
│  │  [点赞] [分享] [截图]    │ │
│  │  [模板切换] [关闭]       │ │
│  └──────────────────────────┘ │
└──────────────────────────────┘
```

---

## 四、组件开发任务清单（P0→P4）

### P0：基础设施（3天）

| ID | 任务 | 输出 | 工时 |
|----|------|------|------|
| CORE-01 | 创建 `Unified3DRenderer` 组件 | 组件文件 | 4h |
| CORE-02 | 统一 URL 参数映射（card/preview/hero 模式） | 配置表 | 2h |
| CORE-03 | iframe 加载器 + IntersectionObserver 懒加载 | Hook | 3h |
| CORE-04 | 统一 postMessage 协议层（通信管理器） | 模块 | 3h |
| CORE-05 | 渐进加载：WebP 海报 + canvas-blur 淡出 | 样式+逻辑 | 3h |

### P1：模板引擎（5天）

| ID | 任务 | 输出 | 工时 |
|----|------|------|------|
| TPL-01 | 模板数据结构定义 + 存储 Schema | 类型+数据库 | 2h |
| TPL-02 | 场景模板：灯光预置模块 | 组件 | 4h |
| TPL-03 | 场景模板：背景预置模块（纯色/渐变/HDR） | 组件 | 3h |
| TPL-04 | 场景模板：相机路径预置（环绕/飞行） | 组件+viewer 命令 | 4h |
| TPL-05 | 展示模板：网格/列表/瀑布流布局 | 组件 | 4h |
| TPL-06 | 主题模板：设计令牌系统 + 品牌色 | CSS变量+主题 | 3h |
| TPL-07 | 模板选择器 UI（浮层/下拉） | 组件 | 3h |
| TPL-08 | 模板保存/加载 API | 后端接口 | 3h |

### P2：官网页面（5天）

| ID | 任务 | 输出 | 工时 |
|----|------|------|------|
| SITE-01 | Hero Section：全屏 3D 背景 + 动态渲染 | 组件 | 4h |
| SITE-02 | 模型网格：响应式卡片布局 | 组件 | 4h |
| SITE-03 | 详情全屏预览：展开/关闭 + 浮层工具栏 | 组件 | 6h |
| SITE-04 | 分类筛选 + 搜索 + 排序 | 组件 | 3h |
| SITE-05 | 模板选择器集成到预览界面 | 组件 | 3h |
| SITE-06 | 点赞/分享/下载 功能 | 组件+API | 4h |
| SITE-07 | 截图保存（含镜头坐标） | 组件+API | 4h |
| SITE-08 | 官网首页完整页面 | 页面 | 6h |

### P3：手机端（4天）

| ID | 任务 | 输出 | 工时 |
|----|------|------|------|
| MOB-01 | 移动端自适应布局（响应式断点） | 样式 | 3h |
| MOB-02 | 移动端触摸手势适配 | Hook | 4h |
| MOB-03 | 设备性能检测 + 分级降级 | 模块 | 3h |
| MOB-04 | 移动端全屏预览（SWIPE关闭） | 组件 | 4h |
| MOB-05 | 移动端简化 UI（大按钮/精简浮层） | 组件 | 3h |
| MOB-06 | 微信小程序 WebView 封装 | 小程序页面 | 4h |
| MOB-07 | 移动端性能优化（splat 降采样/分辨率缩放） | viewer 参数 | 3h |

### P4：高级功能（5天）

| ID | 任务 | 输出 | 工时 |
|----|------|------|------|
| ADV-01 | 自动导览模式（相机路径动画） | viewer 命令 | 4h |
| ADV-02 | 模型对比（分屏对比两个模型） | 组件 | 4h |
| ADV-03 | 场景标注/热区（点击显示信息） | 组件+viewer 命令 | 4h |
| ADV-04 | 社交分享（生成分享卡片 + URL） | 功能 | 3h |
| ADV-05 | 离线缓存（Service Worker） | 配置 | 3h |
| ADV-06 | 性能监控（FPS/内存/加载时间） | 工具 | 2h |
| ADV-07 | 数据统计（浏览/点赞/分享计数） | 后端 API | 3h |

---

## 五、技术实现细节

### 5.1 统一渲染适配层

```typescript
// src/web-frontend/src/components/3d/Unified3DRenderer.tsx

// 渲染模式
type RenderMode = 'card' | 'preview' | 'hero';

// 模板配置
interface TemplateConfig {
  // 场景模板
  scene: {
    lighting: 'daylight' | 'night' | 'studio' | 'art' | 'product';
    background: 'black' | 'white' | 'gradient-blue' | 'hdr-environment';
    camera: {
      mode: 'orbit' | 'fly' | 'closeup' | 'panoramic' | 'path';
      autoRotate: boolean;
      autoRotateSpeed: number;
    };
  };
  // 展示模板
  display: {
    layout: 'grid-2' | 'grid-3' | 'grid-4' | 'list' | 'masonry';
    cardStyle: 'minimal' | 'detailed' | 'featured';
  };
  // 主题令牌
  theme: {
    colors: {
      primary: string;
      accent: string;
      background: string;
      surface: string;
      text: string;
    };
    spacing: number;
    borderRadius: number;
  };
}

// 统一渲染器
const Unified3DRenderer: React.FC<Unified3DRendererProps> = ({
  modelUrl, streamUrl, thumbnailUrl, cameraParams,
  name, mode, expanded,
  enableControls, autoRotate, showUI, showPoster,
  onReady, onCameraSaved, onScreenshot,
}) => {
  // 1. 构建 viewer URL（根据模式选择参数）
  const viewerUrl = buildViewerUrl(streamUrl || modelUrl, {
    mode, cameraParams, autoRotate, showUI,
  });

  // 2. 海报缩略图（加载中显示，完成淡出）
  const [isViewerReady, setIsViewerReady] = useState(false);

  // 3. iframe ref + postMessage 通信
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const cameraManager = useCameraManager(iframeRef, cameraParams);

  // 4. 渐进渲染
  const progressiveBlur = useProgressiveBlur(isViewerReady);

  return (
    <div className={`u3d-renderer u3d-${mode} ${expanded ? 'u3d-expanded' : ''}`}>
      {/* 海报缩略图（iframe 上方叠加） */}
      {showPoster && thumbnailUrl && !isViewerReady && (
        <div className="u3d-poster" style={{
          backgroundImage: `url(${thumbnailUrl})`,
          opacity: isViewerReady ? 0 : 1,
          transition: 'opacity 0.3s ease',
        }} />
      )}

      {/* 3D viewer iframe */}
      <iframe
        ref={iframeRef}
        src={viewerUrl}
        className="u3d-iframe"
        style={{
          filter: `blur(${progressiveBlur}px)`,
          transition: 'filter 0.5s ease',
        }}
      />

      {/* 叠加 UI 层 */}
      {mode === 'preview' && expanded && (
        <PreviewToolbar
          modelName={name}
          onSaveScreenshot={() => cameraManager.requestScreenshot()}
          onResetCamera={() => cameraManager.resetCamera()}
          onClose={() => closePreview()}
        />
      )}
    </div>
  );
};
```

### 5.2 postMessage 通信协议

```typescript
// src/web-frontend/src/hooks/useCameraManager.ts

interface CameraData {
  p: [number, number, number];  // position
  a: [number, number, number];  // angles
  d: number;                    // distance
  f: number;                    // fov
  ap?: boolean;                 // animation paused
  at?: number;                  // animation time
  cm?: string;                  // camera mode
}

const useCameraManager = (
  iframeRef: RefObject<HTMLIFrameElement>,
  initialCamera?: string
) => {
  const camRef = useRef<string | null>(initialCamera || null);

  // 发送命令到 viewer
  const sendCommand = useCallback((cmd: string) => {
    iframeRef.current?.contentWindow?.postMessage(cmd, '*');
  }, [iframeRef]);

  const sendJSONCommand = useCallback((cmd: string, params?: any) => {
    const msg = params
      ? JSON.stringify({ command: cmd, params })
      : JSON.stringify({ command: cmd });
    iframeRef.current?.contentWindow?.postMessage(msg, '*');
  }, [iframeRef]);

  // 保存相机
  const saveCamera = useCallback(() => {
    return new Promise<CameraData>((resolve) => {
      const handler = (e: MessageEvent) => {
        if (typeof e.data === 'string' && e.data.startsWith('camera-saved:')) {
          window.removeEventListener('message', handler);
          resolve(JSON.parse(e.data.slice('camera-saved:'.length)));
        }
      };
      window.addEventListener('message', handler);
      sendJSONCommand('save-camera');
      // 5s 超时
      setTimeout(() => {
        window.removeEventListener('message', handler);
        resolve(null!);
      }, 5000);
    });
  }, [sendJSONCommand]);

  // 恢复相机
  const restoreCamera = useCallback((camStr: string) => {
    sendCommand('restore-camera:' + camStr);
  }, [sendCommand]);

  // 截图
  const captureScreenshot = useCallback(() => {
    return new Promise<string>((resolve) => {
      const handler = (e: MessageEvent) => {
        if (typeof e.data === 'string' && e.data.startsWith('thumbnail-data:')) {
          window.removeEventListener('message', handler);
          resolve(e.data.slice('thumbnail-data:'.length));
        }
      };
      window.addEventListener('message', handler);
      sendCommand('capture-thumbnail');
      // 10s 超时
      setTimeout(() => {
        window.removeEventListener('message', handler);
        resolve('');
      }, 10000);
    });
  }, [sendCommand]);

  // 一键保存（相机 + 截图）
  const saveCameraAndScreenshot = useCallback(async () => {
    const cameraData = await saveCamera();
    if (!cameraData) return null;
    await new Promise(r => setTimeout(r, 500)); // 等待渲染
    const dataUrl = await captureScreenshot();
    return { cameraData, dataUrl };
  }, [saveCamera, captureScreenshot]);

  // 监听 viewer 就绪
  useEffect(() => {
    const handler = (e: MessageEvent) => {
      if (e.data === 'viewer-loaded') {
        // 初始加载恢复相机或居中
        if (camRef.current) {
          sendCommand('restore-camera:' + camRef.current);
        } else {
          sendCommand('frame-retry');
        }
      }
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, [sendCommand]);

  return {
    saveCamera,
    restoreCamera,
    captureScreenshot,
    saveCameraAndScreenshot,
    camRef,
  };
};
```

### 5.3 模板引擎核心

```typescript
// src/web-frontend/src/components/template/TemplateEngine.ts

// 预设模板注册表
const TEMPLATE_REGISTRY: Record<string, TemplateConfig> = {
  // === 灯光预设 ===
  'lighting-daylight': {
    scene: {
      lighting: 'daylight',
      background: 'hdr-environment',
      camera: { mode: 'orbit', autoRotate: true, autoRotateSpeed: 0.5 },
    },
    display: { layout: 'grid-3', cardStyle: 'minimal' },
    theme: defaultTheme,
  },
  'lighting-night': {
    scene: {
      lighting: 'night',
      background: 'black',
      camera: { mode: 'orbit', autoRotate: true, autoRotateSpeed: 0.3 },
    },
    display: { layout: 'grid-3', cardStyle: 'minimal' },
    theme: { ...defaultTheme, colors: { ...defaultTheme.colors, background: '#050510' } },
  },
  'lighting-studio': {
    scene: {
      lighting: 'studio',
      background: 'gradient-blue',
      camera: { mode: 'closeup', autoRotate: true, autoRotateSpeed: 0.8 },
    },
    display: { layout: 'grid-2', cardStyle: 'featured' },
    theme: defaultTheme,
  },

  // === 展示预设 ===
  'display-grid-minimal': {
    scene: defaultScene,
    display: { layout: 'grid-4', cardStyle: 'minimal' },
    theme: defaultTheme,
  },
  'display-masonry': {
    scene: defaultScene,
    display: { layout: 'masonry', cardStyle: 'detailed' },
    theme: defaultTheme,
  },
  'display-featured': {
    scene: defaultScene,
    display: { layout: 'grid-2', cardStyle: 'featured' },
    theme: defaultTheme,
  },
};

// 模板应用函数
const applyTemplate = (
  root: HTMLElement,
  template: TemplateConfig,
) => {
  // 1. 应用主题令牌（CSS 变量）
  const { colors, spacing, borderRadius } = template.theme;
  Object.entries(colors).forEach(([key, value]) => {
    root.style.setProperty(`--u3d-${key}`, value);
  });
  root.style.setProperty('--u3d-spacing', `${spacing}px`);
  root.style.setProperty('--u3d-radius', `${borderRadius}px`);

  // 2. 应用展示布局（CSS class）
  root.className = root.className
    .replace(/u3d-layout-\w+/g, '')
    .trim();
  root.classList.add(`u3d-layout-${template.display.layout}`);

  // 3. 场景模板通过 viewer URL 参数传递
  // （viewer 端通过 URL 参数解析灯光/背景设置）
  return buildSceneParams(template.scene);
};

// 场景参数 → viewer URL 参数
const buildSceneParams = (scene: SceneTemplate): string => {
  const params = new URLSearchParams();
  // 灯光：通过 settings.json 或自定义参数
  params.set('settings', `/app/supersplat-viewer26/settings-${scene.lighting}.json`);
  // 背景：通过 skybox URL 或颜色参数
  if (scene.background.startsWith('hdr-')) {
    params.set('skybox', `/app/hdr/${scene.background.replace('hdr-', '')}.hdr`);
  } else {
    params.set('bgcolor', scene.background);
  }
  // 相机：通过 autoplay + camera 参数
  if (scene.camera.autoRotate) {
    params.set('autoplay', '1');
  } else {
    params.set('noanim', '1');
  }
  return params.toString();
};
```

### 5.4 移动端性能降级

```typescript
// src/web-frontend/src/utils/deviceDetect.ts

export type DeviceTier = 'high' | 'medium' | 'low';

export const detectDeviceTier = (): DeviceTier => {
  // Canvas 渲染器检测
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2');
  if (!gl) return 'low';
  const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = debugInfo
    ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL)
    : '';

  // GPU 分级
  if (/RTX|RX 7[0-9]00|Apple M[2-4]|Adreno 7[45]0/.test(renderer)) return 'high';
  if (/GTX|RX 5-6000|Apple A1[4-8]|Adreno 6[0-9]{2}|Mali-G[7-9]/.test(renderer)) return 'medium';
  return 'low';
};

// 根据设备级别生成 viewer URL 参数
export const getDeviceViewerParams = (tier: DeviceTier): string => {
  const params: Record<string, string> = {};
  switch (tier) {
    case 'low':
      params.budget = '1';    // 100万 splat 预算
      params.webgl = '1';     // 强制 WebGL
      params.nofx = '1';      // 禁用后处理
      break;
    case 'medium':
      params.budget = '3';    // 300万 splat 预算
      params.webgl = '1';     // 强制 WebGL
      break;
    case 'high':
      params.budget = '6';    // 600万 splat 预算
      // 使用默认 WebGPU
      break;
  }
  return new URLSearchParams(params).toString();
};
```

---

## 六、后端 API 扩展

### 6.1 模板 API

```
POST   /api/v1/templates              → 创建模板
GET    /api/v1/templates               → 获取模板列表
GET    /api/v1/templates/:id           → 获取模板详情
PUT    /api/v1/templates/:id           → 更新模板
DELETE /api/v1/templates/:id           → 删除模板

模板 Schema:
{
  id: string;
  name: string;
  type: 'scene' | 'display' | 'interaction' | 'theme';
  config: TemplateConfig;  // JSON 配置
  thumbnail_url: string;   // 预览图
  is_public: boolean;      // 是否公开
  user_id: string;         // 创建者
  created_at: string;
  updated_at: string;
}
```

### 6.2 统计 API

```
POST  /api/v1/models/:id/like      → 点赞/取消
GET   /api/v1/models/:id/stats     → 获取统计（浏览/点赞/分享数）
POST  /api/v1/models/:id/share     → 记录分享
```

### 6.3 场景设置文件

```
预设 settings JSON 文件清单：

backend/static/supersplat-viewer26/
  settings-daylight.json    → 日景（暖色光线、柔和阴影）
  settings-night.json       → 夜景（冷色光线、强对比）
  settings-studio.json      → 影棚（多角度补光、纯色背景）
  settings-art.json         → 艺术（高饱和、戏剧光效）
  settings-product.json     → 产品（亮白背景、均匀光照）
```

---

## 七、时间规划

```
Week 1-2（P0 基础设施）
  ├── Unified3DRenderer 组件开发
  ├── 统一 postMessage 协议
  └── 渐进加载方案

Week 3-4（P1 模板引擎）
  ├── 模板数据结构 + API
  ├── 灯光/背景/相机预设
  ├── 展示布局模板
  └── 主题令牌系统

Week 5-6（P2 官网页面）
  ├── Hero Section + 模型网格
  ├── 全屏预览 + 工具栏
  ├── 分类/搜索/排序
  └── 截图保存 + 模板选择器

Week 7-8（P3 手机端）
  ├── 响应式布局
  ├── 触摸手势适配
  ├── 性能降级策略
  └── 微信小程序封装

Week 9-10（P4 高级功能）
  ├── 自动导览
  ├── 模型对比
  ├── 社交分享
  └── 性能监控
```

---

## 八、项目文件结构

```
src/web-frontend/src/
├── components/
│   ├── 3d/
│   │   ├── Unified3DRenderer.tsx    ← 新（统一渲染器）
│   │   ├── Unified3DRenderer.css    ← 新
│   │   └── ...
│   ├── template/
│   │   ├── TemplateEngine.ts        ← 新（模板引擎核心）
│   │   ├── TemplateSelector.tsx     ← 新（模板选择器 UI）
│   │   ├── LightPresets.ts          ← 新（灯光预设数据）
│   │   ├── BackgroundPresets.ts     ← 新（背景预设数据）
│   │   ├── CameraPresets.ts         ← 新（相机预设数据）
│   │   └── ThemePresets.ts          ← 新（主题预设数据）
│   └── preview/
│       ├── PreviewToolbar.tsx       ← 新（预览工具栏）
│       └── PreviewToolbar.css       ← 新
├── hooks/
│   ├── useCameraManager.ts          ← 新（相机管理 Hook）
│   ├── useProgressiveBlur.ts        ← 新（渐进渲染 Hook）
│   ├── useDeviceDetect.ts           ← 新（设备检测 Hook）
│   └── useViewportObserver.ts       ← 新（视口观察 Hook）
├── utils/
│   ├── deviceDetect.ts              ← 新（设备分级工具）
│   ├── viewerUrl.ts                 ← 新（viewer URL 构建）
│   └── templateUtils.ts             ← 新（模板工具函数）
├── pages/
│   ├── Home/
│   │   ├── HomePage.tsx             ← 重写（新官网首页）
│   │   └── HomePage.css             ← 重写
│   ├── Gallery/
│   │   ├── GalleryPage.tsx          ← 重写（统一画廊）
│   │   └── GalleryPage.css          ← 重写
│   └── SuperSplat/
│       └── ...                      ← 保留（或合并到 Gallery）
└── types/
    └── template.ts                  ← 新（模板类型定义）

backend/static/supersplat-viewer26/
├── settings-daylight.json           ← 新
├── settings-night.json              ← 新
├── settings-studio.json             ← 新
├── settings-art.json                ← 新
└── settings-product.json            ← 新

backend/app/api/v1/
├── templates.py                     ← 新（模板 CRUD API）
└── stats.py                         ← 新（统计 API）
```

---

## 九、风险与缓解

| 风险 | 概率 | 影响 | 缓解措施 |
|------|------|------|---------|
| WebGPU 在低端设备不支持 | 高 | 中 | WebGL2 自动回退，已有降级方案 |
| iframe 跨域通信受限 | 低 | 高 | 同域名部署 viewer + 严格 postMessage origin 校验 |
| 模板数据兼容性 | 中 | 中 | 版本化模板 Schema + 向前兼容 |
| 移动端 WebView WebGL 限制 | 中 | 高 | 微信小程序使用同层渲染 + 设备分级降级 |
| 大模型加载超时 | 中 | 中 | 超时提示 + 降级显示缩略图 |
| 频繁保存截图的 API 压力 | 低 | 低 | 客户端限流（5s 冷却）+ 图片压缩 |
