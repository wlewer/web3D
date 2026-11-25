"""功能清单的幂等同步、资产状态与闭环门禁数据。"""
from __future__ import annotations

from dataclasses import dataclass
import uuid

from sqlalchemy import and_, func, select
from sqlalchemy.orm import selectinload

from app.models.dev_knowledge import (
    DevActivity, DevItem, DevProject, DevRelation, DevTag,
)

NAMESPACE = uuid.uuid5(uuid.NAMESPACE_URL, "web3d/dev-knowledge/features/v1")
ITEM_LOAD = (
    selectinload(DevItem.tags),
    selectinload(DevItem.attempts),
    selectinload(DevItem.evidence),
    selectinload(DevItem.relations),
    selectinload(DevItem.comments),
    selectinload(DevItem.activities),
)


@dataclass(frozen=True)
class FeatureAsset:
    key: str
    title: str
    asset_kind: str
    target_type: str
    path: str = ""
    url: str = ""
    symbol: str = ""
    relation_type: str = "implements"


@dataclass(frozen=True)
class FeatureManifest:
    key: str
    title: str
    summary: str
    project_key: str
    project_name: str
    route: str
    manifest_version: str
    tags: tuple[str, ...]
    required_assets: tuple[str, ...]
    assets: tuple[FeatureAsset, ...]
    acceptance: tuple[str, ...]
    verification: tuple[str, ...]
    prevention_rule: str
    prevention_check: str


def stable(key: str) -> str:
    return str(uuid.uuid5(NAMESPACE, key))


def _relation_identity(asset: FeatureAsset) -> tuple[str, str]:
    return asset.target_type, asset.url or asset.path


def _linked_asset_keys(item: DevItem | None, assets: tuple[FeatureAsset, ...]) -> set[str]:
    if item is None:
        return set()
    linked: set[str] = set()
    for relation in item.relations:
        metadata = relation.metadata_json or {}
        if metadata.get("asset_key"):
            linked.add(str(metadata["asset_key"]))
            continue
        for asset in assets:
            if _relation_identity(asset) == (relation.target_type, relation.url or str(metadata.get("path", ""))):
                linked.add(asset.key)
    return linked


def missing_assets(feature: FeatureManifest, item: DevItem | None) -> list[str]:
    linked = _linked_asset_keys(item, feature.assets)
    return [asset.key for asset in feature.assets if asset.key in feature.required_assets and asset.key not in linked]


async def _load_item(db, feature: FeatureManifest) -> DevItem | None:
    result = await db.execute(
        select(DevItem).where(DevItem.feature_key == feature.key).options(*ITEM_LOAD)
    )
    return result.scalar_one_or_none()


def _asset_rows(feature: FeatureManifest, linked: set[str]) -> list[dict]:
    return [
        {
            "key": asset.key,
            "title": asset.title,
            "asset_kind": asset.asset_kind,
            "target_type": asset.target_type,
            "path": asset.path,
            "url": asset.url,
            "symbol": asset.symbol,
            "required": asset.key in feature.required_assets,
            "linked": asset.key in linked,
        }
        for asset in feature.assets
    ]


async def feature_status(db, feature: FeatureManifest) -> dict:
    item = await _load_item(db, feature)
    project = await db.execute(select(DevProject).where(DevProject.key == feature.project_key))
    project_row = project.scalar_one_or_none()
    if item is not None:
        linked = _linked_asset_keys(item, feature.assets)
    else:
        linked = set()
    missing = [asset.key for asset in feature.assets if asset.key in feature.required_assets and asset.key not in linked]
    from app.services.dev_knowledge import completion

    return {
        "key": feature.key,
        "title": feature.title,
        "summary": feature.summary,
        "project_key": feature.project_key,
        "project_name": feature.project_name,
        "project_id": project_row.id if project_row else None,
        "route": feature.route,
        "manifest_version": feature.manifest_version,
        "required_assets": list(feature.required_assets),
        "missing_assets": missing,
        "assets_linked": not missing,
        "assets": _asset_rows(feature, linked),
        "item_id": item.id if item else None,
        "public_id": item.public_id if item else None,
        "stage": item.stage if item else None,
        "completion": completion(item) if item else 0,
        "version": item.version if item else 0,
    }


async def sync_features(db, features: list[FeatureManifest], actor: str) -> dict:
    result = {"created": 0, "updated": 0, "unchanged": 0, "relations_added": 0, "features": []}
    for feature in features:
        project_result = await db.execute(select(DevProject).where(DevProject.key == feature.project_key))
        project = project_result.scalar_one_or_none()
        if project is None:
            project = DevProject(
                id=stable(f"project:{feature.project_key}"),
                key=feature.project_key,
                name=feature.project_name,
                description="由功能清单自动接入的开发闭环项目",
                created_by=actor,
            )
            db.add(project)
            await db.flush()

        item = await _load_item(db, feature)
        created = item is None
        changed = created
        if item is None:
            item = DevItem(
                id=stable(f"item:{feature.key}"),
                feature_key=feature.key,
                project_id=project.id,
                title=f"{feature.title} · 功能开发闭环",
                summary=feature.summary,
                kind="decision",
                priority="P0",
                stage="scope",
                owner="",
                context=f"功能入口：{feature.route}\n\n{feature.summary}",
                acceptance_criteria="\n".join(f"- {row}" for row in feature.acceptance),
                verification_plan="\n".join(f"- {row}" for row in feature.verification),
                prevention_rule=feature.prevention_rule,
                prevention_check=feature.prevention_check,
                created_by=actor,
                tags=[], attempts=[], evidence=[], relations=[], comments=[], activities=[],
            )
            db.add(item)
            await db.flush()
            await db.refresh(item, ["number"])
            result["created"] += 1
        elif item.project_id != project.id:
            raise ValueError(f"功能 {feature.key} 已绑定其他项目")

        existing_tag_names = {tag.name for tag in item.tags}
        for name in feature.tags:
            if name in existing_tag_names:
                continue
            tag_result = await db.execute(select(DevTag).where(and_(
                DevTag.project_id == project.id, DevTag.name == name,
            )))
            tag = tag_result.scalar_one_or_none()
            if tag is None:
                tag = DevTag(
                    id=stable(f"tag:{feature.project_key}:{name}"),
                    project_id=project.id,
                    name=name,
                    color="blue",
                )
                db.add(tag)
                await db.flush()
            item.tags.append(tag)
            existing_tag_names.add(name)
            changed = True

        linked = _linked_asset_keys(item, feature.assets)
        identities = {_relation_identity(asset) for asset in feature.assets if asset.key in linked}
        for asset in feature.assets:
            if asset.key in linked or _relation_identity(asset) in identities:
                continue
            relation = DevRelation(
                id=stable(f"relation:{feature.key}:{asset.key}"),
                item_id=item.id,
                title=asset.title,
                relation_type=asset.relation_type,
                target_type=asset.target_type,
                url=asset.url or asset.path,
                metadata_json={
                    "asset_key": asset.key,
                    "asset_kind": asset.asset_kind,
                    "feature_key": feature.key,
                    "manifest_version": feature.manifest_version,
                    "path": asset.path,
                    "symbol": asset.symbol,
                },
            )
            db.add(relation)
            item.relations.append(relation)
            identities.add(_relation_identity(asset))
            result["relations_added"] += 1
            changed = True

        if created:
            activity = DevActivity(
                item_id=item.id,
                event_type="feature_synced",
                to_stage="scope",
                detail={"feature_key": feature.key, "manifest_version": feature.manifest_version},
                actor=actor,
            )
            db.add(activity)
            item.activities.append(activity)
        else:
            old_versions = {
                str((relation.metadata_json or {}).get("manifest_version", ""))
                for relation in item.relations
                if (relation.metadata_json or {}).get("feature_key") == feature.key
                and (relation.metadata_json or {}).get("manifest_version")
            }
            manifest_changed = bool(old_versions and old_versions != {feature.manifest_version})
            if manifest_changed:
                for relation in item.relations:
                    metadata = dict(relation.metadata_json or {})
                    if metadata.get("feature_key") == feature.key:
                        metadata["manifest_version"] = feature.manifest_version
                        relation.metadata_json = metadata
                activity = DevActivity(
                    item_id=item.id,
                    event_type="feature_manifest_changed",
                    detail={
                        "feature_key": feature.key,
                        "from_versions": sorted(old_versions),
                        "to_version": feature.manifest_version,
                    },
                    actor=actor,
                )
                db.add(activity)
                item.activities.append(activity)
                changed = True
            if changed:
                item.version += 1
                activity = DevActivity(
                    item_id=item.id,
                    event_type="feature_assets_synced",
                    detail={
                        "feature_key": feature.key,
                        "manifest_version": feature.manifest_version,
                        "missing_assets": missing_assets(feature, item),
                    },
                    actor=actor,
                )
                db.add(activity)
                item.activities.append(activity)
                result["updated"] += 1
            else:
                result["unchanged"] += 1
        if changed:
            item.updated_at = func.now()
        result["features"].append(await feature_status(db, feature))

    await db.flush()
    return result
