# web3D 项目长期笔记

## AI Agent 驱动编辑器（单一权威文档）
- **权威文档**：`docs/02-设计文档/AI智能体驱动的低代码大屏编辑器-命令总线架构与MCP集成设计规范-v0.2.md`（文档内版本 v0.2.14；我们实际已落地到 v0.2.18 对话框闭环）。**不新建文档**，所有设计维护在此一处。
- **四层 + 横切架构**：L4 自然语言入口 / L3 AI 运行时(LLM+ReAct) / L2 工具暴露层(MCP) / L1 命令总线；**L0 横切**审计与防护（状态机+GuardEngine+日志）。
- **核心诉求（最高优先级，用户反复强调）**：
  1. 自然语言谈话框底座（让用户直接发起动作）
  2. AI 自动调 **CLI/API/SDK 资源库** = 大厂术语 **Tool Set / Function Calling / Tool Use**（统一称 Tool）
  3. 删除类动作**必须弹确认按钮**防误删（L0 GuardEngine 的 confirm/deny）
- **资源工具域 §6.3**：`resource.exec`(Shell) / `resource.apiCall`(API) / `resource.sdkCall`(SDK) 三类 Tool，字段级规格 + 风险分级（read/write/destructive）；前端禁直连，走后端 `resource.py` 网关（防 Key 泄露+沙箱）。
- **大屏 / 100套模板 / GoView** = 扩展轨道，核心达标(Phase5)后启动，不稀释核心方向。
- **DSH(DeepSeek Harness)** = L3 候选增强（Cordis 插件范式），**非核心依赖**，不自底向上替换。
- **代码落点**：`src/web-frontend/src/agent/`（CommandBus/Provider/ReActAgent/CommandRegistry/AgentChatPanel 已 5/5 测试）；后端 `backend/app/api/v1/llm_agent.py`。资源域 adapter 与删除确认 audit 模块**尚未编码**。
- **防偏离纪律（§15.1/§15.6）**：Schema 先行、风险分级拦截、适配器隔离、每步可验证、真实链路验收、QA 验收节点。
- **实施顺序**：阶段0 融合开源 → 阶段1 资源工具域 → 阶段2 删除确认 → 阶段3 3D 编辑器端到端。

## ★ 后端↔前端字段契约铁律（跨模块通用，2026-09-11 实测确认）
- **axios 拦截器实测行为**（`src/web-frontend/src/admin/core/providers/axios.ts` 的 `transformKeys`）：**递归**进入嵌套对象/数组，且**双写**——同时保留原 key 与 camelCase key。`PASSTHROUGH_KEYS`（metadata_json / render_config / product_tags / transform_json）内部结构不递归转 key 名但仍双写 camel 别名。
- **由此得出的新 API 写法**：**后端直接输出 camelCase**。
  - 后端给 camel → 转换器幂等、单写 → 响应体积不膨胀；
  - 后端给 snake → 每个字段生成两个 key → **响应体积约翻倍**。
  - DB 列名仍保持 snake（键列），与输出大小写无关，互不冲突。
  - 前端消费全 camel（`types.ts`），故 camel 直出是唯一既正确又省流量的选择。老接口输出 snake 靠拦截器兜底仍可用，但**新接口不要再这么写**。
- **JSON 权威载荷一律以 camel 存**（如 `scene_instances.data` 存前端对象原样）：camel→camel 幂等，对转换深度不敏感；存 snake 则在不同转换路径下会漂移。
- **禁止同物异名**：同一逻辑字段在前端只能有一种拼写；发现重复实现的派生逻辑（如前后端各有一份 manifest 派生器）应**删掉前端那份改为调服务端**，而不是让两份并存。

## 3DGS 空间展厅（场景编排）—— 已落地现状
- **权威规格**：`docs/02-设计文档/3DGS空间展厅-场景编排与标注编辑器规格-v1.0.md`（文档内 **v1.3**，含 §11 动态编辑清单 + §12 落地记录）。配套：`3DGS空间展厅-三栏联动交互设计-v2.0.md`（前台界面设计）、`3DGS空间展示与商品热点标注设计方案-v1.0.md`（已标注存储口径变更）。
- **入口**：后台侧边栏「模型管理 → 展厅场景编排」`/admin/scene-composer`，`component_key=SceneComposer`（菜单 DB 驱动 `nav_menus`，需同时改库 + 前端 `admin/core/menu/registry.ts`）。
- **后端三表已建**：`scenes` / `scene_instances` / `scene_annotations`（`app/models/scene.py`，启动幂等 create_all）。⚠️ 新模型必须补 `app/models/__init__.py` 的 import，否则 schema_sync 不建表。
- **API**：`/api/v1/scenes`（列表/新建/详情/PUT 整集保存 CAS 409/软删/发布/manifest 实时/**public manifest 匿名读已发布**）。
- **坐标系**：一切锚点存**实例局部坐标**（米），`worldAnchor` 由服务端预计算派生；变换 = 缩放→绕Y旋转→平移。
- **前端模块**：`src/web-frontend/src/admin/modules/scene-composer/`（store 只管文档编辑 / useAutoSave 管保存调度 / useSceneSession 管场景存续 / api.ts 管 REST+离线兜底）。
- **待办**：**前台三栏展示页尚未开发**（E3 唯一缺口，消费 `GET /scenes/public/{id}/manifest`）；`Model3D` 无 bbox 列；埋墙警告；封面截取。
- **React 教训**：StrictMode 下 effect 双执行会让「列表为空→新建」跑两次、同一秒建出两条记录。凡 bootstrap 含**写操作**必须加 ref 并发守卫，且**不能在 effect 清理函数里重置**。
