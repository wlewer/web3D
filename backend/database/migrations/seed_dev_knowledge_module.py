"""开发经验闭环模块自身的架构与交付留档；确定性 ID，可重复执行。"""
from __future__ import annotations

import asyncio
import json
import logging
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import selectinload

BACKEND_DIR = Path(__file__).resolve().parent.parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import settings  # noqa: E402
from app.models.audit_log import AuditLog  # noqa: E402
from app.models.dev_knowledge import (  # noqa: E402
    DevActivity, DevAttempt, DevComment, DevEvidence, DevItem, DevProject,
    DevRelation, DevTag,
)
from app.services.dev_knowledge import stage_errors  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(levelname)s - %(message)s")
log = logging.getLogger(__name__)
NAMESPACE = uuid.uuid5(uuid.NAMESPACE_URL, "web3d/dev-knowledge/module/v1")
ACTOR = "module-history-seed"
PROJECT_KEY = "dev-knowledge-module"


def stable(key: str) -> str:
    return str(uuid.uuid5(NAMESPACE, key))


def relation(title: str, target_type: str, *, url: str = "", path: str = "",
             lines: str = "", relation_type: str = "relates_to",
             target_item_id: str = "") -> dict:
    return {"title": title, "target_type": target_type, "url": url,
            "path": path, "lines": lines, "relation_type": relation_type,
            "target_item_id": target_item_id}


def attempt(approach: str, outcome: str, observation: str, source: str = "") -> dict:
    return {"approach": approach, "outcome": outcome,
            "observation": observation, "source": source}


def evidence(title: str, kind: str, result: str, summary: str, source: str = "") -> dict:
    return {"title": title, "kind": kind, "result": result,
            "summary": summary, "source": source}


RECORDS = [
    {
        "key": "platform-architecture",
        "title": "开发经验平台以阶段门禁、证据和关联形成闭环，而非普通看板",
        "summary": "项目→标签→经验项→试错/证据/关联；服务端门禁保证 scope→decision→verify→reuse 不跳步。",
        "tags": ["架构与门禁", "开源设计研究"],
        "kind": "standard", "priority": "P0", "stage": "reuse", "owner": "admin",
        "context": "需求不是普通任务板：每次功能开发都要留下错误、候选方案、最终技术决策、验证证据和可复用规范，并能关联代码、官方仓库、插件、测试和经验。",
        "acceptance_criteria": "项目/标签/任务可持久化；四阶段有真实门禁；attempt/evidence/relation/comment/activity 可追加；写操作鉴权、审计、乐观锁有效；菜单与任务管理同级；聚焦 API、种子和界面回归通过。",
        "decision": "采用九张表；DevItem 以自增 number 作主键、UUID id 作稳定外键，公开编号 KB-xxxx；服务端 stage_errors 为阶段真源；React+AntD 四列看板与列表双视图；设计合成 Plane 的流动、Backstage 的资产目录/TechDocs、ADR 的决策历史。",
        "consequences": "stage 不是自由下拉状态，未满足门禁不能推进；完成度独立计算，不信任 stage；历史导入只把有证据的项标 passed/reuse；开源候选不等于生产采纳。",
        "failure_facts": "初版把页面存在当成闭环完成，且阶段、完成度和外部关联缺少服务端约束；运行进程与表单边界也曾造成假象。",
        "root_cause": "没有把验收口径、证据和阶段转换放到同一服务端契约，前后端枚举和 ORM 身份各自理解。",
        "verification_plan": "运行 6 项 API 测试、2 项历史种子契约测试、9 项界面回归；tsc -b 与 vite build；真实浏览器保存结构化 code/implements 关联并刷新复核；最终仍需完整前后端测试和视觉验收。",
        "prevention_rule": "新增字段必须同步 ORM/API/前端/测试；阶段推进必须调用服务端门禁；代码资产关联写 metadata.path/lines/version，不能把路径塞进 url；开源设计只借鉴模式，不复制未审代码。",
        "prevention_check": "缺少决策/尝试/失败事实/通过证据/规范时分别尝试推进，必须 422；同屏表单 id 唯一；刷新后关联与活动仍存在。",
        "attempts": [
            attempt("只做四列任务板", "abandoned", "无法记录失败尝试、证据和门禁，不能满足经验累积目标。"),
            attempt("服务端阶段门禁 + 证据/关联模型", "succeeded", "聚焦 API、种子与界面回归通过，真实关联持久化。"),
            attempt("研究 Plane/Backstage/ADR", "succeeded", "形成任务流、软件资产目录和不可随意改写的决策历史组合；未引入整套外部平台。"),
        ],
        "evidence": [
            evidence("开发经验 API 与种子聚焦回归", "test", "passed", "2026-11-25：test_dev_knowledge_api.py 6 passed、test_dev_knowledge_seed.py 2 passed。", "backend/tests/test_dev_knowledge_api.py"),
            evidence("看板与详情界面回归", "test", "passed", "Vitest 9 passed，覆盖结构化关联、经验互链与七类空提交校验 rejection。", "src/web-frontend/src/admin/modules/dev-knowledge/DevKnowledgePage.test.tsx"),
            evidence("类型检查与生产构建", "test", "passed", "tsc -b 0 error；vite build 5817 modules，exit 0，built in 1m43s；仅有既有 chunk/dynamic-import 警告。", "src/web-frontend/dist/index.html"),
            evidence("结构化代码关联真实闭环", "reproduction", "passed", "KB-0025 version=9，activities/audits=10；刷新后 path/lines/branch_or_version 存在，重复 DOM id=0。", ".workbuddy/dev-knowledge-ui-code-relation-20261125.json"),
            evidence("完整前端测试与视觉验收", "test", "inconclusive", "本轮未跑完整前端测试；内置浏览器 viewport 不可用，未完成最终截图视觉验收。", "src/web-frontend/src/admin/modules/dev-knowledge/DevKnowledgePage.tsx"),
        ],
        "relations": [
            relation("九张持久化模型", "code", path="backend/app/models/dev_knowledge.py", relation_type="implements"),
            relation("服务端门禁与完成度", "code", path="backend/app/services/dev_knowledge.py", relation_type="implements"),
            relation("开发经验 API", "code", path="backend/app/api/v1/dev_knowledge.py", lines="221-489", relation_type="implements"),
            relation("后台看板页面", "code", path="src/web-frontend/src/admin/modules/dev-knowledge/DevKnowledgePage.tsx", relation_type="implements"),
            relation("详情与闭环操作", "code", path="src/web-frontend/src/admin/modules/dev-knowledge/ItemDetailDrawer.tsx", relation_type="implements"),
            relation("Plane 官方仓库", "repo", url="https://github.com/makeplane/plane", relation_type="uses_plugin"),
            relation("Backstage 官方仓库", "repo", url="https://github.com/backstage/backstage", relation_type="uses_plugin"),
            relation("Backstage TechDocs", "external", url="https://backstage.io/docs/features/techdocs/", relation_type="uses_plugin"),
            relation("ADR 官方实践仓库", "repo", url="https://github.com/joelparkerhenderson/architecture-decision-record", relation_type="uses_plugin"),
        ],
        "provenance": "当前源码、聚焦测试、构建日志与真实浏览器持久化记录。",
    },
    {
        "key": "delivery-and-rollback",
        "title": "开发经验模块的数据库、菜单、种子与回滚必须同批交接",
        "summary": "九张新表由 schema_sync 创建；菜单按 route+scope 幂等；两组历史种子使用 UUID5；回滚先备份再删表/菜单。",
        "tags": ["数据库与交付", "验证与回滚"],
        "kind": "standard", "priority": "P0", "stage": "verify", "owner": "admin",
        "context": "后台模块同时改变 ORM、API、动态菜单、前端注册和开发库数据；只交前端或只交模型会造成菜单不可达、表未建或重复项目。",
        "acceptance_criteria": "九张表存在且外键/索引可核对；12 个 OpenAPI 路径可读；/admin/dev-knowledge 与 /admin/tasks 同父级且可见；种子复跑不重复；数据库备份 integrity=ok；回滚步骤和未通过门禁明确。",
        "decision": "模型在 app/models/__init__.py 注册，由现有 schema_sync.create_all 建表；菜单使用 seed_ops_menus.py；历史使用 seed_dev_knowledge_gaussian.py 与本脚本；写 API 统一 admin、审计同事务、expected_version 乐观锁；先备份后回滚。",
        "consequences": "生产若禁止应用自动建表，DBA 必须按 ORM 同步 DDL；删除 dev_* 表会永久丢失经验，必须先备份；移除菜单和前端注册才算完整回滚。",
        "failure_facts": "全量后端测试收集被既有 known_poses 缺失与 llm_client._rank_provider 导入错误阻塞；完整前端测试尚未执行；不能把聚焦通过写成全量通过。",
        "root_cause": "仓库既有测试依赖和导出契约存在问题，与本模块聚焦回归无关；交付时若只报绿色聚焦测试会掩盖未覆盖范围。",
        "verification_plan": "核对 sqlite 九表、nav_menus 同级关系、运行中 OpenAPI 12 路径；两次运行 Gaussian 种子得 created=7/skipped=34 与 created=0/skipped=41；备份 integrity=ok；完整测试缺口保留。",
        "prevention_rule": "数据库变更必须同交表/字段/接口/迁移/回滚；启动后核对 schema_sync 日志和真实表；种子写入必须过 stage_errors；全量收集失败与环境阻塞不得省略。",
        "prevention_check": "部署后 GET /health、读取 /openapi.json、查询 nav_menus；空库先建项目再灌历史；回滚在副本演练并核对行数。",
        "attempts": [
            attempt("只改模型与页面", "abandoned", "动态菜单可能不可达，schema_sync 也可能看不到未注册模型。"),
            attempt("模型/API/菜单/注册/种子同批接线", "succeeded", "真实数据库菜单同级、41 条历史导入和幂等复跑通过。"),
            attempt("仅以聚焦测试代表全量交付", "failed", "全量后端收集仍有2个既有错误，完整前端测试未跑，必须显式保留缺口。"),
        ],
        "evidence": [
            evidence("历史导入与幂等", "test", "passed", "records=41；首轮 created=7/skipped=34，第二轮 created=0/skipped=41。", "backend/database/migrations/seed_dev_knowledge_gaussian.py"),
            evidence("导入前数据库备份", "log", "passed", "SQLite backup integrity=ok，备份时 dev_items=36，文件162,504,704字节。", ".workbuddy/web3d-before-dev-knowledge-history-v2-20261125.db"),
            evidence("菜单同级关系", "reproduction", "passed", "/admin/tasks 与 /admin/dev-knowledge 同 parent_id，is_visible=1，组件分别为 TaskCenterPage/DevKnowledgePage。", "backend/database/migrations/seed_ops_menus.py"),
            evidence("全量后端测试收集", "test", "failed", "collected 486 items / 2 errors：缺 known_poses；llm_client 缺 _rank_provider。聚焦8项仍通过。", "backend/tests"),
            evidence("完整前端测试", "test", "inconclusive", "本轮只跑开发经验模块9项与类型/构建，未跑完整前端测试。", "src/web-frontend/src/admin/modules/dev-knowledge/DevKnowledgePage.test.tsx"),
        ],
        "relations": [
            relation("模型注册", "code", path="backend/app/models/__init__.py", relation_type="implements"),
            relation("菜单幂等种子", "code", path="backend/database/migrations/seed_ops_menus.py", relation_type="implements"),
            relation("前端动态组件注册", "code", path="src/web-frontend/src/admin/core/menu/registry.ts", relation_type="implements"),
            relation("数据库与回滚交接", "doc", path="src/web-frontend/src/admin/modules/hongyang/orbit-capture/DB-CHANGES.md", relation_type="implements"),
            relation("官方集成说明", "doc", path="src/web-frontend/src/admin/modules/hongyang/orbit-capture/INTEGRATION.md", relation_type="implements"),
            relation("本模块幂等留档种子", "code", path="backend/database/migrations/seed_dev_knowledge_module.py", relation_type="implements"),
        ],
        "provenance": "当前数据库、菜单种子、导入日志和测试输出；全量缺口不隐藏。",
    },
    {
        "key": "delivery-evidence-and-repeat-mistakes",
        "title": "最终验收必须同时核对真实界面、持久化状态和未覆盖项",
        "summary": "聚焦回归、类型与构建通过；真实 Edge 看板/详情/列表验收通过；全量前端 1313 passed、1 个既有超时，后端仍有 2 个既有收集错误。",
        "tags": ["验证与回滚", "防重复犯错"],
        "kind": "postmortem", "priority": "P0", "stage": "reuse", "owner": "admin",
        "context": "模块功能与界面已经落地，但聚焦测试不能代表完整交付；导入自身试错时又出现字段契约、批量替换和文档锚点错误，必须把这些过程也沉淀为后续开发规则。",
        "acceptance_criteria": "聚焦 API+种子与界面测试通过；tsc/build 通过；真实浏览器核对四列、详情、列表、工具栏和关联持久化；数据库九表、菜单同级、12 路径和 reuse 门禁通过；全量未通过项逐项保留。",
        "decision": "保留前两条历史，新增本条作为最终验收与纠错记录，并用 supersedes 标明验证口径更新；模块聚焦回归与真实界面/数据库审计作为通过证据，全量既有失败作为 failed/inconclusive 单列，不为绿灯修改无关模块。",
        "consequences": "最终状态是带已知缺口的条件通过，不是全量全绿；后续修复 pointCloudSkeleton 超时、known_poses 依赖和 _rank_provider 导出时，应另建经验项并关联本条。",
        "failure_facts": "模块种子漏 verification_plan；allow_multiple 将 prevention_rule 误改成 prevention_prevention_rule；文档锚点与原文不符导致编辑失败；审计 SELECT 列过窄触发 IndexError；列表截图在抽屉关闭动画结束前采集。",
        "root_cause": "用相近字段名和局部字符串代替完整契约/唯一锚点；只等 DOM 状态类消失，未等视觉动画完成；把自动化中间态误认为最终验收态。",
        "verification_plan": "重跑聚焦 API+种子与界面测试、tsc/build；执行 Edge CDP 全流程并核对 API 错误与布局；运行数据库/OpenAPI 审计；记录完整前后端测试原始输出并区分既有失败。",
        "prevention_rule": "字段改名先做全树契约搜索；批量替换必须使用完整唯一块并断言命中数；文档锚点只取刚读到的整行；审计 SELECT * 或显式列齐；截图前等待元素移除和动画结束，不把 class 消失当视觉关闭。",
        "prevention_check": "种子字段集合与 ORM 构造参数一致；编辑脚本命中数必须为预期值；审计 ok 表达式覆盖本需求；列表截图无抽屉遮挡；全量红项在交接与本模块经验中同时出现。",
        "attempts": [
            attempt("按相近字段名维护种子", "failed", "模块种子漏 verification_plan，门禁测试暴露契约不一致。"),
            attempt("用 allow_multiple 做短字符串替换", "failed", "prevention_rule 被误改为 prevention_prevention_rule，随后用完整构造块恢复。"),
            attempt("凭印象定位多行文档锚点", "failed", "原锚点与当前文件不匹配；改为从刚读取的整行原文定位。"),
            attempt("审计 reuse 只选 id/number/title", "failed", "访问闭包字段触发 IndexError；改为 SELECT * 后重跑通过。"),
            attempt("内置浏览器直接截图", "abandoned", "viewport 不可用；改用本机 Edge headless CDP，并隔离临时 profile 与令牌。"),
            attempt("单选项目后立即截图", "failed", "下拉未关闭且旧项目卡片仍在；增加 Escape 和项目专属卡片等待条件。"),
            attempt("抽屉 open class 消失即截列表", "failed", "关闭动画仍遮挡表格；DOM 列表核对通过但截图不算最终视觉证据。"),
            attempt("聚焦/视觉/持久化/全量分层验收", "succeeded", "本模块聚焦与真实链路通过，完整前端/后端既有失败被明确保留。"),
            attempt("补记：用局部尾锚点插入第三条记录", "failed", "遗漏前一条记录的右花括号，pytest 收集立即报 SyntaxError；按完整 provenance 边界修正。"),
            attempt("补记：从仓库根目录生成临时验收令牌", "failed", "读取了另一份环境配置，页面鉴权超时；API 正对照确认令牌有效后，改为 backend 工作目录生成。"),
            attempt("补记：未读 exact 行就误判证据类型契约缺失", "failed", "完成审计时仅凭旧印象宣称 document 前后端不一致；读取 EvidenceBody 后确认后端已支持，随后补回归测试而不是改业务代码。"),
            attempt("补记：手工抄写任务 ID 导致证据复制连续失败", "failed", "相对目录写错且任务 ID 被反复插入空格，cp/ls 均明确失败；改用绝对目录下的唯一后缀 glob，并在同一命令核验构建与类型检查产物。"),
            attempt("补记：仅以 DOM 存在判定业务徽标可用", "failed", "录制页徽标最初被右侧模型面板遮挡；移到左侧后又落入后台顶栏命中层，真实鼠标点击没有进入深链。"),
        ],
        "evidence": [
            evidence("开发经验聚焦后端回归", "test", "passed", "2026-11-25：API 与种子聚焦 9 passed。", "backend/tests/test_dev_knowledge_api.py"),
            evidence("开发经验聚焦界面回归", "test", "passed", "2026-11-25：DevKnowledgePage.test.tsx 9 passed。", "src/web-frontend/src/admin/modules/dev-knowledge/DevKnowledgePage.test.tsx"),
            evidence("完整前端测试", "test", "failed", "141 files passed、2 skipped、1 failed；1313 tests passed、11 skipped、1 failed。pointCloudSkeleton 双射测试 120000ms 超时，另有 2 个 Vitest worker RPC 超时；与本模块聚焦回归分开记录。", "C:/Users/admin/AppData/Local/Temp/qoder-cli-cn/D--APP-WEB-web3D/9159a5b3-bbcd-44dd-b5a1-924435432093/tasks/bcpaqj97c.output"),
            evidence("完整后端测试收集", "test", "failed", "既有 ModuleNotFoundError: known_poses 与 ImportError: _rank_provider 阻塞全量收集。", "backend/tests"),
            evidence("真实 Edge 界面与交互审计", "reproduction", "passed", "看板 42 卡片/四列/52px 单行工具栏/无横向溢出；详情五段与 8 条记录；列表 9 列/20 条/3 页；dev-knowledge API HTTP 错误 0。", ".workbuddy/dev-knowledge-visual-audit-20261125.json"),
            evidence("数据库菜单与 OpenAPI 审计", "reproduction", "passed", "SQLite integrity=ok；九张 dev_* 表；菜单同父级；12 个路径；Gaussian 41 条与本模块种子无缺失；reuse 门禁违规 0。", ".workbuddy/dev-knowledge-final-audit-20261125.json"),
            evidence("最终列表纯视觉截图", "screenshot", "inconclusive", "截图采集时详情抽屉关闭动画仍在；DOM 列表核对通过，但不能替代无遮挡视觉证据。", ".workbuddy/dev-knowledge-list-final-20261125.png"),
            evidence("最终列表纯视觉截图", "screenshot", "passed", "关闭动画完全结束且抽屉节点移除后重截；列表 20 行完整可见、无抽屉遮挡，截图人工复核通过。", ".workbuddy/dev-knowledge-list-clean-20261125.png"),
            evidence("技术文档证据类型契约回归", "test", "passed", "API 聚焦回归显式提交 kind=document，断言 201 且 reuse 详情回读该证据；前端六种证据类型与后端契约一致。", "backend/tests/test_dev_knowledge_api.py"),
        ],
        "relations": [
            relation("平台架构与门禁历史", "item", relation_type="supersedes", target_item_id=stable("item:platform-architecture")),
            relation("数据库交付与回滚历史", "item", relation_type="supersedes", target_item_id=stable("item:delivery-and-rollback")),
            relation("最终数据库与 OpenAPI 审计脚本", "code", path=".workbuddy/audit-dev-knowledge.py", relation_type="verified_by"),
            relation("真实 Edge 验收脚本", "code", path=".workbuddy/verify-dev-knowledge-edge.mjs", relation_type="verified_by"),
            relation("完整前端测试原始输出", "doc", path="C:/Users/admin/AppData/Local/Temp/qoder-cli-cn/D--APP-WEB-web3D/9159a5b3-bbcd-44dd-b5a1-924435432093/tasks/bcpaqj97c.output"),
        ],
        "provenance": "本轮真实测试输出、Edge CDP 审计、SQLite/OpenAPI 审计和已发生的编辑/自动化错误。",
    },
]


async def load_item(db, item_id: str) -> DevItem:
    result = await db.execute(select(DevItem).where(DevItem.id == item_id).options(
        selectinload(DevItem.attempts), selectinload(DevItem.evidence),
    ))
    return result.scalar_one()


async def seed() -> dict:
    engine = create_async_engine(settings.DATABASE_URL, echo=False)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    created = 0
    skipped = 0
    synced = 0
    try:
        async with sessions() as db:
            project = (await db.execute(
                select(DevProject).where(DevProject.key == PROJECT_KEY)
            )).scalar_one_or_none()
            if project is None:
                project = DevProject(
                    id=stable("project"), key=PROJECT_KEY, name="开发经验闭环模块",
                    description="记录开发经验平台自身的架构、试错、门禁、数据库交接与回滚。",
                    status="active", created_by=ACTOR,
                )
                db.add(project)
                await db.flush()
            tags = list((await db.execute(
                select(DevTag).where(DevTag.project_id == project.id)
            )).scalars())
            by_name = {row.name: row for row in tags}
            for name in sorted({name for row in RECORDS for name in row["tags"]}):
                if name not in by_name:
                    tag = DevTag(id=stable(f"tag:{name}"), project_id=project.id,
                                 name=name, color="blue")
                    db.add(tag)
                    by_name[name] = tag
            await db.flush()

            for data in RECORDS:
                item_id = stable(f"item:{data['key']}")
                existing = (await db.execute(
                    select(DevItem).where(DevItem.id == item_id)
                )).scalar_one_or_none()
                if existing is not None:
                    skipped += 1
                    item = await load_item(db, item_id)
                    attempt_ids = {row.id for row in item.attempts}
                    evidence_ids = {row.id for row in item.evidence}
                    added_attempts = 0
                    added_evidence = 0
                    for index, row in enumerate(data["attempts"], 1):
                        attempt_id = stable(f"{data['key']}:attempt:{index}")
                        if attempt_id not in attempt_ids:
                            item.attempts.append(DevAttempt(
                                id=attempt_id, item_id=item_id, sequence=index,
                                approach=row["approach"], outcome=row["outcome"],
                                observation=row["observation"], evidence_uri=row["source"],
                                created_by=ACTOR,
                            ))
                            attempt_ids.add(attempt_id)
                            added_attempts += 1
                    for index, row in enumerate(data["evidence"], 1):
                        evidence_id = stable(f"{data['key']}:evidence:{index}")
                        if evidence_id not in evidence_ids:
                            item.evidence.append(DevEvidence(
                                id=evidence_id, item_id=item_id, title=row["title"],
                                kind=row["kind"], location=row["source"],
                                summary=row["summary"], result=row["result"], created_by=ACTOR,
                            ))
                            evidence_ids.add(evidence_id)
                            added_evidence += 1
                    if added_attempts or added_evidence:
                        item.version += 1
                        db.add(DevActivity(
                            id=stable(f"{data['key']}:activity:history-sync:{added_attempts}:{added_evidence}"),
                            item_id=item_id, event_type="module_history_supplemented",
                            actor=ACTOR, detail={"added_attempts": added_attempts,
                                                 "added_evidence": added_evidence},
                        ))
                        synced += 1
                    continue
                item = DevItem(
                    id=item_id, project_id=project.id, title=data["title"], summary=data["summary"],
                    kind=data["kind"], priority=data["priority"], stage="scope", owner=data["owner"],
                    context=data["context"], acceptance_criteria=data["acceptance_criteria"],
                    failure_facts=data["failure_facts"], root_cause=data["root_cause"],
                    decision=data["decision"], consequences=data["consequences"],
                    verification_plan=data["verification_plan"], prevention_rule=data["prevention_rule"],
                    prevention_check=data["prevention_check"], created_by=ACTOR,
                    tags=[by_name[name] for name in data["tags"]],
                    attempts=[], evidence=[], relations=[], comments=[], activities=[],
                )
                db.add(item)
                await db.flush()
                await db.refresh(item, ["number"])
                for index, row in enumerate(data["attempts"], 1):
                    item.attempts.append(DevAttempt(
                        id=stable(f"{data['key']}:attempt:{index}"), item_id=item_id,
                        sequence=index, approach=row["approach"], outcome=row["outcome"],
                        observation=row["observation"], evidence_uri=row["source"], created_by=ACTOR,
                    ))
                for index, row in enumerate(data["evidence"], 1):
                    item.evidence.append(DevEvidence(
                        id=stable(f"{data['key']}:evidence:{index}"), item_id=item_id,
                        title=row["title"], kind=row["kind"], location=row["source"],
                        summary=row["summary"], result=row["result"], created_by=ACTOR,
                    ))
                for index, row in enumerate(data["relations"], 1):
                    item.relations.append(DevRelation(
                        id=stable(f"{data['key']}:relation:{index}"), item_id=item_id,
                        relation_type=row["relation_type"], target_type=row["target_type"],
                        title=row["title"], url=row["url"],
                        target_item_id=row.get("target_item_id") or None,
                        metadata_json={"path": row["path"], "lines": row["lines"]},
                    ))
                item.comments.append(DevComment(
                    id=stable(f"{data['key']}:provenance"), item_id=item_id,
                    created_by=ACTOR, content=f"模块留档来源：{data['provenance']}",
                ))
                item.activities.append(DevActivity(
                    id=stable(f"{data['key']}:activity:seed"), item_id=item_id,
                    event_type="module_history_imported", from_stage="scope", to_stage=data["stage"],
                    actor=ACTOR, detail={"seed_version": 1, "evidence_count": len(data["evidence"])},
                ))
                await db.flush()
                errors = stage_errors(item, data["stage"])
                if errors:
                    raise ValueError(f"{data['key']} 阶段门禁失败: {errors}")
                item.stage = data["stage"]
                created += 1

            for data in RECORDS:
                item = await load_item(db, stable(f"item:{data['key']}"))
                errors = stage_errors(item, item.stage)
                if errors:
                    raise ValueError(f"导入后 {item.title} 门禁失败: {errors}")
            if created or synced:
                project.updated_at = datetime.now(timezone.utc)
                db.add(AuditLog(
                    user_id=None, username=ACTOR, action="module_history_import",
                    target_type="dev_knowledge", target_id=str(project.id), target_name=project.name,
                    status="success", detail=json.dumps({"created": created, "skipped": skipped,
                                                         "synced": synced}, ensure_ascii=False),
                ))
            await db.commit()
            summary = {"project": project.name, "records": len(RECORDS),
                       "created": created, "skipped": skipped, "synced": synced}
            log.info("模块经验留档完成: %s", summary)
            return summary
    finally:
        await engine.dispose()


async def main() -> None:
    print(json.dumps(await seed(), ensure_ascii=False))


if __name__ == "__main__":
    asyncio.run(main())
