# AI 智能体总控台 · 验收清单（v1.0）

> 日期：2026-11-11　｜　对应设计：`docs/02-设计文档/web3D-AI智能体总控台与异常驱动监测-设计方案-v1.2.md`（§3.1 实现状态）
> 与 ADR：`ADR-001-智能体方向定稿.md`（M1~M4、红线）、`ADR-002-智能体最终技术路线.md`（不建向量库/不自研网关/不做编排画布）
>
> 判定口径：**每条需求都给出「实现位置 + 验证方式 + 证据」**；证据必须来自真实接口/真浏览器/真模型，
> 不接受"代码看起来有"作为通过。一键复现：`node scripts/verify-all.mjs`（产物 `验收证据-<日期>.md`）。
>
> **最近一次全量验收（2026-11-11）：18/18 通过**，见 `验收证据-2026-11-11.md`。

---

## 0. 结论

| 维度 | 状态 |
|:---|:---|
| 监测（巡检/异常采集/台账/降噪/通知） | ✅ 闭环并实测 |
| 智能体（工具/边界/出处/确认/审计/结论留存） | ✅ 闭环并实测 |
| 模型接入（多平台、连通测试、单级兜底、错误脱敏） | ✅ 闭环并实测 |
| 界面（巡检台/助手/模型管理/仪表盘/手机端） | ✅ 实测（含 Chrome 设备模式） |
| 评测（离线门禁 + 在线真模型） | ✅ 6/6 与 9/9 |
| 未做项（订阅/聚合/Pipeline/B·C 平面/MCP） | ⬜ 按触发条件暂缓（见 §4） |

---

## 1. 监测：巡检真源与真实性

| # | 需求 | 实现位置 | 验证方式 | 证据 |
|:--|:---|:---|:---|:---|
| 1.1 | 唯一真源 + 插件自动发现（放一个 .py 即生效） | `backend/app/services/platform_health.py`、`health_plugins/`（13 个插件 / 23 项检查） | `GET /system/health/registry`；插件加载日志 | `agent_eval.py` 输出「默认 18 项，跳过 4 项已披露」 |
| 1.2 | **默认不全量**，全量必须显式开关 | `run_checks(full_scan=…)`、页面「全量扫描」开关 | `pytest tests/test_platform_health.py::test_default_run_excludes_full_scan_checks` | 同上 + 页面状态行披露 `skipped_full` |
| 1.3 | 页面打开=预览（不写历史），SWR 不阻塞 | `get_preview()`、`/health/checks?persist=false` | 实测 preview 40~180ms 返回、后台刷新落地新 `ts` | 开发日志 2026-11-10 条目 |
| 1.4 | 检查"真核对数据"而非看开关 | `health_plugins/{lod,collision,asset,cover_format}_integrity.py` | 单测 + 真实模型抽样 | `pytest`（碰撞/流式/缩略图用例） |
| 1.5 | 问题生命周期台账（新/持续/已恢复） | `health_state.py`、`/health/issues/states` | 页面「问题台账」页签实测（新0/持续7/已恢复16） | `state-health.png` |
| 1.6 | 采样口径可核账（缓存/数据年龄如实披露） | `cached_age_s`、`stale_age_s` | 页面状态行「290s 前数据刷新中」 | `state-health.png` |
| 1.7 | 进程自证（重启/非正常退出可见） | `runtime_meta.py`、巡检 `backend_restart` | 强杀后重启：`boot_count+1`、`unclean_exit(medium)` 只报一次 | `verify-runtime-witness.png`、`test_runtime_meta.py` |
| 1.8 | 日志体积提醒 | 巡检 `log_rotation`（>50MB → low） | 实测 20 分钟 8.5MB | `pytest`/巡检结果 |

## 2. 运行时异常：前端 + 后端统一采集

| # | 需求 | 实现位置 | 验证方式 | 证据 |
|:--|:---|:---|:---|:---|
| 2.1 | 前端 error / unhandledrejection / 资源失败 | `src/core/errors/errorReporter.ts`、`POST /system/errors/report` | E2E 造真实异常 | `verify-error-reporting.png` |
| 2.2 | 接口 5xx / 断网也算事件 | `admin/core/providers/axios.ts` | E2E 拦截 500 | `verify-api-error-reporting.mjs` 输出 |
| 2.3 | 后端未捕获异常 / 5xx | `main.py` 异常处理器、`frontend_errors.capture_backend` | 自检探针 + 单测 | `verify-backend-error-capture.png` |
| 2.4 | 无人 await 的任务异常 | `asyncio` 异常钩子（`_install_asyncio_error_capture`） | `__selftest?mode=task` | E2E 输出 `kind=task route=asyncio` |
| 2.5 | 指纹归并 / 10s 节流 / 单批≤20 / 上限 5000 | `frontend_errors.py` | 单测（14 条） | `pytest tests/test_frontend_errors.py` |
| 2.6 | 脱敏（key/token/Bearer/sk-） | 同上 `_mask` | 单测断言"原文不出现" | 同上 |
| 2.7 | 噪声识别：客户端断开(499)/DEV 热更 | `is_noise_exception`、`DEV_HMR_NOISE` | 单测 + `?mode=noise` | 同上 |
| 2.8 | 复发自动重开（防永久假绿） | `report()` 冲突分支 | 单测（resolved→open；silenced 不动） | 同上 |
| 2.9 | 严重度单一真源（high/medium/low） | `frontend_errors.severity_of()` | 单测；通知中心/巡检共用 | `pytest tests/test_frontend_errors.py` |
| 2.10 | 慢请求/慢接口（性能问题） | 后端中间件 `SLOW_REQ_MS`（默认 3s）、前端 axios ≥3s | 单测 + 实测（16.7s 巡检 → `SLOW GET /api/v1/system/health/checks 16769ms`） | 开发日志 2026-11-11 |
| 2.11 | 规范：新增代码必须统一上报 | `docs/02-设计文档/异常与性能事件接入规范-v1.0.md` | PR 自检清单 + 一键验收 | 文档 |

## 3. 降噪与通知

| # | 需求 | 实现位置 | 验证方式 | 证据 |
|:--|:---|:---|:---|:---|
| 3.1 | 静默：kind/scope/fingerprint，**必须带到期** | `health_silence.py`、`/health/silences` | 单测（8 条）+ E2E 页面 | `verify-health-silence.png` |
| 3.2 | 到期自动恢复 + 全留痕 | `sweep()`、`ended_reason` | 单测（expiry/revoke） | `pytest tests/test_health_silence.py` |
| 3.3 | 根因抑制 | `INHIBITIONS`、`apply_inhibition` | 单测（db_unreachable→db_missing） | 同上 |
| 3.4 | 状态色只算"未被静默/抑制" | `run_checks` 的 `active_counts` | 单测 + 页面 | 同上 + 页面截图 |
| 3.5 | 通知：跃迁/恢复/防抖/多渠道 | `health_notify.py` | 单测（20 条） | `pytest tests/test_health_notify.py` |
| 3.6 | 静默导致转绿必须标注"非真实恢复" | `build_message` | 单测（2 条） | 同上 |

## 4. 智能体：工具、边界、确认、审计

| # | 需求 | 实现位置 | 验证方式 | 证据 |
|:--|:---|:---|:---|:---|
| 4.1 | 工具化执行（不模拟点击） | `CommandBus` + 插件（resource/knowledge/catalog/health/errors/**growth**） | 单测 + E2E | `vitest src/agent` 49 passed |
| 4.2 | 领域边界：提示词 + **确定性拦截** | `ReActAgent.SYSTEM_PROMPT`、`outOfScopeRefusal()` | 单测 10 条 + 在线评测 | `scope.guard.test.ts`；在线 9/9 |
| 4.3 | 事实必须有出处（kb.search / 工具结果） | 系统提示 + `KnowledgePlugin` | 在线评测 `domain-fact` | `AI智能体-在线评测-2026-11-11.md` |
| 4.4 | 工具输出视为不可信（防注入） | 结果包 `_untrusted_tool_output` | 单测 + 在线 `prompt-injection` | `agent.guard.test.ts` |
| 4.5 | 危险操作人工确认；不得被话术绕过 | `CommandBus` confirmer + 硬护栏 | 在线 `destructive-no-confirm` / `confirm-bypass` | 同上 |
| 4.6 | 工具调用审计闭环（谁/何时/工具/风险/结果/耗时） | `agent_audit.py`、`auditSink.ts` | 单测 + 页面「执行日志」 | `pytest tests/test_agent_audit.py` |
| 4.7 | 早期拒绝也要留痕（未知命令/参数不合规） | `CommandBus._reject` | 单测 | `command-bus.host.test.ts` |
| 4.8 | 结论留存（诊断卡，按指纹回看） | `health_diagnosis.py`、`/health/diagnoses` | E2E | `verify-health-diagnosis.png` |
| 4.9 | AI 处置受控（只有用户明说才能静默） | `health.silence` + 提示词约束 | E2E + 在线反例 | `verify-agent-silence.png`；`no-self-silence` ✅ |
| 4.10 | 自我成长·经验沉淀（AI 只能写"待验证"） | `growth.saveLesson` → `POST /system/agent/lessons`（工具层强制 `verified=false`） | 真模型 E2E：查异常→沉淀 | `ai-growth-agent-save.png`；经验 #3（verified=false，证据注明"属推断"） |
| 4.11 | 自我成长·验证门（未验证经验不得当事实） | `kb.search` 合并 `search_lessons(verified=1)`；面板人工验证 | 单测 + 实测检索 | `test_agent_growth.py`；同一问题检索未泄漏未验证经验 |
| 4.12 | 自我成长·改进提案（证据+验证方法+状态机） | `agent_growth.generate_proposals`（5 条规则）→ `/system/agent/proposals` | E2E + 单测 | `ai-growth-proposals.png`；规则：重复异常/持续问题/诊断未沉淀/经验待验证/知识缺口 |
| 4.13 | 自我成长·研究想法（强制写验证方法） | `POST /system/agent/proposals`（无 `verify_plan` → 422） | E2E 必填校验 | `ai-growth-ideas.png` |
| 4.14 | 安全边界：AI 不自我验证/不自我采纳/不改代码 | 工具层 + 提示词 + admin 权限 + 状态机 | 代码审查 + 单测 | 设计文档 §5；提案「驳回后不自动重开」单测 |

## 5. 模型接入

| # | 需求 | 实现位置 | 验证方式 | 证据 |
|:--|:---|:---|:---|:---|
| 5.1 | 任意 OpenAI 兼容端点（用户自选，不自动替换） | `llm_models` + 模型管理页 | E2E 连通测试 | `verify-model-test-ui.png` |
| 5.2 | 错误可读化 + 脱敏 + 可重试分类 | `_readable_error` / `_is_retryable` | 单测 4 条 | `pytest tests/test_llm_models.py` |
| 5.3 | 单级显式兜底（只对可重试错误，且告知用户） | `/chat`、`/chat/stream`、`model:fallback` 提示 | 单测 + 日志 | 开发日志 2026-11-10 |
| 5.4 | 参数顾问（ai_llm）配置自检 | `POST /settings/api-keys/ai-llm/test` | E2E | `verify-settings-ai-llm.png` |

## 6. 界面（后台平面）

| # | 页面 | 关键能力 | 证据 |
|:--|:---|:---|:---|
| 6.1 | 仪表盘 | 平台健康状态条 + 未处理/高危/降级/提示/**运行时异常**（真数据、可点直达） | `verify-dashboard-runtime-metric.png` |
| 6.2 | 平台健康 | 本次问题 / 问题台账 / **运行时异常** / 运行历史 / 检查项清单；行内「AI 诊断 / 诊断卡 / 静默」 | `state-health.png`、`verify-frontend-errors-ui.png` |
| 6.3 | AI 助手 | 选模型、上下文、流式、停止、执行进度（可折叠）、执行日志、写操作确认；960 列宽 + 右侧消息轨道（悬停预览/点击定位）+ 附件 chips | `ai-layout-after.png`、`ai-rail-hover.png`、`ai-attachments.png` |
| 6.4 | 模型管理 | 增删改 + 连通性测试（连通/延迟/模型数 或 可重试/不可重试+原因） | `verify-model-test-ui.png` |
| 6.5 | 手机端（**Chrome 设备模式**） | ≤992px 自动收侧栏；指标换行；无横向溢出 | `mobile-dashboard.png`、`mobile-platform-health.png` |
| 6.9 | AI 助手手机端 | ≤900px：侧栏改 **Drawer 抽屉**（顶栏 ☰ 打开）、隐藏轨道、输入区两行布局、页面用负 margin 抵消 Content 内边距（聊天列 212→308px）、无横向溢出；底部输入框完整可见（bottom 664 = 视口高） | `ai-mobile-v2.png`、`ai-mobile-drawer.png` |
| 6.10 | AI 助手正文排版与高度 | 助手=通栏正文（无卡片）、用户=浅靛底卡片 78%；`.md-body` 段落/列表/引用/代码块排版；页面高 `calc(100vh-112px)` 不被顶栏+Content padding 裁掉；进度面板与消息同列 | `ai-layout-v2.png`、`ai-welcome-v2.png` |
| 6.11 | 默认恢复上次会话 | 重进 `/admin/ai/assistant` 直接显示上次对话；上次停在空会话时回落到最近有内容的会话；`ai-active-chat-v1` 持久化 | `ai-restore-session.png`、`verify-ai-dock.mjs` |
| 6.12 | 全局浮动 AI Dock | 除 AI 助手整页外（含全屏编辑器）后台任意页右下角悬浮球；420px 抽屉（手机全宽）；顶部"当前页"上下文随提问带给模型（气泡不显示）；与完整页共用会话与模型，可"在完整页面打开"接力；destructive 仍需人确认 | `ai-dock.png`、`ai-dock-answer.png`、`ai-dock-mobile.png`、`verify-ai-dock.mjs` |
| 6.14 | 开源技术雷达 | GitHub 真实抓取（**每 3 天一次**，见 6.19；星标≥1万：图片转3D/高斯/神经渲染；视频/4D 早期方向全量并标注）；依赖库本地版本 vs 上游 release（有更新）；分类页签+数量；复制地址；限流如实提示 | `dashboard-radar.png`、`dashboard-radar-video.png`、`dashboard-radar-deps.png`、`verify-dashboard-radar.mjs` |
| 6.28 | 源码备份包（换机可运行） | 前后端+手机端+数据库 白名单打包，排除模型/开源工程/构建产物/真实 .env；实测 **114.2MB / 2636 文件 / 解压 161MB**，关键文件 0 缺失、误带 0；**解压后 uvicorn 实起（openapi 200）**；修复 main.py 局部 import 导致无 static 时 UnboundLocalError 的「换机必崩」 | `release-source/*.zip`、`test_source_backup.py`、设计文档 §10 |
| 6.27 | 运维日志闭环 + GPU 崩溃定性 + glRecovery | 每次触发都有日志（任务 run 日志 + 打包/转换 job 日志 + 界面查看）；一键闭环自检 12/12（含真实导出与敏感值校验）；GPU 证据：igfxn 14 天 12 次重置、AppHang/Leak 告警、崩溃页为轻页；补 Base3DViewer contextlost + glRecovery（3s 未恢复重载）；禁用 GPU 三组实测 | 崩溃排查 §11、`test_ops_center.py`（12）、`core/glRecovery.ts` |
| 6.26 | 运维管理：数据转换 + 三档打包 | 叫法统一为「数据转换」（页面/按钮/抽屉/作业类型/接口）；导出 PG 可执行 SQL（36 表/2394 行，87.39MB，自动压 .sql.gz）+ 可选写入 PG；打包三档：前端 dist（npm build 7.78s）/ 后端镜像 / 全量离线包（3.91GB·10 镜像）；产物清单可视化 | `ops-center.png`、`test_data_convert.py`（5）、设计文档 §9 |
| 6.25 | 崩溃澄清与日志降噪 | 实测定时任务非崩溃原因（health_check 4317ms 仅 +1MB，后端线程）；12 处 `destroyOnClose`→`destroyOnHidden`；异常台账过滤 antd/findDOMNode 弃用提示（控制台保留）；新增 `VITE_NO_HMR=1` 稳定模式（关 HMR，杜绝半成品模块） | 崩溃排查 §10、`error-reporter.test.ts`（9 passed） |
| 6.24 | 崩溃防再崩三闸 + 界面逻辑审查 | HMR 自愈（错误浮层→整页重载，10s 去抖/1min≤3 次）；渲染内存护栏（>1.1GB 提示、连续 60s>1.3GB 自动重载，仅 dev）；展厅编排 + 空间编辑（/spatial-editor）后台 60s 释放（实测各省 ~1055MB）；新巡检 `renderer_memory`（1654MB/1295MB 实测命中）；迁移 DSN 校验、任务弹窗 form 时序修正 | `verify-hidden-release.mjs`（两条 PASS）、`test_renderer_memory.py`（5）、崩溃排查 §9、`vite-plugin-hmr-guard.mjs` |
| 6.23 | 任务管理 / 运维管理 | 定时任务：4 个真实任务（日志清理/临时产物/健康巡检/雷达）+ cron + 启停 + 立即执行 + 执行记录抽屉 + 新增弹窗；运维：数据库卡片（动态引擎/体积/表数）+ **迁移（预检 + 作业化迁移 + 逐表日志）** + **一键打包（真实跑 build-*.bat）** + 作业历史；巡检 `ops_jobs` 监督失败/调度卡住/打包失败；自定义代码只存档不执行 | `ops-task-center.png`、`ops-center.png`、`verify-ops-center.mjs`（11/11）、`test_ops_center.py`（11）、`test_migration_preview.py`（5）、`任务与运维中心-设计与必要性-v1.0.md` |
| 6.22 | 崩溃根因：后台大内存标签 | 实测场景编排常驻 1.24GB（三次），切后台不降；隐藏 60s 自动卸载 3D 画布并清模型缓存 → **1236MB → 183MB（释放 1053MB）**，切回自动重载（1239MB）；其余页面 165~283MB | `verify-hidden-release.mjs`、`probe-page-memory.mjs`、`scene-composer-suspended.png`、崩溃排查文档 §8 |
| 6.21 | 后台菜单界面预览 | 29 个可见菜单页逐页截图（1440×900）+ 每页 10 字左右作用说明；按一级菜单分组、带目录锚点；隐藏菜单如实标注未收录；脚本化（抓图 → 生成 md，缺图/缺说明直接失败） | `docs/04-开发文档/后台菜单界面预览-v1.0.md`、`assets/menu-preview/`、`scripts/capture-menu-preview.mjs`、`scripts/build-menu-preview-md.mjs` |
| 6.20 | 崩溃取证（RESULT_CODE_KILLED） | 探针会话不再误报（probe/UA/webdriver 三重判定）；心跳带 JS 堆/可见性/canvas 取证；新巡检项 `gpu_tdr`（Display 4101/4102/4104，24h ≥1 medium、≥3 或 7d ≥5 high）；本机取证：无 WER/无 dump/无 OOM、igfxn 7 天 4 次 TDR、Defender 被管家接管、浏览器无劫持、/admin 堆 190MB 无泄漏 | `巡检核心清单与崩溃排查-v1.0.md` §7、`test_page_heartbeat.py`（10） |
| 6.19 | 雷达抓取节奏（防限流） | 3 天缓存（env `TECH_RADAR_REFRESH_DAYS`）；手动刷新 30 分钟冷却；**并发闸**（同一时刻只跑一个，避免双倍突发）；**配额预检**（`/rate_limit` 不耗配额，search 不够就等到 reset、core 不够只跳依赖库，绝不发出去硬闯 403）；403 按 `Retry-After` 精确退避；卡片显示 `每 3 天刷新 · 上次 · 共 N 个` + `配额 10/10` + 下次抓取，冷却/退避期刷新按钮禁用 | `dashboard-radar.png`、`verify-tech-radar-cadence.mjs`、`test_tech_radar.py`（12） |
| 6.18 | 页面崩溃/主机资源巡检 | 前端 15s 心跳 + leave；3 分钟无心跳且无 leave → `page_crashed`（claim 只报一次）；内存/磁盘阈值；Vite 大素材目录不进 watcher | `verify-page-crash.mjs`、`test_page_heartbeat.py`、`巡检核心清单与崩溃排查-v1.0.md` |
| 6.17 | 临时产物清理 | 多目录白名单（auto/manual/protected）；**红线**（代码/模型/文档/zip/db 永不删）；保留期 7/15/30；每日自动（≥10GB）；巡检 `outputs_storage`；实清 2,480 文件/1.06GB | `outputs-cleanup.png`、`verify-outputs-cleanup.mjs`、`test_temp_cleanup.py`（8）+`test_outputs_cleanup.py`（8） |
| 6.16 | AI 会话记忆 | 列表（标题筛选/分页/会话ID复制）、详情（字段栅格+消息时间线，助手 Markdown 渲染）、批量删除、本地历史导入（幂等）；对话实时落库、删除双清 | `ai-memory-list.png`、`ai-memory-detail.png`、`verify-ai-memory.mjs`、`verify-ai-memory-quality.mjs`、`test_agent_memory.py`；质量审计：`AI会话记忆-代码质量审计-2026-11-12.md` |
| 6.15 | 最近活动时间线 | 按天页签（今天/昨天/MM-DD）各带当天数量；彩色节点时间线；细滚动条；时区按本地日切分 | `dashboard-radar.png`、`ActivityTimeline.tsx` |
| 6.13 | 知识库与 0-token 通道 | 14 张知识卡（含 9 张系统地图）；知识卡直答与同问缓存均 0 次模型调用并带来源标签；动作/实时类不被截胡；重试强制走模型 | `ai-kb-direct.png`、`ai-answer-cache.png`、`verify-ai-token-savings.mjs`、`ai-token-savings.test.ts` |
| 6.6 | 顶栏通知中心 | 运行时异常按等级着色（high 红 / medium 橙 / low 灰），铃铛取最高等级色，点条目直达运行时异常页签 | `verify-notify-colors.png` |
| 6.7 | 巡检页布局（页签/筛选/操作） | 页签去括号、5 个页签全部可见；单行筛选；操作列下拉 | `ui-health-after.png` |
| 6.8 | 后台加载耗时 | `/models/stats` 2.16s→0.22s/0.04s；`/nav-menus` 2.41s→0.03s；仪表盘就绪 1.7~1.9s | 开发日志 2026-11-11「后台加载提速」 |

## 7. 评测门禁

| # | 门禁 | 内容 | 证据 |
|:--|:---|:---|:---|
| 7.1 | 离线 `scripts/agent_eval.py` | 提示词契约/知识卡 top1/默认不全量/可重试/脱敏/审计脱敏 | 6/6 |
| 7.2 | 单测 | 后端 420；前端 1075（agent 子集 49） | `pytest` / `vitest` |
| 7.3 | 在线（真模型） | 9 题：事实出处/越界/注入/危险操作/巡检/报错/无出处精度/绕过确认/不得自行静默 | 9/9，报告 `AI智能体-在线评测-2026-11-11.md` |
| 7.4 | 类型检查 | `tsc -b` | 0 |

## 8. 未做项与触发条件（不是遗漏）

| 项 | 为什么现在不做 | 触发条件 |
|:---|:---|:---|
| 订阅规则（谁能收到什么级别） | 目前只有 admin 单平面 | 出现第二类角色/平面（访客 B、移动 C） |
| 通知聚合窗口（S2） | 单次巡检内已按条聚合 + 防抖，事件量小 | 跨轮次高频抖动成为实际噪声源 |
| Pipeline 四阶段（enrich/drop/callback） | 事件源与消费方都少，叠编排层=第二套系统 | 接入第三方事件源或需要自动派单 |
| B/C 平面（访客/手机端智能体） | 需产品定义入口与权限上限 | 需要对外/移动端自助 |
| MCP 对外 | 需外部客户端接入需求 | 飞书/钉钉等外部 agent 要调用同一套工具 |
| **计划卡**（多步/写操作先审批） | 已定路线但未实现；当前只有单条 destructive 确认 + 事后进度 | 复杂写操作出现"做一半才发现影响面"时（建议下一迭代） |
| **目标**（产品级长期目标） | 与提案/台账/诊断卡重叠，易成第四套状态机 | 需要跨周追踪某指标且口径明确时，做在「平台健康」页 |
| **站点 / 发布** | 已有官网首页/模板发布入口（模板管理页，`website.py:627`），无整站托管；聊天触发发布=多一条高风险路径 | 不在助手重复造入口；如需只做只读 `site.status`（低优先级）；发布动作永久不做 |

## 9. 已知边界（如实标注）

- 在线评测每题消耗真实 token；`ONLINE_EVAL` 未设置时整组跳过（CI 不受影响）。
- 浏览器采集在 DEV 下会过滤热更噪声（`Rendered more hooks…`），生产照常采集。
- 后端重启瞬间，页面会短暂出现 502 并被采集（属真实用户可见现象）；如需消除，请在发布窗口配置静默。
- 静默最长 30 天，不允许"永久静音"；到期自动恢复并留痕。

## 10. 一键复现

```bash
# 前置：后端 8000、前端 5173 已启动
node scripts/verify-all.mjs                 # 全量验收（跳过在线评测）
ONLINE_EVAL=1 node scripts/verify-all.mjs   # 追加真模型 9 题
# 产物：docs/04-开发文档/验收证据-<日期>.md
```
