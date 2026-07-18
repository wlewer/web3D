# 当前 Spark 渲染代码与 Spark 2.1.0 完整能力差距分析

> 基于 `@sparkjsdev/spark@^2.0.0` 的实际集成现状 vs Spark 2.1.0 完整能力
> 日期：2026-06-28

---

## 一、当前 Spark 已实现的能力（基础良好）

```
Base3DViewer.tsx 中的 Spark 集成：
  ✅ SparkRenderer 创建 + 添加到场景
  ✅ SplatMesh 加载（new SplatMesh({ url })）
  ✅ 模型缓存（内存 + 全局缓存 GlobalModelCache）
  ✅ PLY→SplatMesh 降级（失败回退标准 PLY）
  ✅ 多格式支持（SPZ/PLY/GLB）
  ✅ 动画循环（requestAnimationFrame + Spark render）
  ✅ 帧同步锁（renderingLockRef 防止累加器溢出）
  ✅ 清理/销毁（dispose + clear）
  ✅ 模型切换（url 变化时复用 WebGL 上下文）
  ✅ WebGL Context Lost 处理

SparkViewer.tsx 中的 Spark 集成：
  ✅ SparkRenderer 创建
  ✅ SplatMesh 加载（带进度 + 超时保护）
  ✅ OrbitControls 交互
  ✅ 粒子背景 + 展示台装饰
  ✅ FPS 监控
  ✅ 错误/空状态处理
```

---

## 二、缺失的核心能力（需补强）

### 2.1 缺失功能清单

```
缺失功能                         重要性    影响
──────────────────────────────────────────────────────
❌ loadRad() 流式加载              🔴 P0   大模型无渐进体验
❌ setLoDBudget() LoD 预算控制      🔴 P0    移动端性能无保障
❌ setFoveatedEnabled() 注视点渲染  🟡 P1    移动端帧率不足
❌ .RAD 格式预处理流水线             🔴 P0    无法使用流式能力
❌ build-lod 命令行工具集成          🔴 P0    无法生成 .RAD
❌ 相机路径动画（环形飞行/特写）      🟡 P1    展示形式单调
❌ 镜头保存/恢复（save+restore）    🟡 P1    用户视角不持久
❌ 灯光模板系统（日景/夜景/影棚）    🟡 P1    展示效果单一
❌ 背景模板系统（纯色/HDR/渐变色）   🟡 P1    场景氛围不能调
❌ 后处理特效（bloom/tone mapping） 🟢 P2    视觉质量差一档
❌ WebP 海报叠加（加载时显示缩略图） 🟡 P1    加载期黑屏体验差
❌ 设备分级降级（高低端自适应）      🟡 P1    低端机卡顿
❌ 触摸手势完全适配                🟡 P1    移动端操作不自然
❌ 模板持久化 API                  🟢 P2    设置不能保存
```

### 2.2 代码级差距明细

```typescript
// ─── 当前代码（Spark 1.x 兼容模式）───
import { SparkRenderer, SplatMesh } from '@sparkjsdev/spark';

// 基本加载 - 等待完整下载
const splat = new SplatMesh({ url: modelUrl });
spark.add(splat);
await splat.initialized;

// 渲染
spark.update({ scene, camera });
spark.render(scene, camera);


// ─── Spark 2.1.0 完整能力 ───
import { 
  SparkRenderer, 
  SplatMesh, 
  loadRad,           // ← 新增：流式加载
  setLoDBudget,       // ← 新增：LoD 预算
  setFoveatedEnabled, // ← 新增：注视点渲染
  loadSplat,          // ← 新增：简化加载
} from '@sparkjsdev/spark';

// 1. 小场景直接加载（同旧版）
const splat = await loadSplat(url);  // .ply / .spz / .splat

// 2. 大场景流式加载（RAD 格式）
const radSplat = await loadRad(url + '/scene.rad');
radSplat.setLoDBudget(500000);       // 50万 splats 预算
radSplat.setFoveatedEnabled(true);   // 注视点渲染（中心清晰
                                     // 边缘模糊，大幅省性能）
scene.add(radSplat.group);

// 3. 每帧更新（必需，否则不显示）
renderer.setAnimationLoop(() => {
  radSplat.update(camera);           // 更新 LoD 选择 + 流式调度
  renderer.render(scene, camera);
});
```

---

## 三、Spark 2.0 → 2.1.0 版本差异

| 特性 | Spark 2.0.x（当前） | Spark 2.1.0（最新） |
|------|-------------------|-------------------|
| `loadRad()` | ✅ 有 | ✅ 有 + 性能优化 |
| `loadSplat()` | ❌ | ✅ 新增（简化加载） |
| `setLoDBudget()` | ✅ 有 | ✅ 有 + 动态预算 |
| `setFoveatedEnabled()` | ✅ 有 | ✅ 有 + 自适应 |
| 虚拟内存 | ✅ 基础版 | ✅ 优化版 |
| 渐进流式 | ✅ 基础 | ✅ 加速加载 |
| `SparkRenderer` 构造 API | `{ renderer }` | `{ renderer }` 兼容 |
| `SplatMesh` 构造 API | `{ url }` | `{ url }` 兼容 |
| `.RAD` 格式 | v1 | v2（更小更快） |
| `build-lod` CLI | ✅ | ✅ + 多线程 |

**结论：升级到 2.1.0 是兼容的，API 不变，只有新增。**

---

## 四、升级到 Spark 2.1.0 完整能力需要的工作量

### Phase 1：升级依赖 + 增加流式加载（2天）

```
文件修改清单：
  ─ src/web-frontend/package.json
    "@sparkjsdev/spark": "^2.0.0" → "^2.1.0"

  ─ src/web-frontend/showcase/hooks/useSplatLoader.ts（新建）
    ├── loadSmallSplat(url)      → 小场景直接加载
    ├── loadStreamingRad(url)    → 大场景流式加载
    ├── setSplatBudget(count)    → 动态 LoD 预算
    └── toggleFoveated(on)       → 注视点渲染开关

  ─ src/web-frontend/showcase/components/ProgressiveRenderer.tsx（新建）
    ├── 接收 thumbnailUrl + splatUrl
    ├── 先显示 WebP 缩略图
    ├── 同时后台加载 Spark
    ├── 加载完成后淡出缩略图
    └── 根据设备级别设置 LoD 预算
```

### Phase 2：.RAD 预处理流水线（1天）

```bash
# 构建脚本：scripts/build-lod.sh / build-lod.bat
# 功能：将 .ply / .spz 转换为 .RAD 格式

spark build-lod input.ply output.rad --quality high

# 集成到模型上传流程：
# 用户上传 .ply → 自动触发 build-lod → 生成 .rad 文件
# stream_url 指向 .rad 文件夹
```

### Phase 3：模板系统（3天，独立于 Spark 升级）

```
  ─ src/web-frontend/showcase/utils/templateUtils.ts（新建）
    ├── 灯光模板切换（Three.js 灯光参数）
    ├── 背景模板切换（scene.background / HDR）
    └── 相机模板切换（OrbitControls 参数）

  ─ src/web-frontend/showcase/components/TemplateSelector.tsx（新建）
    ├── 下拉/浮层选择模板
    ├── 实时切换场景
    └── 保存自定义模板
```

### Phase 4：设备分级 + 性能自适应（1天）

```
  ─ src/web-frontend/showcase/hooks/useDeviceDetect.ts（新建）
    ├── detectTier() → 'high' | 'medium' | 'low'
    ├── getSplatBudget() → 600万/300万/100万
    └── getRendererParams() → WebGL分辨率/后处理配置

  ─ 联动 ProgressiveRenderer：
    ├── high: 600万 budget + foveated on + bloom
    ├── medium: 300万 budget + foveated on + no bloom
    └── low: 100万 budget + foveated on + low resolution
```

---

## 五、当前代码的潜在风险

### 5.1 SparkViewer.tsx 中的问题

```typescript
// 问题1：initScene 中用 setTimeout 延迟 100ms 执行
// 如果用户快速切换页面，组件已卸载但 setTimeout 仍会执行
useEffect(() => {
  const timer = setTimeout(() => {    // ← 竞态风险
    initScene();
    loadSplatModel();
    animate();
  }, 100);
  return () => {
    clearTimeout(timer);               // ← 已清理 ✅
    // 但 initScene 可能已在其他 timer 中执行完毕
  };
}, []);

// 问题2：createPlaceholderModel 在加载失败时调用
// 但此函数内部有 setTimeout：
setTimeout(() => {
  setLoading(false);
  setModelLoaded(true);
}, 300);
// 组件卸载后这个 setState 会执行 → 内存泄漏 ❌（缺少 cancelled 标志）

// 问题3：产品标签没有性能预算
// 每个标签创建一个 CanvasTexture（256x128），products 数量多时内存暴涨
// 应有最大数量限制

// 问题4：粒子背景固定 3000 粒子
// 在低端设备上也应减半
```

### 5.2 Base3DViewer.tsx 中的问题

```typescript
// 问题1：SparkRenderer 的帧渲染缺少错误隔离
// 当 spark.update() 抛出异常时，整个动画循环中断
// 虽然有 renderingLockRef 保护，但没有局部 try-catch 包裹单个 spark 渲染

// 问题2：SplatMesh 清理顺序
// 先清理 SplatMesh, 再置空 sparkRef, 最后 dispose renderer
// 但如果 SplatMesh.dispose() 异步操作未完成，renderer.dispose() 会提前释放资源

// 问题3：全局缓存没有大小限制
// modelCacheRef 是 Map<string, Object3D | SplatMesh>，无限制增长
// 长时间浏览会导致内存 OOM
```

---

## 六、总结

### 基础良好 ✅
Spark 2.0 已正确集成在项目中，能正常工作。

### 核心缺失 ❌（必须补齐）
```
1. 流式加载（loadRad + .RAD 格式）       → 大模型即点即看
2. LoD 预算控制（setLoDBudget）          → 移动端性能保障
3. 设备分级降级                          → 低端机不卡顿
4. WebP 海报叠加                         → 加载期不黑屏
```

### 增强需求 🟡（提升体验）
```
5. 注视点渲染 → 移动端帧率 +50%
6. 相机路径动画 → 展示更生动
7. 模板系统 → 场景风格可切换
8. 后处理特效 → 视觉品质提升
```

### 总工作量估计

```
升级到 Spark 2.1.0  + 补齐流式加载       2天
.RAD 预处理流水线                         1天
设备分级 + WebP 海报                      1天
模板系统（独立于 Spark）                   3天
相机保存 + 动画路径                        2天
后处理特效                               1天
────────────────────────────────
总计                                    10天
```
