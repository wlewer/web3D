"""3D模型格式转换 API"""
import os, shutil, uuid, json
from pathlib import Path
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Form
from sqlalchemy.ext.asyncio import AsyncSession
from loguru import logger
from typing import Optional

from app.database import get_db
from app.models.user import User
from app.models.model import Model3D
from app.dependencies import require_role
from app.config import settings

router = APIRouter()

# 格式兼容矩阵
SUPPORTED_CONVERSIONS = {
    (".ply", ".glb"): "trimesh",
    (".ply", ".gltf"): "trimesh",
    (".ply", ".obj"): "trimesh",
    (".ply", ".sog"): "splat_transform",   # SuperSplat 优化格式，支持流式 LOD
    (".ply", ".compressed.ply"): "splat_transform",  # 压缩点云
    (".glb", ".ply"): "trimesh",
    (".glb", ".obj"): "trimesh",
    (".glb", ".gltf"): "pygltflib",
    (".gltf", ".glb"): "pygltflib",
    (".obj", ".ply"): "trimesh",
    (".obj", ".glb"): "trimesh",
    (".obj", ".stl"): "trimesh",
    (".stl", ".ply"): "trimesh",
    (".stl", ".glb"): "trimesh",
    (".splat", ".ply"): "splat_transform",
    (".sog", ".ply"): "splat_transform",
    (".compressed.ply", ".ply"): "splat_transform",
}

OUTPUT_DIR = Path(settings.UPLOAD_DIR) / "converted"
OUTPUT_DIR.mkdir(parents=True, exist_ok=True)


def _convert_trimesh(input_path: Path, output_path: Path, target_ext: str) -> bool:
    """使用 trimesh 转换格式"""
    import trimesh
    mesh = trimesh.load(str(input_path))
    mesh.export(str(output_path), file_type=target_ext.lstrip("."))
    return output_path.exists() and output_path.stat().st_size > 0


def _convert_pygltflib(input_path: Path, output_path: Path) -> bool:
    """pygltflib: gltf ↔ glb 互转"""
    import pygltflib
    gltf = pygltflib.GLTF2().load(str(input_path))
    gltf.save(str(output_path))
    return output_path.exists() and output_path.stat().st_size > 0


def _convert_splat(input_path: Path, output_path: Path, quality: str = "standard") -> bool:
    """splat-transform: 3DGS 格式双向转换"""
    from app.services.supersplat_service import _find_splat_transform
    import subprocess
    src_ext = input_path.suffix.lower()
    dst_ext = ''.join(output_path.suffixes).lower()

    # 构建命令
    cmd = [_find_splat_transform(), str(input_path)]

    # 输出为 SOG 时根据质量设置迭代次数
    if ".sog" in dst_ext:
        iterations = {"standard": 10, "high": 20, "ultra": 40}.get(quality, 10)
        cmd.extend(["-i", str(iterations)])

    # 输出为 compressed.ply 时根据质量设置 LOD 参数
    if ".compressed.ply" in dst_ext:
        chunk_count = {"standard": 512, "high": 1024, "ultra": 2048}.get(quality, 512)
        cmd.extend(["-C", str(chunk_count)])

    cmd.append(str(output_path))
    cmd.append("-w")

    result = subprocess.run(
        cmd, capture_output=True, text=True, timeout=600,
    )
    if result.returncode != 0:
        import logging
        logging.getLogger(__name__).error(
            f"splat-transform failed: {result.stderr[:500]}"
        )
    return result.returncode == 0 and output_path.exists()


@router.post("/model-convert/upload", summary="上传并转换3D模型格式")
async def upload_and_convert(
    file: UploadFile = File(...),
    target_format: str = Form("glb"),
    quality: str = Form("standard"),
    current_user: User = Depends(require_role("admin")),
):
    """上传3D模型文件并转换为指定格式"""
    src_ext = Path(file.filename).suffix.lower()
    dst_ext = f".{target_format.lstrip('.')}"

    # 检查是否支持该转换
    converter = SUPPORTED_CONVERSIONS.get((src_ext, dst_ext))
    if not converter:
        raise HTTPException(status_code=400, detail=f"不支持 {src_ext} → {dst_ext} 转换")

    # 保存上传文件
    task_id = str(uuid.uuid4())
    temp_dir = OUTPUT_DIR / task_id
    temp_dir.mkdir(parents=True, exist_ok=True)
    input_path = temp_dir / f"input{src_ext}"
    output_path = temp_dir / f"output{dst_ext}"

    content = await file.read()
    input_path.write_bytes(content)

    try:
        if converter == "trimesh":
            ok = _convert_trimesh(input_path, output_path, dst_ext)
        elif converter == "pygltflib":
            ok = _convert_pygltflib(input_path, output_path)
        elif converter == "splat_transform":
            ok = _convert_splat(input_path, output_path, quality)
        else:
            ok = False

        if not ok or not output_path.exists():
            raise HTTPException(status_code=500, detail="转换失败")

        size_mb = output_path.stat().st_size / (1024 * 1024)
        return {
            "success": True,
            "output_path": str(output_path),
            "file_name": f"{Path(file.filename).stem}{dst_ext}",
            "file_size": round(size_mb, 2),
            "message": f"转换成功 ({size_mb:.1f}MB)",
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.exception(f"转换异常: {e}")
        raise HTTPException(status_code=500, detail=str(e)[:200])


@router.post("/model-convert/from-library", summary="从模型库中选择模型进行格式转换")
async def convert_from_library(
    model_id: str = Form(...),
    target_format: str = Form("glb"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """从模型管理列表中选择已有模型进行格式转换"""
    from sqlalchemy import select
    result = await db.execute(select(Model3D).where(Model3D.id == model_id))
    model = result.scalar_one_or_none()
    if not model:
        raise HTTPException(status_code=404, detail="模型不存在")

    src_ext = f".{model.format}"
    dst_ext = f".{target_format.lstrip('.')}"

    converter = SUPPORTED_CONVERSIONS.get((src_ext, dst_ext))
    if not converter:
        raise HTTPException(status_code=400, detail=f"不支持 {src_ext} → {dst_ext} 转换")

    # 查找模型文件
    model_path = Path(model.model_url)
    if not model_path.exists():
        raise HTTPException(status_code=404, detail=f"模型文件不存在: {model.model_url}")

    task_id = str(uuid.uuid4())
    output_dir = OUTPUT_DIR / task_id
    output_dir.mkdir(parents=True, exist_ok=True)
    output_path = output_dir / f"output{dst_ext}"

    try:
        if converter == "trimesh":
            ok = _convert_trimesh(model_path, output_path, dst_ext)
        elif converter == "pygltflib":
            ok = _convert_pygltflib(model_path, output_path)
        elif converter == "splat_transform":
            ok = _convert_splat(model_path, output_path)
        else:
            ok = False

        if not ok or not output_path.exists():
            raise HTTPException(status_code=500, detail="转换失败")

        size_mb = output_path.stat().st_size / (1024 * 1024)
        return {
            "success": True,
            "output_path": str(output_path),
            "file_name": f"{model.name}_{target_format}",
            "file_size": round(size_mb, 2),
            "message": f"转换成功 ({size_mb:.1f}MB)",
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.exception(f"转换异常: {e}")
        raise HTTPException(status_code=500, detail=str(e)[:200])
