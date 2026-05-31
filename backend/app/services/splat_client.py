"""
splat_client.py - Node.js splat-transform 服务 HTTP 客户端
替代所有 subprocess CLI 调用，通过 http://localhost:3001 调用
"""
import httpx
import asyncio
import logging
from typing import Optional

logger = logging.getLogger(__name__)
NODE_SERVICE_URL = "http://localhost:3001"
TIMEOUT = 300  # 大文件转换可能较久

_client: Optional[httpx.AsyncClient] = None

def get_client() -> httpx.AsyncClient:
    global _client
    if _client is None:
        _client = httpx.AsyncClient(base_url=NODE_SERVICE_URL, timeout=TIMEOUT)
    return _client

async def check_health() -> bool:
    """检查 Node.js 服务是否可用"""
    try:
        resp = await get_client().get("/api/health")
        return resp.status_code == 200
    except Exception as e:
        logger.warning(f"splat-service not available: {e}")
        return False

async def convert_ply_to_sog(input_path: str, output_path: str, sh: int = 3) -> dict:
    """PLY → SOG 超压缩"""
    resp = await get_client().post("/api/convert/ply-to-sog", json={
        "inputPath": input_path, "outputPath": output_path, "sh": sh
    })
    resp.raise_for_status()
    return resp.json()

async def convert_ply_to_compressed(input_path: str, output_path: str, chunks: int = 512) -> dict:
    """PLY → compressed.ply"""
    resp = await get_client().post("/api/convert/auto", json={
        "inputPath": input_path, "outputPath": output_path,
        "options": {"chunks": chunks}
    })
    resp.raise_for_status()
    return resp.json()

async def convert_to_meta(input_path: str, meta_path: str) -> dict:
    """PLY/SPZ → meta.json (流式)"""
    resp = await get_client().post("/api/convert/auto", json={
        "inputPath": input_path, "outputPath": meta_path
    })
    resp.raise_for_status()
    return resp.json()

async def build_lod_single(input_path: str, out_path: str, iters: int = 1) -> dict:
    """生成单级 LOD"""
    resp = await get_client().post("/api/convert/auto", json={
        "inputPath": input_path, "outputPath": out_path,
        "options": {"iters": iters}
    })
    resp.raise_for_status()
    return resp.json()

async def build_lod_merge(lod_files: list, meta_path: str) -> dict:
    """合并 LOD 文件"""
    resp = await get_client().post("/api/convert/auto", json={
        "inputPath": lod_files[0] if lod_files else "",
        "outputPath": meta_path,
        "options": {"type": "lod-merge", "lodFiles": lod_files}
    })
    resp.raise_for_status()
    return resp.json()

async def analyze_ply(input_path: str) -> dict:
    """分析 PLY 文件"""
    resp = await get_client().post("/api/convert/analyze", json={
        "inputPath": input_path
    })
    resp.raise_for_status()
    return resp.json()

async def convert_auto(input_path: str, output_path: str, options: dict = None) -> dict:
    """自动格式转换（根据扩展名推断）"""
    resp = await get_client().post("/api/convert/auto", json={
        "inputPath": input_path, "outputPath": output_path,
        "options": options or {}
    })
    resp.raise_for_status()
    return resp.json()
