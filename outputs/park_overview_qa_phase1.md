# 园区数字孪生工作室 · Phase 1 验收清单

> 范围：`/studio/park-overview`（Base3DViewer + 红框热点 + 点击联动 HUD + 绑定面板 + 本地/后端双持久化）
> 硬约束：**不影响其他界面功能代码**（annotation-editor / dashboard-templates / Base3DViewer 零改动）
> 状态：编译 / 转译 / 资源 / 后端接口 **已全部自动验证通过**，待浏览器截图人工核对功能项。

---

## 一、环境前置（必过，已自动验证）

| 项 | 结果 | 说明 |
|---|---|---|
| 前端 dev `:5173` 运行 | ✅ | `curl /studio/park-overview` → 200 |
| 后端 `:8000` 运行 | ✅ | 模型代理目标 |
| `/models/butterfly.spz` 可加载 | ✅ | 经 Vite `/models`→后端`/static-models` 代理；全量下载 **4,025,604 bytes**，与 `models/butterfly.spz` 一致（非 404、非占位） |
| 后端 `PUT /api/v1/models/{id}` 存在 | ✅ | `backend/app/api/v1/models.py:632` |
| 7 个新增/改动模块经 Vite 转译 | ✅ | 逐个请求均返回 HTTP 200，无转译错误 |

---

## 二、功能验收（浏览器截图核对，逐项打勾）

打开 **http://localhost:5173/studio/park-overview**，按下列逐项核对并截图：

| 编号 | 验收点 | 操作路径 | 预期结果 | 结果(P/F) |
|---|---|---|---|---|
| **F1** | 路由进入 | 直接访问 `/studio/park-overview`；刷新/前进后退 | 进入园区工作室页，不串页、不白屏 | ☐ |
| **F2** | 中央 3D 渲染 | 页面加载后观察画布 | 3DGS 蝴蝶模型正常渲染，可旋转/缩放/平移，控制台无报错 | ☐ |
| **F3** | 红框热点 | 观察 G1 / G2 红框 | 两红框贴在模型上，随模型旋转投影移动；转到背面淡出；被遮挡半透明；拉远淡出 | ☐ |
| **F4** | 点击联动 HUD | 点击 G1 或 G2 红框 | 红框高亮（选中态）+ 右侧 HUD 刷新出 mock 数据（标题/温度/告警/状态等），每次点击数据变化 | ☐ |
| **F5** | 绑定面板 | 看左下 BindingEditor | 显示 source(endpoint/fields/refreshCards)，可编辑并保存 | ☐ |
| **F6** | 编辑新增红框 | 工具栏开「编辑模式」+「新增类型=红框」→ 点模型表面 | 生成新红框并写入标注列表（onChange 触发） | ☐ |
| **F7** | 持久化 | 点保存 → 刷新页面 | 写入 localStorage + best-effort PUT 后端；刷新后从 localStorage 恢复标注 | ☐ |
| **F8** | 不影响其他界面 | 另开 `/annotation-editor`、`/admin/dashboard-templates`、showcase 等 | 原有页面均正常，无回归 | ☐ |

---

## 三、编译 / 类型（已自动跑，结论）

- `tsc --noEmit -p tsconfig.app.json`，按本任务文件过滤
  （`AnnotationEditorPage|annotations/|hud/|ParkOverviewStudioPage|ModelAnnotationTypes|App.tsx`）→ **零错误**。
- **已修复一处类型回退**：原 `ModelAnnotation.type?: 'pin'|'rect'` 导致
  `AnnotationEditorPage` 的 `ExtendedAnnotation extends ModelAnnotation` 类型冲突
  （违反「不影响其他界面」）。修复：新增 `AnnotationKind = 'pin'|'rect'|'text'|'measure'|'shape'`
  （该页 `AnnotationType` 的超集），`ModelAnnotation.type` 改用它，**未改 `AnnotationEditorPage` 一行**。
- 全量 tsc 仍有 `agent/*`、`admin/modules/ai/*`、`ShowcasePage` 的**预存错误**
  （与本任务无关，属其他模块既有问题，按硬约束一律未动）。

---

## 四、已知限制（不阻断 Phase 1 验收）

| 编号 | 限制 | 影响 | 归属 |
|---|---|---|---|
| L1 | 后端持久化依赖库内存在 `id=butterfly` 的模型行；若无则该 PUT 404，仅 localStorage 生效 | 标注仍本地保存，刷新不丢 | Phase 2 补真实数据源时一并处理 |
| L2 | 数据源目前为 mock 随机 + rest 失败降级 mock | 点击红框拉的是假数据 | Phase 2（真实 rest 接口） |
| L3 | 矩形框为固定半宽 0.25 的地面四角，暂不支持角点拖拽编辑 | 视觉/联动 OK，精细编辑待做 | 后续增强 |
| L4 | HUD 仅 `env-monitor` 单卡片原型（玻璃质感容器已抽成 `HudPanel`） | 多卡片/图表/预报未做 | Phase 3（HUD 插件家族） |

---

## 五、验收反馈方式（评测 + 截图迭代）

请按 **F1–F8** 逐项核对并截图。任何一项不达标，直接贴图 / 描述现象，
我按「**先修一个、再看下一个**」的节奏逐个闭环，不一次性铺开。

> 全部 F 项打勾后，Phase 1 视为验收通过，再进入 Phase 2（真实 rest 数据源 + 后端 `GET /api/v1/dashboard/park/{id}`）。
