"""
img2threejs — 图像转程序化 Three.js 模型 API（真实算法闭环）
-----------------------------------------------------------
接收参考图 → 调用视觉大模型（img2threejs reconstruction-by-code 方法论）→
返回程序化 Three.js 工厂代码。核心「大脑」是视觉大模型，forge 确定性脚本跑在 CPU。
无视觉大模型时优雅降级为模板（保证 UI 可用）。

端点：
  POST /api/v1/img2threejs/generate    上传图片，异步生成 3D 代码
  GET  /api/v1/img2threejs/status/{id}  查询生成任务状态
  DELETE /api/v1/img2threejs/task/{id}  取消生成任务
"""

import asyncio
import time
import uuid
from typing import Optional

from fastapi import APIRouter, HTTPException, Form
from pydantic import BaseModel, Field
from loguru import logger

from app.services import img2threejs_service as svc

router = APIRouter(prefix="/img2threejs", tags=["Img2ThreeJS"])

# ── 内存任务存储（生产环境应换 Redis / DB）───────────────────────────────
_tasks: dict[str, dict] = {}


# ── 数据模型 ──────────────────────────────────────────────────────────────

class GenerateResponse(BaseModel):
    """生成响应"""
    task_id: str
    status: str  # pending | processing | completed | failed
    message: str


class TaskStatusResponse(BaseModel):
    """任务状态响应"""
    task_id: str
    status: str
    progress: int = 0  # 0-100
    message: str = ""
    result: Optional[dict] = None


class GeneratedResult(BaseModel):
    """生成结果"""
    name: str
    subtitle: str
    description: str
    version: str
    subject: str
    parts: int
    code: str  # TypeScript/JavaScript Three.js 工厂代码
    accent_color: str  # 3D 模型主色调（从图片提取或由 LLM 给出）
    source: str = "vision-llm"  # vision-llm | fallback-template


# ── 异步任务执行器 ─────────────────────────────────────────────────────────

async def _run_generation_task(task_id: str, image_b64: str, subject_hint: Optional[str]):
    """后台执行真实生成任务：探针 → 视觉大模型 → 解析。"""
    try:
        _tasks[task_id]["status"] = "processing"

        # 阶段 1：图像探针（CPU）
        _tasks[task_id]["progress"] = 8
        _tasks[task_id]["message"] = "Probing image..."
        await asyncio.sleep(0.1)

        # 阶段 2：视觉大模型看图写代码（云端点，可能耗时 10-60s）
        _tasks[task_id]["progress"] = 20
        _tasks[task_id]["message"] = "Vision LLM analyzing reference..."
        await asyncio.sleep(0.1)

        result = await svc.generate_from_image(image_b64, subject_hint or "object")

        if _tasks[task_id].get("cancelled"):
            _tasks[task_id]["status"] = "failed"
            _tasks[task_id]["message"] = "Task cancelled"
            return

        # 阶段 3：完成
        _tasks[task_id]["progress"] = 100
        _tasks[task_id]["status"] = "completed"
        _tasks[task_id]["message"] = (
            "Generated from vision LLM"
            if result.get("source") == "vision-llm"
            else "Template fallback (no vision LLM configured)"
        )
        _tasks[task_id]["result"] = result
        logger.info(f"[img2threejs] Task {task_id} 完成 (source={result.get('source')})")
    except Exception as e:
        _tasks[task_id]["status"] = "failed"
        _tasks[task_id]["message"] = str(e)
        logger.error(f"[img2threejs] Task {task_id} 失败: {e}")


# ── API 端点 ───────────────────────────────────────────────────────────────

@router.post("/generate", response_model=GenerateResponse, summary="上传图片并生成 3D 代码")
async def generate_3d_code(
    image_base64: str = Form(..., description="Base64 编码的图片 (data:image/...;base64,...)"),
    subject_hint: Optional[str] = Form(None, description="类型提示: character|weapon|object|creature|hybrid"),
):
    """接收用户上传的参考图，启动异步任务生成程序化 Three.js 代码。

    - 返回 task_id 用于轮询状态
    - 图片以 base64 传递（前端 FileReader.readAsDataURL）
    - subject_hint 可选，帮助选择合适的解剖/几何模板
    - 核心依赖视觉大模型（AI_IMG2THREEJS_MODEL）；未配置则降级模板
    """
    task_id = str(uuid.uuid4())[:8]
    _tasks[task_id] = {
        "task_id": task_id,
        "status": "pending",
        "progress": 0,
        "message": "Task queued",
        "result": None,
        "created_at": time.time(),
        "cancelled": False,
    }

    asyncio.create_task(_run_generation_task(task_id, image_base64, subject_hint))
    logger.info(f"[img2threejs] 生成任务已创建: {task_id}")
    return GenerateResponse(
        task_id=task_id,
        status="pending",
        message=f"Generation started. Poll /api/v1/img2threejs/status/{task_id}",
    )


@router.get("/status/{task_id}", response_model=TaskStatusResponse, summary="查询生成任务状态")
async def get_task_status(task_id: str):
    """轮询任务状态和进度。完成后 result 字段包含生成的代码。"""
    task = _tasks.get(task_id)
    if not task:
        raise HTTPException(status_code=404, detail=f"Task {task_id} not found")
    return TaskStatusResponse(**{k: v for k, v in task.items() if k != "cancelled"})


@router.delete("/task/{task_id}", summary="取消生成任务")
async def cancel_task(task_id: str):
    """取消正在运行的任务。"""
    task = _tasks.get(task_id)
    if not task:
        raise HTTPException(status_code=404, detail=f"Task {task_id} not found")
    task["cancelled"] = True
    return {"status": "cancelling", "task_id": task_id}
