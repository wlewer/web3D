"""开发经验与规范闭环 API。"""
from __future__ import annotations

from datetime import date
import json
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import and_, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import selectinload

from app.database import get_db
from app.dependencies import get_current_user, require_role
from app.models.audit_log import AuditLog
from app.models.dev_knowledge import (
    DevActivity, DevAttempt, DevComment, DevEvidence, DevItem, DevProject,
    DevRelation, DevTag,
)
from app.models.user import User
from app.services.dev_knowledge import STAGES, completion, stage_errors
from app.services.dev_knowledge_catalog import FEATURE_MANIFESTS
from app.services.dev_knowledge_features import feature_status, sync_features
from sqlalchemy.ext.asyncio import AsyncSession

router = APIRouter()

ITEM_LOAD = (
    selectinload(DevItem.tags),
    selectinload(DevItem.attempts),
    selectinload(DevItem.evidence),
    selectinload(DevItem.relations),
    selectinload(DevItem.comments),
    selectinload(DevItem.activities),
)


def _actor(user: User) -> str:
    return str(getattr(user, "username", "") or getattr(user, "id", "") or "")


def _serialize_item(item: DevItem) -> dict:
    return {
        "id": item.id,
        "public_id": item.public_id,
        "number": item.number,
        "project_id": item.project_id,
        "feature_key": item.feature_key,
        "title": item.title,
        "summary": item.summary,
        "kind": item.kind,
        "priority": item.priority,
        "stage": item.stage,
        "owner": item.owner,
        "due_date": item.due_date,
        "context": item.context,
        "acceptance_criteria": item.acceptance_criteria,
        "failure_facts": item.failure_facts,
        "root_cause": item.root_cause,
        "decision": item.decision,
        "consequences": item.consequences,
        "verification_plan": item.verification_plan,
        "prevention_rule": item.prevention_rule,
        "prevention_check": item.prevention_check,
        "reuse_count": item.reuse_count,
        "version": item.version,
        "completion": completion(item),
        "created_by": item.created_by,
        "created_at": item.created_at,
        "updated_at": item.updated_at,
        "tags": [{"id": tag.id, "name": tag.name, "color": tag.color} for tag in item.tags],
        "attempts": [
            {"id": row.id, "sequence": row.sequence, "approach": row.approach,
             "outcome": row.outcome, "observation": row.observation,
             "evidence_uri": row.evidence_uri, "created_by": row.created_by,
             "created_at": row.created_at}
            for row in item.attempts
        ],
        "evidence": [
            {"id": row.id, "title": row.title, "kind": row.kind,
             "location": row.location, "summary": row.summary, "result": row.result,
             "created_by": row.created_by, "created_at": row.created_at}
            for row in item.evidence
        ],
        "relations": [
            {"id": row.id, "target_item_id": row.target_item_id,
             "relation_type": row.relation_type, "target_type": row.target_type,
             "title": row.title, "url": row.url, "metadata": row.metadata_json,
             "created_at": row.created_at}
            for row in item.relations
        ],
        "comments": [
            {"id": row.id, "content": row.content, "created_by": row.created_by,
             "created_at": row.created_at}
            for row in item.comments
        ],
        "activities": [
            {"id": row.id, "event_type": row.event_type, "from_stage": row.from_stage,
             "to_stage": row.to_stage, "detail": row.detail, "actor": row.actor,
             "created_at": row.created_at}
            for row in item.activities
        ],
    }


async def _item(db: AsyncSession, item_id: str) -> DevItem:
    result = await db.execute(select(DevItem).where(DevItem.id == item_id).options(*ITEM_LOAD))
    item = result.scalar_one_or_none()
    if item is None:
        raise HTTPException(status_code=404, detail="经验项不存在")
    return item


async def _project(db: AsyncSession, project_id: str) -> DevProject:
    project = await db.get(DevProject, project_id)
    if project is None:
        raise HTTPException(status_code=404, detail="项目不存在")
    return project


def _activity(db: AsyncSession, item: DevItem, event_type: str, actor: str,
              detail: Optional[dict] = None, from_stage: Optional[str] = None,
              to_stage: Optional[str] = None) -> None:
    activity = DevActivity(item_id=item.id, event_type=event_type, actor=actor,
                           detail=detail or {}, from_stage=from_stage, to_stage=to_stage)
    db.add(activity)
    if "activities" in item.__dict__:
        item.activities.append(activity)


def _audit(db: AsyncSession, user: User, action: str, target_id: str,
           target_name: str, detail: Optional[dict] = None) -> None:
    db.add(AuditLog(user_id=str(user.id), username=_actor(user), action=action,
                    target_type="dev_knowledge", target_id=target_id,
                    target_name=target_name[:255], status="success",
                    detail=json.dumps(detail or {}, ensure_ascii=False, default=str)))


class ProjectBody(BaseModel):
    name: str = Field(..., min_length=2, max_length=160)
    key: str = Field("", max_length=80)
    description: str = Field("", max_length=4000)


class ProjectPatch(BaseModel):
    name: Optional[str] = Field(None, min_length=2, max_length=160)
    description: Optional[str] = Field(None, max_length=4000)
    status: Optional[Literal["active", "archived"]] = None


class TagBody(BaseModel):
    name: str = Field(..., min_length=1, max_length=60)
    color: str = Field("blue", max_length=20)


class ItemBody(BaseModel):
    project_id: str
    title: str = Field(..., min_length=2, max_length=200)
    summary: str = Field("", max_length=4000)
    kind: Literal["postmortem", "decision", "evidence", "standard", "plugin"] = "postmortem"
    priority: Literal["P0", "P1", "P2"] = "P1"
    owner: str = Field("", max_length=100)
    due_date: Optional[date] = None
    context: str = Field("", max_length=8000)
    acceptance_criteria: str = Field("", max_length=8000)
    tag_ids: list[str] = Field(default_factory=list)


class ItemPatch(BaseModel):
    title: Optional[str] = Field(None, min_length=2, max_length=200)
    summary: Optional[str] = Field(None, max_length=4000)
    kind: Optional[Literal["postmortem", "decision", "evidence", "standard", "plugin"]] = None
    priority: Optional[Literal["P0", "P1", "P2"]] = None
    owner: Optional[str] = Field(None, max_length=100)
    due_date: Optional[date] = None
    context: Optional[str] = Field(None, max_length=8000)
    acceptance_criteria: Optional[str] = Field(None, max_length=8000)
    failure_facts: Optional[str] = Field(None, max_length=8000)
    root_cause: Optional[str] = Field(None, max_length=8000)
    decision: Optional[str] = Field(None, max_length=8000)
    change_note: str = Field("", max_length=2000)
    consequences: Optional[str] = Field(None, max_length=8000)
    verification_plan: Optional[str] = Field(None, max_length=8000)
    prevention_rule: Optional[str] = Field(None, max_length=8000)
    prevention_check: Optional[str] = Field(None, max_length=4000)
    tag_ids: Optional[list[str]] = None
    expected_version: Optional[int] = None


class StageBody(BaseModel):
    stage: Literal["scope", "decision", "verify", "reuse"]
    note: str = Field("", max_length=2000)
    expected_version: Optional[int] = None


class AttemptBody(BaseModel):
    approach: str = Field(..., min_length=2, max_length=8000)
    outcome: Literal["failed", "succeeded", "abandoned", "inconclusive"] = "failed"
    observation: str = Field("", max_length=8000)
    evidence_uri: str = Field("", max_length=1000)


class EvidenceBody(BaseModel):
    title: str = Field(..., min_length=2, max_length=200)
    kind: Literal["test", "log", "screenshot", "metric", "document", "reproduction"] = "test"
    location: str = Field("", max_length=1000)
    summary: str = Field("", max_length=8000)
    result: Literal["passed", "failed", "inconclusive"] = "inconclusive"


class RelationBody(BaseModel):
    title: str = Field(..., min_length=2, max_length=200)
    relation_type: Literal["implements", "caused_by", "verified_by", "uses_plugin", "supersedes", "relates_to"] = "relates_to"
    target_type: Literal["item", "code", "repo", "plugin", "doc", "test", "issue", "external"] = "external"
    target_item_id: Optional[str] = None
    url: str = Field("", max_length=1000)
    metadata: dict = Field(default_factory=dict)


class FeatureSyncBody(BaseModel):
    feature_keys: list[str] = Field(default_factory=list)


class CommentBody(BaseModel):
    content: str = Field(..., min_length=1, max_length=8000)


@router.get("/dev-knowledge/features")
async def list_features(db: AsyncSession = Depends(get_db), current_user: User = Depends(get_current_user)):
    return {"features": [await feature_status(db, feature) for feature in FEATURE_MANIFESTS.values()]}


@router.post("/dev-knowledge/features/sync")
async def sync_feature_catalog(body: FeatureSyncBody, db: AsyncSession = Depends(get_db),
                               current_user: User = Depends(require_role("admin"))):
    keys = list(dict.fromkeys(body.feature_keys)) if body.feature_keys else list(FEATURE_MANIFESTS)
    unknown = [key for key in keys if key not in FEATURE_MANIFESTS]
    if unknown:
        raise HTTPException(status_code=404, detail=f"未知功能清单：{'、'.join(unknown)}")
    try:
        result = await sync_features(db, [FEATURE_MANIFESTS[key] for key in keys], _actor(current_user))
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    _audit(db, current_user, "feature_sync", "features", "功能清单同步", {
        "created": result["created"], "updated": result["updated"],
        "unchanged": result["unchanged"], "relations_added": result["relations_added"],
        "feature_keys": keys,
    })
    await db.flush()
    return result


@router.get("/dev-knowledge/projects")
async def list_projects(db: AsyncSession = Depends(get_db), current_user: User = Depends(get_current_user)):
    result = await db.execute(select(DevProject).order_by(DevProject.updated_at.desc()))
    return {"projects": [
        {"id": row.id, "key": row.key, "name": row.name, "description": row.description,
         "status": row.status, "created_by": row.created_by,
         "created_at": row.created_at, "updated_at": row.updated_at}
        for row in result.scalars()
    ]}


@router.post("/dev-knowledge/projects", status_code=201)
async def create_project(body: ProjectBody, db: AsyncSession = Depends(get_db),
                         current_user: User = Depends(require_role("admin"))):
    import uuid
    row = DevProject(name=body.name.strip(), key=body.key.strip() or uuid.uuid4().hex[:12],
                     description=body.description.strip(), created_by=_actor(current_user))
    db.add(row)
    try:
        await db.flush()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(status_code=409, detail="项目标识已存在") from exc
    _audit(db, current_user, "create", row.id, row.name, {"key": row.key})
    return {"id": row.id, "key": row.key, "name": row.name}


@router.patch("/dev-knowledge/projects/{project_id}")
async def update_project(project_id: str, body: ProjectPatch, db: AsyncSession = Depends(get_db),
                         current_user: User = Depends(require_role("admin"))):
    row = await _project(db, project_id)
    for field, value in body.model_dump(exclude_unset=True).items():
        setattr(row, field, value.strip() if isinstance(value, str) else value)
    _audit(db, current_user, "update", row.id, row.name, body.model_dump(exclude_unset=True))
    return {"ok": True}


@router.get("/dev-knowledge/projects/{project_id}/tags")
async def list_tags(project_id: str, db: AsyncSession = Depends(get_db),
                    current_user: User = Depends(get_current_user)):
    await _project(db, project_id)
    result = await db.execute(select(DevTag).where(DevTag.project_id == project_id).order_by(DevTag.created_at))
    return {"tags": [{"id": row.id, "name": row.name, "color": row.color} for row in result.scalars()]}


@router.post("/dev-knowledge/projects/{project_id}/tags", status_code=201)
async def create_tag(project_id: str, body: TagBody, db: AsyncSession = Depends(get_db),
                     current_user: User = Depends(require_role("admin"))):
    await _project(db, project_id)
    row = DevTag(project_id=project_id, name=body.name.strip(), color=body.color)
    db.add(row)
    try:
        await db.flush()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(status_code=409, detail="该项目下已存在同名标签") from exc
    _audit(db, current_user, "create", row.id, row.name, {"project_id": project_id})
    return {"id": row.id, "name": row.name, "color": row.color}


@router.delete("/dev-knowledge/tags/{tag_id}")
async def delete_tag(tag_id: str, db: AsyncSession = Depends(get_db),
                     current_user: User = Depends(require_role("admin"))):
    row = await db.get(DevTag, tag_id)
    if row is None:
        raise HTTPException(status_code=404, detail="标签不存在")
    name = row.name
    await db.delete(row)
    _audit(db, current_user, "delete", tag_id, name)
    return {"ok": True}


@router.get("/dev-knowledge/items")
async def list_items(
    project_id: str = "", tag_id: str = "", feature_key: str = "", q: str = "", stage: str = "",
    kind: str = "", priority: str = "", owner: str = "", only_mine: bool = False,
    limit: int = Query(200, ge=1, le=500), db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    stmt = select(DevItem).options(*ITEM_LOAD)
    if project_id:
        stmt = stmt.where(DevItem.project_id == project_id)
    if feature_key:
        stmt = stmt.where(DevItem.feature_key == feature_key)
    if tag_id:
        stmt = stmt.join(DevItem.tags).where(DevTag.id == tag_id)
    if stage:
        stmt = stmt.where(DevItem.stage == stage)
    if kind:
        stmt = stmt.where(DevItem.kind == kind)
    if priority:
        stmt = stmt.where(DevItem.priority == priority)
    if owner:
        stmt = stmt.where(DevItem.owner == owner)
    if only_mine:
        stmt = stmt.where(DevItem.owner == _actor(current_user))
    if q.strip():
        term = q.strip()
        stmt = stmt.where(or_(
            DevItem.title.contains(term, autoescape=True),
            DevItem.summary.contains(term, autoescape=True),
            DevItem.failure_facts.contains(term, autoescape=True),
            DevItem.root_cause.contains(term, autoescape=True),
            DevItem.decision.contains(term, autoescape=True),
            DevItem.prevention_rule.contains(term, autoescape=True),
        ))
    stmt = stmt.order_by(DevItem.updated_at.desc()).limit(limit)
    result = await db.execute(stmt)
    return {"items": [_serialize_item(row) for row in result.unique().scalars()]}


@router.post("/dev-knowledge/items", status_code=201)
async def create_item(body: ItemBody, db: AsyncSession = Depends(get_db),
                      current_user: User = Depends(require_role("admin"))):
    await _project(db, body.project_id)
    tags = []
    if body.tag_ids:
        result = await db.execute(select(DevTag).where(
            and_(DevTag.id.in_(body.tag_ids), DevTag.project_id == body.project_id)))
        tags = list(result.scalars())
        if len(tags) != len(set(body.tag_ids)):
            raise HTTPException(status_code=422, detail="标签不存在或不属于当前项目")
    row = DevItem(**body.model_dump(exclude={"tag_ids", "owner"}), owner=body.owner or _actor(current_user),
                  created_by=_actor(current_user), tags=tags)
    db.add(row)
    await db.flush()
    await db.refresh(row, ["number"])
    _activity(db, row, "created", _actor(current_user), {"kind": row.kind, "priority": row.priority}, to_stage=row.stage)
    _audit(db, current_user, "create", row.id, row.title, {"public_id": row.public_id})
    return {"id": row.id, "public_id": row.public_id, "version": row.version}


@router.get("/dev-knowledge/items/{item_id}")
async def get_item(item_id: str, db: AsyncSession = Depends(get_db),
                   current_user: User = Depends(get_current_user)):
    return _serialize_item(await _item(db, item_id))


@router.patch("/dev-knowledge/items/{item_id}")
async def update_item(item_id: str, body: ItemPatch, db: AsyncSession = Depends(get_db),
                      current_user: User = Depends(require_role("admin"))):
    row = await _item(db, item_id)
    if body.expected_version is not None and body.expected_version != row.version:
        raise HTTPException(status_code=409, detail="记录已被其他人更新，请刷新后重试")
    values = body.model_dump(exclude_unset=True)
    change_note = values.pop("change_note", "").strip()
    tag_ids = values.pop("tag_ids", None)
    values.pop("expected_version", None)
    previous_decision = (await db.execute(
        select(DevItem.decision).where(DevItem.id == item_id)
    )).scalar_one()
    decision_changed = "decision" in values and (
        values["decision"].strip() if isinstance(values["decision"], str) else values["decision"]
    ) != previous_decision
    if decision_changed and row.stage in ("verify", "reuse") and not change_note:
        raise HTTPException(status_code=422, detail="已验证决策的修订必须填写变更原因")
    if tag_ids is not None:
        result = await db.execute(select(DevTag).where(
            and_(DevTag.id.in_(tag_ids), DevTag.project_id == row.project_id)))
        row.tags = list(result.scalars())
        if len(row.tags) != len(set(tag_ids)):
            raise HTTPException(status_code=422, detail="标签不存在或不属于当前项目")
    for field, value in values.items():
        setattr(row, field, value.strip() if isinstance(value, str) else value)
    row.version += 1
    _activity(db, row, "updated", _actor(current_user), {"fields": sorted(values)})
    if decision_changed:
        _activity(db, row, "decision_revised", _actor(current_user), {
            "before_decision": previous_decision,
            "after_decision": row.decision,
            "note": change_note,
        })
    _audit(db, current_user, "update", row.id, row.title, {
        "fields": sorted(values), "decision_revised": decision_changed, "change_note": change_note,
    })
    await db.flush()
    await db.refresh(row, ["updated_at"])
    return _serialize_item(row)


@router.post("/dev-knowledge/items/{item_id}/stage")
async def transition_item(item_id: str, body: StageBody, db: AsyncSession = Depends(get_db),
                          current_user: User = Depends(require_role("admin"))):
    row = await _item(db, item_id)
    if body.expected_version is not None and body.expected_version != row.version:
        raise HTTPException(status_code=409, detail="记录已被其他人更新，请刷新后重试")
    if body.stage == row.stage:
        return _serialize_item(row)
    if STAGES.index(body.stage) < STAGES.index(row.stage) and not body.note.strip():
        raise HTTPException(status_code=422, detail="回退阶段必须填写原因")
    errors = stage_errors(row, body.stage)
    if errors:
        raise HTTPException(status_code=422, detail={"message": "闭环门禁未通过", "errors": errors})
    previous = row.stage
    row.stage = body.stage
    row.version += 1
    _activity(db, row, "stage_changed", _actor(current_user), {"note": body.note.strip()},
              from_stage=previous, to_stage=body.stage)
    _audit(db, current_user, "stage_change", row.id, row.title,
           {"from": previous, "to": body.stage, "note": body.note.strip()})
    await db.flush()
    await db.refresh(row, ["updated_at"])
    return _serialize_item(row)


@router.post("/dev-knowledge/items/{item_id}/attempts", status_code=201)
async def add_attempt(item_id: str, body: AttemptBody, db: AsyncSession = Depends(get_db),
                      current_user: User = Depends(require_role("admin"))):
    row = await _item(db, item_id)
    attempt = DevAttempt(item_id=item_id, sequence=len(row.attempts) + 1, created_by=_actor(current_user),
                         **body.model_dump())
    db.add(attempt)
    row.attempts.append(attempt)
    row.version += 1
    _activity(db, row, "attempt_added", _actor(current_user), {"outcome": body.outcome})
    _audit(db, current_user, "create", item_id, row.title, {"attempt_outcome": body.outcome})
    await db.flush()
    return {"id": attempt.id, "sequence": attempt.sequence}


@router.post("/dev-knowledge/items/{item_id}/evidence", status_code=201)
async def add_evidence(item_id: str, body: EvidenceBody, db: AsyncSession = Depends(get_db),
                       current_user: User = Depends(require_role("admin"))):
    row = await _item(db, item_id)
    evidence = DevEvidence(item_id=item_id, created_by=_actor(current_user), **body.model_dump())
    db.add(evidence)
    row.evidence.append(evidence)
    row.version += 1
    _activity(db, row, "evidence_added", _actor(current_user), {"result": body.result, "title": body.title})
    _audit(db, current_user, "create", item_id, row.title, {"evidence_result": body.result})
    await db.flush()
    return {"id": evidence.id, "result": evidence.result}


@router.post("/dev-knowledge/items/{item_id}/relations", status_code=201)
async def add_relation(item_id: str, body: RelationBody, db: AsyncSession = Depends(get_db),
                       current_user: User = Depends(require_role("admin"))):
    row = await _item(db, item_id)
    if body.target_item_id == item_id:
        raise HTTPException(status_code=422, detail="不能关联自身")
    if body.target_item_id:
        await _item(db, body.target_item_id)
    values = body.model_dump()
    metadata = values.pop("metadata")
    relation = DevRelation(item_id=item_id, metadata_json=metadata, **values)
    db.add(relation)
    row.relations.append(relation)
    row.version += 1
    _activity(db, row, "relation_added", _actor(current_user), {"title": body.title, "type": body.relation_type})
    _audit(db, current_user, "create", item_id, row.title, {"relation": body.relation_type})
    await db.flush()
    return {"id": relation.id}


@router.post("/dev-knowledge/items/{item_id}/comments", status_code=201)
async def add_comment(item_id: str, body: CommentBody, db: AsyncSession = Depends(get_db),
                      current_user: User = Depends(require_role("admin"))):
    row = await _item(db, item_id)
    comment = DevComment(item_id=item_id, content=body.content.strip(), created_by=_actor(current_user))
    db.add(comment)
    row.comments.append(comment)
    _activity(db, row, "comment_added", _actor(current_user))
    _audit(db, current_user, "comment", item_id, row.title)
    await db.flush()
    return {"id": comment.id}


@router.delete("/dev-knowledge/items/{item_id}")
async def delete_item(item_id: str, db: AsyncSession = Depends(get_db),
                      current_user: User = Depends(require_role("admin"))):
    row = await _item(db, item_id)
    title = row.title
    await db.delete(row)
    _audit(db, current_user, "delete", item_id, title)
    return {"ok": True}


@router.get("/dev-knowledge/stats")
async def stats(project_id: str = "", db: AsyncSession = Depends(get_db),
                current_user: User = Depends(get_current_user)):
    base = select(func.count(DevItem.id))
    if project_id:
        base = base.where(DevItem.project_id == project_id)
    total = (await db.execute(base)).scalar_one()
    by_stage = {}
    for stage in STAGES:
        stmt = select(func.count(DevItem.id)).where(DevItem.stage == stage)
        if project_id:
            stmt = stmt.where(DevItem.project_id == project_id)
        by_stage[stage] = (await db.execute(stmt)).scalar_one()
    evidence = select(func.count(DevEvidence.id)).join(DevItem, DevItem.id == DevEvidence.item_id)
    if project_id:
        evidence = evidence.where(DevItem.project_id == project_id)
    passed = evidence.where(DevEvidence.result == "passed")
    return {"total": total, "by_stage": by_stage,
            "evidence": (await db.execute(evidence)).scalar_one(),
            "passed_evidence": (await db.execute(passed)).scalar_one()}
