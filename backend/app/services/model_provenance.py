"""PROV-JSONLD and portable manifest for one archived model version."""
from __future__ import annotations

import json

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.dev_knowledge import DevModelRun
from app.models.orbit_capture import OrbitCaptureSession
from app.services.model_card import build_model_card, input_artifact_sha


def _iso(value) -> str | None:
    return value.isoformat() if value is not None and hasattr(value, "isoformat") else None


async def build_provenance(
    db: AsyncSession,
    run: DevModelRun,
) -> dict:
    session = await db.get(OrbitCaptureSession, run.capture_session_id) if run.capture_session_id else None
    snapshot = run.snapshot_json if isinstance(run.snapshot_json, dict) else {}
    capture = snapshot.get("capture") if isinstance(snapshot.get("capture"), dict) else {}
    params = snapshot.get("params") if isinstance(snapshot.get("params"), dict) else {}
    data = snapshot.get("data") if isinstance(snapshot.get("data"), dict) else {}
    model_id = f"web3d:model/{run.uid}"
    train_id = f"web3d:activity/train/{run.uid}"
    import_id = f"web3d:entity/import/{run.import_uid}" if run.import_uid else None
    capture_id = f"web3d:entity/capture/{run.capture_session_id}" if run.capture_session_id else None
    agent_id = f"web3d:agent/{run.created_by or 'system'}"
    model_agent = "web3d:agent/opensplat"

    context = {
        "prov": "http://www.w3.org/ns/prov#",
        "web3d": "https://web3d.local/prov/",
        "xsd": "http://www.w3.org/2001/XMLSchema#",
    }
    graph: dict = {
        "@id": model_id,
        "@type": "prov:Entity",
        "prov:wasGeneratedBy": {"@id": train_id},
        "prov:wasAttributedTo": {"@id": agent_id},
        "web3d:uid": run.uid,
        "web3d:familyKey": run.family_key,
        "web3d:version": run.version_label,
        "web3d:gateStatus": run.gate_status,
        "web3d:promotionStage": run.promotion_stage,
        "web3d:artifactSha256": run.model_sha256,
        "web3d:modelSha256": run.model_sha256,
        "web3d:inputArtifactSha256": input_artifact_sha(run),
        "web3d:configHash": run.config_hash,
        "web3d:createdAt": _iso(run.created_at),
        "web3d:finishedAt": _iso(run.finished_at),
    }
    derived = []
    if import_id:
        derived.append({"@id": import_id})
    if capture_id:
        derived.append({"@id": capture_id})
    if derived:
        graph["prov:wasDerivedFrom"] = derived if len(derived) > 1 else derived[0]

    entities: list[dict] = [
        graph,
        {
            "@id": train_id,
            "@type": "prov:Activity",
            "prov:wasAssociatedWith": {"@id": model_agent},
            "prov:used": [
                item for item in (
                    {"@id": capture_id} if capture_id else None,
                    {"@id": import_id} if import_id else None,
                ) if item
            ],
            "prov:startedAtTime": _iso(run.created_at),
            "prov:endedAtTime": _iso(run.finished_at),
        },
        {
            "@id": model_agent,
            "@type": ["prov:SoftwareAgent", "prov:Agent"],
            "web3d:name": "OpenSplat",
            "web3d:image": capture.get("engine") or params.get("image"),
            "web3d:device": params.get("device"),
        },
        {
            "@id": agent_id,
            "@type": "prov:Agent",
            "web3d:userId": run.created_by,
        },
    ]
    if import_id:
        entities.append({
            "@id": import_id,
            "@type": "prov:Entity",
            "web3d:importUid": run.import_uid,
            "web3d:manifestSha256": capture.get("manifest_sha256") or (
                session.manifest_sha256 if session else ""
            ),
            "web3d:artifactSha256": (
                session.artifact_sha256 if session else input_artifact_sha(run)
            ),
        })
    if capture_id:
        entities.append({
            "@id": capture_id,
            "@type": "prov:Entity",
            "web3d:grade": session.grade if session else capture.get("grade"),
            "web3d:frameCount": session.frame_count if session else data.get("image_count"),
            "web3d:manifestSha256": session.manifest_sha256 if session else capture.get("manifest_sha256"),
            "web3d:artifactSha256": session.artifact_sha256 if session else capture.get("artifact_sha256"),
            "prov:wasAttributedTo": {"@id": agent_id},
        })
    if run.promoted_at is not None:
        promotion_id = f"web3d:activity/promotion/{run.uid}/{run.version}"
        entities.append({
            "@id": promotion_id,
            "@type": "prov:Activity",
            "prov:used": {"@id": model_id},
            "prov:wasAssociatedWith": {"@id": f"web3d:agent/{run.promoted_by or 'unknown'}"},
            "prov:endedAtTime": _iso(run.promoted_at),
            "web3d:targetStage": run.promotion_stage,
        })
    return {"@context": context, "@graph": entities}


async def build_manifest(db: AsyncSession, run: DevModelRun) -> dict:
    card = await build_model_card(db, run)
    provenance = await build_provenance(db, run)
    snapshot = run.snapshot_json if isinstance(run.snapshot_json, dict) else {}
    gate = run.gate_json if isinstance(run.gate_json, dict) else {}
    return {
        "schema": "web3d-model-manifest/v1",
        "model": {
            "uid": run.uid,
            "family_key": run.family_key,
            "version": run.version_label,
            "snapshot": snapshot,
            "gate": gate,
            "promotion": {
                "stage": run.promotion_stage,
                "is_baseline": bool(run.is_baseline),
                "promoted_by": run.promoted_by,
                "promoted_at": _iso(run.promoted_at),
                "model_id": run.model_id,
            },
            "hashes": {
                "config": run.config_hash,
                "input_artifact": input_artifact_sha(run),
                "model": run.model_sha256,
            },
        },
        "model_card": card["json"],
        "provenance": provenance,
    }


def manifest_bytes(manifest: dict) -> bytes:
    return json.dumps(
        manifest, ensure_ascii=False, indent=2, sort_keys=True, default=str,
    ).encode("utf-8")
