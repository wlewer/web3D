# MEMORY — 跨会话长期事实（CodeBuddy 必读）

> 每次会话先读本文件 + 最新 daily log + 总纲 `docs/项目执行总纲/项目执行框架总纲-v2.1.md`。

## 跨 Agent 衔接 SOP
- 共享通道：`.codebuddy/memory/`（仓库级，跨账号可用）。结束前在当天 `YYYY-MM-DD.md` 末尾追加「## 交接记录」；`git add .codebuddy/memory/ && git commit -m "docs(memory): 进度更新"`。

## 核心技术栈
- React18+TS5+Vite5+AntD5+Zustand + 多引擎 3D + FastAPI/SQLAlchemy2.0 async + SQLite(dev) + 多厂商 AI 生成。
- **有效渲染引擎（showcase 仅 3 按钮）**：`iframe`(SuperSplat/PlayCanvas 源码级开源)、`spark`(npm,3DGS)、`threepipe`(npm,网格)。PlayCanvas 与 iframe 同底；MKelloGG 空壳已下架。
- Node 转换服务 `services/splat-convert-service/`（端口 3001，PLY→SPZ/SOG/GLB/LOD）。引擎解析真源 `src/core/template/resolveViewer.ts`；`loadEngines()` 读 `/api/v1/render-engines`（`{success,total,data}`）。OpenSplat 唯一真源 `models/opensplat/`。

## 关键目录与挂载
- 模型库 `web3D/models/`；AI 权重 `backend/models/`。静态：`/app/**`→`backend/static/`；`/static-models/**`→`models/`。
- 开发 DB 唯一真源 `backend/web3d.db`；日志 `backend/logs/`；测试 `tests/`。

## OpenSplat 进度单一真源（DB 表，2026-08-20）
- 权威 = `opensplat_tasks` 表（`backend/app/models/opensplat_task.py`），`.runtime.json` 仅热备、日志仅审计，**禁止再各自解析日志算进度**。
- 写入：`generation.py` 的 `_pump` 每 1s `upsert_task`；终态写 error_detail/result_url/finished_at。读取 `/task/{uid}`、`/tasks` 优先 DB，DB 终态为准（修“failed 却显示训练中”）。
- 口径统一 `int(step/total*100)`（floor），前端面板/列表/抽屉三处共用 `step_info` 的 floor，无 1% 漂移。

## 前端铁律
- `apiConfig.ts` 动态解析地址；禁止硬编码 `http://IP`；请求统一 `buildApiUrl`（红线3）。
- 改 `src/web-frontend` 后跑 `tsc -b` 零红线；npm 走根 `.npmrc` npmmirror，禁子目录单独装。

## 后端铁律
- Python `.venv312`，启动用 `.venv312\Scripts\python.exe`。`/api/v1/render-engines/{id}/clone` 默认放 `backend/static/_clones/{key}/`，viewer_path `/app/_clones/{key}/index.html`。端口：前端 5173 / 后端 8000 / Node 转换 3001。无 --reload，改后端须重启。

## 用户偏好与决策
- 蓝色调 `#3b82f6`；爱**实际跑通+截图验证**，不爱纯文档承诺。
- 数字孪生底座：**禁自研渲染**，复用开源；twin 内复制孤立副本，禁改上游 vendors。showcase 按钮裁 3 个。
- WebView Overlay **不是**标注核心技术（标注=web 内 Three.js 投影+DOM 覆盖层；Overlay 仅原生壳包装）。
- **动态数据看板 DSH-EChart**：154 套静态大屏模板 + ECharts 示例资产化为 `src/web-frontend/src/editor/` 可拖拽/换肤/接真实数据插件。模板拆 layout.json+theme.json；ECharts 拆 optionTemplate+fieldMapping+dataSource 运行时 deepMerge。ECharts 库 Apache-2.0 可商用，示例改编为自有 optionTemplate。100 套首批 10 套已入 `backend/static/dashboard-templates/`，后台 `DashboardTemplatesPage.tsx`（route `/admin/dashboard-templates`）；**poster 文件名不统一，必须精确写死**。
- 官网加载：海报纸与首帧无缝衔接，first-frame 仅隐藏 spinner、海报纸留到 `viewer:ready`(或 2.5s 兜底)再 0.5s 淡出，防黑屏。

## 空间标注内核（最高优先级攻坚，2026-08-23）
- 成败在于**空间标注内核**：围绕模型坐标层级(park→building→floor→device)+LOD 把标注稳定锚定到正确坐标，按模型在后台存储/编辑。基于开源引擎做扎实，组件化/插件化/模块化、前后端逻辑业务闭环、能随时扩展。
- **前端已强**：`ModelAnnotation` 类型完备（id,title,desc,position[局部],color,icon,links,image,type(pin/rect/text/measure/shape),corners,parentId,level(0-3),minDist/maxDist(LOD),sortOrder,popupOffset,binding{source(mock/rest/ws),endpoint,fields,refreshCards}）；`useModelAnnotations` 函数式更新稳健、坐标逆变换 `worldToLocal` 已验证跟随变换、JSON 导入导出。`AnnotationEditorPage.tsx`(146KB 单体) + `ModelAnnotationEditor`(拾取) + `AnnotationLayer`(渲染)。
- **P0 已完成（2026-08-23，零破坏）**：`model_annotations` 表已建（`app/models/annotation.py`，**data JSON 列 + 键列双轨**：键列 model_id/annotation_id/parent_id/level/kind/min_dist/max_dist/sort_order/tenant_id/deleted_at/version 供索引过滤层级LOD软删租户乐观锁；data 存前端 ModelAnnotation 完整对象 → **前端扩展字段零迁移**）。端点 `GET/PUT/POST/DELETE /api/v1/models/{model_id}/annotations`（GET 公开供 showcase、写需鉴权、`replace_annotations` 单事务 upsert+软删缺失、version 自增、tenant 随模型继承）；`get_model_viewer_settings` 改**表优先 + blob 兜底**（旧数据/过渡期不丢）。回填迁移 `database/migrations/create_model_annotations_table.py`（幂等 DDL + 旧 blob 标注回填；本次 0 条因无遗留 blob 标注）。前端：`components/3d/annotations/api/annotation.api.ts`（fetch/save 走 buildApiUrl）；`AnnotationEditorPage.handleSave` 改**结构化表为主 + metadata_json blob 镜像双写**、`loadAnnotationsFromMeta` **表优先+回退**、`API_BASE='/api/v1'`→`buildApiUrl`、`normalizeAnnotations` 用 `...a` 保留扩展字段（修 type/severity 丢失信）；`ParkOverviewStudioPage` 仅修红线 base。`AnnotationBinding.endpoint` 改可选（mock 无 endpoint）。**Step1 文件零新增红线**（其余 `agent/`、`admin/ai/`、`showcase/` 红线为历史堆积，待专项清理）。
- **最难点（开源限制）**：① SplatMesh 无干净表面，`pickPoint` 仅包围盒 fallback（Base3DViewer.tsx:2448-2460）→ 需楼栋质心注册再吸附，不能楼面自由点选；② 无 Scene Graph，层级自建；③ modelTransform 漂移已用局部坐标解决；④ splat 无深度缓冲，遮挡只能启发式(mesh 才精确)；⑤ 同物 GLB/SPZ 坐标不通用，换格式需重锚；⑥ iframe(SOG) 黑盒不可精确标注（须先解包流式 meta.json+webp 入 Base3DViewer；splat-convert-service 仅正向 PLY→SOG/PLY→meta.json，缺 .sog→meta.json 反向，需新增或规定标注模型只存流式）。
- **外景硬需求**：模型须**地理配准**到真实世界轴(上=+Y、北=-Z、比例=米、原点=锚点)，标注 xyz 才有东西南北/楼层义；立面标注带法向贴墙；Viewer 加指北 gizmo。配准从可选升为外景**必做**。
- **可迭代路线**：v1.0 Demo→v1.1 通用加载+geoFrame→v1.2 前后端闭环(表+端点+鉴权)→v1.3 binding→看板接缝+ws→v1.4 3DGS 楼栋级→v1.5 混合端。参考 SISPARK 数字沙盘；每模型配 scene_bounds 核心圈 + CameraConstraint 限制目标/距离/俯仰 + Fog/clip + 自动旋转 + 楼栋标签。
- **SOG 404 已修 + 防呆**：`models_3d.model_url` 须等于 `models/` 下真实相对路径；已建 `app/utils/model_path.py`（`resolve_static_model_url` 自愈 + `repair_model_urls` 启动自修复），`main.py` 启动步 3.2 调用；`import_models.py` 命中自愈；约定新上传统一落 `models/` 根。
- **多模型合并扩展（预留口子，2026-08-24 设计定稿，详见实施卡片 C5）**：目标=外景+小模型同屏合并标注（对标 SuperSplat 多模型导入编辑）。真实代码现状：数据层天然多模型（`model_id` 隔离，零改动）；`Base3DViewer` 深度单模型（`modelUrl:string`、`modelRef.current` 单节点、单 transform、单包围盒 fit）；`AnnotationLayer` 4 处 `viewer.getModel()` 单模型假设（localToWorld + intersectObject）；`ModelAnnotation` 无 `modelId`。**有界改动 4 处（不动数据层）**：①新增场景编排组件（多模型+per-model transform+合并 fit，参考已归档 `oldfile/twin-archive/TwinPlayCanvas.tsx`）②`AnnotationViewerHandle` 加 `getModelById?` ③`AnnotationLayer` 4 处改按 `ann.modelId` 取节点 ④`ModelAnnotation` 加 `modelId?: string`。**★ 现在必做两件零成本预留：`ModelAnnotation.modelId?: string` + `AnnotationViewerHandle.getModelById?` 占位**——做掉则多模型=填实现而非改接口。时机 S5+。

## 部署体系（2026-08-23，离线闭环，部分未实跑）
- 两套：① 打包镜像(推荐，客户双击 `deploy.bat` 自动 `docker load`+`compose -f backend/docker-compose.offline.yml up -d`)；② 不打包源码(兜底，需 VC++ 工具链)。`build-offline.bat`(根)→`release-offline\`，含 6 基础镜像 tar（源 `D:\boston\C办公应用\A开发环境\docker-images`）。
- 新增 `web3d-convert` 容器(端口 3001，NODE_SERVICE_URL 改 `http://web3d-convert:3001`)；与后端共享 `./uploads`/`./models` 卷。nginx 基镜像 `nginx:1.25-alpine`。可选 `Dockerfile.train`(FROM web3d-opensplat:cpu)。
- **未验证**：`build-offline.bat`/`Dockerfile.train` 尚未实跑（需 Docker+镜像 tar+构建期联网）。文档见 `docs/06-部署文档/`。
