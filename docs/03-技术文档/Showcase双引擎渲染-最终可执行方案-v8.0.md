# Showcase 双引擎渲染模块——最终可执行方案 v8.0（唯一有效版本）

> 本文件是唯一有效执行方案。v3.0~v7.0 全部作废，以本文为准。
> 合并了所有版本的核心内容：技术指标 + Pre-Phase + 31任务 + 7道Gate + 商业级补丁
> 日期：2026-06-28

---

## 卷一：商业级技术指标

TOP-TIER 标准：首屏 < 1.5s | 桌面 60fps | 移动 30fps | 内存 < 500MB/500万

### 1.1 加载速度

| 格式 | 当前 | 目标 | 关键手段 |
|------|------|------|---------|
| .ply | 5-15s | 0.5s 首帧 | Spark PagedSplats 流式 |
| .spz | 3-8s | 0.5s 首帧 | Spark PagedSplats 流式 |
| .sog | 2-5s | 1s 首帧 | Aholo 原生加载 |
| .RAD | — | < 0.5s | Spark 新格式 |
| .glb/.obj/.stl | 1-5s | < 1s | Three.js 标准加载 |

### 1.2 7 大类 32 项技术指标

```
Category 1 - 加载（5 项）：
  □ 首屏 < 1.5s  □ 渐进首帧 < 0.5s  □ 全量 < 5s  □ 无黑屏  □ 海报过渡
Category 2 - 渲染（4 项）：
  □ 桌面 60fps  □ 移动 30fps  □ WebGL 自动恢复  □ 帧同步锁
Category 3 - 内存（4 项）：
  □ 500万 < 500MB  □ 卸载即释放  □ LRU 缓存  □ 显存回收
Category 4 - 视觉（4 项）：
  □ bloom  □ tone mapping  □ vignette  □ HDR 环境
Category 5 - 格式（5 项）：
  □ .ply/.spz/.splat  □ .sog/.RAD/.ksplat/.lcc  □ .glb/.obj/.stl  □ 纹理  □ 自动检测
Category 6 - 交互（5 项）：
  □ 触摸旋转  □ 触摸缩放  □ 双击聚焦  □ 键盘  □ 引擎切换 < 500ms
Category 7 - 移动端（5 项）：
  □ 微信兼容  □ 低端机降级  □ 离线缓存  □ 数据用量提示  □ Service Worker
```

---

## 卷二：零风险架构

### 2.1 物理隔离（Showcase 模块禁止引用旧代码）

```
src/web-frontend/src/
  ├── pages/              ← 不动（Gallery/SuperSplat/Home 完全保留）
  ├── components/3d/      ← 不动（Base3DViewer/SparkViewer 完全保留）
  └── showcase/           ← 全新独立模块
      ├── ShowcaseApp.tsx       ← 独立入口
      ├── engine/               ← SparkAdapter + AholoAdapter + EngineManager
      ├── components/           ← 全新组件
      ├── hooks/                ← 全新 Hook
      ├── store/                ← Zustand
      ├── types/                ← 独立类型
      └── __tests__/            ← 测试

禁用的 import：
  import ... from '../pages/'          ❌
  import ... from '../components/3d/'  ❌
  import ... from '../components/SparkViewer' ❌

允许的 import：
  import ... from 'react / three / @sparkjsdev/spark / @manycore/aholo-viewer'  ✅
  import ... from '../../i18n'        ✅  （通用工具）
  import ... from '../Gallery/gallery.api'  ✅  （共享 API）
```

### 2.2 引擎选择与切换

```
EngineManager 统一管理：
  自动选择（设备 + 场景大小 + 用户偏好）
  手动切换（"极致性能 Aholo" / "定制展示 Spark"）
  切换 < 500ms（保存相机 → 销毁旧引擎 → 创建新引擎 → 加载模型 → 恢复相机）
  失败自动回退到原引擎
```

### 2.3 所有格式渲染路径

```
3DGS:  .RAD → Spark PagedSplats
       .ply/.spz → <200万? Spark : Aholo
       .sog → Aholo 原生
       .lcc → Aholo 最优
传统:  .glb/.gltf/.obj/.stl → Three.js
兜底:  格式不支持 → 显示缩略图 + 提示
```

---

## 卷三：完整执行任务（31 个任务 + 4 商业任务）

### Pre-Phase（5 天）— 技术尽职调查

```
P-001 沙盒验证 Spark + Aholo 独立运行          [8h]
P-002 记录性能基线：FCP/LCP/FPS/内存/bundle     [4h]
P-003 Bundle 体积预算，超限懒加载               [4h]
P-004 浏览器兼容性矩阵（8 种环境）              [4h]
P-005 后端 API + npm API 契约确认               [4h]
P-006 错误分类学：6类错误处理策略               [4h]
P-007 质量门禁定义：5道 Gate 标准               [4h]
P-008 业界官网分析：superspl.at/splatware.com    [4h]

→ Gate 0：全部通过才能进 Phase 0
```

### Phase 0（3 天）— 基础设施

```
T-001 清理 src/ 冗余（editor/supersplat/supersplat-viewer/splat-transform → oldFile）[2h]
T-002 升级 Spark @sparkjsdev/spark@^2.1.0     [1h]
T-003 安装 Aholo @manycore/aholo-viewer       [1h]
T-004 验证 Spark API 兼容性（读 .d.ts）         [2h]
T-005 创建 showcase/ 9 个子目录                [2h]
T-006 验证 Aholo 实际 API（读 .d.ts）           [2h]
T-007 更新 Vite 配置（WASM + chunk + target）   [2h]
T-008 安装 splat-transform CLI                [1h]
T-S-01 创建 Zustand Store（4 个 slice）         [3h]
T-S-02 注册 /showcase 路由，确认不干扰旧页面    [2h]
T-S-03 配置 React.lazy 懒加载                  [1h]

→ Gate 1：Phase 0 全部完成，npm run build 通过，/showcase 空壳可访问
```

### Phase 1（5 天）— Spark 引擎

```
T-101 useDeviceDetect：GPU/内存/网络/iOS/微信检测 [4h]
T-102 sparkLoader 纯函数：SplatLoader + PagedSplats + 取消支持 [5h]
T-103 ProgressiveRenderer：5状态 + 海报 + canvas-blur + ResizeObserver [8h]
T-104 useSplatCamera：保存/恢复/URL持久化        [4h]
T-105 后处理：bloom + tone mapping + vignette [6h]
T-106 SparkEngineAdapter（纯类，不用 Hook）       [6h]
T-107 useEngine Hook（React 封装层）              [2h]

→ Gate 2：Spark 渲染 3DGS 正常，FPS > 45，零引用旧代码
```

### Phase 2（5 天）— Aholo 引擎

```
T-201 Aholo 基础渲染（根据 T-006 实际 API）     [6h]
T-202 Aholo 多档位配置（效果/均衡/极限）         [4h]
T-203 Aholo Chunk-LOD 流式加载                  [5h]
T-204 AholoEngineAdapter 完整版                  [5h]

→ Gate 3：Aholo 渲染正常，FPS > 55，比 Spark 快 30%+
```

### Phase 3（3 天）— 引擎管理

```
T-301 EngineManager（统一创建/销毁/切换/异常处理）[8h]
T-302 EngineSelector UI（双引擎按钮）             [4h]
T-303 引擎切换动画（淡入淡出）                    [4h]
T-S-04 过渡动画组件                               [4h]

→ Gate 4：引擎切换 < 500ms，10 次切换零失败
```

### Phase 4（5 天）— 模板系统

```
T-401 灯光预设 5 种（日景/夜景/影棚/艺术/产品）   [6h]
T-402 背景预设 5 种（黑/白/渐变/HDR/透明）       [4h]
T-403 相机预设 5 种（orbit/fly/closeup/panoramic/custom）[6h]
T-404 模板选择器 UI（3 Tab × 5 预设）             [6h]
T-405 飞行路径动画（Catmull-Rom 曲线）            [4h]

→ Gate 5：15 种预设全部可切换，效果可区分
```

### Phase 5（5 天）— 质量保障

```
T-501 触摸手势（旋转/缩放/双击聚焦/上滑关闭）     [6h]
T-502 自动化性能基准测试                           [6h]
T-503 性能问题修复                                [8h]
T-504 完整错误降级链（6类错误×2引擎）              [6h]
T-S-05 WebGL Context Lost 自动恢复                [4h]
T-S-06 代码分割验证（首屏 < 500KB）               [2h]

→ Gate 6：所有指标达标，通过最终上线审查
```

### 商业级补丁（2 天）

```
T-BIZ-01 Sentry 错误监控集成                    [4h]
T-BIZ-02 Web Vitals 性能监控                    [2h]
T-BIZ-03 SEO 元标签 + JSON-LD 结构化数据        [3h]
T-BIZ-04 无障碍 a11y 审计                       [4h]
```

---

## 卷四：7 道 Gate Review 检查清单

### Gate 0（Pre-Phase 完成后）

```
□ P-001 沙盒全部通过（Spark/Aholo/双引擎共存）
□ P-002 性能基线已存档
□ P-003 Bundle 预算上限 3MB，已配懒加载
□ P-004 8 种浏览器降级策略明确
□ P-005 所有 API 已确认可用
□ P-006 错误分类学已定义
□ P-007 5 道质量门禁已写入项目文档
□ P-008 业界 5 种设计模式已提取
```

### Gate 1（Phase 0 完成后）

```
□ T-001~008 + T-S-01~03 全部验收通过
□ npm run build 编译通过
□ /showcase 路由可访问（空壳）
□ /gallery /supersplat-gallery 不受影响
```

### Gate 2（Phase 1 完成后）

```
□ Spark 3DGS 模型渲染正常，FPS > 45
□ 渐进渲染：海报→canvas 过渡无黑屏
□ 后处理：bloom+tone mapping+vignette 工作正常
□ grep -r 'pages/\|components/3d/' src/showcase/ → 空
□ npm run type-check → 0 errors
□ npm run test -- --coverage → > 80%
```

### Gate 3（Phase 2 完成后）

```
□ Aholo 模型渲染正常
□ 多档位切换 FPS 变化可测量
□ Aholo FPS 比 Spark 高 30%+
```

### Gate 4（Phase 3 完成后）

```
□ 引擎自动选择正确（3 种条件各测试）
□ 手动切换 < 500ms，连续 10 次零失败
□ 切换时相机位置一致
□ 切换失败自动回退
```

### Gate 5（Phase 4 完成后）

```
□ 灯光 5 种效果可区分
□ 背景 5 种正常显示
□ 相机 5 种可切换，飞行路径平滑
□ 模板选择器 UI 交互正常
```

### Gate 6（Phase 5 + 商业补丁完成后）

```
□ T-501~504 + T-S-05~06 + T-BIZ-01~04 全部验收
□ 性能指标达标：加载 < 1.5s / 桌面 60fps / 移动 30fps / 内存 < 500MB
□ Sentry 错误上报正常
□ SEO 元标签正确
□ a11y 审计通过
□ 部署到 staging 环境验证
```

---

## 卷五：质量保障机制

### 每周合规扫描

```
1. 引用检查：find showcase/ -name '*.ts' -o -name '*.tsx' | xargs grep -l 'pages/\|components/3d/'
   → 必须空
2. 类型检查：npm run type-check → 0 errors
3. 性能快照：与基线对比，下降 > 10% 需回退
4. 覆盖率的：npm test -- --coverage --collectCoverageFrom='src/showcase/**' → > 80%
```

### 每个任务的"北极星三问"

```
① 是否偏离"让 3DGS 渲染更快更好"的核心目标？
② 是否引用了 pages/ 或 components/3d/ 的旧代码？
③ 是否导致现有测试失败？
→ 任一"是"→ 立即修正
```

### 错误降级链

```
EngineAdapter.loadModel:
  try { 加载 .RAD } catch {
    try { 加载 .ply } catch {
      try { 切换到另一引擎 } catch {
        显示海报 + 错误提示 + 重试按钮
      }
    }
  }
```

---

## 卷六：执行时间线

```
           阶段             天数      交付物            Gate
──────────────────────────────────────────────────────────
Pre-Phase  技术验证           5    技术可行性确认         Gate 0
Phase 0    基础设施           3    模块骨架可用          Gate 1
Phase 1    Spark 完全体       5    Spark 渲染正常        Gate 2
Phase 2    Aholo 集成         5    Aholo 渲染正常        Gate 3
Phase 3    引擎管理           3    双引擎可切换          Gate 4
Phase 4    模板系统           5    15种预设可用          Gate 5
Phase 5    质量保障           5    性能达标              Gate 6
BIZ        商业补丁           2    Sentry/SEO/a11y      上线审查
──────────────────────────────────────────────────────────
总计                         33   可上线
```

---

## 附录：文档废弃声明

```
以下文档已被 v8.0 完全取代，请勿继续参考：

  废弃                         原因
  ─────────────────────────────────────────────────
  双引擎顶尖渲染方案-v3.0.md     合并到 v8.0 卷三
  双引擎顶尖渲染-终极提升方案-v4.0.md  合并到 v8.0 卷一
  双引擎最终评估与可执行任务书-v5.0.md 合并到 v8.0 卷三
  双引擎执行方案-最终审查与修正-v5.1.md 内容已体现在 Gate 中
  双引擎执行方案-前端引擎极致审查-v5.2.md 1个关键修复（Hook→纯函数）已合并
  双引擎Showcase-零风险执行前审查-v6.0.md 合并到 v8.0 Pre-Phase
  双引擎Showcase-商业级0到1执行质量保障-v7.0.md 合并到 v8.0 卷四/卷五

从 v8.0 开始，所有开发以本文为唯一依据。
```
