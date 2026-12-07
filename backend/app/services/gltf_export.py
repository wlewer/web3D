"""Export an archived PLY to glTF GLB with KHR_gaussian_splatting."""
from __future__ import annotations

import asyncio
import json
from pathlib import Path
import struct
import subprocess

from app.config import settings

ROOT = Path(__file__).resolve().parents[3]
CLI = ROOT / "node_modules" / "@playcanvas" / "splat-transform" / "bin" / "cli.mjs"
VALIDATOR = ROOT / "scripts" / "validate-gltf.mjs"


def validate_glb(path: Path) -> dict:
    """Structural gate for the ratified KHR extension (not the full Khronos validator)."""
    try:
        raw = path.read_bytes()
        if len(raw) < 20 or raw[:4] != b"glTF":
            return {"ok": False, "error": "invalid GLB magic"}
        version, total = struct.unpack_from("<II", raw, 4)
        if version != 2:
            return {"ok": False, "error": f"unsupported GLB version {version}"}
        if total != len(raw):
            return {"ok": False, "error": f"declared {total} bytes, file has {len(raw)}"}
        chunk_len, chunk_type = struct.unpack_from("<II", raw, 12)
        if chunk_type != 0x4E4F534A:
            return {"ok": False, "error": "first GLB chunk is not JSON"}
        if 20 + chunk_len > len(raw):
            return {"ok": False, "error": "JSON chunk exceeds file size"}
        doc = json.loads(raw[20:20 + chunk_len].decode("utf-8").rstrip("\x00 "))
        used = set(doc.get("extensionsUsed") or [])
        required = set(doc.get("extensionsRequired") or [])
        has_splats = any(
            "KHR_gaussian_splatting" in (primitive.get("extensions") or {})
            for mesh in (doc.get("meshes") or [])
            for primitive in (mesh.get("primitives") or [])
        )
        if "KHR_gaussian_splatting" not in used and not has_splats:
            return {"ok": False, "error": "KHR_gaussian_splatting is not present"}
        return {
            "ok": True,
            "validator": "structural-v1",
            "glb_version": version,
            "declared_bytes": total,
            "extensionsUsed": sorted(used),
            "extensionsRequired": sorted(required),
            "has_gaussian_primitive": has_splats,
        }
    except Exception as exc:
        return {"ok": False, "error": f"{type(exc).__name__}: {exc}"}


def validate_glb_official(path: Path) -> dict:
    """Run the official Khronos validator; extension-only errors are allowlisted.

    The published validator (2.0.0-dev.3.10) predates the ratified
    KHR_gaussian_splatting extension, so it reports unknown-extension errors for
    otherwise valid Gaussian assets. scripts/validate-gltf.mjs classifies those
    expected messages and fails on anything else.
    """
    if not VALIDATOR.is_file():
        return {"validator": "khronos-gltf-validator", "ok": False, "error": "validator wrapper 未安装"}
    try:
        proc = subprocess.run(
            ["node", str(VALIDATOR), str(path)],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=180,
        )
        report = json.loads(proc.stdout.strip().splitlines()[-1])
    except Exception as exc:
        detail = (proc.stderr or proc.stdout or "").strip()[-300:] if "proc" in locals() else ""
        return {
            "validator": "khronos-gltf-validator",
            "ok": False,
            "error": f"{type(exc).__name__}: {exc}" + (f"; {detail}" if detail else ""),
        }
    return report


async def export_glb(source: Path, output: Path) -> dict:
    if not CLI.is_file():
        raise RuntimeError("splat-transform CLI 未安装")
    if not source.is_file():
        raise RuntimeError("模型 PLY 不存在")
    output.parent.mkdir(parents=True, exist_ok=True)
    if output.is_file() and output.stat().st_mtime >= source.stat().st_mtime:
        validation = validate_glb(output)
        official = await asyncio.to_thread(validate_glb_official, output)
        return {"cached": True, "validation": validation, "official": official, "output": output}

    temp = output.with_name(f"{output.name}.tmp.glb")
    cmd = ["node", str(CLI), str(source), "-N", str(temp), "--overwrite", "--no-tty"]
    try:
        proc = await asyncio.to_thread(
            subprocess.run, cmd, capture_output=True, text=True,
            encoding="utf-8", errors="replace", timeout=900,
        )
        if proc.returncode != 0:
            raise RuntimeError(f"glTF 导出失败: {(proc.stderr or proc.stdout)[-600:]}")
        validation = validate_glb(temp)
        if not validation.get("ok"):
            raise RuntimeError(f"glTF 结构校验失败: {validation.get('error')}")
        official = await asyncio.to_thread(validate_glb_official, temp)
        if not official.get("ok"):
            detail = official.get("error") or official.get("unexpected_errors")
            raise RuntimeError(f"Khronos glTF Validator 未通过: {detail}")
        temp.replace(output)
    finally:
        temp.unlink(missing_ok=True)
    return {"cached": False, "validation": validation, "official": official, "output": output}
