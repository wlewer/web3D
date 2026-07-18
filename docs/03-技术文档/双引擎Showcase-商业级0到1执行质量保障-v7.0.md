# 双引擎 Showcase——商业级 0 到 1 完整执行质量保障体系 v7.0

> 从 Pre-Phase 到 Phase 5 的每一关质量门禁
> 确保每步验证前序成果、不偏离核心、达到商业级交付标准
> 日期：2026-06-28

---

## 一、商业级交付的 9 大维度

商业级软件不仅仅是"能跑"，必须在以下 9 个维度全部达标：

```
┌─────────────────────────────────────────────────────────────────────────┐
│ 商业级交付标准                                                         │
├─────────────────────────────────────────────────────────────────────────┤
│  1. 功能完整：所有用户场景可操作，无未实现的路径                        │
│  2. 性能达标：加载 < 1.5s，桌面 60fps，移动 30fps                      │
│  3. 稳定可靠：无崩溃，错误有降级，WebGL 丢失可恢复                     │
│  4. 安全合规：无 XSS，无敏感泄露，输入已转义                           │
│  5. 无障碍：键盘可操作，屏幕阅读器可读，色彩对比度达标                 │
│  6. 国际化：中英文完整，日期/数字本地化                                │
│  7. 可监控：关键性能指标上报，错误日志采集，用户行为追踪               │
│  8. 可维护：代码规范，类型完整，文档齐全，新人可接手                   │
│  9. 可部署：CI/CD 流水线，版本回滚，灰度发布                           │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 二、Phase Gate Review：每阶段过关才能进入下一阶段

```
┌─────────────────────────────────────────────────────────────────────────┐
│ 整体流程：                                                              │
│                                                                         │
│  Pre-Phase ─[Gate 0]→ Phase 0 ─[Gate 1]→ Phase 1 ─[Gate 2]→ Phase 2  │
│                     [Gate 3]→ Phase 3 ─[Gate 4]→ Phase 4               │
│                     [Gate 5]→ Phase 5 ─[Gate 6]→ 上线                  │
│                                                                         │
│  每个 Gate 是一份检查清单，不通过不能进入下一阶段                        │
└─────────────────────────────────────────────────────────────────────────┘
```

### Gate 0：Pre-Phase → Phase 0（技术可行性确认）

```
□ P-001 沙盒验证全部通过
  □ SparkRenderer + SplatMesh + SplatLoader 在独立项目中渲染正常
  □ Aholo createViewer + loadSplat 在独立项目中渲染正常
  □ 双引擎同页面无 WebGL context 冲突
  □ 沙盒测试目录已清理

□ P-002 性能基线已记录
  □ FCP / LCP / 模型加载时间 / FPS / 内存 五项数据已存档

□ P-003 Bundle 体积预算已设定
  □ 总上限 3MB，超限自动懒加载
  □ Spark 和 Aholo 配置为动态 import

□ P-004 浏览器兼容性矩阵完成
  □ 8 种浏览器/设备的支持情况和降级策略均已明确
  □ 微信小程序方案已确认（强制 webgl=1 + nofx=1）

□ P-005 API 契约全部确认
  □ 后端 API：/models/public /models/{id}/thumbnail /templates 均可用
  □ Spark npm API：SparkRenderer SplatMesh SplatLoader PagedSplats 已确认
  □ Aholo npm API：待 T-006 验证（见风险）

□ P-006 错误分类学已定义
  □ 6 类错误（WebGL/Spark/Aholo/模型/模板/网络）处理策略明确

□ P-007 代码质量门禁已定义
  □ 5 道 Gate 标准已写入项目文档

□ P-008 业界官网分析完成
  □ 5 个必须实现的设计模式已提取

→ Gate 0 未通过：退回修复，直到全部通过
→ 预计耗时：5 天
```

### Gate 1：Phase 0 → Phase 1（基础设施完成确认）

```
□ T-001 旧目录已清理
  □ src/editor/ src/supersplat/ src/supersplat-viewer/ src/splat-transform/ 已移到备份
  □ src/ 只保留 web-frontend/ 和 opensource/

□ T-002 Spark 升级完成
  □ package.json 显示 @sparkjsdev/spark@^2.1.0
  □ npm run dev 正常启动，无编译/运行时报错

□ T-003 Aholo 安装完成
  □ package.json 显示 @manycore/aholo-viewer
  □ npm run build 编译通过

□ T-004 Spark API 验证
  □ .d.ts 中所有需要用到的 API 已确认存在
  □ API 差异已记录到 docs/references/

□ T-005 模块目录创建
  □ showcase/ 下 9 个子目录齐全
  □ showcase/index.ts 可被 import

□ T-006 Aholo API 验证（关键！）
  □ 读取 .d.ts 确认 createViewer/loadSplat/setConfig 等 API
  □ 如果与假设不符 → 更新 T-201~204 设计
  □ 如果 Aholo 不可用 → 标记风险，准备纯 Spark 回退方案

□ T-007 Vite 配置更新
  □ WASM 文件被正确打包（检查 build 产物）
  □ chunk splitting 配置正确（showcase 单独 chunk）
  □ build.target 支持 WASM

□ T-008 CLI 安装
  □ npx @playcanvas/splat-transform build-lod 可执行

□ T-S-01 Zustand Store 创建
  □ 定义 engine/template/camera/viewer 四个 slice
  □ 类型完整，零 any

□ T-S-02 路由注册
  □ /showcase → <ShowcaseApp /> 映射成功
  □ 旧页面 /gallery /supersplat-gallery 完全不受影响

□ T-S-03 懒加载配置
  □ ShowcaseApp 使用 React.lazy() 加载
  □ 首屏不加载 Spark/Aholo WASM

→ Gate 1 未通过：退回 Phase 0 修复
→ Gate 1 验证方式：npm run build + 浏览器打开 /showcase（显示空壳即可）
→ 预计耗时：3 天
```

### Gate 2：Phase 1 → Phase 2（Spark 引擎完成确认）

```
□ T-101 useDeviceDetect
  □ GPU 分级正则覆盖 10 种以上设备
  □ iOS 隐私模式有 UA 回退方案
  □ 单元测试覆盖 3 级设备 + 无 WebGL + iOS

□ T-102 sparkLoader 纯函数
  □ SplatLoader.loadAsync({ lod: true }) 加载正常
  □ PagedSplats 流式加载正常
  □ 加载进度回调工作正常
  □ 加载取消/卸载时正确释放 GPU 资源

□ T-103 ProgressiveRenderer
  □ 5 种状态全部可观察：idle→poster→loading→ready→error
  □ 海报→canvas 过渡无黑屏
  □ blur 过渡在 iOS 上跳过（性能）
  □ 组件卸载时无内存泄漏（检查 DevTools Memory）

□ T-104 useSplatCamera
  □ 保存→刷新→恢复 路径完整
  □ URL 参数过长时自动截断

□ T-105 后处理系统
  □ bloom + tone mapping + vignette 工作正常
  □ 开关后 FPS 下降 < 10%
  □ 低端设备自动关闭

□ T-106 SparkEngineAdapter
  □ 完整实现 EngineAdapter 所有接口
  □ mount→loadModel→startLoop→stopLoop→unmount 生命周期完整
  □ 多次 mount/unmount 无泄漏

□ T-107 useEngine Hook
  □ React 组件可正常使用
  ✅ 未引用任何 pages/ 或 components/3d/ 旧代码（架构合规）
  ✅ 零 any 类型
  ✅ 测试覆盖率 > 80%

→ Gate 2 未通过：退回 Phase 1 修复
→ Gate 2 验证方式：在 /showcase 中加载 Spark 渲染的 3D 模型，FPS > 45
→ 预计耗时：5 天
```

### Gate 3：Phase 2 → Phase 3（Aholo 引擎完成确认）

```
□ T-201 Aholo 基础渲染
  □ createViewer + loadSplat 渲染正常
  □ viewer.destroy() 正确释放资源
  ✅ 未引用 pages/ 或 components/3d/ 旧代码

□ T-202 Aholo 多档位配置
  □ 3 档预设（效果/均衡/极限）可切换
  □ 切换时 FPS 变化可测量（quality < balanced < performance）

□ T-203 Chunk-LOD 流式加载
  □ 大模型可见逐步加载效果
  □ 加载进度回调正常

□ T-204 AholoEngineAdapter
  □ 完整实现 EngineAdapter 所有接口
  □ 与 SparkEngineAdapter 可互换

→ Gate 3 未通过：退回 Phase 2 修复
→ Gate 3 验证方式：Aholo 渲染 FPS 比 Spark 高 30%+（验证性能优势）
→ 预计耗时：5 天
```

### Gate 4：Phase 3 → Phase 4（引擎管理完成确认）

```
□ T-301 EngineManager
  □ 自动引擎选择正确（设备+场景大小+用户偏好）
  □ 手动引擎切换 < 500ms
  □ 切换时相机位置保持一致
  □ 切换失败时自动回退到原引擎

□ T-302 EngineSelector UI
  □ 双引擎按钮显示正确
  □ 点击切换触发 EngineManager.switch()
  □ 当前引擎有视觉指示

□ T-303 切换动画
  □ 淡入淡出过渡自然
  □ 切换期间不白屏

□ T-S-04 过渡动画组件
  □ 可复用于引擎切换/模板切换/页面切换

→ Gate 4 未通过：退回 Phase 3 修复
→ Gate 4 验证方式：引擎切换 10 次，平均 < 500ms，零失败
→ 预计耗时：3 天
```

### Gate 5：Phase 4 → Phase 5（模板系统完成确认）

```
□ T-401 灯光预设
  □ 5 种灯光切换效果可区分
  □ Aholo 模式下灯光按钮隐藏
  □ 切换时平滑过渡（非突变）

□ T-402 背景预设
  □ 5 种背景切换正常
  □ HDR 环境贴图加载正确

□ T-403 相机预设
  □ orbit/fly/closeup/panoramic/custom 5 种可用
  □ 飞行路径动画平滑无跳变
  □ 切换动画 < 300ms

□ T-404 模板选择器 UI
  □ 3 个 Tab（灯光/背景/相机），每个 Tab 5 种预设
  □ 点击预设实时生效
  □ 当前预设高亮

□ T-405 飞行路径动画
  □ Catmull-Rom 曲线路径平滑
  □ 持续 8 秒后自动循环

→ Gate 5 未通过：退回 Phase 4 修复
→ Gate 5 验证方式：15 种预设全部可切换，视觉效果可区分
→ 预计耗时：5 天
```

### Gate 6：Phase 5 → 上线（质量完成确认）

```
□ T-501 触摸手势
  □ 单指旋转、双指缩放、双击聚焦、上滑关闭 全部正常
  □ iOS Safari 无手势冲突
  □ 无 passive event listener 警告

□ T-502 性能基准测试
  □ 自动化测试脚本可重复运行
  □ 报告输出格式统一

□ T-503 性能问题修复
  □ 所有指标达到 v4.0 方案目标值
  □ 加载 < 1.5s | 桌面 FPS ≥ 60 | 移动 FPS ≥ 30 | 内存 < 500MB

□ T-504 错误降级链
  □ 每个加载步骤有 try-catch-降级
  □ 两个引擎都失败 → 海报 + 错误提示 + 重试按钮

□ T-S-05 WebGL Context 恢复
  □ Context lost 时自动重建引擎
  □ 重建失败 → 降级到备用引擎
  □ 备用引擎也失败 → 海报显示

□ T-S-06 代码分割验证
  □ 首屏 JS < 500KB（不含引擎）
  □ Spark chunk < 1MB（懒加载）
  □ Aholo chunk < 1MB（懒加载）
```

---

## 三、核心功能偏离防护

### 3.1 开发过程中的"北极星"检查

```
每个任务完成后，开发者必须问自己 3 个问题：

① 这个改动是否偏离了"让 3DGS 渲染更快更好"的核心目标？
   → 如果偏离 → 暂停 → 确认必要性

② 这个改动是否引用了 pages/ 或 components/3d/ 的旧代码？
   → 如果是 → 立即修改 → 隔离原则不可破坏

③ 这个改动是否导致现有测试失败？
   → 如果是 → 修复或更新测试 → 测试必须全绿
```

### 3.2 每周架构合规 Review

```
每周五下午必须执行的检查：

1. 代码扫描：
   find src/web-frontend/src/showcase -name '*.ts' -o -name '*.tsx' | xargs grep -l 'pages/\|components/3d/'
   → 应该返回空列表

2. 类型检查：
   npm run type-check
   → 0 errors

3. 性能快照：
   npm run test:performance
   → 对比基线，下降 > 10% 需回退

4. 测试覆盖率：
   npm test -- --coverage --collectCoverageFrom='src/showcase/**'
   → > 80%
```

---

## 四、商业级补缺清单

### 4.1 当前方案中尚未覆盖的商业级需求

```
┌─────────────────────────────────────────────────────────────────────────┐
│ 需求                       重要性    当前状态    谁负责                 │
├─────────────────────────────────────────────────────────────────────────┤
│ 错误监控（Sentry）           🅰 必须   ❌ 未纳入    后端/运维            │
│ 性能监控（Web Vitals）       🅰 必须   ❌ 未纳入    前端                 │
│ 用户行为分析（GA/自建）      🅰 必须   ❌ 未纳入    产品                 │
│ CDN 缓存策略                 🅰 必须   ❌ 未纳入    运维                 │
│ Rollback/灰度发布             🅰 必须   ❌ 未纳入    运维                 │
│ 无障碍（a11y）               🅱 重要   ❌ 未纳入    前端                 │
│ 骨架屏（Skeleton）           🅱 重要   🟡 海报已有   前端                │
│ SEO 元标签                   🅱 重要   ❌ 未纳入    前端                 │
│ 隐私/Cookie 合规             🅱 重要   ❌ 未纳入    法务/产品            │
│ API 文档（Swagger）          🅱 重要   ❌ 未纳入    后端                 │
│ 用户指引（首次提示）          🅲 建议   ❌ 未纳入    前端                 │
│ 错误反馈（用户可上报）        🅲 建议   ❌ 未纳入    前端                 │
└─────────────────────────────────────────────────────────────────────────┘
```

### 4.2 建议新增的 4 个商业级任务

```
T-BIZ-01  集成 Sentry 错误监控 [4h]
  └── 安装 @sentry/react
  └── 配置 DSN
  └── 在 EngineAdapter 所有 catch 中上报
  └── 标记错误等级（fatal/error/warning）

T-BIZ-02  接入 Web Vitals 性能监控 [2h]
  └── web-vitals 库
  └── 上报 LCP/FID/CLS 到后端
  └── 性能仪表板可查看

T-BIZ-03  SEO 元标签 + 结构化数据 [3h]
  └── 每个模型页面动态生成 og:title/og:image/og:description
  └── 添加 JSON-LD 结构化数据
  └── 确保搜索引擎可抓取

T-BIZ-04  无障碍（a11y）审计 [4h]
  └── 键盘导航：Tab/Enter/Escape 操作完整
  └── 屏幕阅读器：aria-label 覆盖所有交互元素
  └── 色彩对比度：文本/背景 > 4.5:1
```

---

## 五、最终执行时间线

```
Pre-Phase（5 天）
  ├── P-001~008 技术尽职调查
  └── Gate 0 审查 → 通过才能继续

Phase 0（3 天）
  ├── T-001~008 + T-S-01~03 基础设施
  └── Gate 1 审查 → 通过才能继续

Phase 1（5 天）
  ├── T-101~107 Spark 引擎完全体
  └── Gate 2 审查 → 通过才能继续

Phase 2（5 天）
  ├── T-201~204 Aholo 引擎集成
  └── Gate 3 审查 → 通过才能继续

Phase 3（3 天）
  ├── T-301~303 + T-S-04 统一管理层
  └── Gate 4 审查 → 通过才能继续

Phase 4（5 天）
  ├── T-401~405 模板系统
  └── Gate 5 审查 → 通过才能继续

Phase 5（5 天）
  ├── T-501~504 + T-S-05~06 质量保障
  └── Gate 6 审查 → 通过才能上线

商业级补丁（2 天）
  ├── T-BIZ-01~04 商业级补充
  └── 最终上线审查

总计：33 天（Pre-Phase 5天 + 开发 26天 + 商业补丁 2天）
```

---

## 六、一句话总结

> **从 Pre-Phase 到上线共 7 道 Gate，每道 Gate 是一份不可跳过的检查清单。前序 Gate 未通过，后序阶段绝不启动。加上每周架构合规扫描确保核心方向不偏离、零旧代码引用、性能不退化。33 天从 0 到 1，每一步都是商业级交付标准。**
