"""dev-one 合并冲突退修事件留档（2026-12-09 会话）；确定性 ID，可重复执行。

归属：外部开发者协作与合并规范项目（key=external-dev-collaboration，复用不新建）。
幂等：按稳定 UUID5 id 加载，已存在则跳过（created=0）；二次运行 created=0/updated=0。
"""
from __future__ import annotations

import asyncio
import logging
import sys
import uuid
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import selectinload

BACKEND_DIR = Path(__file__).resolve().parent.parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import settings  # noqa: E402
from app.models.dev_knowledge import (  # noqa: E402
    DevActivity, DevAttempt, DevComment, DevEvidence, DevItem, DevProject,
    DevRelation,
)

logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(levelname)s - %(message)s")
log = logging.getLogger(__name__)

NAMESPACE = uuid.uuid5(uuid.NAMESPACE_URL, "web3d/dev-knowledge/merge-retreat/v1")
ACTOR = "maintainer-seed"
PROJECT_KEY = "external-dev-collaboration"
ITEM_KEY = "merge-conflict-retreat-20261209"
FEATURE_KEY = "merge-conflict-retreat-20261209"


def stable(key: str) -> str:
    return str(uuid.uuid5(NAMESPACE, key))


ITEM_ID = stable(f"item:{ITEM_KEY}")

ATTEMPTS = [
    ("只凭目录文件名找合并规范", "failed",
     "find 出 20 份含『规范』的文档，无法确定合并流程真源；按用户提示改从冲突文件名与分支命名（dev-hongyang-*）定位到《作者全栈协作与合并规范-v1.2》。"),
    ("未验证退修清单 P0 就开始合并", "abandoned",
     "合并前按 2026-11-24 退修清单复核：11 个插件文件已入库、--poses_json 已由 real_train_blocking 接线，P0 清零才允许合并。"),
    ("直接手工解决 7 文件冲突", "abandoned",
     "解决 3 个简单文件后意识到《规范-v1.2》§4.2 白纸黑字『维护者不自行覆盖』——git merge --abort 中止，改为出退修清单退回作者。"),
    ("初版退修清单只给方向性解法", "failed",
     "块 11~13 只有原则无逐块解法，且遗漏作者在 dev-one 视角 HEAD/origin/dev 与维护者试合并方向相反——作者照搬会改反。"),
    ("difflib 全量比对出 18 差异区升级清单 v1.1", "succeeded",
     "补齐方向对照表、auto_masks/L1~L5 分层记录等作者新功能段（带作者侧行号）、收尾步骤与『dev 5 提交勿回退』提示；作者只看文档即可完成。"),
    ("清单文档按日期命名导致入口不唯一", "failed",
     "同目录已有 2026-11-24 日期版，日期命名会让作者翻提交找入口；git mv 固定为不带日期的 dev-one退修清单.md 并在《规范-v1.2》§4.2 写入唯一入口条款。"),
    ("git 对比脚本未加 core.quotepath=false", "failed",
     "中文路径被转义为 \\345\\274\\200 形式，README 引用比对全部误报缺失；所有 ls-tree/show 必须带 -c core.quotepath=false。"),
    ("WebFetch 抓 Gitee 页面结论当证据", "failed",
     "两次总结『README 被 GPL 全文占据』均为幻觉；raw md5 与本地一致且含预览章节。远端内容判真只用 raw + hash 对比，网页总结不作证据。"),
]

EVIDENCE = [
    ("退修清单唯一入口文档（v1.1 自足版）", "document",
     "docs/09-规范标准/dev-one退修清单.md",
     "7 冲突文件逐块解法：3 文件已定案（hardware_audit 取作者超集 / 协作规范语义合并 / seed_hull 取 dev 超集），4 文件 18 差异区逐区解法；含方向对照与完成门禁。", "passed"),
    ("协作规范 §4.2 退修唯一入口条款", "document",
     "docs/09-规范标准/作者全栈协作与合并规范-v1.2.md",
     "维护者退修一律写固定文档推 dev 后通知；作者只以此文档为修复依据；门禁全绿推 dev-one 后重新试算 0 冲突才正式合并。", "passed"),
    ("试合并冲突快照", "log",
     "commit 95d762ab（初版清单）/ 86b3e335（v1.1）/ d9cbfd6c（固化）",
     "试合并基线 dev a6d20a1f ← origin/dev-one 265d988e：7 文件冲突（experimental/generation 整文件级、train_cpu 13 块、OpenSplatPage 3 块、hardware_audit/seed_hull/规范文档）。", "passed"),
]

RELATIONS = [
    ("关联《作者全栈协作与合并规范-v1.2》条目", "relates_to", "document"),
    ("关联上次合并复盘（2026-11-26 会话）", "relates_to", "document"),
]

CONTEXT = ("用户要求合并 dev-one 的录制/训练界面更新。规范真源：《双机协作Git规范》+《作者全栈协作与合并规范-v1.2》"
           "（作者全栈维护三界面；dev-one 是唯一全栈集成分支；merge-verify 分支只是演练）。"
           "试合并 7 文件冲突，按 §4.2『维护者不自行覆盖』退回作者；退修清单固化为唯一入口文档。")


async def main() -> None:
    engine = create_async_engine(settings.DATABASE_URL, echo=False)
    maker = async_sessionmaker(engine, expire_on_commit=False)
    created = skipped = 0
    async with maker() as db:
        project = (await db.execute(
            select(DevProject).where(DevProject.key == PROJECT_KEY))).scalar_one_or_none()
        assert project, f"项目 {PROJECT_KEY} 不存在（种子只复用不新建）"

        item = (await db.execute(
            select(DevItem).where(DevItem.id == ITEM_ID))).scalar_one_or_none()
        if item:
            skipped = 1
            log.info("条目已存在，跳过：id=%s number=KB-%04d", ITEM_ID, item.number)
        else:
            item = DevItem(
                id=ITEM_ID, project_id=project.id,
                feature_key=FEATURE_KEY,
                title="dev-one 合并冲突退修与唯一入口机制（2026-12-09 会话）",
                summary=("试合并 dev←dev-one 出现 7 文件冲突，按规范 §4.2『维护者不自行覆盖』退回作者；"
                         "退修清单固化为唯一入口文档 docs/09-规范标准/dev-one退修清单.md"
                         "（固定路径/版本历史/时间戳/方向对照/18 差异区逐区解法），0 冲突才正式合并。"),
                kind="postmortem", priority="P1", stage="reuse", owner="maintainer",
                context=CONTEXT,
                acceptance_criteria=("作者只看退修清单即可完成解决；typecheck/vitest/py_compile 门禁全绿；"
                                     "merge-tree 试算 0 冲突；正式合并后 DB-CHANGES §12 训练治理章节仍在；"
                                     "录制训练一键闭环（--max-frames/auto_masks/L1~L5）与 dev 侧链路"
                                     "（provenance_contract/effective_densify_until/holdout）同时可用。"),
                failure_facts=("1) dev 04e40f41（+15538 行）与 dev-one 各自演进 7 个同源文件：experimental/generation "
                               "整文件级、train_cpu 13 块、OpenSplatPage 3 块、hardware_audit/seed_hull/协作规范；"
                               "2) 初版清单块 11~13 无逐块解法且缺方向对照（作者视角 HEAD/theirs 与维护者相反）；"
                               "3) ls-tree 中文路径未加 -c core.quotepath=false 全部误报缺失；"
                               "4) WebFetch 抓 Gitee 页面两次幻觉『README 被 GPL 占据』。"),
                root_cause=("cherry-pick 式收敛（04e40f41）制造同源分叉——规范早已预警『此后禁止再 cherry-pick』；"
                            "冲突处理流程未固化唯一入口，文档按日期命名导致作者难以定位；"
                            "远端取证依赖网页总结而非 raw+hash。"),
                decision=("1) 按 §4.2 退回作者，维护者不自行覆盖（git merge --abort）；"
                          "2) 退修清单固化为唯一入口 docs/09-规范标准/dev-one退修清单.md"
                          "（不带日期、就地更新、文内版本历史+时间戳+试合并基线）；"
                          "3) 《规范-v1.2》§4.2 写入退修唯一入口条款；"
                          "4) 清单 v1.1 用 difflib 全量 18 差异区逐区解法，作者只看文档即可完成。"),
                consequences=("合并入口永远只走 dev-one；merge-verify 分支仅演练不入正式合并；"
                              "以后每次退修就地更新同一份清单并追加版本历史行；"
                              "作者解决推 dev-one 后维护者必须重新试算，不得凭印象合并。"),
                verification_plan=("作者推 dev-one 后：git fetch；merge-tree --write-tree origin/dev origin/dev-one "
                                   "须 0 冲突；§7 门禁（typecheck/vitest 三模块/build/py_compile）全绿；"
                                   "正式 merge 保留作者历史；合并后 DB-CHANGES §12 语义检查。"),
                prevention_rule=("1) dev←dev-one 合并前必须 merge-tree 试算；"
                                 "2) 冲突一律写 dev-one退修清单.md（固定路径+版本历史+时间戳）退回作者，维护者不自行覆盖；"
                                 "3) 禁止 cherry-pick 收敛，只用普通 merge；"
                                 "4) git 中文路径操作必带 -c core.quotepath=false；"
                                 "5) 远端内容判真只用 raw+hash，网页总结不作证据。"),
                prevention_check=("每次合并留档：merge-tree 输出、退修清单版本行、门禁结果、合并提交 hash；"
                                  "二次确认 DB-CHANGES 官方章节未被删；作者侧 dev-one 合并最新 dev 后 0 落后。"),
                created_by=ACTOR,
                tags=[],
                attempts=[], evidence=[], relations=[], comments=[], activities=[],
            )
            db.add(item)
            await db.flush()
            await db.refresh(item, ["number"])
            for idx, (approach, outcome, observation) in enumerate(ATTEMPTS, 1):
                item.attempts.append(DevAttempt(
                    id=stable(f"{ITEM_KEY}:attempt:{idx}"), item_id=ITEM_ID,
                    sequence=idx, approach=approach, outcome=outcome,
                    observation=observation, created_by=ACTOR,
                ))
            for idx, (title, kind, loc, summary, result) in enumerate(EVIDENCE, 1):
                item.evidence.append(DevEvidence(
                    id=stable(f"{ITEM_KEY}:evidence:{idx}"), item_id=ITEM_ID,
                    title=title, kind=kind, location=loc,
                    summary=summary, result=result, created_by=ACTOR,
                ))
            for idx, (title, rtype, ttype) in enumerate(RELATIONS, 1):
                item.relations.append(DevRelation(
                    id=stable(f"{ITEM_KEY}:relation:{idx}"), item_id=ITEM_ID,
                    relation_type=rtype, target_type=ttype, title=title, url="",
                    target_item_id=None,
                ))
            item.comments.append(DevComment(
                id=stable(f"{ITEM_KEY}:provenance"), item_id=ITEM_ID,
                created_by=ACTOR,
                content="留档来源：2026-12-09 维护者会话「gitee dev-one 合并冲突退修」，作者修复完成并正式合并后可在本条目追加结果评论。",
            ))
            item.activities.append(DevActivity(
                id=stable(f"{ITEM_KEY}:activity:seed"), item_id=ITEM_ID,
                event_type="merge_retreat_imported", actor=ACTOR,
                detail={"seed_version": 1, "conflict_files": 7, "regions": 18},
            ))
            await db.flush()
            created = 1
            log.info("条目已创建：KB-%04d %s", item.number, item.title)
        await db.commit()

    # 二次运行幂等自检在调用方执行；本脚本自身可重复执行。
    log.info("seed 完成：created=%d skipped=%d", created, skipped)
    await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
