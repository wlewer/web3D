# 手机端 3DGS 渲染 App 技术方案 v2.0

> 撰写日期: 2026-07-16
> 版本更新: v1.0 → v2.0 (新增 uni-app + web-view 方案完整对比)
> 状态: 可落地执行，两种方案均已论证
> 核心目标: 将现有 6 引擎 3DGS 渲染能力完整迁移至 iOS/Android 原生 App，支持 AR 预览，为 4DGS 演进预留能力

---

## 一、方案概述：两种可行的架构路径

经过充分论证，存在两条技术路径都能达成目标，且都** 100% 复用现有 6 引擎渲染代码**：

```
                        同一套 Web 3DGS 渲染代码 (不变)
                                    │
              ┌─────────────────────┴─────────────────────┐
              │                                           │
    ┌─────────┴─────────┐                   ┌─────────────┴─────────────┐
    │ 路径 A: Capacitor  │                   │ 路径 B: uni-app + web-view│
    │  (原生壳 + WebView)│                   │ (uni-app容器 + web-view)  │
    └───────────────────┘                   └───────────────────────────┘
```

**两条路径的共同基础**：3DGS 渲染跑在**系统 WebView** 中（非 renderjs），WebGPU 可用性跟随系统浏览器，6 引擎全部复用。

**核心区别**：谁来做 App 的"外壳"——是轻量级原生壳 (Capacitor)，还是 uni-app 跨平台框架。

| 事实 | 含义 |
|:---|:---|
| EngineManager 已有 6 引擎自动路由 | 不需要重新实现引擎选择逻辑 |
| supersplat-viewer26 已集成 PlayCanvas WebGPU | 不需要重新实现 3DGS 渲染器 |
| formatDetector 支持 9 种格式 | 不需要重新实现格式检测 |
| 后端 API 完全成熟 (FastAPI + Node) | 不需要改动任何后端代码 |
| 设备分级 (high/medium/low) 已就绪 | App 端只需增强原生设备检测 |
| Spark/Visionary/Forge 引擎已在代码库中 | web-view 内直接引用，零适配 |

---

## 二、两条路径的架构对比

### 路径 A: Capacitor + WebView

```
┌─────────────────────────────────────────────────────────────┐
│                     Capacitor Native Shell                   │
│  ┌─────────────────────────────────────────────────────────┐│
│  │              WebView (系统浏览器引擎)                      ││
│  │  ┌───────────────────────────────────────────────────┐  ││
│  │  │         EngineManager (6引擎自动路由)               │  ││
│  │  │  WebGPU: playcanvas/spark/visionary               │  ││
│  │  │  WebGL2: spark/threepipe/mkkellogg               │  ││
│  │  │  全部复用: 主题/i18n/手势/UI/后处理/设置            │  ││
│  │  └───────────────────────────────────────────────────┘  ││
│  └─────────────────────────────────────────────────────────┘│
│                    ↕ Capacitor Native Bridge ↕               │
│  ┌─────────────────────────────────────────────────────────┐│
│  │  📷 AR (ARCore/ARKit)  📱 设备信息  📂 文件系统  🔗 深度链接││
│  └─────────────────────────────────────────────────────────┘│
└─────────────────────────────────────────────────────────────┘
         ↓ 编译打包 ↓
    Android APK/AAB     iOS IPA
```

### 路径 B: uni-app 容器 + web-view

```
┌─────────────────────────────────────────────────────────────┐
│                     uni-app 应用容器                          │
│  ┌─────────────────────────────────────────────────────────┐│
│  │  uni-app 原生层 (Vue 页面框架)                            ││
│  │  ├── 首页/发现/个人中心 (uni-app 页面)                     ││
│  │  ├── 导航栏/TabBar (原生UI)                              ││
│  │  ├── 设置/关于/帮助 (uni-app 页面)                        ││
│  │  └── 原生能力调用 (相机/相册/推送/分享)                    ││
│  └─────────────────────────────────────────────────────────┘│
│                         ↕ uni.postMessage / evalJs ↕         │
│  ┌─────────────────────────────────────────────────────────┐│
│  │              <web-view> (系统 WebView)                    ││
│  │  ┌───────────────────────────────────────────────────┐  ││
│  │  │         EngineManager (6引擎自动路由)               │  ││
│  │  │  WebGPU: playcanvas/spark/visionary               │  ││
│  │  │  WebGL2: spark/threepipe/mkkellogg               │  ││
│  │  │  全部复用: 主题/i18n/手势/UI/后处理/设置            │  ││
│  │  └───────────────────────────────────────────────────┘  ││
│  └─────────────────────────────────────────────────────────┘│
│                         ↕ uni.requireNativePlugin ↕          │
│  ┌─────────────────────────────────────────────────────────┐│
│  │  📷 AR (需自建原生插件)  📂 文件系统 (uni API)  🔗 深度链接││
│  └─────────────────────────────────────────────────────────┘│
└─────────────────────────────────────────────────────────────┘
         ↓ HBuilderX 编译打包 ↓
    Android APK/AAB     iOS IPA     鸿蒙 APP
```

### 核心共同点：系统 WebView 是关键

```
两条路径的渲染层完全一致:

  uni-app <web-view> 使用的 WebView  =  系统 WebView
  Capacitor WebView 使用的 WebView   =  系统 WebView

  → 同一个 Android 手机上，两者打开的是同一个 System WebView
  → WebGPU 是否可用，取决于手机系统，不取决于框架选择
  → 渲染性能理论上完全相同

这与之前的 renderjs 方案有本质区别:
  renderjs → 运行在 uni-app 内置 JS 引擎 (版本受 HBuilderX 控制)
  web-view → 运行在系统 WebView (版本跟随操作系统)
```

---

## 三、全维度对比：Capacitor vs uni-app + web-view

### 3.1 核心差异速览

| 对比维度 | Capacitor + WebView | uni-app + web-view | 胜出 |
|:---|:---|:---|:--:|
| **3DGS 渲染力** | 95%+ (系统 WebView) | 95%+ (系统 WebView) | 🟰 平手 |
| **WebGPU 可用性** | 跟随系统 WebView | 跟随系统 WebView | 🟰 平手 |
| **6引擎代码复用** | 100% (原样加载) | 100% (web-view 加载) | 🟰 平手 |
| **iOS WKWebView 一致性** | 原生透传 | 原生透传 | 🟰 平手 |
| **ARCore/ARKit AR** | ⭐⭐⭐⭐⭐ 官方插件 | ⭐⭐ 需自建原生插件 | Capacitor |
| **WebXR** | ✅ WebView 原生透传 | ⚠️ uni-app 层可能拦截 | Capacitor |
| **原生文件系统** | ⭐⭐⭐⭐⭐ Capacitor Filesystem | ⭐⭐⭐ uni API (受限) | Capacitor |
| **包体积增量** | +3-5MB | +8-12MB (uni运行时) | Capacitor |
| **团队技术栈** | TypeScript/React ✅ | Vue.js ❌ (需学习) | Capacitor |
| **鸿蒙 Next 支持** | ⚠️ 社区适配中 | ✅ 官方支持 | uni-app |
| **小程序能力** | ❌ 需单独维护 | ✅ 一套代码多端 | uni-app |
| **热更新** | ✅ Web内容零审批更新 | ✅ wgt资源包热更新 | 🟰 平手 |
| **App Store 审核** | ✅ Apple 认可 | ⚠️ 偶尔因"壳应用"被拒 | Capacitor |
| **调试体验** | Chrome DevTools 直连 | HBuilderX 调试 + Chrome | Capacitor |
| **国际化生态** | 全球开源社区 | 国内社区为主 | Capacitor |
| **国内生态** | 社区规模较小 | 社区庞大，中文资料丰富 | uni-app |
| **初始开发工期** | 4周 | 5-6周 (含Vue学习) | Capacitor |

### 3.2 关键差异深度分析

#### 差异 #1: AR — 这是最大的分水岭

```
Capacitor AR 实现路径:
  npm install @capacitor-community/google-ar
  → capacitor.config.ts 3行配置
  → Android: ARCore 原生会话
  → iOS: ARKit 原生会话
  → 1-2天集成完成
  → 代码量: ~300行 Kotlin + ~300行 Swift (已有社区插件)
  
uni-app + web-view AR 实现路径:
  步骤1: 创建 uni-app 原生插件 (uni.requireNativePlugin)
          ├── Android: 编写 ARCore 原生模块 (.aar)
          │   - 打开相机 → ARCore Session → 平面检测
          │   - 这个相机会覆盖在 web-view 上层
          │   - 需要处理 web-view 与 AR 相机视图的叠加
          └── iOS: 编写 ARKit 原生模块 (.framework)
              - 同上，WKWebView + ARSCNView 叠加
  步骤2: JS ↔ 原生通信
          ├── uni-app 页面 → 原生插件 (调用 AR 方法)
          ├── 原生插件 → web-view (通过 evalJs 注入)
          └── web-view → uni-app (通过 uni.postMessage)
  步骤3: 相机姿态同步
          ├── ARKit/ARCore 每帧回调 → 提取 camera pose
          └── evalJs → web-view 中 Three.js 相机更新
          
  代码量: ~800行 Kotlin + ~800行 Swift + ~200行 JS 桥接
  工期: 3-4周 (自行开发 + 调试)
  维护: 需持续跟进 ARCore/ARKit SDK 更新
```

**结论**: AR 是 Capacitor 的显著优势。如果 AR 是核心功能，Capacitor 更优。如果 AR 是"锦上添花"（非必需），uni-app 也可行。

#### 差异 #2: 团队技术栈 — React vs Vue

```diff
你们的现有代码:                  uni-app 的要求:
─────────────────               ─────────────────
+ TypeScript 100%               + Vue 3 Options API / Composition API
+ React 18 + JSX                + .vue 单文件组件 (SFC)
+ 327 个 .ts/.tsx 文件           + 需要新建 uni-app 页面层

实际影响:
- uni-app 容器层需要写 Vue 代码，但仅限于 App 框架页面
  (首页、TabBar、设置、关于等 ~5-8个页面)
- web-view 内的 3D 渲染代码仍然是 React + TS，完全不变
- 所以只需要学 Vue 做"壳"，不需要用 Vue 重写渲染层

工作量估算:
- 学习 Vue 3 基础: 1-2天
- 编写 uni-app 容器页面 (5-8个): 3-5天
- 搭建 web-view 通信桥: 2-3天
- 总计: ~1.5周额外投入
```

**结论**: 技术栈不匹配会增加约 1.5 周的学习和开发成本，但因为渲染层完全在 web-view 中运行（React 不变），这个成本是一次性的且可控。

#### 差异 #3: 鸿蒙支持 — uni-app 的独特优势

```
Capacitor 在鸿蒙 Next 上:
  → 官方未宣布支持
  → 社区有适配方案 (2026年初已验证)
  → 需要 ArchTS 重写原生插件层 (~1-2周额外工作)
  → 风险: 依赖于社区维护，无官方承诺

uni-app 在鸿蒙 Next 上:
  → 官方一级支持 (DCloud 与华为深度合作)
  → HBuilderX 直接编译出鸿蒙 App
  → web-view 组件在鸿蒙上可用
  → 风险: 低
```

**如果鸿蒙是既定目标**: uni-app 明显更优。

#### 差异 #4: WebView 通信机制

```
Capacitor Bridge (JS ↔ Native):
  WebView JS                  原生层
  ─────────                   ──────
  CapacitorAPI.call()  ───→   Plugin.execute()
  Plugin.resolve()     ←───   call.resolve()
  
  特点: 双向异步，类型安全，支持 Promise
  延迟: < 1ms (同进程)
  
uni-app web-view 通信:
  uni-app 页面                web-view 内 H5
  ────────────                ─────────────
  @message 事件       ←───   uni.postMessage({data})
  evalJs(scriptStr)   ───→   全局函数调用
  
  特点: 
  - web→uni: postMessage 触发 @message (特定时机, 非实时)
  - uni→web: evalJs 注入 JS 字符串 (无类型检查)
  - 高频通信 (如 AR 每帧姿态) 有性能隐患
  - 不适合实时双向流式通信
  
  实际影响:
  - 模型选择/切换/设置: ✅ 足够
  - AR 相机姿态实时同步 (60fps): ⚠️ 可能掉帧
  - 加载进度回调: ✅ 足够
```

**结论**: 对于大多数场景（模型切换、设置、进度回调），uni-app 的 web-view 通信足够。但如果需要高频实时通信（如 AR 每帧姿态同步），Capacitor Bridge 更可靠。

### 3.3 综合评分

```
                     Capacitor    uni-app+web-view   说明
                     ────────     ────────────────   ────
3DGS 渲染力 (WebGPU)  9.5/10        9.5/10           🟰 相同 (都走系统WebView)
3DGS 渲染力 (WebGL2)  9.0/10        9.0/10           🟰 相同
AR 能力               9.0/10        4.0/10           -5.0 (无官方AR插件)
代码复用             10.0/10       10.0/10           🟰 相同 (web-view全复用)
初始工期              9.0/10        7.5/10           -1.5 (Vue学习+AR自建)
维护成本              9.0/10        7.0/10           -2.0 (双技术栈+AR维护)
WebView 质量          9.5/10        9.5/10           🟰 相同
包体积                9.0/10        7.0/10           -2.0 (uni运行时)
团队匹配             10.0/10        6.0/10           -4.0 (React→Vue)
鸿蒙支持              3.0/10        9.0/10           +6.0 (uni-app原生支持)
小程序复用            0.0/10        8.0/10           +8.0 (但你们已有小程序)
App Store审核         9.0/10        7.0/10           -2.0 (偶尔被拒)
国内生态              6.0/10        9.0/10           +3.0 (中文资料丰富)
国际化生态            9.0/10        5.0/10           -4.0 (资料以中文为主)
──────────────────────────────────────────────────
总分                 92.0/100      82.5/100         差距: 9.5分
                     
无AR需求总分          91.0/100      86.0/100         差距: 5.0分
有鸿蒙需求总分        90.0/100      88.5/100         差距: 1.5分
```

### 3.4 决策矩阵

```
                    选 Capacitor                选 uni-app + web-view
                    ────────────                ─────────────────────
核心理由:      AR 是核心功能                  鸿蒙是既定目标
               团队已是 React 专家             需要最高国内生态兼容
               极致性能/审核/调试体验          可接受 AR 延迟或非必需

适用场景:      3DGS + AR 是核心卖点           3DGS 展示为主，AR 为辅
               已有 React 技术栈              已有 uni-app/Vue 开发经验
               需要上架 App Store             需要鸿蒙多端覆盖
               追求最小包体积                  国内应用商店分发为主

不适用场景:    需要鸿蒙一级支持                需要原生 AR 顶级体验
               团队想用 Vue                    需要最小包体积
               需要国内中文文档                 需要国际用户
```



---

## 四、分阶段执行计划

### 4.1 两个路径的共享工作 (Week 1-2, 两条路径都必须做)

无论选哪条路径，以下工作完全相同：

```
共享任务 (W1-W2):
├── WebView 内渲染适配
│   ├── 触摸手势优化 (双指缩放/旋转/平移)
│   ├── 移动端 viewport + safe area 适配
│   ├── LOD 预算调整为移动端友好值
│   │   现有: high=6M, medium=3M, low=1M splats
│   │   移动端: high=3M, medium=1.5M, low=0.5M splats
│   ├── 响应式 UI (ViewerControls 小屏幕适配)
│   └── 加载中/错误状态移动端优化
│
├── 后端 API (零改动, 确认兼容)
│   ├── 模型列表 API 分页适配
│   ├── 渐进式加载 API 确认
│   └── CORS 配置确认
│
└── 测试
    ├── Chrome DevTools 移动端模拟测试
    ├── Safari Web Inspector iOS 模拟测试
    └── 5台真机 WebView 兼容性测试
```

### 4.2 路径 A: Capacitor 专属工作 (Week 3-4)

```
W3: Capacitor 项目 + AR 插件
├── capacitor-app 项目初始化
├── capacitor.config.ts 配置
├── Android/iOS 原生壳生成
├── AR 插件集成 (ARCore + ARKit)
│   npm install @capacitor-community/google-ar
│   → 1-2天完成
└── 原生文件系统 + 深度链接

W4: 打包 + 测试 + 上架
├── Android 签名 + Release 构建
├── iOS 证书 + Archive 构建
├── 5台真机完整测试
└── TestFlight/内部测试上架

工期: 4周 | 新增代码: ~1,600行
```

### 4.3 路径 B: uni-app + web-view 专属工作 (Week 3-5)

```
W3: uni-app 容器开发
├── HBuilderX 项目初始化
├── pages.json 页面路由配置
│   └── 首页 / 发现 / 个人中心 / 设置 / 关于
├── TabBar 导航栏
├── uni-app 页面开发 (Vue 3)
│   ├── pages/index/index.vue (模型列表)
│   ├── pages/viewer/viewer.vue (web-view 容器)
│   ├── pages/discover/discover.vue (发现页)
│   ├── pages/profile/profile.vue (个人中心)
│   ├── pages/settings/settings.vue (设置)
│   └── pages/about/about.vue (关于)
└── web-view 通信桥搭建

W4: web-view 集成 + AR (可选)
├── web-view 加载 3DGS 渲染页面
├── JS ↔ uni-app 通信协议实现
│   ├── web→uni: uni.postMessage (模型选择/进度/设置变更)
│   └── uni→web: evalJs (模型切换指令/设置更新)
├── uni-app 原生能力集成
│   ├── uni.chooseImage (从相册导入)
│   ├── uni.downloadFile (离线缓存)
│   ├── uni.share (分享)
│   └── uni.getSystemInfo (设备信息)
└── AR 原生插件 (如果需要)
    ├── Android ARCore 插件 (.aar)
    ├── iOS ARKit 插件 (.framework)
    └── 相机覆盖层 + web-view 叠加

W5: 打包 + 测试 + 上架
├── HBuilderX 云打包/本地打包
├── 5台真机测试
├── Android 应用商店准备
├── iOS TestFlight 准备
└── 鸿蒙 DevEco Studio 构建 (如果目标)

工期: 5周 (无AR) / 6周 (含AR自建) | 新增代码: ~2,200行 (含Vue页面)
```

### 4.4 Phase 2: 两条路径的共享增强 (Week 6+)

Phase 2 的工作对两条路径几乎完全相同（因为都通过 WebView 渲染）：

```
Phase 2 共享:
├── 原生 GPU 计算加速 (Rust + Vulkan/Metal)
│   → Capacitor: Capacitor Plugin
│   → uni-app: uni.requireNativePlugin
├── 流式加载优化 (网络感知 + 预缓存)
├── 社交分享 + 深度链接
├── WebXR 支持
│   → Capacitor: WebView 原生透传 ✅
│   → uni-app: 需确认 web-view 是否透传 WebXR
└── 模型格式扩展 + 引擎升级
```

---

## 五、文件清单

### 路径 A: Capacitor 新增文件

| 文件 | 目的 | 行数 |
|:---|:---|:--:|
| `capacitor-app/package.json` | Capacitor 项目配置 | 30 |
| `capacitor-app/capacitor.config.ts` | Capacitor 核心配置 | 40 |
| `capacitor-app/android/...` | Android 原生壳 (自动生成) | - |
| `capacitor-app/ios/...` | iOS 原生壳 (自动生成) | - |
| `src/web-frontend/src/mobile/adapters/capacitor-bridge.ts` | JS ↔ Native 通信桥 | 150 |
| `src/web-frontend/src/mobile/adapters/device-detector.ts` | 移动端设备分级 | 200 |
| `src/web-frontend/src/mobile/adapters/ar-controller.ts` | AR 会话管理 | 250 |
| `src/web-frontend/src/mobile/adapters/file-handler.ts` | 原生文件导入 | 120 |
| `capacitor-app/plugins/ar/android/ARPlugin.kt` | Android AR 原生插件 | 300 |
| `capacitor-app/plugins/ar/ios/ARPlugin.swift` | iOS AR 原生插件 | 300 |

### 路径 B: uni-app 新增文件

| 文件 | 目的 | 行数 |
|:---|:---|:--:|
| `uniapp-app/manifest.json` | uni-app 应用配置 | 60 |
| `uniapp-app/pages.json` | 页面路由 + TabBar 配置 | 50 |
| `uniapp-app/App.vue` | 应用入口 | 30 |
| `uniapp-app/pages/index/index.vue` | 首页 (模型列表) | 180 |
| `uniapp-app/pages/viewer/viewer.vue` | web-view 容器 (3DGS渲染) | 200 |
| `uniapp-app/pages/discover/discover.vue` | 发现页 | 100 |
| `uniapp-app/pages/profile/profile.vue` | 个人中心 | 120 |
| `uniapp-app/pages/settings/settings.vue` | 设置 | 80 |
| `uniapp-app/pages/about/about.vue` | 关于 | 40 |
| `uniapp-app/utils/webview-bridge.js` | web-view 双向通信桥 | 200 |
| `uniapp-app/static/viewer/` | 3DGS 渲染页面 (软链接到 dist) | - |
| `uniapp-app/native-plugins/ar-android/` | ARCore 原生插件 (如需) | 800 |
| `uniapp-app/native-plugins/ar-ios/` | ARKit 原生插件 (如需) | 800 |

### 两条路径共同修改的文件

| 文件 | 修改内容 | 影响范围 |
|:---|:---|:---|
| `EngineManager.ts` | 添加 `isMobileApp` 标志 + 移动端 LOD 预算 | +30行 |
| `SparkEngineAdapter.ts` | 移动端 pixelRatio 上限调整 | +5行 |
| `MKelloGGEngineAdapter.ts` | 移动端 sprite 尺寸优化 | +5行 |
| `ThreepipeEngineAdapter.ts` | renderScale 移动端默认值调整 | +5行 |
| `formatDetector.ts` | 移动端文件大小阈值调整 | +10行 |
| `supersplat-viewer26/index.html` | 添加移动端 viewport meta + 触摸优化 | +20行 |
| `src/web-frontend/src/showcase/components/ViewerControls.tsx` | 响应式移动端 UI | +50行 |

| 路径 | 新增代码 | 修改代码 | 工期 |
|:---|:--:|:--:|:--:|
| **路径 A (Capacitor)** | ~1,600行 | ~125行 | 4周 |
| **路径 B (uni-app + web-view)** | ~2,200行 (无AR) / ~3,800行 (含AR) | ~125行 | 5-6周 |

---

## 六、uni-app + web-view 核心实现示范

### 6.1 web-view 容器页面 (核心)

```vue
<!-- uniapp-app/pages/viewer/viewer.vue -->
<template>
  <view class="viewer-container">
    <!-- 加载状态覆盖层 -->
    <view v-if="loading" class="loading-overlay">
      <view class="loading-spinner"></view>
      <text class="loading-text">{{ loadingText }}</text>
      <progress :percent="loadProgress" stroke-width="3" />
    </view>
    
    <!-- 3DGS 渲染 web-view -->
    <web-view
      :src="viewerUrl"
      @message="onWebViewMessage"
      @load="onWebViewLoad"
      @error="onWebViewError"
    ></web-view>
    
    <!-- 模型信息浮层 (覆盖在 web-view 上方, nvue 或 cover-view) -->
    <cover-view class="model-info-bar" v-if="currentModel">
      <cover-view class="model-name">{{ currentModel.name }}</cover-view>
      <cover-view class="model-meta">
        {{ currentModel.splatCount }} splats · {{ currentModel.format }}
      </cover-view>
    </cover-view>
    
    <!-- AR 按钮 (覆盖层) -->
    <cover-view class="ar-button" @click="startAR" v-if="arSupported">
      <cover-image src="/static/icons/ar-icon.png"></cover-image>
      <cover-view class="ar-label">AR</cover-view>
    </cover-view>
  </view>
</template>

<script>
export default {
  data() {
    return {
      viewerUrl: '',
      loading: true,
      loadingText: '加载 3D 引擎中...',
      loadProgress: 0,
      currentModel: null,
      arSupported: false,
      webViewContext: null
    }
  },
  
  onLoad(options) {
    // 从路由参数获取模型 ID
    const modelId = options.modelId || 'default'
    
    // 构建 viewer URL
    // 开发阶段: 指向本地 dev server
    // 生产阶段: 指向打包进 App 的静态文件
    // #ifdef H5
    this.viewerUrl = `http://localhost:5173/viewer.html?model=${modelId}&mobile=1`
    // #endif
    // #ifdef APP-PLUS
    this.viewerUrl = `/hybrid/html/viewer.html?model=${modelId}&mobile=1`
    // #endif
    
    // 检测 AR 支持 (通过原生插件)
    // #ifdef APP-PLUS
    this.checkARSupport()
    // #endif
  },
  
  methods: {
    // ========== web-view → uni-app 通信 ==========
    onWebViewMessage(e) {
      // e.detail.data 是一个数组，包含多次 postMessage 的数据
      const messages = e.detail.data
      for (const msg of messages) {
        this.handleViewerMessage(msg)
      }
    },
    
    handleViewerMessage(msg) {
      switch (msg.type) {
        case 'engine-ready':
          // 引擎加载完成
          this.loading = false
          // 告诉 web-view 加载哪个模型
          this.sendToViewer({
            type: 'load-model',
            modelId: this.currentModelId,
            engine: 'auto'  // EngineManager 自动选择
          })
          break
          
        case 'load-progress':
          // 模型加载进度
          this.loadingText = `加载模型中...`
          this.loadProgress = msg.progress
          break
          
        case 'model-loaded':
          // 模型加载完成
          this.loading = false
          this.currentModel = {
            name: msg.name,
            splatCount: msg.splatCount,
            format: msg.format
          }
          break
          
        case 'engine-stats':
          // 实时渲染统计
          this.updateStats(msg.fps, msg.renderTime, msg.memoryMB)
          break
          
        case 'error':
          uni.showToast({ title: msg.message, icon: 'none' })
          break
          
        case 'share-request':
          // web-view 请求分享
          this.shareModel(msg.modelId, msg.screenshotDataUrl)
          break
      }
    },
    
    // ========== uni-app → web-view 通信 ==========
    sendToViewer(data) {
      const jsCode = `
        if (window.__viewerBridge) {
          window.__viewerBridge.receive(${JSON.stringify(data)})
        }
      `
      // #ifdef APP-PLUS
      const currentWebview = this.$scope.$getAppWebview()
        ?.children()?.[0]
      if (currentWebview) {
        currentWebview.evalJS(jsCode)
      }
      // #endif
    },
    
    onWebViewLoad() {
      console.log('web-view 页面加载完成')
    },
    
    onWebViewError(e) {
      console.error('web-view 加载失败', e)
      uni.showToast({ title: '3D 引擎加载失败', icon: 'error' })
    },
    
    // ========== AR 功能 ==========
    async checkARSupport() {
      // #ifdef APP-PLUS
      try {
        const arPlugin = uni.requireNativePlugin('Web3D-ARPlugin')
        this.arSupported = await arPlugin?.isSupported()
      } catch (e) {
        this.arSupported = false
      }
      // #endif
    },
    
    startAR() {
      // 切换到 AR 模式
      // 原生 AR 相机视图会覆盖在 web-view 上方
      // 通过原生插件传递相机姿态给 web-view
      // #ifdef APP-PLUS
      const arPlugin = uni.requireNativePlugin('Web3D-ARPlugin')
      arPlugin.startSession({
        onPoseUpdate: (pose) => {
          // 每帧同步相机姿态到 web-view
          this.sendToViewer({
            type: 'ar-pose-update',
            position: pose.position,
            rotation: pose.rotation
          })
        },
        onPlaceModel: (worldPos) => {
          this.sendToViewer({
            type: 'ar-place-model',
            position: worldPos
          })
        }
      })
      // #endif
    },
    
    // ========== 原生能力 ==========
    shareModel(modelId, screenshotDataUrl) {
      uni.share({
        provider: 'weixin',
        type: 0,
        title: `查看 3D 模型: ${this.currentModel?.name}`,
        imageUrl: screenshotDataUrl,
        href: `https://yourdomain.com/viewer?model=${modelId}`,
        success: () => {
          uni.showToast({ title: '分享成功' })
        }
      })
    }
  }
}
</script>

<style>
.viewer-container {
  width: 100vw;
  height: 100vh;
  position: relative;
}
web-view {
  width: 100%;
  height: 100%;
}
.loading-overlay {
  position: fixed;
  top: 0; left: 0; right: 0; bottom: 0;
  background: rgba(0,0,0,0.9);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  z-index: 999;
}
.model-info-bar {
  position: fixed;
  bottom: 100px;
  left: 16px;
  right: 16px;
  background: rgba(0,0,0,0.7);
  border-radius: 12px;
  padding: 12px 16px;
}
.ar-button {
  position: fixed;
  bottom: 160px;
  right: 16px;
  width: 56px;
  height: 56px;
  background: #3b82f6;
  border-radius: 28px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}
</style>
```

### 6.2 web-view 内的通信桥 (H5 端)

```javascript
// 这段代码在 web-view 加载的 viewer.html 中运行
// 通过 window.__viewerBridge 暴露给 uni-app 的 evalJs 调用

(function() {
  window.__viewerBridge = {
    // uni-app 调用此方法注入数据
    receive(data) {
      switch (data.type) {
        case 'load-model':
          // 触发 EngineManager 加载模型
          window.dispatchEvent(new CustomEvent('viewer:load-model', {
            detail: { modelId: data.modelId, engine: data.engine }
          }))
          break
        case 'ar-pose-update':
          // 同步 AR 相机姿态
          window.dispatchEvent(new CustomEvent('viewer:ar-pose', {
            detail: { position: data.position, rotation: data.rotation }
          }))
          break
        case 'ar-place-model':
          // 在 AR 世界坐标放置模型
          window.dispatchEvent(new CustomEvent('viewer:ar-place', {
            detail: { position: data.position }
          }))
          break
      }
    },
    
    // 向 uni-app 发送消息
    send(data) {
      // uni.postMessage 需要在特定时机触发
      // 最佳实践: 累积消息，在页面卸载或定时触发时发送
      if (!this._messageQueue) this._messageQueue = []
      this._messageQueue.push(data)
    },
    
    // 立即发送 (通过替换 location.hash 触发)
    sendImmediate(data) {
      uni.postMessage({ data: data })
    }
  }
  
  // 累积消息定期发送
  setInterval(() => {
    if (window.__viewerBridge._messageQueue?.length > 0) {
      uni.postMessage({ data: window.__viewerBridge._messageQueue })
      window.__viewerBridge._messageQueue = []
    }
  }, 100)  // 100ms 间隔，对非实时数据足够
})()
```

### 6.3 Aholo Viewer 集成 (超大规模场景方案)

如果未来需要支持城市级数字孪生（10亿+高斯点），可以直接在 web-view 中集成 Aholo Viewer：

```javascript
// web-view 内的 H5 页面
// Aholo Viewer 3行代码嵌入
import { AholoViewer } from '@aholo/viewer'

const viewer = new AholoViewer({
  container: document.getElementById('viewer-container'),
  url: 'https://your-cdn.com/city-scene.aholo',
  autoRotate: false
})

// 与 uni-app 通信
viewer.on('load-progress', (p) => {
  window.__viewerBridge.send({ type: 'load-progress', progress: p })
})
```

---

## 七、性能目标与验证标准

两条路径使用相同的 WebView 渲染引擎，性能目标一致：

| 场景 | 设备 | 目标 FPS | 验证方法 |
|:---|:---|:--:|:---|
| 100万 splat (WebGPU) | 骁龙 8 Gen3 | ≥ 55 | Chrome DevTools FPS meter |
| 100万 splat (WebGPU) | iPhone 15 Pro | ≥ 50 | Safari Web Inspector |
| 100万 splat (WebGL2) | 骁龙 7 Gen1 | ≥ 30 | 同上 |
| 100万 splat (WebGL2) | iPhone 13 | ≥ 30 | 同上 |
| 300万 splat (WebGPU) | 骁龙 8 Gen3 | ≥ 35 | 同上 |
| 首帧加载 (WiFi) | 所有 | ≤ 2.0s | Performance API |
| AR 模式帧率 | 所有 | ≥ 25 | AR session 内测 |
| 内存占用 (100万 splat) | 所有 | ≤ 800MB | Profiler |
| 包体积 Capacitor | Android/iOS | ≤ 30MB | 构建产物 |
| 包体积 uni-app | Android/iOS | ≤ 40MB | 构建产物 |

---

## 八、风险与应对

| 风险 | 概率 | 影响 | Capacitor 应对 | uni-app 应对 |
|:---|:--:|:--:|:---|:---|
| iOS WKWebView WebGPU 不可用 | 低 (5%) | 高 | WebGL2 fallback | 同左 (共享渲染层) |
| 低端 Android WebView 崩溃 | 中 (20%) | 中 | 降级 LOD + iframe引擎 | 同左 |
| ARCore 国产手机兼容性 | 中 (15%) | 中 | 非AR模式降级 | 同左 + 可能需适配 |
| uni-app web-view 通信延迟 | 中 (20%) | 中 | N/A | 减少通信频率, 本地缓存 |
| uni-app AR 相机叠加闪退 | 中 (25%) | 高 | N/A | 充分测试, 提供非AR模式 |
| App Store 审核 (uni-app) | 中 (15%) | 中 | N/A | 准备审核说明, 避免纯壳应用 |
| uni-app 版本升级 breaking | 低 (10%) | 中 | N/A | 锁定 uni-app 版本, 延迟升级 |

---

## 九、最终建议

### 你的场景适配分析

根据你们的实际情况，逐一对照：

```
✅ AR 是核心功能吗？
   → 如果是: Capacitor (AR 插件 1天 vs uni-app 3-4周自建)
   → 如果不是: 两条路径都可以

✅ 需要鸿蒙 Next 吗？
   → 如果是: uni-app (官方支持 vs Capacitor 社区适配)
   → 如果不是: Capacitor 更简洁

✅ 团队愿意学 Vue 吗？
   → 如果愿意: uni-app 壳层开发约 1.5 周
   → 如果不愿: Capacitor 零学习成本

✅ 需要上架 App Store 吗？
   → 如果是: Capacitor (审核通过率更高)
   → 如果仅国内安卓: uni-app 也可以

✅ 现有的小程序需要迁移吗？
   → 如果现有小程序需要重写: uni-app (一套代码多端)
   → 小程序已经独立维护: 这个优势不存在 ← 你们的情况
```

### 一句话结论

**两条路径技术上都是完全可行的。3DGS 渲染效果完全相同（都走系统 WebView）。选择的本质是在 AR 开发便利性（Capacitor 胜）和鸿蒙多端覆盖（uni-app 胜）之间做权衡。**

```diff
如果 AR > 鸿蒙 → 选 Capacitor (4周上架, AR开箱即用)
如果 鸿蒙 > AR → 选 uni-app + web-view (5-6周上架, 鸿蒙一级支持)
如果 都需要   → 选 Capacitor + 预留鸿蒙适配接口 (Phase 2 再适配)
```

---

## 附录A: 关键依赖

### Capacitor 路径
| 依赖 | 版本 | 用途 |
|:---|:---|:---|
| @capacitor/core | ^7.x | Capacitor 核心 |
| @capacitor/android | ^7.x | Android 平台 |
| @capacitor/ios | ^7.x | iOS 平台 |
| @capacitor/device | ^7.x | 设备信息 |
| @capacitor/filesystem | ^7.x | 文件系统 |
| @capacitor/share | ^7.x | 系统分享 |
| @capacitor-community/google-ar | latest | ARCore 插件 |

### uni-app 路径
| 依赖 | 版本 | 用途 |
|:---|:---|:---|
| HBuilderX | ^4.x | IDE + 编译 |
| uni-app | ^3.x | 跨平台框架 |
| Vue | ^3.4 | 页面框架 |
| @dcloudio/uni-app | latest | uni-app SDK |
| uni-require-native-plugin | - | 原生插件桥接 |

### 共享 (渲染层, 两条路径相同)
| 依赖 | 版本 | 用途 |
|:---|:---|:---|
| PlayCanvas Engine | ^2.17 | WebGPU 3DGS |
| Three.js | ^0.170 | 传统模型 |
| @sparkjsdev/spark | latest | 3DGS + 传统3D |
| @aholo/viewer | latest | 超大规模LOD (可选) |

---

> **核心原则: 无论选哪条路，你现在在 Chrome 里看到的 3DGS 效果，就是用户在 App 里将看到的。因为渲染引擎在 web-view 里跑，和浏览器里跑的是同一份代码。**
