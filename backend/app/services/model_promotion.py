"""Single publication path from an approved model version to Model3D."""
from __future__ import annotations

from datetime import datetime, timezone
import hashlib
from pathlib import Path
import shutil

from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.dev_knowledge import DevModelRun
from app.models.model import Model3D


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


async def publish_model_version(
    db: AsyncSession,
    run: DevModelRun,
    *,
    actor_id: str,
    models_dir: Path | None = None,
) -> Model3D:
    if run.promotion_stage != "approved":
        raise ValueError("只有 approved 版本可以发布")
    if run.model_id:
        existing = await db.get(Model3D, run.model_id)
        if existing is not None:
            meta = dict(existing.metadata_json or {})
            if not meta.get("published"):
                meta["published"] = {
                    "annotations": [],
                    "published_by": actor_id,
                    "published_at": datetime.now(timezone.utc).isoformat(),
                    "version": 1,
                }
                existing.metadata_json = meta
                await db.commit()
            return existing

    models_dir = Path(models_dir or settings.OPENSLAT_DIR)
    source = models_dir / f"{run.uid}.ply"
    if not source.is_file():
        raise ValueError("模型产物不存在，无法发布")
    source_hash = _sha256_file(source)
    if run.model_sha256 and run.model_sha256 != source_hash:
        raise ValueError("模型产物在归档后发生变化，请重新评估门禁")

    target_name = f"published_{run.uid}.ply"
    target = models_dir / target_name
    temp = target.with_name(f"{target.name}.tmp")
    try:
        shutil.copy2(source, temp)
        model_hash = _sha256_file(temp)
        temp.replace(target)
    except OSError as exc:
        raise ValueError(f"复制模型产物失败: {exc}") from exc
    finally:
        temp.unlink(missing_ok=True)
    run.model_sha256 = model_hash

    model = Model3D(
        name=run.version_label or run.uid,
        description=f"OpenSplat 已批准版本 {run.family_key}/{run.version_label}",
        category="other",
        status="approved",
        model_url=f"/static-models/opensplat/{target_name}",
        format="ply",
        file_size=target.stat().st_size,
        data_source="opensplat",
        created_by=actor_id,
        reviewed_by=actor_id,
        reviewed_at=datetime.now(timezone.utc),
        metadata_json={
            "schema_version": "web3d-model-card/v1",
            "model_run_id": run.id,
            "model_run_uid": run.uid,
            "capture_session_id": run.capture_session_id,
            "import_uid": run.import_uid,
            "artifact_sha256": model_hash,
            "model_sha256": model_hash,
            "input_artifact_sha256": run.artifact_sha256,
            "gate_status": run.gate_status,
            "gate": run.gate_json if isinstance(run.gate_json, dict) else {},
            "provenance_completeness": "full" if run.capture_session_id else "partial",
            "scale_known": False,
            "license_review_required": True,
            "published": {
                "annotations": [],
                "published_by": actor_id,
                "published_at": datetime.now(timezone.utc).isoformat(),
                "version": 1,
            },
        },
    )
    db.add(model)
    await db.flush()
    run.model_id = model.id
    await db.commit()
    await db.refresh(model)

    try:
        from app.services.auto_convert import schedule_auto_convert
        schedule_auto_convert(str(model.id), str(target), auto_lod=True, expect_url=model.model_url)
    except Exception:
        pass
    return model
