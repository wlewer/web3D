# Web3D Flutter App — 从 0 到 1 完整技术方案

> 版本：v2.0 | 日期：2026-06-28  
> 更新：融合 Web 端双引擎方案 + 手机端 3DGS 采集生成模块  
> 目标：将 Web3D 小程序升级为 Flutter 原生 App，覆盖 Android + iOS，保留微信生态衔接

---

## 目录

1. [调研阶段：技术选型与可行性](#1-调研阶段)
2. [设计阶段：架构与 UI 体系](#2-设计阶段)
3. [开发阶段：工程搭建与编码规范](#3-开发阶段)
4. [集成阶段：3D 渲染双引擎](#4-集成阶段3d-渲染双引擎)
5. [集成阶段：手机端 3DGS 采集与生成](#5-集成阶段手机端-3dgs-采集与生成)
6. [测试阶段：质量保障体系](#6-测试阶段质量保障体系)
7. [优化阶段：性能与体验](#7-优化阶段性能与体验)
8. [部署阶段：CI/CD 与发版](#8-部署阶段cicd-与发版)
9. [Flutter 避坑清单](#9-flutter-避坑清单)
10. [质量闸门系统](#10-质量闸门系统)
11. [里程碑时间线](#11-里程碑时间线)

---

## 参考依据

本方案融合以下两份文档的核心技术思路：

| 来源 | 吸收内容 |
|------|---------|
| `docs/03-技术文档/Showcase双引擎渲染-v9.1.md` | 双引擎架构、设备分级、PagedSplats 流式加载、渐进渲染状态机、错误降级链、后处理预设、质量闸门、北极星三问 |
| 华为 Remy + 鸿蒙 6 调研 | 手机端 3DGS 采集生成闭环、方舟引擎适配、5分钟重建流水线 |
| 现有小程序 UI 审查 | 设计语言、组件映射、暗色/亮色主题、国际化 |

---

## 1. 调研阶段

### 1.1 技术栈决策矩阵

| 决策项 | 选项 A | 选项 B | 选择 | 理由 |
|--------|--------|--------|:--:|------|
| 跨平台框架 | Flutter | React Native | **Flutter** | GPU 直通渲染，3D 场景必须 |
| 状态管理 | Riverpod | Bloc / Provider | **Riverpod** | 编译时安全、无 BuildContext 依赖、代码生成少 |
| 路由 | GoRouter | Navigator 2.0 | **GoRouter** | 声明式、深链接、Guard 拦截 |
| 网络层 | Dio | http | **Dio** | 拦截器链、文件下载进度、取消令牌 |
| 本地存储 | Hive + SharedPreferences | SQLite | **Hive** | 纯 Dart、无原生依赖、二进制高性能 |
| 3D 主渲染引擎 | Unity (flutter_unity_widget) | WebView + Three.js | **Unity** | 原生 GPU，丝滑 60fps |
| 3D 降级引擎 | WebView + PlayCanvas | 纯海报降级 | **WebView** | 低端设备兜底，复用现有引擎 |
| 手机 3DGS 生成 | KIRI Engine SDK | 自研 COLMAP+3DGS | **KIRI** | 2周集成，已证明的 5分钟重建 |
| CI/CD | Codemagic | GitHub Actions | **Codemagic** | Flutter 专用，自动签名，多平台 |
| 代码分析 | flutter_lints + dart_code_metrics | pedantic | **flutter_lints** | 官方推荐，规则适度 |
| 日志 | logger | print | **logger** | 分级输出、彩色、可过滤 |
| 崩溃监控 | Sentry | 自建 | **Sentry** | 实时告警、堆栈去重、Flutter 原生支持 |
| 性能监控 | firebase_performance | 自建 | **Firebase** | 启动耗时、网络延迟、帧率 |

### 1.2 Flutter 版本锁定

```yaml
environment:
  sdk: ">=3.5.0 <4.0.0"
  flutter: "3.27.0"
```

**铁律**：`pubspec.lock` 必须提交到 Git。团队统一用 FVM（Flutter Version Management）管理版本。

### 1.3 目标设备基准

| 指标 | Android 最低 | Android 推荐 | iOS 最低 |
|------|:----------:|:----------:|:------:|
| OS 版本 | Android 8.0 (API 26) | Android 12+ | iOS 15.0 |
| RAM | 4GB | 6GB+ | 3GB |
| GPU | OpenGL ES 3.0 | Vulkan 1.1+ | Metal 2 |
| 屏幕 | 1080p | 1080p+ | 750p+ |

### 1.4 设备分级系统（来自 Web 端 T-101）

```dart
// utils/device_detector.dart
enum DeviceTier { high, medium, low }

class DeviceInfo {
  final DeviceTier tier;
  final bool hasWebGL;
  final bool hasVulkan;
  final bool hasMetal;
  final int memoryGB;           // navigator.deviceMemory
  final String networkType;     // wifi / 4g / 3g
  final String gpuModel;
  final bool isMobile;
  final bool isLowEnd;
}

class DeviceDetector {
  static DeviceInfo detect() {
    // GPU 正则分级（与 Web 端逻辑相同，映射到移动 GPU）
    const highGpu = RegExp(
      r'Adreno (7[4-9]\d|8\d\d)|'     // 骁龙 8 Gen 系列
      r'Mail-G(7[1-9]\d|[89]\d\d)|'   // ARM 高端
      r'Apple (A1[7-9]|M[2-4])|'      // 苹果高端
      r'Xclipse \d{3}'                 // 三星 AMD
    );
    
    const mediumGpu = RegExp(
      r'Adreno (6[1-9]\d|7[0-3]\d)|'
      r'Mail-G(5[2-9]\d|6[1-9]\d|7[0-1]\d)|'
      r'Apple A1[4-6]|Apple M1'
    );
    
    // 分级逻辑：
    // memoryGB < 4 → low
    // GPU 匹配 high → high
    // GPU 匹配 medium → medium
    // 其他 → low
  }
}
```

```dart
// engine/render_strategy.dart —— 基于设备分级的渲染策略
class RenderStrategy {
  /// 获取当前设备的 LOD 预算（从 Web 端卷三直接翻译）
  static int getLodBudget(DeviceTier tier) {
    switch (tier) {
      case DeviceTier.high:   return 6000000;  // 600 万 splat
      case DeviceTier.medium: return 3000000;  // 300 万 splat
      case DeviceTier.low:    return 800000;   // 80 万 splat（移动端比 Web 更保守）
    }
  }

  /// 获取纹理分辨率预算
  static int getTextureBudget(DeviceTier tier) {
    switch (tier) {
      case DeviceTier.high:   return 2048;  // 2K ASTC
      case DeviceTier.medium: return 1024;  // 1K ASTC
      case DeviceTier.low:    return 512;   // 512 ETC2
    }
  }

  /// 获得内存上限（来自 Web 端 1.2 节）
  static int getMemoryBudget(DeviceTier tier) {
    switch (tier) {
      case DeviceTier.high:   return 500;  // MB
      case DeviceTier.medium: return 350;
      case DeviceTier.low:    return 180;
    }
  }

  /// 引擎选择逻辑（对应 Web 端 selectEngine()）
  static EngineType selectEngine({
    required DeviceTier tier,
    required int splatCount,
    required bool isFormatSupported,
  }) {
    if (tier == DeviceTier.low) return EngineType.webView;        // 低端 → 降级
    if (splatCount > 5000000) return EngineType.webView;          // 超大 → 降级
    if (!isFormatSupported) return EngineType.webView;            // 格式不支持 → 降级
    return EngineType.unity;                                       // 默认 → 高性能
  }
}
```

---

## 2. 设计阶段

### 2.1 架构分层

```
┌─────────────────────────────────────┐
│          UI 层 (Pages/Widgets)       │  ← 用户可见，纯展示
├─────────────────────────────────────┤
│       状态管理层 (Providers)         │  ← Riverpod，响应式数据流
├─────────────────────────────────────┤
│        业务逻辑层 (Services)         │  ← API调用、缓存策略、业务规则
├────────────────┬────────────────────┤
│  渲染引擎层     │   采集生成层         │  ← 双引擎 + KIRI SDK
│  (engine/)     │   (capture/)        │
├────────────────┴────────────────────┤
│         数据层 (Repositories)        │  ← 数据源抽象（远程/本地）
├─────────────────────────────────────┤
│       基础设施层 (Utils/Theme)       │  ← 网络、存储、主题、工具函数
└─────────────────────────────────────┘
```

**单向数据流**：UI → 触发 Action → Provider 更新状态 → UI 自动重建。不允许 UI 层直接调 Service。

### 2.2 路由设计

```dart
final router = GoRouter(
  initialLocation: '/home',
  routes: [
    StatefulShellRoute.indexedStack(
      builder: (_, __, child) => AppShell(child: child),
      branches: [
        StatefulShellBranch(routes: [
          GoRoute(path: '/home', builder: (_, __) => const HomePage()),
        ]),
        StatefulShellBranch(routes: [
          GoRoute(path: '/gallery', builder: (_, __) => const GalleryPage()),
        ]),
        StatefulShellBranch(routes: [
          // ★ 新增：拍摄入口替代原来的 generate
          GoRoute(path: '/capture', builder: (_, __) => const CapturePage()),
        ]),
        StatefulShellBranch(routes: [
          GoRoute(path: '/tasks', builder: (_, __) => const TasksPage()),
        ]),
        StatefulShellBranch(routes: [
          GoRoute(path: '/profile', builder: (_, __) => const ProfilePage()),
        ]),
      ],
    ),
    GoRoute(path: '/viewer/:modelId', builder: (_, state) => 
      ViewerPage(modelId: state.pathParameters['modelId']!)),
    GoRoute(path: '/settings', builder: (_, __) => const SettingsPage()),
  ],
);
```

### 2.3 状态管理架构

```dart
@riverpod
class AuthNotifier extends _$AuthNotifier { ... }

@riverpod
Future<List<Model>> publicModels(PublicModelsRef ref, {int page = 1}) async { ... }

@riverpod
class ThemeNotifier extends _$ThemeNotifier { ... }

// ★ 新增：引擎状态 Provider
@riverpod
class EngineNotifier extends _$EngineNotifier {
  @override
  EngineState build() => EngineState(
    type: EngineType.unity,
    status: EngineStatus.idle,
    currentTier: DeviceDetector.detect().tier,
  );
  
  Future<void> switchEngine(EngineType target) async {
    // 对应 Web 端 EngineManager.switch()：保存相机 → stop → unload → unmount → 创建 → mount → load → 恢复相机
    // 总耗时 < 500ms
  }
}

// ★ 新增：拍摄状态 Provider
@riverpod
class CaptureNotifier extends _$CaptureNotifier {
  @override
  CaptureState build() => const CaptureState.idle();
  // 状态流转：idle → recording → processing → done | error
}
```

### 2.4 目录结构（最终版 v2.0）

```
lib/
├── main.dart
├── app.dart
├── theme/
│   ├── app_theme.dart
│   ├── app_colors.dart
│   ├── app_text_styles.dart
│   └── app_decorations.dart
├── router/
│   └── app_router.dart
├── models/                             # freezed 生成
│   ├── user.dart
│   ├── model_3d.dart
│   ├── task.dart
│   └── capture_session.dart           # ★ 新增：拍摄会话模型
├── repositories/
│   ├── auth_repository.dart
│   ├── model_repository.dart
│   └── storage_repository.dart
├── services/
│   ├── api_client.dart
│   ├── auth_service.dart
│   ├── model_service.dart
│   ├── share_service.dart
│   └── capture_service.dart            # ★ 新增：拍摄 → KIRI 上传服务
├── engine/                             # ★ 新增：渲染引擎层（物理隔离）
│   ├── engine_adapter.dart             # 统一接口（EngineAdapter）
│   ├── unity_adapter.dart              # Unity 实现
│   ├── webview_adapter.dart            # WebView 降级实现
│   ├── engine_manager.dart             # 引擎切换管理器
│   ├── render_strategy.dart            # 设备分级 + 引擎选择
│   ├── progressive_renderer.dart       # 5状态渐进渲染
│   ├── splat_loader.dart               # PagedSplats 流式加载
│   ├── post_processing.dart            # 后处理预设（Bloom/ACES/Vignette）
│   └── error_handler.dart              # 6类错误降级链
├── capture/                            # ★ 新增：手机端 3DGS 采集
│   ├── capture_controller.dart         # 拍摄控制（对标 Remy）
│   ├── capture_guide_overlay.dart      # AR 引导 UI
│   └── capture_preview.dart            # 重建进度 + 预览
├── providers/
│   ├── auth_provider.dart
│   ├── model_provider.dart
│   ├── theme_provider.dart
│   ├── engine_provider.dart            # ★ 新增
│   ├── capture_provider.dart           # ★ 新增
│   └── i18n_provider.dart
├── pages/
│   ├── shell/
│   ├── home/
│   ├── gallery/
│   ├── capture/                        # ★ 新增：替代 generate
│   ├── tasks/
│   ├── profile/
│   ├── viewer/
│   └── settings/
├── widgets/
│   ├── model_card.dart
│   ├── glass_card.dart
│   ├── empty_state.dart
│   ├── shimmer_loader.dart
│   ├── section_header.dart
│   ├── engine_selector.dart            # ★ 新增：引擎切换 UI
│   └── performance_badge.dart          # ★ 新增：设备等级 + 渲染模式
├── l10n/
│   ├── app_zh.arb
│   └── app_en.arb
└── utils/
    ├── device_detector.dart            # ★ 新增
    ├── extensions.dart
    ├── validators.dart
    └── constants.dart
```

---

## 3. 开发阶段

### 3.1 项目初始化

```bash
flutter create --org com.web3d --project-name web3d_app --platforms android,ios .

flutter pub add \
  flutter_riverpod riverpod_annotation go_router dio \
  hive hive_flutter freezed_annotation json_annotation \
  cached_network_image shimmer flutter_local_notifications \
  share_plus url_launcher package_info_plus device_info_plus \
  flutter_screenutil intl flutter_localizations camera \
  permission_handler sentry_flutter

flutter pub add --dev \
  riverpod_generator build_runner freezed json_serializable \
  hive_generator flutter_lints dart_code_metrics mocktail

flutter pub run build_runner build --delete-conflicting-outputs
```

### 3.2 编码规范

```yaml
include: package:flutter_lints/flutter.yaml
linter:
  rules:
    - always_declare_return_types
    - avoid_dynamic_calls
    - avoid_print
    - prefer_const_constructors
    - require_trailing_commas
```

**铁律**：Widget 文件不超过 300 行；异步方法必须返回 `Future<T>`；提交前跑 `flutter analyze && flutter test`。

### 3.3 组件开发优先级

```
P0: AppShell / GlassCard / ModelCard / HomePage / GalleryPage / DeviceDetector
P1: ViewerPage (Unity + WebView) / EngineManager / ProgressiveRenderer / CapturePage
P2: TasksPage / ProfilePage / SettingsPage / ShareService / ErrorHandler
P3: EngineSelector UI / PerformanceBadge / CaptureGuideOverlay
```

### 3.4 网络层设计

```dart
class ApiClient {
  ApiClient() {
    _dio = Dio(BaseOptions(
      baseUrl: 'https://api.web3d.com/api/v1',
      connectTimeout: const Duration(seconds: 10),
      receiveTimeout: const Duration(seconds: 30),
    ));
    _dio.interceptors.addAll([
      AuthInterceptor(),
      LogInterceptor(requestBody: true, responseBody: false),
      RetryInterceptor(dio: _dio, retries: 2),
    ]);
  }
}

class AuthInterceptor extends Interceptor {
  @override
  void onRequest(RequestOptions options, RequestInterceptorHandler handler) {
    final token = StorageService.getToken();
    if (token != null) options.headers['Authorization'] = 'Bearer $token';
    handler.next(options);
  }
  
  @override
  void onError(DioException err, ErrorInterceptorHandler handler) {
    if (err.response?.statusCode == 401) {
      _refreshTokenAndRetry(err, handler);
      return;
    }
    handler.next(err);
  }
}
```

---

## 4. 集成阶段：3D 渲染双引擎

> 核心思路来自 `Showcase双引擎渲染-v9.1.md` 的 Spark + Aholo 互补架构，适配到 App 端为 Unity（主）+ WebView（降级）。

### 4.1 双引擎架构总图

```
                    ┌─────────────────────────┐
                    │    EngineManager         │
                    │   (引擎切换 < 500ms)      │
                    └───────┬────────┬────────┘
                            │        │
              ┌─────────────┘        └─────────────┐
              ▼                                     ▼
   ┌──────────────────────┐          ┌──────────────────────┐
   │  Unity 原生（主引擎）  │          │  WebView（降级引擎）   │
   │  Metal / Vulkan       │          │  PlayCanvas + Three.js│
   │  600万 splat 60fps    │          │  80万 splat 30fps     │
   │  ARKit/ARCore 支持    │          │  复用现有小程序方案    │
   └──────────────────────┘          └──────────────────────┘
            │                                     │
            └──────────────┬──────────────────────┘
                           ▼
            ┌──────────────────────────┐
            │  统一 EngineAdapter 接口   │
            │  mount / unmount          │
            │  loadModel / unloadModel  │
            │  getCamera / setCamera    │
            │  setPerformanceTier       │
            └──────────────────────────┘
```

### 4.2 统一适配器接口

```dart
// engine/engine_adapter.dart（直接翻译自 Web 端 TypeScript 接口）
abstract class EngineAdapter {
  Future<void> mount({required Widget container});
  Future<void> unmount();
  Future<void> loadModel(String url, {LoadOptions? options});
  Future<void> unloadModel();
  void startLoop();
  void stopLoop();
  CameraState getCamera();
  void setCamera(CameraState state);
  void resetCamera();
  void setPerformanceTier(DeviceTier tier);
}

class CameraState {
  final List<double> position;  // [x, y, z]
  final List<double> target;    // [x, y, z]
  final double zoom;
}

class LoadOptions {
  final void Function(double progress)? onProgress;
  final DeviceTier? deviceTier;
}
```

### 4.3 引擎选择逻辑

```dart
// engine/render_strategy.dart（直接翻译自 Web 端 selectEngine()）
EngineType selectEngine({
  required int splatCount,
  required DeviceTier tier,
  required String format,
}) {
  // 格式不支持 Unity → 降级
  const unityFormats = ['.ply', '.spz', '.rad', '.splat', '.glb'];
  if (!unityFormats.any((f) => format.endsWith(f))) return EngineType.webView;
  
  // 低端设备 → 降级
  if (tier == DeviceTier.low) return EngineType.webView;
  
  // 超大场景 → 降级
  if (splatCount > 5000000) return EngineType.webView;
  
  return EngineType.unity;
}
```

### 4.4 引擎切换流程

```dart
// engine/engine_manager.dart（直接翻译自 Web 端 EngineManager）
class EngineManager {
  EngineAdapter? _current;
  
  Future<void> switchTo(EngineType target) async {
    if (_current != null) {
      final camera = _current!.getCamera();    // 1. 保存相机
      _current!.stopLoop();                     // 2. 停止渲染循环
      await _current!.unloadModel();            // 3. 卸载模型
      await _current!.unmount();                // 4. 卸载引擎
    }
    
    _current = _createAdapter(target);          // 5. 创建新适配器
    await _current!.mount(container: _container); // 6. 挂载
    await _current!.loadModel(_currentUrl);     // 7. 加载模型
    _current!.setCamera(savedCamera);           // 8. 恢复相机
    _current!.startLoop();                      // 9. 开始渲染
    
    // 总耗时必须 < 500ms
  }
}
```

### 4.5 渐进式渲染状态机

```dart
// engine/progressive_renderer.dart（直接翻译自 Web 端 T-103）
enum RenderStage { idle, poster, loading, ready, error }

class ProgressiveRenderer extends StatefulWidget {
  // 状态流转：
  // idle → poster（显示缩略图 + 加载环）
  // poster → loading（canvas blur 20px → 引擎加载）
  // loading → ready（blur 20→10→5→0，每 500ms 递减）
  // 任何阶段 → error（保持海报 + 错误提示 + 重试按钮）
  
  // 组件卸载时设 unmounted 标志，阻止异步操作继续
  // ResizeObserver 监听容器尺寸变化（Flutter 用 LayoutBuilder）
  // 对应 Web 端：Stage 0~Stage error
}
```

### 4.6 PagedSplats 流式加载

```dart
// engine/splat_loader.dart（翻译自 Web 端 T-102）
class SplatLoader {
  /// 检测加载方式：small（< 200万）/ lod（200-500万）/ paged（> 500万）
  static LoaderType getLoaderType(String url, {int? fileSize});

  /// 小模型：直接 SplatMesh 全量加载
  Future<SplatMesh> loadSmallSplat(String url);

  /// 中型：LoD 模式加载，先低精度再逐步升级
  Future<SplatMesh> loadWithLod(String url);

  /// 大型：分块流式加载，只加载视锥体内 chunk
  Future<PagedSplatResult> loadPagedSplat(String rootUrl);

  /// 对应 Web 端降级链：
  /// try PagedSplats → catch try LoD → catch try Small → catch SplatMesh
}
```

### 4.7 错误降级链

```dart
// engine/error_handler.dart（翻译自 Web 端 T-504 + 6 类错误）
enum EngineError {
  webglLost,      // WebGL context 丢失 → 自动重建
  engineCrashed,  // 引擎崩溃 → 切换降级引擎
  loadFailed,     // 模型加载失败 → 尝试备用 URL
  templateError,  // 模板配置错误 → 默认配置
  networkOffline, // 网络离线 → 本地缓存
  formatUnknown,  // 格式不支持 → 海报 + 提示
}

class ErrorHandler {
  Future<void> handleLoadError(EngineError error) async {
    // 加载失败降级链（与 Web 端完全一致）：
    // try Unity 原生 (.RAD 流式)
    //   ↓ 失败
    // catch Unity 降级模式 (.ply 降采样)
    //   ↓ 失败
    // catch WebView + PlayCanvas
    //   ↓ 失败
    // catch 显示 WebP 海报 + 错误 + 重试
  }
}
```

### 4.8 后处理预设系统

```dart
// engine/post_processing.dart（翻译自 Web 端 T-105 + T-401~405）
enum PostProcessingPreset {
  full,      // Bloom(str:0.3) + ACES2 + Vignette(0.15)  — 高端设备
  standard,  // ACES2 only                                — 中端设备
  minimal,   // 全部关闭                                  — 低端设备
}

enum LightingPreset { daylight, night, studio, art, product }     // 5种灯光
enum BackgroundPreset { black, white, gradient, hdr, transparent } // 5种背景
```

### 4.9 性能预算表

| 指标 | 高端 (high) | 中端 (medium) | 低端 (low) |
|------|:---------:|:----------:|:--------:|
| LOD 预算 | 600 万 splat | 300 万 | 80 万 |
| 纹理分辨率 | 2K ASTC | 1K ASTC | 512 ETC2 |
| 内存上限 | 500 MB | 350 MB | 180 MB |
| 目标帧率 | 60 fps | 45 fps | 30 fps |
| 后处理 | Full | Standard | Minimal |
| 引擎 | Unity | Unity / WebView | WebView |

---

## 5. 集成阶段：手机端 3DGS 采集与生成

> 对标华为 Remy + HarmonyOS 6 的"拍摄→5分钟生成3DGS"能力。  
> 实现路径：集成 KIRI Engine SDK（Remy 背后的算法团队）。

### 5.1 采集流程

```
拍摄页面（CapturePage）
  │
  ├── 模式选择
  │   ├── 环绕模式：引导用户绕物体 360° 拍摄
  │   ├── 定点模式：固定手机，旋转物体
  │   └── 自由模式：自由拍摄，后端自动筛选有效帧
  │
  ├── AR 辅助线 overlay
  │   ├── 圆弧引导线（绿色 = 已覆盖角度）
  │   ├── 高度指示器
  │   └── 实时质量反馈（"请慢一点"/"保持距离"）
  │
  ├── 拍摄完成
  │   ├── 本地上传视频→ KIRI Engine SDK
  │   ├── 进度显示（5 分钟目标）
  │   └── 生成结果预览
  │
  └── 渲染
      └── 调用统一渲染管线（EngineManager）
```

### 5.2 核心代码骨架

```dart
// capture/capture_controller.dart
class CaptureController {
  final CameraController cameraController;
  final KiriEngine _kiriEngine;        // KIRI Engine SDK
  
  Future<Model3D> startCapture(CaptureMode mode) async {
    // 1. 开始录制视频
    await cameraController.startVideoRecording();
    
    // 2. 停止录制
    final videoFile = await cameraController.stopVideoRecording();
    
    // 3. 调用 KIRI Engine 进行 3DGS 重建
    final result = await _kiriEngine.reconstruct(
      videoPath: videoFile.path,
      quality: ReconstructionQuality.high,
      onProgress: (progress) {
        // 通知 UI 更新进度条
      },
    );
    
    // 4. 返回生成的模型
    return Model3D(
      id: result.modelId,
      modelUrl: result.plyUrl,
      streamUrl: result.splatUrl,     // 流式 URL（meta.json + WebP）
      thumbnailUrl: result.thumbnailUrl,
      format: 'ply',
      splatCount: result.splatCount,
    );
  }
}

// capture/capture_guide_overlay.dart
class CaptureGuideOverlay extends StatelessWidget {
  // AR 引导线覆盖层
  // - 半透明圆弧引导线（已完成角度为绿色填充）
  // - 距离指示器（太远变红、太近变蓝、合适变绿）
  // - 实时提示文字（"请绕物体缓慢移动" / "请保持当前距离"）
}

// providers/capture_provider.dart
@riverpod
class CaptureNotifier extends _$CaptureNotifier {
  @override
  CaptureState build() => const CaptureState.idle();
  
  Future<void> startCapture(CaptureMode mode) async {
    state = CaptureState.recording(progress: 0);
    try {
      final model = await _controller.startCapture(mode);
      state = CaptureState.done(model: model);
    } catch (e) {
      state = CaptureState.error(message: e.toString());
    }
  }
}
```

### 5.3 三路采集方案对比

| 方案 | 周期 | 优势 | 劣势 |
|------|:--:|------|------|
| **KIRI Engine SDK**（推荐） | 2 周 | 已证明的 5min 重建、标准 3DGS 输出 | 需 SDK 授权费用 |
| 自研 COLMAP+3DGS | 3-6 月 | 完全自主可控 | 开发周期长、GPU 优化难度极大 |
| 后端重建（现有） | 1 周 | 复用现有后端 | 上传耗时长、非实时体验 |

### 5.4 渲染统一管线

不管是后端生成、桌面导入、还是手机拍摄，最终走同一条渲染管线：

```dart
// 所有 3D 内容来源 → 统一入口
class UnifiedRenderer {
  Future<void> loadModel(ModelSource source) async {
    final strategy = RenderStrategy.selectEngine(
      splatCount: source.metadata.splatCount,
      tier: DeviceDetector.currentTier,
      format: source.format,
    );
    
    // 同一套 LOD 预算管理
    // 同一套渐进式渲染状态机
    // 同一套后处理预设
    await engineManager.loadAndRender(source.url, strategy);
  }
}
```

---

## 6. 测试阶段：质量保障体系

### 6.1 测试金字塔

```
         /\
        /E2E\           ← 10%：登录→浏览→查看3D / 拍摄→生成→查看
       /------\
      /  集成   \        ← 30%：Widget + EngineManager 切换
     /----------\
    /   单元测试   \     ← 60%：Provider、Service、Model、DeviceDetector
   ────────────────
```

### 6.2 必测用例

| 类别 | 用例 | 工具 |
|------|------|------|
| 设备检测 | 高端/中端/低端分级正确 | `test` |
| 引擎选择 | 各种条件下引擎选择正确 | `test` + `mocktail` |
| 引擎切换 | Unity↔WebView < 500ms + 10次零失败 | `flutter_test` |
| 错误降级 | 引擎崩溃→自动回退→海报 | `mocktail` |
| 流式加载 | PagedSplats 分块正确 | `test` |
| 拍摄流程 | 权限→录制→KIRI→生成 | `integration_test` |
| 性能 | 启动<1.5s / 列表60fps | `flutter_driver` |

### 6.3 真机测试矩阵

| 设备 | OS | 重点测试 |
|------|-----|---------|
| Pixel 7 / 8 | Android 14+ | Vulkan 3D + 引擎切换 |
| 小米 13 / 14 | MIUI 15+ | 权限弹窗兼容 |
| 华为 Mate 60 Pro | HarmonyOS | 拍摄模块 + 3D 渲染（鸿蒙 Flutter 分支） |
| Samsung S24 | One UI 6 | Vulkan 性能 |
| iPhone 15 Pro | iOS 18 | Metal 3D + AR + 拍摄 |
| iPhone SE 2022 | iOS 18 | 低内存压力测试 |
| 低端 Android (4GB RAM) | Android 10 | WebView 降级验证 |

---

## 7. 优化阶段：性能与体验

### 7.1 启动优化（冷启动 < 1.5s）

```dart
void main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await Future.wait([Hive.initFlutter(), SharedPreferences.getInstance()]);
  runApp(const App());
  
  WidgetsBinding.instance.addPostFrameCallback((_) {
    ApiClient.init();
    NotificationService.init();
    SentryFlutter.init(...);
  });
}
```

- [ ] `main()` 中禁止单个 await，用 `Future.wait` 并行
- [ ] 首屏 widget 树深度 ≤ 15
- [ ] 图片资源使用 WebP
- [ ] ProGuard/R8 启用
- [ ] `--split-debug-info` 剥离调试符号
- [ ] ★ WebGL 预热：进入 Gallery 时创建隐藏 Canvas + WebGL context（对应 Web 端 T-S-07）

### 7.2 列表性能（60fps）

```dart
ListView.builder(
  itemExtent: 280,                      // 固定高度
  cacheExtent: 500,                     // 预加载
  addAutomaticKeepAlives: false,        // 释放不可见 Widget
  addRepaintBoundaries: true,           // 独立重绘
  itemBuilder: (_, i) => const ModelCard(),
);
```

### 7.3 图片优化

```dart
CachedNetworkImage(
  imageUrl: model.thumbnailUrl,
  memCacheWidth: 400,        // 缩放解码，节省 60% 内存
  memCacheHeight: 300,
  placeholder: (_, __) => const ShimmerLoader(),
);
```

### 7.4 内存管理（3D 场景致命）

```dart
class ViewerPage extends StatefulWidget {
  @override
  void dispose() {
    // 对应 Web 端 unmount 流程
    _engineManager?.dispose();      // 释放引擎
    imageCache.clear();
    imageCache.clearLiveImages();
    super.dispose();
  }
}
```

### 7.5 包体积控制

```
目标：APK < 45MB, AAB < 35MB（含 Unity engine 增量 +15-30MB）

- [ ] --split-per-abi 按架构分包
- [ ] 只保留 zh+en 本地化
- [ ] ProGuard 移除未使用 Flutter Plugin 代码
- [ ] Unity 资源 Texture Compression 启用 ASTC
- [ ] KIRI SDK 懒加载（进入拍摄页时才加载）
```

### 7.6 离线缓存策略

| 资源类型 | 策略 | 时长 | 对应 Web 端 |
|---------|------|:--:|-----------|
| 模型 (.RAD/.splat) | Hive 存储 | 7 天 | Cache First |
| 缩略图 | CachedNetworkImage | 30 天 | 30d |
| Unity Engine | APK 内置 | - | 无缓存 |
| KIRI SDK | APK 内置 | - | 无缓存 |
| API 数据 | Hive | 1 小时 | - |

---

## 8. 部署阶段：CI/CD 与发版

### 8.1 CI/CD 流水线

```yaml
# codemagic.yaml
workflows:
  web3d-android:
    name: Web3D Android Build
    environment:
      flutter: 3.27.0
    scripts:
      - flutter pub get
      - flutter analyze
      - flutter test
      - flutter build appbundle --release
    artifacts:
      - build/app/outputs/bundle/release/*.aab
```

### 8.2 发版检查清单

**Android 发版前**：
- [ ] versionCode 递增
- [ ] versionName 更新
- [ ] 签名配置正确
- [ ] ProGuard 无遗漏
- [ ] `flutter build appbundle` 成功
- [ ] Google Play Console + 国内应用市场提交

**iOS 发版前**：
- [ ] version + build number 递增
- [ ] Info.plist 隐私描述完整（相机/照片/麦克风）
- [ ] TestFlight 内部测试 ≥ 3 天
- [ ] App Store Connect 提交

### 8.3 灰度策略

```
第 1 周：内部测试（10 人）
第 2 周：TestFlight + Google Play 内部测试（50 人）
第 3 周：1% 灰度 → 监控崩溃率 + Sentry
第 4 周：10% → 50% → 100%（崩溃率 < 0.1% 才全量）
```

---

## 9. Flutter 避坑清单

### 9.1 架构坑

| 坑 | 正确做法 |
|----|---------|
| StatefulWidget 滥用 | 默认 Stateless，仅交互态用 Stateful |
| BuildContext 异步使用 | `mounted` 检查 + Riverpod 自动取消 |
| Provider 嵌套地狱 | Riverpod `ref.watch`，不依赖 BuildContext |
| Dio 单例残留 | Provider 管理生命周期 |

### 9.2 性能坑

| 坑 | 正确做法 |
|----|---------|
| `Opacity` widget | `AnimatedOpacity` 或直接改 alpha |
| `ListView` 不设 `itemExtent` | 固定高度列表必须设 |
| `ClipRRect` 嵌套 | 只在最外层裁切 |
| `setState` 重建整棵树 | 拆分子 Widget + `const` 构造 |
| `Image.network` 无缓存 → 内存泄漏 | 全部改 `CachedNetworkImage` |
| `build()` 中创建对象 | 创建放 `initState` |

### 9.3 平台坑

| 坑 | 正确做法 |
|----|---------|
| Android 12+ 蓝牙权限 | `AndroidManifest.xml` 加 `BLUETOOTH_SCAN` |
| iOS 14+ ATT 弹窗 | `Info.plist` 加 `NSUserTrackingUsageDescription` |
| Android API 30+ 文件存储 | `path_provider` 应用内部目录 |
| iOS 后台任务 30s 限制 | `workmanager` 注册后台任务 |
| WebView 键盘遮挡 | `android:windowSoftInputMode="adjustResize"` |

### 9.4 3D 渲染特有坑

| 坑 | 正确做法 |
|----|---------|
| PlatformView Z 轴冲突 | Android `TextureLayer`，iOS `UiKitView` |
| Unity ↔ Flutter 通信延迟 > 16ms | 高频数据用 FFI 共享内存 |
| Unity 多实例 OOM | 全局单例 + pause/resume |
| 460MB PLY 加载 OOM | PagedSplats 流式 + ASTC/ETC2 压缩 |
| WebGL context 上限 16 个 | EngineManager 统一管理 + 销毁释放 |
| 引擎切换内存泄漏 | EngineManager 统一 umount → dispose |

### 9.5 拍摄/采集特有坑

| 坑 | 正确做法 |
|----|---------|
| Android 相机权限分版本 | API 33+ 需 `READ_MEDIA_VIDEO`，API < 33 用 `READ_EXTERNAL_STORAGE` |
| iOS 相机权限描述 | `Info.plist` 必须写清楚用途（"用于拍摄物体生成 3D 模型"） |
| KIRI SDK 初始化耗时 | 进入拍摄页前异步预热，不阻塞 UI |
| 大视频上传超时 | 分片上传 + 断点续传 + Dio 超时 ≥ 300s |
| 重建期间 App 切后台 | `AppLifecycleListener` 暂停/恢复重建任务 |

### 9.6 避免过度设计

- ❌ 不要一开始就 Clean Architecture 四层
- ❌ 不要每个页面单独建 feature 文件夹
- ❌ 不用 `get_it` + `injectable`（Riverpod 自带）
- ✅ 先跑通 首页→画廊→查看器→拍摄，再补周边
- ✅ 同一个 widget 出现第 3 次时再抽取

---

## 10. 质量闸门系统

> 直接翻译自 Web 端 v9.1 的 Gate Review 体系

### Gate 0：基础设施（Week 2 完成）

```
□ Flutter 项目初始化完成
□ Unity 沙盒可运行（独立验证）
□ WebView 降级沙盒可运行（复用现有 PlayCanvas）
□ 双引擎共存验证通过（无 context 冲突）
□ 设备分级逻辑正确（3 台真机各一台验证）
□ Bundle 预算设定（APK < 45MB）
□ 错误分类 6 类定义完成
```

### Gate 1：核心页面（Week 4 完成）

```
□ HomePage + GalleryPage + CapturePage UI 完成
□ 主题系统亮/暗切换正常
□ 路由全部可用
□ 网络层 Auth + Retry 拦截器正常
□ flutter analyze → 0 errors
□ flutter test --coverage → > 80%
```

### Gate 2：Unity 渲染（Week 6 完成）

```
□ Unity 引擎嵌入 Flutter 正常
□ 3DGS 渲染 > 45fps（高端）/ > 30fps（中端）
□ PagedSplats 流式加载正常
□ 渐进渲染状态机 5 阶段全部正常
□ 引擎切换 Unity ↔ WebView < 500ms
□ grep -r 'pages/' lib/engine/ → 空（物理隔离）
```

### Gate 3：WebView 降级（Week 6 完成）

```
□ WebView 降级渲染正常（复用现有 PlayCanvas）
□ 低端设备自动选择 WebView
□ 引擎切换失败自动回退
□ 6 类错误降级链全部覆盖
```

### Gate 4：拍摄模块（Week 8 完成）

```
□ KIRI Engine SDK 集成完成
□ 拍摄 → 上传 → 重建 → 预览闭环打通
□ AR 引导线 UI 正常
□ 拍摄权限流程正常（Android + iOS）
□ 重建进度实时显示
□ 生成的模型可正常渲染
```

### Gate 5：后处理 + 模板（Week 8 完成）

```
□ 后处理 3 档可切换（Full / Standard / Minimal）
□ 灯光 5 种可切换
□ 背景 5 种可切换
□ 低端设备自动关闭后处理
```

### Gate 6：生产就绪（Week 12 完成）

```
□ 性能达标：冷启<1.5s / 列表60fps / 渲染60fps(高)30fps(低)
□ 引擎切换 10 次零失败
□ WebGL 预热生效（预热后加载快于首次）
□ 离线缓存可用
□ Sentry 错误上报正常
□ 拍摄→生成→渲染全链路通过
□ a11y 通过（对比度 > 4.5:1）
□ 中英文 i18n 正常
```

---

## 11. 里程碑时间线

```
Week 1-2: 脚手架搭建              → Gate 0
  ├── 项目初始化 + 依赖安装
  ├── 主题系统（亮/暗）
  ├── 路由 + AppShell
  ├── 网络层 + 本地存储
  ├── 设备检测 + 渲染策略
  └── Unity 沙盒 + WebView 沙盒验证

Week 3-4: 核心页面                → Gate 1
  ├── HomePage + GalleryPage + ModelCard
  ├── EngineAdapter 接口 + EngineManager
  ├── ProgressiveRenderer（5 状态机）
  ├── 骨架屏 + 空状态
  └── 错误降级链

Week 5-6: 双引擎渲染              → Gate 2 + 3
  ├── Unity 原生渲染（PagedSplats 流式）
  ├── WebView 降级渲染
  ├── 引擎切换（< 500ms）
  ├── 后处理预设（Bloom/ACES/Vignette）
  └── 传统格式（GLB/OBJ/STL）

Week 7-8: 拍摄 + 用户系统         → Gate 4 + 5
  ├── CapturePage（AR 引导 + 拍摄）
  ├── KIRI Engine SDK 集成
  ├── 拍摄 → 重建 → 渲染闭环
  ├── 灯光/背景预设
  ├── ProfilePage + SettingsPage
  └── 微信登录 + 分享 SDK

Week 9-10: 测试 + 优化
  ├── 真机矩阵测试（7 台设备）
  ├── 性能优化（冷启/列表/内存/引擎）
  ├── Sentry + Firebase 监控接入
  └── 离线缓存 + Service Worker 映射

Week 11-12: 上线 + 灰度            → Gate 6
  ├── App Store + Google Play 提交
  ├── 国内应用市场提交
  ├── 1%→10%→50%→100% 灰度
  └── 监控指标稳定 < 0.1% 崩溃率
```

---

## 附录：关键依赖版本

```yaml
dependencies:
  flutter:
    sdk: flutter
  flutter_riverpod: ^2.5.0
  riverpod_annotation: ^2.3.0
  go_router: ^14.0.0
  dio: ^5.4.0
  retrofit: ^4.1.0
  hive: ^2.2.0
  hive_flutter: ^1.1.0
  shared_preferences: ^2.2.0
  cached_network_image: ^3.3.0
  shimmer: ^3.0.0
  flutter_screenutil: ^5.9.0
  flutter_svg: ^2.0.0
  flutter_unity_widget: ^2022.2.0
  camera: ^0.11.0
  permission_handler: ^11.0.0
  sentry_flutter: ^8.0.0
  firebase_performance: ^0.10.0
  package_info_plus: ^8.0.0
  device_info_plus: ^10.0.0
  intl: ^0.19.0
  flutter_localizations:
    sdk: flutter

dev_dependencies:
  flutter_test:
    sdk: flutter
  flutter_lints: ^4.0.0
  build_runner: ^2.4.0
  riverpod_generator: ^2.4.0
  freezed: ^2.5.0
  json_serializable: ^6.7.0
  mocktail: ^1.0.0
```
