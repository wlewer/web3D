# 3DGS 引擎渲染技术优化报告 v2.0

## 概述

本次优化全面提升了 3DGS 渲染引擎的技术架构，实现了**顶尖引擎渲染技术**，支持多种格式和引擎的智能调度。

## 优化内容

### 1. EngineManager v2.0 统一引擎管理器

**文件**: `src/showcase/engine/EngineManager.ts`

**核心改进**:
- ✅ 完整支持 6 种引擎：Spark、MKelloGG、Threepipe、Aholo、iframe、PlayCanvas
- ✅ 引擎回退链机制：某引擎失败时自动尝试下一个
- ✅ 智能引擎选择：根据设备能力 + 格式 + 文件大小
- ✅ 截图功能：`captureScreenshot()`
- ✅ 相机状态管理：`getCameraState()`

```typescript
// 引擎回退链
const FALLBACK_CHAIN = {
  spark: ['threepipe', 'iframe'],
  mkkellogg: ['spark', 'threepipe', 'iframe'],
  threepipe: ['spark', 'iframe'],
  // ...
};
```

### 2. B星级后处理系统

**文件**: 
- `src/showcase/engine/SparkEngineAdapter.ts`
- `src/showcase/engine/MKelloGGEngineAdapter.ts`
- `src/showcase/engine/ThreepipeEngineAdapter.ts`
- `src/showcase/engine/postProcessing.ts`

**后处理效果**:
| 引擎 | Bloom | SSAO | ToneMapping | Vignette |
|------|-------|------|-------------|----------|
| Spark | ✅ | - | ✅ ACES | ✅ |
| MKelloGG | ✅ | - | ✅ ACES | - |
| Threepipe | ✅ | ✅ | ✅ ACES | - |

**性能分级配置**:
```typescript
const POST_PROCESSING_CONFIG = {
  high: { enabled: true, bloomStrength: 0.35, ssaoEnabled: true },
  medium: { enabled: true, bloomStrength: 0.2, ssaoEnabled: false },
  low: { enabled: false, bloomStrength: 0, ssaoEnabled: false },
};
```

### 3. 智能引擎选择策略 v2.0

**文件**: `src/showcase/utils/formatDetector.ts`

**设备检测**:
- WebGL 能力检测
- GPU 型号识别（NVIDIA/Radeon/Intel）
- 内存大小检测
- 移动设备识别

**引擎选择策略**:
```
1. 压缩格式专用引擎
   - KSPLAT/RAD → mkkellogg

2. SuperSplat 原生格式
   - SPZ/SPLAT → playcanvas

3. PLY 文件大小策略
   - >500MB → iframe（稳定性优先）
   - >100MB → playcanvas（流式渲染稳定）
   - ≤100MB + 高端设备 → spark（流式 LOD + 后处理）
   - ≤100MB + 低端设备 → iframe

4. 传统 3D 格式
   - GLB/GLTF/OBJ/STL → threepipe（支持最全面）
```

### 4. 各引擎适配器优化

| 引擎 | 后处理 | LOD | 降级策略 | 性能分级 |
|------|--------|-----|----------|----------|
| **Spark** | ✅ Bloom + ToneMapping | ✅ 流式 LOD | → Threepipe → iframe | ✅ High/Medium/Low |
| **MKelloGG** | ✅ Bloom + ToneMapping | ✅ KSplatViewer | → Three.js PointsMaterial | ✅ High/Medium/Low |
| **Threepipe** | ✅ Bloom + SSAO | ✅ threepipe 内置 | → Spark → iframe | ✅ High/Medium/Low |
| **Aholo** | - | - | → Spark → Threepipe | 实验性 |
| **iframe** | 取决于 viewer26 | viewer26 内置 | - | viewer26 控制 |

### 5. 渲染质量配置

**渲染器配置**:
```typescript
const rendererConfig = {
  antialias: true,
  alpha: false,
  powerPreference: 'high-performance',
  logarithmicDepthBuffer: true,  // 深度缓冲优化
};

const toneMapping = {
  type: THREE.ACESFilmicToneMapping,
  exposure: 1.0,
};
```

**灯光系统**:
```typescript
const lights = [
  new THREE.AmbientLight(0xffffff, 0.5),      // 环境光
  new THREE.DirectionalLight(0xffffff, 1.0),   // 主光源
  new THREE.HemisphereLight(0x87ceeb, 0x444444, 0.3), // 天空光
];
```

## 性能优化

### 1. LOD 预算配置
```typescript
const LOD_BUDGETS = {
  high: 6_000_000,   // 600万点
  medium: 3_000_000, // 300万点
  low: 1_000_000,    // 100万点
};
```

### 2. 渐进式加载
- 大文件自动降级到 iframe
- 流式加载支持
- 加载进度显示

### 3. 内存管理
- GPU 资源释放（dispose）
- 模型切换时清理旧资源
- 防止内存泄漏

## 使用方式

### 自动选择最佳引擎
```typescript
import { selectBestEngine, detectDeviceTier } from '../utils/formatDetector';

const deviceTier = detectDeviceTier();
const engine = selectBestEngine('ply', 50 * 1024 * 1024, deviceTier);
// 自动根据设备、格式、文件大小选择最佳引擎
```

### 手动切换引擎
```typescript
const em = new EngineManager();
await em.mount(container, 'high');
await em.loadModel('/models/test.ply');

// 手动切换到其他引擎
await em.switch('threepipe');
```

### 获取截图
```typescript
const screenshot = await em.captureScreenshot();
```

## 兼容性

| 设备类型 | 推荐引擎 | 后处理 |
|----------|----------|--------|
| 高端桌面（独显 + >4GB 内存） | Spark | Bloom + SSAO |
| 中端桌面（集显 + 2-4GB 内存） | Spark | Bloom |
| 低端设备 / 移动端 | iframe | viewer26 控制 |
| 超大文件（>500MB） | iframe | viewer26 控制 |

## 技术栈

- **Three.js**: r160+
- **@sparkjsdev/spark**: Spark 渲染器
- **threepipe**: 多格式通用引擎
- **three/addons**: 后处理（Bloom、SSAO、OutputPass）

## 版本历史

- **v2.0** (2026-07-02): 全面优化，支持 B星级后处理、智能引擎选择
- **v1.0** (2026-04): 初始版本，多引擎架构

## 未来优化方向

1. WebGPU 渲染器支持
2. WASM 加速的 KSplatViewer
3. 多模型同时渲染
4. 云端渲染支持
5. 更多后处理效果（SSAO、Vignette）
