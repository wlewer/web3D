"""
3D模型格式转换 API
支持异步后台转换 + 实时进度查询 + 文件下载

🔴 下游 Node 转换微服务调用指引（2026-08-11 更新）：
  - 微服务目录：services/splat-convert-service/（原名 backend-node/ 已重命名删除，勿再引用旧名）
  - 端口：3001  （app/config.py: NODE_SERVICE_URL）
  - 直连客户端：app/services/splat_client.py（本文件通过 convert_auto / check_health 调用它）
  - 调用链：前端 ModelConvertPage → /api/v1/settings/model-convert/* → 本路由 → splat_client → :3001
  - 容错：若 services/splat-convert-service/ 未启动，本路由自动回退 CLI（splat-transform），不会整体报错
  - ⚠️ 前端【不】直接调用 3001，全部经 Python 后端中转；删除旧 backend-node 相关代码不影响前端
"""
import asyncio
import json
import os
import shutil
import uuid
import time
import re
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Form, Request
from fastapi.responses import FileResponse
from sqlalchemy.ext.asyncio import AsyncSession
from loguru import logger

from app.database import get_db
from app.models.user import User
from app.models.model import Model3D
from app.dependencies import require_role
from app.config import settings
from app.core.rate_limiter import limiter
from app.services.model_analyzer import analyze_ply_bounds, analyze_meta_json
from app.services.ply_sorter import sort_ply_by_contribution
from app.services.memory_pool import memory_pool
from app.services.splat_client import convert_auto, check_health as node_check
from app.services.anchor_compressor import compress_ply, QUALITY_PRESETS

router = APIRouter()


# ==================== 大文件串行开关（前端「暂停串行」按钮）====================
# 默认开启串行（>50MB 大文件一次只跑一个，防止 OOM）。
# 客户关闭后，大文件也并行执行，由客户自行权衡内存风险。
@router.get("/model-convert/serialize-large")
async def get_serialize_large():
    """获取大文件串行开关状态。"""
    return {
        "serialize_large": _LARGE_FILE_SERIALIZE,
        "threshold_mb": _LARGE_FILE_THRESHOLD_MB,
    }


@router.post("/model-convert/serialize-large")
async def set_serialize_large(body: dict):
    """设置大文件串行开关（前端「暂停串行」按钮）。"""
    global _LARGE_FILE_SERIALIZE
    enabled = body.get("enabled")
    if enabled is None:
        raise HTTPException(status_code=400, detail="缺少 enabled 字段")
    _LARGE_FILE_SERIALIZE = bool(enabled)
    logger.info(f"大文件串行开关被切换为: {_LARGE_FILE_SERIALIZE}")
    return {"serialize_large": _LARGE_FILE_SERIALIZE}


# ==================== 运行中任务进程注册表（前端「停止」按钮）====================
# key = task_id, value = subprocess.Popen 实例
# 每个后台转换启动时注册，完成/失败/取消时移除。
# 前端点击「停止」→ cancel 接口 kill 进程 → 标记 failed。
# 扩展：支持暂停/恢复（SIGSTOP/SIGCONT），用于客户临时释放 CPU 给其他任务。
_RUNNING_PROCS: dict[str, "subprocess.Popen[bytes]"] = {}
_PAUSED_TASKS: set[str] = set()  # 已暂停的 task_id 集合
_CANCELLED_TASKS: set[str] = set()  # 已取消的 task_id 集合（含排队中等锁的任务）


def _register_proc(task_id: str, proc: "subprocess.Popen[bytes]") -> None:
    """注册运行中的进程句柄，供取消/暂停接口使用。"""
    _RUNNING_PROCS[task_id] = proc


def _unregister_proc(task_id: str) -> None:
    """注销进程句柄（同时清理暂停状态）。"""
    _RUNNING_PROCS.pop(task_id, None)
    _PAUSED_TASKS.discard(task_id)


def _kill_tree(proc: "subprocess.Popen") -> None:
    """跨平台杀掉进程及其子进程树（Windows 用 taskkill /T，Unix 用 killpg）。

    ★ 2026-10-11 新增：GPU 转换时 node 主进程被杀，但若它 fork 出 GPU 辅助子进程
      （dawn/驱动 helper），单纯 proc.kill() 只杀主进程，子进程残留会继续占用 D3D12
      适配器 → 适配器长期处于坏状态、后续转换立即重挂。tree-kill 一次性清干净。
    """
    try:
        if os.name == "nt":
            import subprocess as _sp
            _sp.run(
                ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                capture_output=True, timeout=10,
            )
        else:
            import signal as _sig
            os.killpg(os.getpgid(proc.pid), _sig.SIGKILL)
    except Exception:
        try:
            proc.kill()
        except Exception as _e2:   # noqa: BLE001
            # ★ 2026-11-06：子进程连 kill 都失败 ⇒ 它可能继续跑/变僵尸，占着 GPU 与锁。
            #   这条有真实代价（下一次建造会被它拖慢/冲突），必须留痕。
            logger.warning(
                f"[kill] 子进程终止失败（pid={getattr(proc, 'pid', '?')}）："
                f"{type(_e2).__name__}: {_e2} ⇒ 可能残留进程，请检查 tasklist")


def _is_paused(task_id: str) -> bool:
    return task_id in _PAUSED_TASKS


def _reset_task_attempt(task_id: str, reason: str = "") -> None:
    """开始「新一次尝试」前，清理上一次遗留的**临时意图标记**（只动内存，不动状态文件）。

    ★ 2026-11-05（#69 复现修复）：`cancel` 对"排队中"的任务只做 `_CANCELLED_TASKS.add`
    （进程还没起，没有东西可杀），而 `retry` **复用同一 task_id** ⇒ LOD 通道在拿锁前的
    第一行 `raise RuntimeError("任务已取消（排队中被用户停止）")` ⇒ 表现为「点重试后
    1~6 秒失败、CLI 零输出」。实测复现（36MB 走 LOD 路径）：
        status=failed progress=0 msg=自动分级 LOD 生成失败: 任务已取消（排队中被用户停止）
    重试是用户明确表达的新意图，必须覆盖上一次的「停止」；force-start / paused 同理，
    否则本会被继承上次的"强制发车/暂停"语义。
    """
    cleared = []
    for name, buckets in (("_CANCELLED_TASKS", _CANCELLED_TASKS),
                          ("_FORCE_START_TASKS", _FORCE_START_TASKS),
                          ("_PAUSED_TASKS", _PAUSED_TASKS)):
        if task_id in buckets:
            buckets.discard(task_id)
            cleared.append(name)
    if cleared:
        logger.info(f"[{task_id}] {reason or '新一次尝试'}：已清理上次遗留标记 {', '.join(cleared)}")


async def _set_lod_deferred(model_id: str, deferred: bool) -> bool:
    """写/清 models_3d.metadata_json.lod_deferred（★ 2026-11-23「暂不转换」标记）。

    True  ⇒ 用户明确「这次不转 LOD」，服务重启的孤儿清理不得自动重排它的 auto-lod 任务；
    False ⇒ 用户显式点了「建造 LOD/重试」，恢复可重排语义。
    任何异常只告警不抛：该标记是优化项，绝不能把转换主流程带崩。
    """
    from sqlalchemy import select as _sel
    from app.database import async_session_maker
    from app.models.model import Model3D as _M3D
    try:
        async with async_session_maker() as db:
            row = (await db.execute(_sel(_M3D).where(_M3D.id == model_id))).scalar_one_or_none()
            if row is None:
                return False
            meta = dict(row.metadata_json or {})
            if deferred:
                meta["lod_deferred"] = True
            else:
                meta.pop("lod_deferred", None)
            row.metadata_json = meta
            await db.commit()
        return True
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[lod-deferred] 标记写入失败（忽略） model_id={model_id}: {e}")
        return False


@router.post("/model-convert/cancel/{task_id}")
async def cancel_task(task_id: str):
    """取消/停止转换任务：排队中的任务直接出队，运行中的任务终止子进程。"""
    import subprocess as sp
    # ★ 2026-10-30：碰撞体任务是 DB-only 队列（无 status.json、排队期不在 _RUNNING_PROCS 里），
    #   原来点「停止」只被加进 _CANCELLED_TASKS 却没人检查 ⇒ 静默无效。这里显式收口。
    if task_id.startswith("auto-col-"):
        _CANCELLED_TASKS.add(task_id)
        killed = False
        _p = _RUNNING_PROCS.get(task_id)
        if _p is not None:
            try:
                _kill_tree(_p)
                killed = True
            except Exception as e:  # noqa: BLE001
                logger.warning(f"[{task_id}] 终止碰撞体 CLI 失败: {e}")
        try:
            await _upsert_db_record(task_id, "failed", 0, "已取消（用户手动停止）")
        except Exception:  # noqa: BLE001
            pass
        return {"success": True,
                "message": "碰撞体任务已取消" + ("（已终止体素化进程）" if killed else "（排队中，不会再开始）")}
    # 场景1：任务正在排队等串行锁（进程尚未启动）
    if task_id in _CANCELLED_TASKS:
        return {"success": True, "message": "任务已取消排队"}
    # 场景2：进程已注册（运行中/已暂停）
    if task_id not in _RUNNING_PROCS:
        # 检查是否正在排队但还没进入取消流程（等待锁的过程中）
        # 加入取消集合，由等待循环感知并退出
        _CANCELLED_TASKS.add(task_id)
        return {"success": True, "message": "任务已取消（排队中）"}
    # 场景3：进程运行中
    # 先恢复（如果处于暂停状态），再终止
    if task_id in _PAUSED_TASKS:
        _PAUSED_TASKS.discard(task_id)
        proc = _RUNNING_PROCS.get(task_id)
        if proc and proc.poll() is None:
            try:
                _send_sigcont(proc)
            except Exception as _e:  # noqa: BLE001
                logger.warning(f"[{task_id}] 恢复(SIGCONT)发送失败：任务已从暂停名单移除但进程可能仍处于暂停: {type(_e).__name__}: {_e}")
    proc = _RUNNING_PROCS.get(task_id)
    if not proc or (proc and proc.poll() is not None):
        # 进程已不在或已死 → 直接标记失败
        _unregister_proc(task_id)
        _write_status(task_id, "failed", 0, "已由用户手动取消（进程已结束）")
        asyncio.create_task(_upsert_db_record(task_id, "failed", 0, "已取消"))
        return {"success": True, "message": "任务已标记为取消（进程已结束）"}
    try:
        if proc.poll() is None:  # 进程还活着
            # ★ 阻塞等待放线程池：proc.wait/taskkill 在协程里直接调用会卡事件循环
            #   （取消瞬间所有接口包括状态轮询都会 8s 超时报「网络错误」）
            def _term() -> None:
                proc.terminate()  # 先 SIGTERM
                try:
                    proc.wait(timeout=5)  # 等待 5 秒优雅退出
                except sp.TimeoutExpired:
                    _kill_tree(proc)  # 强制杀掉进程树（含 GPU 辅助子进程）
                    proc.wait(timeout=3)
            await asyncio.to_thread(_term)
        logger.info(f"[{task_id}] 任务已被用户手动取消")
        _write_status(task_id, "failed", 0, "已由用户手动取消")
        asyncio.create_task(_upsert_db_record(task_id, "failed", 0, "已由用户手动取消"))
        _unregister_proc(task_id)
        return {"success": True, "message": "任务已取消"}
    except Exception as e:
        logger.error(f"[{task_id}] 取消任务异常: {e}")
        raise HTTPException(status_code=500, detail=f"取消失败: {str(e)[:200]}")


@router.post("/model-convert/pause/{task_id}")
async def pause_task(task_id: str):
    """暂停正在运行的转换任务（发送 SIGSTOP，进程挂起但保留内存状态）。"""
    proc = _RUNNING_PROCS.get(task_id)
    if not proc:
        # 进程不在注册表中 → 可能已被看门狗终止或服务重启
        # 友好处理：标记为失败而不是报错
        _write_status(task_id, "failed", 0, "进程已结束（无法暂停）")
        asyncio.create_task(_upsert_db_record(task_id, "failed", 0, "进程已结束"))
        return {"success": False, "message": "任务已结束（可能被看门狗终止或服务重启），无需暂停"}
    if task_id in _PAUSED_TASKS:
        raise HTTPException(status_code=400, detail=f"任务 {task_id} 已经处于暂停状态")
    if proc.poll() is not None:
        # 进程已死 → 清理并友好返回
        _unregister_proc(task_id)
        _write_status(task_id, "failed", 0, "进程已结束（无法暂停）")
        asyncio.create_task(_upsert_db_record(task_id, "failed", 0, "进程已结束"))
        return {"success": False, "message": "任务进程已结束，无需暂停"}
    try:
        _send_sigstop(proc)
        _PAUSED_TASKS.add(task_id)
        _write_status(task_id, "paused", 0, "已由用户手动暂停")
        asyncio.create_task(_upsert_db_record(task_id, "paused", 0, "已由用户手动暂停"))
        logger.info(f"[{task_id}] 任务已被用户暂停")
        return {"success": True, "message": "任务已暂停"}
    except Exception as e:
        logger.error(f"[{task_id}] 暂停任务异常: {e}")
        raise HTTPException(status_code=500, detail=f"暂停失败: {str(e)[:200]}")


@router.post("/model-convert/resume/{task_id}")
async def resume_task(task_id: str):
    """恢复已暂停的转换任务（发送 SIGCONT）。"""
    if task_id not in _PAUSED_TASKS:
        raise HTTPException(status_code=400, detail=f"任务 {task_id} 未处于暂停状态")
    proc = _RUNNING_PROCS.get(task_id)
    if not proc or proc.poll() is not None:
        # 进程已消失，清理
        _PAUSED_TASKS.discard(task_id)
        _unregister_proc(task_id)
        raise HTTPException(status_code=410, detail=f"任务 {task_id} 进程已不存在")
    try:
        _send_sigcont(proc)
        _PAUSED_TASKS.discard(task_id)
        _write_status(task_id, "running", 30, "已恢复运行")  # 恢复后进度从 30% 继续（实际由监控线程更新）
        asyncio.create_task(_upsert_db_record(task_id, "running", 30, "已恢复运行"))
        logger.info(f"[{task_id}] 任务已被用户恢复")
        return {"success": True, "message": "任务已恢复"}
    except Exception as e:
        logger.error(f"[{task_id}] 恢复任务异常: {e}")
        raise HTTPException(status_code=500, detail=f"恢复失败: {str(e)[:200]}")


@router.post("/model-convert/force-start/{task_id}")
async def force_start_task(task_id: str):
    """强制启动排队中的任务（跳过串行锁，立即开始转换）。

    适用场景：用户不想等前一个大文件转完，愿意承担 OOM 风险直接启动。
    ★ 2026-10-30：碰撞体任务是「DB-only」任务（不写 status.json），原来读不到状态就直接
      400「不处于排队状态（当前: not_found）」。现在改为：先读 status.json，读不到回退查 DB。
    """
    status = _read_status(task_id)
    st = status.get("status")
    if st == "not_found":
        # ★ 回退查 DB（碰撞体任务 / 状态文件被清理的历史任务）
        try:
            from sqlalchemy import select as _sel
            from app.database import async_session_maker as _asm
            from app.models.convert_task import ConvertTask as _CT
            async with _asm() as db:
                row = (await db.execute(_sel(_CT).where(_CT.task_id == task_id))).scalar_one_or_none()
            if row is not None:
                st = row.status
                status = {"status": st, "progress": row.progress or 0, "message": row.message or ""}
        except Exception as e:  # noqa: BLE001
            logger.debug(f"[{task_id}] force-start 查 DB 失败: {e}")

    if st == "queued":
        _FORCE_START_TASKS.add(task_id)
        logger.info(f"[{task_id}] 用户请求强制启动，已标记")
        return {"success": True, "message": "已请求跳过串行队列，任务将立即开始（请稍候刷新看进度）"}
    if st in ("running", "partial"):
        return {"success": True, "message": "任务正在执行中，无需强制启动"}
    if st == "paused":
        _FORCE_START_TASKS.add(task_id)
        return {"success": True, "message": "已请求继续并跳过排队"}
    if st == "completed":
        return {"success": False, "message": "任务已完成，无需强制启动"}
    if st == "failed":
        return {"success": False,
                "message": "任务已失败/已取消，请到模型列表点「重试生成」重新提交（碰撞体任务不支持强制启动）"}
    if task_id.startswith("auto-col-"):
        # 碰撞体任务读不到任何状态：多半是记录已被清理
        return {"success": False,
                "message": "找不到该碰撞体任务记录（可能已被清理），请到模型列表重新提交生成"}
    raise HTTPException(status_code=400, detail=f"任务 {task_id} 不处于排队状态（当前: {st or 'unknown'}）")


@router.post("/model-convert/defer-lod/{model_id}", summary="暂不转换 LOD（取消自动排队 + 不再自动重排）")
async def defer_lod_build(
    model_id: str,
    current_user: User = Depends(require_role("admin")),
):
    """上传向导第 3/4 步的「暂不转换」：把该模型入库时自动排上的分级 LOD 建造立刻停掉。

    ★ 2026-11-23（用户诉求：电脑扛不住每个模型提交后都自动转换，几小时才知道转不完）：
      · 排队中的 auto-lod-* 会在机器级锁第一行判到取消标记并退出（不再白占全机串行通道）；
      · 正在跑的会先 SIGTERM 再杀进程树；
      · 落一条「已按要求暂不转换」转换记录，列表/转换页不再是莫名其妙的空白或假死；
      · metadata_json.lod_deferred=True ⇒ 服务重启的孤儿清理**不再自动重排**它
        （否则点完「暂不转换」，重启一次又悄悄开始烧几小时）。
      随时点「建造 LOD」（走 batch-lod）会清掉该标记，语义为「我现在要转了」。
    """
    task_id = f"auto-lod-{model_id[:8]}"
    cancel_msg = ""
    try:
        res = await cancel_task(task_id)
        cancel_msg = str(res.get("message") or "")
    except HTTPException:
        raise
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[{task_id}] 暂不转换：取消通道异常（仍会落 deferred 标记）: {e}")
        cancel_msg = "取消通道异常，已标记暂不转换"
    # ★ 2026-11-23：该模型也可能是被「立即转换/批量转 LOD」的 batch-lod-<批次>-<序号> 在跑，
    #   这个 task_id 推不出来 ⇒ 按 DB 反查它所有活跃任务逐个停止。否则用户点了「本批暂不转换」，
    #   正在跑的那一项照转不误，按钮等于没生效。
    extra_stopped = 0
    try:
        from sqlalchemy import select as _sel_d
        from app.database import async_session_maker as _asm_d
        from app.models.convert_task import ConvertTask as _CT_d
        async with _asm_d() as _db_d:
            _tids = (await _db_d.execute(_sel_d(_CT_d.task_id).where(
                _CT_d.model_id == model_id,
                _CT_d.status.in_(("queued", "running", "paused")),
            ))).scalars().all()
        for _tid in _tids:
            if _tid == task_id:
                continue
            try:
                await cancel_task(_tid)
                extra_stopped += 1
            except Exception as _ce:  # noqa: BLE001
                logger.warning(f"[{task_id}] 暂不转换：停止批次任务 {_tid} 失败: {_ce}")
    except Exception as _de:  # noqa: BLE001
        logger.warning(f"[{task_id}] 暂不转换：反查在跑任务失败（忽略）: {_de}")
    try:
        _write_status(task_id, "failed", 0, f"已按要求暂不转换（{cancel_msg or '已出队'}）")
        await _upsert_db_record(task_id, "failed", 0, f"已按要求暂不转换（{cancel_msg or '已出队'}）")
    except Exception:  # noqa: BLE001
        pass
    marked = await _set_lod_deferred(model_id, True)
    return {
        "success": True,
        "task_id": task_id,
        "deferred": marked,
        "stopped_batch_tasks": extra_stopped,
        "message": "已暂不转换 LOD：" + (cancel_msg or "任务已出队")
                   + (f"（另停止批次任务 {extra_stopped} 个）" if extra_stopped else "")
                   + "（稍后可随时点「建造 LOD」）",
    }


@router.post("/model-convert/retry/{task_id}")
async def retry_partial_task(
    task_id: str,
    current_user: User = Depends(require_role("admin")),
):
    """续传补全：对 partial 状态（webp 已生成但缺 meta.json / 或解码阶段 OOM）的任务，
    复用任务目录中已保留的 input.* 源文件重新转换。
    
    适用场景：
      - 24cee0f3：5/5 webp 已生成，仅写 meta.json 时 OOM → 重跑会重新生成 webp 并成功写 meta(耗时但稳定)
      - 5a637043：0 webp，解码阶段 OOM → 重跑以低内存模式串行执行，避免再次 OOM
    
    不删除 input.*，只重新跑 splat-transform（串行 + 低内存 CLI 回退优先，避免 OOM）。
    """
    task_dir = OUTPUT_DIR / task_id
    if not task_dir.exists():
        raise HTTPException(status_code=404, detail=f"任务目录不存在: {task_id}")
    # ★ 2026-11-05（#69）：重试 = 用户明确的"新一次尝试"
    #   ① 若同 task_id 仍有活进程 ⇒ 409（两次转换写同一产物目录会互相踩）；
    #   ② 否则清掉上一次「停止」留下的 _CANCELLED_TASKS（以及 force-start/paused），
    #      否则 LOD 通道会在拿锁前第一行就判"任务已取消"而秒退（CLI 零输出）。
    _live_proc = _RUNNING_PROCS.get(task_id)
    if _live_proc is not None and _live_proc.poll() is None:
        raise HTTPException(
            status_code=409,
            detail="该任务仍有进程在运行：请先「停止」再重试（避免两次转换写同一产物目录）")
    _reset_task_attempt(task_id, reason="重试")
    # 查找保留的源文件（input.sog / input.ply / input.spz 等）
    input_files = list(task_dir.glob("input.*"))
    if not input_files:
        # ★★ 2026-11-03（#62 用户诉求"遇到问题能修"）：auto-lod 任务的源文件**不在任务目录**
        #   （在 models/ztx 或 uploads 下），旧逻辑直接 400 ⇒ 失败后界面上根本无法重试，
        #   只能看着"转换失败"。这里按记录里的 file_name 找回源文件，并用 **_lod_task 断点续做**
        #   （已完成的粗档会被 `_coarse_i.ply` 复用逻辑跳过，只补跑未完成层级）。
        from sqlalchemy import select as _sel
        from app.database import async_session_maker as _asm
        from app.models.convert_task import ConvertTask as _CT
        _row = None
        try:
            async with _asm() as _db:
                _row = (await _db.execute(_sel(_CT).where(_CT.task_id == task_id))).scalar_one_or_none()
        except Exception:  # noqa: BLE001
            _row = None
        if _row is None:
            raise HTTPException(status_code=404, detail=f"转换记录不存在: {task_id}")
        _src = _find_source_path(_row.file_name)
        if _src is None:
            raise HTTPException(
                status_code=400,
                detail=f"任务目录无保留的源文件，且 models/ztx、uploads 下找不到 {_row.file_name}（需重新上传）")
        if task_id.startswith("auto-lod-") and _row.model_id:
            from app.services.auto_convert import _lod_task
            # ★ 2026-11-23：重试 = 用户显式要转 ⇒ 清「暂不转换」标记（否则会挡住后续自动重排）
            await _set_lod_deferred(_row.model_id, False)
            _write_status(task_id, "queued", 0, "重新排队（断点续做：复用已完成粗档，只补未完成层级）...")
            await _upsert_db_record(task_id, "queued", 0, "重新排队（断点续做）")
            asyncio.create_task(_lod_task(_row.model_id, str(_src)))
            return {
                "success": True, "mode": "auto-lod-resume",
                "source": str(_src),
                "message": "已重新排队：断点续做（复用已完成粗档）",
            }
        input_path = _src
    if input_files:
        input_path = input_files[0]
    src_ext = input_path.suffix.lower()
    # 从 status.json 还原真实文件名（input.* 是续传占位名，避免历史/DB 显示 "input.sog"）
    orig_file_name = input_path.name
    status_file = task_dir / "status.json"
    if status_file.exists():
        try:
            _st = json.loads(status_file.read_text(encoding="utf-8"))
            orig_file_name = _st.get("file_name", input_path.name)
        except Exception:
            pass
    # 清理旧的残缺产物（保留 input.* 和 status.json）
    for f in task_dir.iterdir():
        if f.is_file() and not f.name.startswith("input.") and f.name != "status.json":
            try:
                f.unlink()
            except Exception as _e:  # noqa: BLE001
                logger.warning(f"[{task_id}] 续传前清理旧产物碎片失败（残留碎片会被下次复用/统计）: {type(_e).__name__}: {_e}")
    _write_status(task_id, "queued", 0, f"续传排队中（复用 input{src_ext}，串行低内存模式）...")
    asyncio.create_task(_upsert_db_record(task_id, "queued", 0, "续传排队中"))
    # 复用串行锁：作为大文件走串行队列
    asyncio.create_task(_run_background_auto_convert(
        task_id=task_id,
        temp_dir=task_dir,  # ★ 直接复用原任务目录（含 input.*）
        input_path=input_path,
        src_ext=src_ext,
        file_name=orig_file_name,  # 还原真实文件名(非 input.sog 占位名)
        file_size_mb=input_path.stat().st_size / (1024 * 1024),
        keep_input=True,  # ★ 续传：保留 input.* 以备再次重试
    ))
    logger.info(f"[{task_id}] 续传任务已启动（复用 input{src_ext}）")
    return {"success": True, "message": "续传已启动（串行低内存模式，复用原有源文件）"}


@router.get("/model-convert/task-log/{task_id}", summary="查看转换任务的持久过程日志")
async def get_task_log(task_id: str, current_user: User = Depends(require_role("admin"))):
    """返回任务 run.log 全文（text/plain）。

    ★ run.log（2026-10-11）：追加式记录任务全程——每次状态变迁 + 每轮 CLI 的
    完整命令行/退出码/耗时。排查"走了哪条通道（WARP/GPU）、归一化还是直转、
    哪一步慢/失败"以此文件为准（uvicorn.log 会被重启轮转覆盖，status.json 是
    覆盖式快照，均不可靠）。随任务目录生命周期管理（删除转换记录时一并清理）。
    """
    from fastapi.responses import PlainTextResponse
    log_file = TASK_LOG_DIR / task_id / "run.log"
    if not log_file.exists():
        log_file = OUTPUT_DIR / task_id / "run.log"
    if not log_file.exists():
        raise HTTPException(status_code=404, detail=f"任务 {task_id} 无 run.log（旧任务或日志未生成）")
    try:
        content = log_file.read_text(encoding="utf-8", errors="replace")
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=f"读取日志失败: {e}")
    return PlainTextResponse(content, media_type="text/plain; charset=utf-8")


@router.get("/model-convert/open-dir/{task_id}")
async def open_task_dir(task_id: str):
    """打开转换任务的真实产物目录（系统文件管理器）。

    ★ 2026-10-11 修复：此前固定打开 OUTPUT_DIR/<task_id>（任务档案目录，仅 status.json），
    用户看到的"没有文件"其实是查错目录。优先读 status.json.output_path 的父目录
    （真实产物，如 models/supersplat/<id>/），不存在才回退任务目录。
    """
    import subprocess, platform
    task_dir = OUTPUT_DIR / task_id
    target = task_dir
    status_file = task_dir / "status.json"
    if status_file.exists():
        try:
            out_path = (json.loads(status_file.read_text(encoding="utf-8")) or {}).get("output_path")
            if out_path:
                real_dir = Path(str(out_path)).parent
                if real_dir.exists():
                    target = real_dir
        except Exception:  # noqa: BLE001 — 状态文件损坏时回退任务目录
            pass
    if target == task_dir:
        # ★ DB 回退（2026-10-11）：_write_status 是覆盖式重写，批量/单模型 LOD 建造的
        #   中间进度步骤会把 status.json 的 output_path 抹掉，导致运行中打开目录
        #   回退到仅含 status.json 的任务标记目录。DB 记录在任务开始时即写入真实
        #   产物路径，且进度更新分支仅在传入新值时才覆盖——运行中最可靠。
        try:
            from sqlalchemy import select as _sel
            from app.database import async_session_maker
            from app.models.convert_task import ConvertTask
            async with async_session_maker() as db:
                _rec = (await db.execute(
                    _sel(ConvertTask).where(ConvertTask.task_id == task_id)
                )).scalar_one_or_none()
            if _rec and _rec.output_path:
                real_dir = Path(str(_rec.output_path)).parent
                if real_dir.exists():
                    target = real_dir
        except Exception:  # noqa: BLE001 — DB 不可用时保持原回退
            pass
    if not target.exists():
        # ★ 目录名直开兜底：完成记录的「路径/消息」点击可能传来模型目录名
        #   （如 converted/4aa7e495-...，从 output_path 提取）而非任务 ID，
        #   OUTPUT_DIR 下查不到时尝试 converted/ 下的同名真实目录。
        cand = PROJECT_ROOT / "models" / "converted" / task_id
        if cand.is_dir():
            target = cand
    if not target.exists():
        raise HTTPException(status_code=404, detail=f"任务目录不存在: {task_id}")
    try:
        if platform.system() == "Windows":
            # Windows: explorer.exe 打开并选中目录
            subprocess.Popen(["explorer", str(target)], close_fds=True)
        elif platform.system() == "Darwin":
            # macOS: Finder 打开
            subprocess.Popen(["open", str(target)], close_fds=True)
        else:
            # Linux: xdg-open
            subprocess.Popen(["xdg-open", str(target)], close_fds=True)
        return {"success": True, "message": f"已打开文件夹: {target}"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"打开文件夹失败: {e}")


@router.get("/model-convert/open-static-dir")
async def open_static_dir(path: str, current_user: User = Depends(require_role("admin"))):
    """打开 /static-models/ 下模型文件所在目录（系统文件管理器）。

    安全：仅接受 /static-models/ 前缀，resolve 后必须仍位于 models 目录内（防穿越）。
    传文件路径则打开其父目录，传目录则直接打开。
    """
    from urllib.parse import unquote as _uq
    import subprocess, platform
    if not path or "/static-models/" not in _uq(path):
        raise HTTPException(status_code=400, detail="仅支持 /static-models/ 下的路径")
    rel = _uq(path).split("/static-models/", 1)[1].split("?")[0]
    base = (PROJECT_ROOT / "models").resolve()
    target_in = (base / rel).resolve()
    if base not in target_in.parents and target_in != base:
        raise HTTPException(status_code=400, detail="路径越界")
    target = target_in if target_in.is_dir() else target_in.parent
    if not target.exists():
        raise HTTPException(status_code=404, detail=f"目录不存在: {target}")
    try:
        if platform.system() == "Windows":
            subprocess.Popen(["explorer", str(target)], close_fds=True)
        elif platform.system() == "Darwin":
            subprocess.Popen(["open", str(target)], close_fds=True)
        else:
            subprocess.Popen(["xdg-open", str(target)], close_fds=True)
        return {"success": True, "message": f"已打开文件夹: {target}"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"打开文件夹失败: {e}")


def _send_sigstop(proc: "subprocess.Popen[bytes]") -> None:
    """跨平台发送暂停信号（Windows 用 SuspendThread，Unix 用 SIGSTOP）。"""
    import signal
    import platform
    if platform.system() == "Windows":
        # Windows: 使用 ctypes 调用 SuspendThread
        import ctypes
        from ctypes import wintypes
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        OpenProcess = kernel32.OpenProcess
        OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        OpenProcess.restype = wintypes.HANDLE
        SuspendThread = kernel32.SuspendThread
        SuspendThread.argtypes = [wintypes.HANDLE]
        SuspendThread.restype = wintypes.DWORD
        PROCESS_SUSPEND_RESUME = 0x0800
        handle = OpenProcess(PROCESS_SUSPEND_RESUME, False, proc.pid)
        if not handle:
            raise OSError(f"无法打开进程 PID={proc.pid}")
        SuspendThread(handle)
        kernel32.CloseHandle(handle)
    else:
        proc.send_signal(signal.SIGSTOP)


def _send_sigcont(proc: "subprocess.Popen[bytes]") -> None:
    """跨平台发送恢复信号（Windows 用 ResumeThread，Unix 用 SIGCONT）。"""
    import signal
    import platform
    if platform.system() == "Windows":
        import ctypes
        from ctypes import wintypes
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        OpenProcess = kernel32.OpenProcess
        OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        OpenProcess.restype = wintypes.HANDLE
        ResumeThread = kernel32.ResumeThread
        ResumeThread.argtypes = [wintypes.HANDLE]
        ResumeThread.restype = wintypes.DWORD
        PROCESS_SUSPEND_RESUME = 0x0800
        handle = OpenProcess(PROCESS_SUSPEND_RESUME, False, proc.pid)
        if not handle:
            raise OSError(f"无法打开进程 PID={proc.pid}")
        ResumeThread(handle)
        kernel32.CloseHandle(handle)
    else:
        proc.send_signal(signal.SIGCONT)



# ==================== 路径设置 ====================
# model_convert.py 在 backend/app/api/v1/，需 5 次 parent 到项目根
PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent.parent.parent
MODELS_DIR = PROJECT_ROOT / "models"  # 模型文件根目录（stream_url 的 /static-models 物理根）
OUTPUT_DIR = MODELS_DIR / "converted"
OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
# ★★ 2026-11-20（用户实锤：converted 根堆了 57 个 auto-lod-* 纯日志目录）：
#   任务状态/日志统一放这里，模型产物目录（converted/<模型名>/）保持干净。
TASK_LOG_DIR = OUTPUT_DIR / "_task_logs"
TASK_LOG_DIR.mkdir(parents=True, exist_ok=True)


# ── 删除辅助（2026-11-03，#62：记录删除时清理残留文件）─────────────────────────
def _dir_bytes(p: Path) -> int:
    total = 0
    try:
        for r, _d, fs in os.walk(p):
            for f in fs:
                try:
                    total += os.path.getsize(os.path.join(r, f))
                except OSError:
                    pass
    except Exception:
        pass
    return total


def _fmt_bytes(n: int) -> str:
    """人类可读体积（<1MB 用 KB，避免把小文件显示成 0.0MB）。"""
    try:
        n = int(n)
    except Exception:
        return ""
    if n <= 0:
        return ""
    if n >= 1024**3:
        return f"{n / 1024**3:.2f}GB"
    if n >= 1024**2:
        return f"{n / 1024**2:.1f}MB"
    return f"{max(1, round(n / 1024))}KB"


# 源文件大小索引缓存（按文件名→字节）。源文件基本不变，60s TTL 足够；
# 只扫 models/ztx（上传源）与 uploads，**跳过 converted 产物树**，避免遍历几十万分块文件。
_SIZE_IDX = {"t": 0.0, "map": {}}


def _lookup_source_size(name: str) -> int:
    if not name:
        return 0
    now = time.time()
    if now - _SIZE_IDX["t"] > 60 or not _SIZE_IDX["map"]:
        m = {}
        for root in (MODELS_DIR / "ztx", PROJECT_ROOT / "uploads"):
            try:
                if not root.exists():
                    continue
                for r, ds, fs in os.walk(root):
                    ds[:] = [d for d in ds if d != "converted"]
                    for f in fs:
                        try:
                            _fp = os.path.join(r, f)
                            m.setdefault(f, (os.path.getsize(_fp), _fp))
                        except OSError:
                            pass
            except Exception:
                continue
        _SIZE_IDX["map"] = m
        _SIZE_IDX["t"] = now
    _hit = _SIZE_IDX["map"].get(os.path.basename(name))
    return _hit[0] if _hit else 0


def _find_source_path(name: str):
    """按文件名在 models/ztx、uploads 下找**源文件绝对路径**（复用同一索引）。
    ★ 2026-11-03（#62）：auto-lod 失败重试需要它——源文件不在任务目录，不能靠 input.* 续传。"""
    if not name:
        return None
    _lookup_source_size(name)          # 触发/复用索引构建
    _hit = _SIZE_IDX["map"].get(os.path.basename(name))
    if not _hit:
        return None
    try:
        return Path(_hit[1])
    except Exception:
        return None


def _safe_under(target: Path, roots: list) -> tuple:
    """realpath 校验：目标必须位于某个允许根之下，且不是根本身。防 `../` 穿越。"""
    try:
        t = target.resolve()
        for root in roots:
            try:
                r = Path(root).resolve()
            except Exception:
                continue
            if r == t:
                return False, f"拒绝对根目录操作: {t}"
            if str(t).startswith(str(r) + os.sep):
                return True, ""
        return False, f"路径越界（不在允许根内）: {t}"
    except Exception as e:
        return False, f"路径校验失败: {e}"

logger.info(f"Convert OUTPUT_DIR: {OUTPUT_DIR}")

# CPU 转换线程池（最多 2 个并发转换任务）
_conversion_pool = ThreadPoolExecutor(max_workers=2)

# ==================== 大文件串行锁 ====================
# 大体积 GSplat 文件（如 78MB .sog）解码需数 GB 内存，并发两个即可能 OOM 崩溃
# (exit=0xC0000006)。此处用 asyncio.Lock 对「大文件」串行化：大文件一次只跑一个，
# 小文件仍并发（受 _conversion_pool 限制）。阈值 50MB（大于该体积视为大文件）。
_LARGE_FILE_LOCK = asyncio.Lock()
# 进程内大文件锁的属主记录（用于泄漏自愈：属主任务已无存活 CLI 且持有过久 ⇒ 强制重置）
_ALOCK_OWNER: dict = {"task_id": None, "since": 0.0}
_LARGE_FILE_THRESHOLD_MB = 50.0
# ★ 大文件串行开关（由前端「暂停串行」按钮控制）：
#   True  = 默认开启串行（>阈值的大文件一次只跑一个，防止 OOM）
#   False = 关闭串行（大文件也并行，交由客户自行权衡内存风险）
_LARGE_FILE_SERIALIZE = True
# ★ 强制启动集合：用户点击"立即启动"时，排队中的任务跳过串行锁直接执行
_FORCE_START_TASKS: set[str] = set()


# ==================== 跨进程建造串行锁（P0，2026-10-18）====================
# 🔴 根因：uvicorn 生产模式 workers=settings.WORKERS（默认 4）⇒ 每个进程独立事件循环，
#   上方 _LARGE_FILE_LOCK(asyncio.Lock) 仅进程内有效 ⇒ 4 个 worker 可同时各跑一个
#   splat-transform 建造 ⇒ GPU/CPU/内存争抢 ⇒ DEVICE_HUNG/OOM「卡死」
#   （2026-10-18 用户截图实证：两个 SOG 同时「转换中 5%/10%」）。
#   此锁用 O_CREAT|O_EXCL 原子建锁文件实现【机器级】互斥：所有 LOD 建造
#   （上传自动/单模型/批量 batch-lod/转换页）统一经 _build_lod_official → 此锁排队，
#   同一时间全机只跑一个建造；其余任务 DB 落「queued 排队等待中」，前一个完成自动开始。
#   陈锁（持有进程已死 / 同进程孤儿 / 超 65min）自动抢占，防 worker 崩溃后死锁。
import tempfile
from contextlib import asynccontextmanager

_BUILD_LOCK_DIR = Path(tempfile.gettempdir()) / "web3d-convert-lock"
_BUILD_LOCK_FILE = _BUILD_LOCK_DIR / "lod-build.lock"
_BUILD_LOCK_STALE_SEC = 3900        # 65min > 建造超时上限(60min)：超龄锁视为陈锁抢占
_BUILD_LOCK_POLL_SEC = 1.0
_BUILD_LOCK_HELD: set[str] = set()  # 本进程当前持有者 task_id（防同进程孤儿锁误判 + 属主校验释放）


def _pid_alive(pid: int) -> bool:
    try:
        import psutil
        return psutil.pid_exists(pid)
    except Exception:  # noqa: BLE001
        return True  # 探测失败保守视为存活（宁排队不抢活锁）


def _refresh_build_lock(task_id: str) -> None:
    """★ 2026-11-03（#62）：刷新本任务持有的建造锁时间戳。

    为什么必须：陈锁判定之一是「锁写入时间超过 65 分钟」（_BUILD_LOCK_STALE_SEC）。
    但原实现**只在获取时写一次**，而大模型组装实测可跑 90~120 分钟 ⇒ 锁会被下一个任务
    误判为"陈旧"并抢占，于是**两个建造并行**、互相抢 CPU/磁盘（正是用户反馈的多进程争资源）。
    由 60s 心跳调用，保持锁"活着"。
    """
    if task_id not in _BUILD_LOCK_HELD:
        return
    try:
        raw = _BUILD_LOCK_FILE.read_text(encoding="utf-8", errors="ignore").strip()
        parts = raw.split("|")
        if len(parts) >= 2 and parts[1] == task_id:
            _BUILD_LOCK_FILE.write_text(f"{os.getpid()}|{task_id}|{time.time()}", encoding="utf-8")
    except OSError as _e:
        # ★ 2026-11-06（静默吞异常按代价留痕）：心跳写失败 = 锁的 mtime 停住，
        #   超过 65 分钟就会被下一个任务判成"陈旧"并抢占 ⇒ **两个建造并行**（正是用户
        #   反馈的多进程抢 CPU/磁盘）。这条失败有真实代价，必须留痕，不能静默。
        logger.warning(
            f"[lock] 建造锁心跳写入失败（{type(_e).__name__}: {_e}）⇒ 锁可能被误判陈旧并抢占，"
            f"请留意是否出现并发建造（task={task_id}）")


def _try_acquire_build_lock_file(task_id: str) -> bool:
    """单次非阻塞试探获取机器级建造锁；陈锁自动抢占。
    锁文件不可用时降级返回 True（视为已获取，不因锁故障中断建造）。"""
    try:
        _BUILD_LOCK_DIR.mkdir(parents=True, exist_ok=True)
    except OSError:
        return True
    try:
        fd = os.open(str(_BUILD_LOCK_FILE), os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        os.write(fd, f"{os.getpid()}|{task_id}|{time.time()}".encode())
        os.close(fd)
        _BUILD_LOCK_HELD.add(task_id)
        return True
    except FileExistsError:
        pass
    except OSError:
        return True  # 降级
    # 锁被占：判定是否陈锁（持有进程已死 / 同进程孤儿 / 超龄）
    holder_pid, holder_task, mtime = 0, "", 0.0
    try:
        raw = _BUILD_LOCK_FILE.read_text(encoding="utf-8", errors="ignore").strip()
        parts = raw.split("|")
        if len(parts) >= 3:
            holder_task = parts[1]
            try:
                mtime = float(parts[2])
            except ValueError:
                mtime = 0.0
        if parts and parts[0].isdigit():
            holder_pid = int(parts[0])
    except (OSError, ValueError):
        pass
    stale_by_age = mtime > 0 and (time.time() - mtime > _BUILD_LOCK_STALE_SEC)
    stale_by_death = holder_pid > 0 and holder_pid != os.getpid() and not _pid_alive(holder_pid)
    stale_orphan = holder_pid == os.getpid() and holder_task not in _BUILD_LOCK_HELD
    if stale_by_age or stale_by_death or stale_orphan:
        try:
            _BUILD_LOCK_FILE.unlink()
            logger.warning(f"[{task_id}] 建造锁陈旧已抢占（holder_pid={holder_pid} task={holder_task[:24]}）")
        except OSError:
            pass
    return False


async def _acquire_build_lock_file(task_id: str) -> bool:
    """机器级互斥获取建造锁（协程内每秒轮询，不阻塞事件循环）。
    返回是否发生过排队等待（供调用方做 DB queued→running 翻转）。"""
    try:
        _BUILD_LOCK_DIR.mkdir(parents=True, exist_ok=True)
    except OSError as e:
        logger.warning(f"[{task_id}] 建造锁目录创建失败（降级无跨进程锁）: {e}")
        return False
    waited = False
    while True:
        # ★ 2026-10-30：排队期间的两类用户意图必须生效
        #   ① 取消（转换页「停止」）——碰撞体任务是 DB-only 队列，原来根本感知不到；
        #   ② 强制启动（转换页「强制启动」）——跳过机器级串行锁立即开跑（承担 OOM 风险）。
        if task_id in _CANCELLED_TASKS:
            raise RuntimeError("任务已取消（排队中被用户停止）")
        if task_id in _FORCE_START_TASKS:
            logger.info(f"[{task_id}] 强制启动：跳过机器级串行锁，立即开始")
            # ★ 2026-11-03（#63 展示准确性）：这里跳过的是**跨进程文件锁**，而调用方随后还要
            #   等进程内 `_LARGE_FILE_LOCK`。实测冰河期 auto-lod-47b814a5 在 15:53:42 被写成
            #   running/5%「已跳过串行锁」，而全机只有 batch 那一个 splat-transform 进程 ⇒
            #   它其实卡在进程内锁上 1h18m，页面却显示"正在转换"。排队语义必须如实：
            #   拿到执行权（_build_lod_official 里两把锁都过手）才翻 running。
            _write_status(task_id, "queued", 0, "强制启动：已跳过全机串行锁，等待本机建造槽位...")
            asyncio.create_task(_upsert_db_record(
                task_id, "queued", 0, "强制启动：已跳过全机串行锁，等待本机建造槽位..."))
            return True
        if _try_acquire_build_lock_file(task_id):
            return waited
        if not waited:
            waited = True
            logger.info(f"[{task_id}] 全机已有 LOD 建造在执行，排队等待（一个一个来）...")
            _write_status(task_id, "queued", 0, "排队等待中（另一模型正在建造 LOD，完成后自动开始）")
            asyncio.create_task(_upsert_db_record(
                task_id, "queued", 0, "排队等待中（同一时间全机只执行一个 LOD 建造）"))
        await asyncio.sleep(_BUILD_LOCK_POLL_SEC)


def _release_build_lock_file(task_id: str) -> None:
    """仅当锁文件记录的持有者=自己(PID+task_id)时才删除（防误删他人锁/
    转换页端点复用常量 task_id="convert" 导致两个并发请求互相误释放对方锁）"""
    _BUILD_LOCK_HELD.discard(task_id)
    try:
        raw = _BUILD_LOCK_FILE.read_text(encoding="utf-8", errors="ignore").strip()
        parts = raw.split("|")
        if len(parts) >= 2 and parts[1] == task_id and parts[0] == str(os.getpid()):
            _BUILD_LOCK_FILE.unlink()
    except OSError:
        pass


@asynccontextmanager
async def _global_build_lock(task_id: str):
    """机器级建造锁上下文（P0）：全机同一时间只跑一个 LOD/大文件建造。
    锁故障降级放行——绝不因锁本身中断建造。"""
    acquired = False
    try:
        waited = await _acquire_build_lock_file(task_id)
        acquired = task_id in _BUILD_LOCK_HELD
        if acquired:
            _msg = "排队结束，已获得全机执行权限，开始建造..." if waited else "建造中（已获全机执行权限）..."
            _write_status(task_id, "running", 5, _msg)
            asyncio.create_task(_upsert_db_record(task_id, "running", 5, _msg))
    except Exception as e:  # noqa: BLE001
        # ★ 取消要真的中断：不能让流程"降级继续"跑下去
        if task_id in _CANCELLED_TASKS:
            raise
        logger.warning(f"[{task_id}] 建造锁获取异常（降级继续）: {e}")
    try:
        yield
    finally:
        if acquired:
            _release_build_lock_file(task_id)


# ==================== 启动时孤儿扫描 ====================
# 后端重启后，之前标记为 running/queued/paused 的任务可能进程已死。
# 此函数在启动时扫描所有 status.json，若进程不存在则标记 failed，
# 避免前端显示永远卡住的"运行中"任务。
# ★ 2026-10-18：重启中断 LOD 任务的重排队后台协程强引用（防 GC 中途消失，同 auto_convert._BG_TASKS）
_REQUEUE_BG_TASKS: set = set()
async def _cleanup_orphan_tasks():
    """扫描 OUTPUT_DIR 下所有 running/queued/paused 任务，进程不存在则标记 failed。

    ★ 2026-11-03（#62）：支持 `WB_SKIP_ORPHAN_CLEANUP=1` 跳过本清理。
      场景：转换进程是**独立于服务**的外部脚本（如排障用的重跑），服务重启时
      `_RUNNING_PROCS` 里自然没有它 ⇒ 会被误判"中断"并**自动重排**，等于同时起两个建造、
      互相抢 CPU/磁盘（正是用户要求避免的"多进程抢资源"）。带该环境变量启动一次即可。
    """
    if os.environ.get("WB_SKIP_ORPHAN_CLEANUP") == "1":
        logger.warning("[orphan] 已跳过孤儿清理（WB_SKIP_ORPHAN_CLEANUP=1，外部转换可能仍在跑）")
        return
    import psutil
    orphan_count = 0
    # ★★ 2026-11-20：状态文件已统一到 _task_logs ⇒ 孤儿扫描必须同时覆盖两处：
    #   只扫 OUTPUT_DIR 会让重启后的 running 任务永远不被回收（DB 停在「转换中」）。
    #   同名任务以先扫到的为准（新布局优先）。
    _scan_dirs = []
    for _root in (TASK_LOG_DIR, OUTPUT_DIR):
        try:
            if _root.is_dir():
                _scan_dirs.extend(d for d in _root.iterdir() if d.is_dir())
        except OSError:
            pass
    _seen_tasks = set()
    _terminal = []          # (tid, status, progress, message)：用于启动时回写 DB 终态
    for task_dir in _scan_dirs:
        tid = task_dir.name
        if tid in _seen_tasks:
            continue
        _seen_tasks.add(tid)
        status_file = task_dir / "status.json"
        if not status_file.exists():
            continue
        try:
            info = json.loads(status_file.read_text(encoding="utf-8"))
        except Exception:
            continue
        status = info.get("status", "")
        if status in ("completed", "failed", "cancelled"):
            # 文件已是终态而 DB 可能停在 running（旧布局迁移/进程被杀）⇒ 收集后批量对账
            try:
                _terminal.append((tid, status, int(info.get("progress") or 0),
                                  str(info.get("message") or "")))
            except (TypeError, ValueError):
                pass
            continue
        if status not in ("running", "queued", "paused"):
            continue

        # 检查进程是否存活
        proc = _RUNNING_PROCS.get(tid)
        is_alive = False
        if proc:
            try:
                is_alive = proc.poll() is None
            except Exception:
                pass
        if not is_alive:
            # 进程已死或从未注册 → 标记 failed
            _write_status(tid, "failed", 0, f"进程已结束（启动时孤儿清理）：{info.get('message', '')[:80]}")
            await _upsert_db_record(tid, "failed", 0, "进程已结束（服务重启后清理）")
            _unregister_proc(tid)
            _PAUSED_TASKS.discard(tid)
            _CANCELLED_TASKS.discard(tid)
            _FORCE_START_TASKS.discard(tid)
            orphan_count += 1
            logger.info(f"[{tid}] 孤儿任务已清理（原状态={status}）")
            # ★★ 2026-10-18：LOD 建造任务重启中断 → 自动重新排队（用户实锤「转换失败」：
            #   上传自动 LOD 被服务重启杀掉，模型列表停留「转换失败」且无人重试。
            #   诊断 tests/diag_lod_fail_1018.py：扬州/好八连 message=进程已结束（服务重启后清理），
            #   非转换逻辑错误）。重建幂等（lod-meta 存在即跳过），重排队安全：
            #   · auto-lod-*  → auto_convert._lod_task（保持原地升级 model_url 原语义）
            #   · batch-lod-* → _batch_lod_runner([model_id], only_missing=True)
            #   重排队仍经 _global_build_lock 机器级锁串行执行（一个个转换，不并发争抢）。
            if tid.startswith(("auto-lod-", "batch-lod-")):
                try:
                    from sqlalchemy import select as _sel
                    from app.database import async_session_maker
                    from app.models.convert_task import ConvertTask
                    from app.models.model import Model3D as _M3D
                    _mid = None
                    _mdl = None
                    async with async_session_maker() as db:
                        _rec = (await db.execute(
                            _sel(ConvertTask).where(ConvertTask.task_id == tid)
                        )).scalar_one_or_none()
                        _mid = _rec.model_id if _rec else None
                        if _mid:
                            _mdl = (await db.execute(
                                _sel(_M3D).where(_M3D.id == _mid)
                            )).scalar_one_or_none()
                    _requeued = False
                    # ★ 2026-11-23（用户诉求「避免启动服务又自动启动转换」）：
                    #   重启自动重排队必须受「入库自动/手动 LOD」开关门控。手动模式下哪怕
                    #   任务文件还躺在磁盘上，也一律不自动拉起、落终态并提示手动「建造 LOD」——
                    #   否则用户把开关切到手动，重启一次服务又开始闷头烧几小时。
                    #   读开关失败按手动处理（与开关兜底同口径）。
                    _policy_auto = True
                    try:
                        from app.services import auto_convert as _ac0
                        _policy_auto = await _ac0.auto_lod_on_upload()
                    except Exception as _pe0:  # noqa: BLE001
                        logger.warning(f"[{tid}] 读 LOD 开关失败，按手动处理（不自动重排）: {_pe0}")
                        _policy_auto = False
                    # ★ 2026-11-23：用户点过「暂不转换」的模型不再自动重排（否则重启一次
                    #   就悄悄开始烧几小时，正好是用户要避开的事）；显式点「建造 LOD」会清标记。
                    _deferred = bool(
                        _mdl is not None
                        and isinstance(_mdl.metadata_json, dict)
                        and _mdl.metadata_json.get("lod_deferred")
                    )
                    if not _policy_auto:
                        _write_status(tid, "failed", 0, "重启后未自动重排（当前为手动 LOD 模式，可点「建造 LOD」）")
                        await _upsert_db_record(tid, "failed", 0, "重启后未自动重排（当前为手动 LOD 模式）")
                        logger.info(f"[{tid}] 手动 LOD 模式：跳过重启自动重排队 (model_id={_mid})")
                    elif _deferred:
                        _write_status(tid, "failed", 0, "已按要求暂不转换（服务重启后也不自动重排）")
                        logger.info(f"[{tid}] 模型标记「暂不转换」，跳过重启自动重排队 (model_id={_mid})")
                    elif _mdl is not None:
                        from app.services import auto_convert as _ac
                        if tid.startswith("auto-lod-"):
                            _src_url = _mdl.model_url or _mdl.model_url_fallback
                            # 源已被升级为 lod-meta（转换其实已完成）时不重排（幂等保险）
                            if _src_url and not str(_src_url).split('?')[0].endswith('lod-meta.json'):
                                _abs = _ac.model_url_to_abs(_src_url)
                                if _abs and os.path.exists(_abs):
                                    _ac._spawn(_ac._lod_task(_mid, _abs, _src_url))
                                    _requeued = True
                                else:
                                    logger.warning(f"[{tid}] 重排队跳过：源文件不存在 {_abs}")
                        else:
                            _t = asyncio.create_task(
                                _batch_lod_runner(f"restart-rq-{tid[-8:]}", [_mid], True))
                            _REQUEUE_BG_TASKS.add(_t)
                            _t.add_done_callback(_REQUEUE_BG_TASKS.discard)
                            _requeued = True
                    if _requeued:
                        _write_status(tid, "queued", 0, "服务重启中断 → 已自动重新排队")
                        await _upsert_db_record(tid, "queued", 0, "服务重启中断 → 已自动重新排队")
                        logger.info(f"[{tid}] LOD 任务重启中断，已自动重新排队 (model_id={_mid})")
                except Exception as _rqe:  # noqa: BLE001
                    logger.warning(f"[{tid}] 重排队失败（保持 failed）: {_rqe}")

            # ★ 2026-10-29（P1）：碰撞体生成任务重启中断 → 自动重新排队。
            #   与 LOD 同理：进程被杀后 DB 停在 running，列表永久「生成中」且无人重试。
            #   重排队安全（幂等）：submit_collision_batch 会跳过「已就绪且非强制」与
            #   「尺寸不足/无源」的模型，绝不会白跑，也不会覆盖可用产物（任务内有备份回滚）。
            if tid.startswith(("auto-col-", "batch-col-")):
                try:
                    from sqlalchemy import select as _sel2
                    from app.database import async_session_maker as _asm2
                    from app.models.convert_task import ConvertTask as _CT2
                    _mid2 = None
                    async with _asm2() as db:
                        _rec2 = (await db.execute(
                            _sel2(_CT2).where(_CT2.task_id == tid)
                        )).scalar_one_or_none()
                        _mid2 = _rec2.model_id if _rec2 else None
                    _rq2 = False
                    if _mid2:
                        from app.services.collision_convert import submit_collision_batch as _scb
                        _res2 = await _scb([_mid2], force=False)
                        _rq2 = bool(_res2.get("batch_id"))
                        if not _rq2:
                            logger.info(f"[{tid}] 碰撞体重排队跳过：{_res2.get('message')}")
                    if _rq2:
                        _write_status(tid, "queued", 0, "服务重启中断 → 已自动重新排队")
                        await _upsert_db_record(tid, "queued", 0, "服务重启中断 → 已自动重新排队")
                        logger.info(f"[{tid}] 碰撞体任务重启中断，已自动重新排队 (model_id={_mid2})")
                except Exception as _rqe2:  # noqa: BLE001
                    logger.warning(f"[{tid}] 碰撞体重排队失败（保持 failed）: {_rqe2}")

    # ★ 终态文件 → DB 对账：只改「DB 仍停在活跃态」的行，避免每次启动全量重写。
    if _terminal:
        try:
            from sqlalchemy import select as _selt
            from app.database import async_session_maker as _asmt
            from app.models.convert_task import ConvertTask as _CTt
            _term_map = {t[0]: t for t in _terminal}
            async with _asmt() as _db_t:
                _rows_t = (await _db_t.execute(
                    _selt(_CTt).where(
                        _CTt.task_id.in_(list(_term_map)),
                        _CTt.status.in_(("running", "queued", "paused", "partial")),
                    )
                )).scalars().all()
            for _row_t in _rows_t:
                _t = _term_map.get(_row_t.task_id)
                if not _t:
                    continue
                await _upsert_db_record(_t[0], _t[1], _t[2], _t[3])
                logger.info(f"[{_t[0]}] 启动对账：DB {_row_t.status} → 文件终态 {_t[1]}")
        except Exception as _te:  # noqa: BLE001 —— 对账失败不阻断启动
            logger.warning(f"[Startup] 终态任务回写 DB 失败（忽略）: {_te}")

    if orphan_count > 0:
        logger.warning(f"[Startup] 清理了 {orphan_count} 个孤儿转换任务")
    else:
        logger.info("[Startup] 无孤儿转换任务")

    # ★ 2026-10-30：碰撞体布局统一后，清理历史遗留的独立任务目录（converted/auto-col-*、
    #   converted/batch-col-*），并把旧布局（模型目录根部的 scene.voxel.*）搬进
    #   <模型目录>/collision/。两者都只动任务状态/碰撞体自身文件，不碰模型与 LOD 产物。
    try:
        from app.services.collision_convert import (
            cleanup_legacy_collision_dirs,
            migrate_legacy_collision_layout,
            reap_stale_collision_tasks,
        )
        cleanup_legacy_collision_dirs()
        migrate_legacy_collision_layout()
        # ★ 僵尸任务回收：布局统一后碰撞体任务没有 OUTPUT_DIR/<task_id>/ 目录，
        #   上面的孤儿扫描看不到它，必须按 DB updated_at 单独回收（否则「转换中」永久 +1）。
        await reap_stale_collision_tasks()
        # ★ Debug 日志保留期清理（默认 7 天，防 logs/debug 无限增长）
        try:
            from app.services.debug_log import cleanup_old
            cleanup_old(7)
        except Exception as _dl:  # noqa: BLE001 — 清理失败不阻塞启动
            # 留痕：这一项静默失败意味着 logs/debug 不再按保留期回收，
            # 磁盘会被慢慢写满（本项目实测发生过"磁盘濒临写满"事故）。
            logger.warning(f"[Startup] Debug 日志保留期清理失败（logs/debug 不再自动回收）: "
                           f"{type(_dl).__name__}: {_dl}")
    except Exception as _ce:  # noqa: BLE001
        logger.debug(f"[Startup] 碰撞体目录整理跳过: {_ce}")

    # ★ 2026-10-18：启动期清理跨进程建造锁的陈旧残留——worker 转换中途崩溃会留下
    #   lod-build.lock（持有 PID 已死）。此前只能靠 65min 超龄才被抢，期间新转换被永久排队。
    #   启动即清理「持有 PID 不存在 / 等于本进程(被复用) / 探测失败」的锁文件，恢复即时可用。
    try:
        if _BUILD_LOCK_FILE.exists():
            holder_pid = 0
            try:
                raw = _BUILD_LOCK_FILE.read_text(encoding="utf-8", errors="ignore").strip()
                parts = raw.split("|")
                holder_pid = int(parts[0]) if parts and parts[0].isdigit() else 0
            except (OSError, ValueError):
                holder_pid = 0
            if holder_pid == 0 or holder_pid == os.getpid() or not _pid_alive(holder_pid):
                _BUILD_LOCK_FILE.unlink()
                logger.info(f"[Startup] 已清理陈旧的跨进程建造锁（holder_pid={holder_pid}）")
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[Startup] 跨进程建造锁清理跳过: {e}")

# ==================== 输出文件扫描 ====================
# 流式纹理转换的预期产物（用于真实进度计算兜底默认值）。
# ⚠️ 文件名必须以 splat-transform 真实输出为准，不能猜测！
# 真实 v2.4.0 输出（已用 mobile-apps 内 butterfly-gs / ferrari-race 的 meta.json 验证）：
#   means → means_l.webp + means_u.webp ; scales → scales.webp ; quats → quats.webp
#   sh0 → sh0.webp ; shN → shN_centroids.webp + shN_labels.webp（注意：不是 shN.webp！）
#   opacity → 仅部分源文件单独输出 opacity.webp（低 SH 度模型可能没有）
# 「期望文件数」优先读 meta.json 里工具自己声明的 files 数组，此处仅作兜底默认。
_EXPECTED_STREAMING_FILES = [
    "means_l.webp", "means_u.webp", "quats.webp", "scales.webp",
    "sh0.webp", "shN_centroids.webp", "shN_labels.webp", "opacity.webp", "meta.json",
]


def _expected_file_count_from_meta(task_dir: Path) -> int | None:
    """从 splat-transform 自己生成的 meta.json 推导真实期望文件数（最可靠）。"""
    meta = task_dir / "meta.json"
    if not meta.exists():
        return None
    try:
        data = json.loads(meta.read_text(encoding="utf-8"))
    except Exception:
        return None
    count = 1  # meta.json 本身
    for key in ("means", "quats", "scales", "sh0", "shN", "opacity"):
        item = data.get(key)
        if isinstance(item, dict) and "files" in item:
            count += len(item["files"])
    return count if count > 1 else None


def _scan_output_files(task_id: str) -> dict:
    """扫描任务目录，返回已生成的输出文件信息。
    
    返回: {
        "output_path": str (任务目录绝对路径),
        "output_files": [{"name", "size", "path", "mtime"}],
        "generated_count": int,
        "expected_count": int,
        "progress_by_files": float (0-100),
    }
    """
    task_dir = OUTPUT_DIR / task_id
    if not task_dir.exists():
        return {"output_path": "", "output_files": [], "generated_count": 0, "expected_count": len(_EXPECTED_STREAMING_FILES), "progress_by_files": 0.0}
    
    files = []
    # ★ 递归扫描（rglob）：LOD 产物在 0_0/ 等分块子目录里，只列顶层会漏计进度
    for f in task_dir.rglob("*"):
        if not f.is_file():
            continue
        # 排除状态文件本身和输入源文件（如 input.ply），源文件不计入进度；
        # 子目录文件用相对路径展示（如 0_0/means_l.webp）
        rel = f.relative_to(task_dir).as_posix()
        if rel == "status.json" or rel.startswith("input."):
            continue
        try:
            st = f.stat()
            files.append({
                "name": rel,
                "size": st.st_size,
                "size_mb": round(st.st_size / (1024*1024), 2),
                "path": str(f.absolute()),
                "mtime": time.strftime("%H:%M:%S", time.localtime(st.st_mtime)),
            })
        except Exception:
            continue
    
    # 按预期文件顺序排序，方便前端展示
    def sort_key(x):
        try: return _EXPECTED_STREAMING_FILES.index(x["name"])
        except ValueError: return 999
    
    files.sort(key=sort_key)
    
    # ★ 期望数优先取 meta.json 真实声明；meta.json 未生成时回退默认常量
    expected = _expected_file_count_from_meta(task_dir) or len(_EXPECTED_STREAMING_FILES)
    # 已生成 = 目录内「非状态/非输入」的全部文件（含 meta.json 本身与分块子目录文件）
    generated = len(files)
    # ★ LOD 分块文件数可能远超 meta.json 流式格式的 expected，钳制到 100 防止进度倒挂
    progress = round(min(generated / expected, 1.0) * 100, 1) if expected else 0.0
    
    return {
        "output_path": str(task_dir.absolute()),
        "output_files": files,
        "generated_count": generated,
        "expected_count": expected,
        "progress_by_files": progress,
    }


# ==================== 格式兼容矩阵 ====================
SUPPORTED_CONVERSIONS = {
    (".ply", ".glb"): "trimesh",
    (".ply", ".gltf"): "trimesh",
    (".ply", ".obj"): "trimesh",
    (".ply", ".sog"): "splat_transform",
    (".ply", ".compressed.ply"): "splat_transform",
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
    # v2.4.0 新增格式
    (".spz", ".ply"): "splat_transform",
    (".spz", ".sog"): "splat_transform",
    (".spz", ".compressed.ply"): "splat_transform",
    (".spz", ".glb"): "splat_transform",
    # v2.4.0 新增扩展格式
    (".ply", ".spz"): "splat_transform",
    (".ply", ".voxel.json"): "splat_transform",
    (".ply", ".webp"): "splat_transform",
    (".ply", ".html"): "splat_transform",
    (".sog", ".voxel.json"): "splat_transform",
    (".sog", ".webp"): "splat_transform",
    (".spz", ".voxel.json"): "splat_transform",
    (".spz", ".webp"): "splat_transform",
    (".spz", ".html"): "splat_transform",
}

# ==================== 状态文件管理 ====================


def _status_path(task_id: str) -> Path:
    """任务状态文件路径（仅非「仅DB」的碰撞体任务会用到）。

    ★ 2026-10-30：碰撞体任务不落任何文件（产物直接写模型目录，状态只进 DB），
      由 _collision_task 注册 None；这类任务 status.json / run.log 全部跳过写盘。
    """
    d = _COLLISION_STATUS_DIRS.get(task_id, _MISSING)
    if d is not _MISSING and d is not None:
        return Path(d) / "status.json"
    return TASK_LOG_DIR / task_id / "status.json"


_MISSING = object()
# 碰撞体任务的状态目录注册表（task_id → Path 表示落盘目录；None 表示"只进 DB，不落文件"）
_COLLISION_STATUS_DIRS: dict = {}


def _status_disabled(task_id: str) -> bool:
    """该任务是否「不落状态/日志文件」（碰撞体任务：产物在模型目录，状态只进 DB）。"""
    return _COLLISION_STATUS_DIRS.get(task_id, _MISSING) is None


def _register_collision_status_dir(task_id: str, dirpath) -> None:
    """注册碰撞体任务的状态目录：传 None = 只进 DB，不写 status.json/run.log。"""
    try:
        _COLLISION_STATUS_DIRS[task_id] = None if dirpath is None else Path(dirpath)
    except Exception as e:  # noqa: BLE001
        logger.debug(f"[{task_id}] 注册状态目录失败: {e}")


# ★ 最近一次状态缓存（task_id → 数据）：CLI 心跳线程复写 status.json 用（见 _run_cli_capture）
_LAST_STATUS: dict[str, dict] = {}
# ★ 2026-11-03（#62）：进度单调记忆（仅 running/queued 期间生效，终态清除）
_LAST_PROGRESS: dict[str, int] = {}
# ★ 2026-11-03（#62）：本次运行的真实起点（epoch 秒）。用于修正前端"已运行 X"——
#   前端此前是从**页面打开时刻**开始计时的（刷新即归零，实测页显 12 分而真实 65 分）。
_START_AT: dict[str, float] = {}
# ★ 2026-11-03（#62）：主事件循环引用。心跳线程（_hb_loop）里没有 running loop，
#   需要用它把 DB 进度更新 coroutine 投回主循环执行，否则线程写心跳时 DB 永远不刷新。
_MAIN_LOOP = None


def capture_main_loop() -> None:
    """在 FastAPI 启动期（事件循环内）调用一次，供工作线程安全回投 coroutine。"""
    global _MAIN_LOOP
    try:
        import asyncio as _aio
        _MAIN_LOOP = _aio.get_running_loop()
    except Exception:  # noqa: BLE001
        _MAIN_LOOP = None


def _reset_stale_camera(mdl) -> None:
    """★ 重新生成单级流式内容（meta.json）后清过期保存镜头（2026-10-17）。

    Why: 保存镜头绑定转换时的坐标系。重转换/重上传后坐标常变（实测诚品生活童装店：
    旧镜头 distance=1.29 vs 新 bbox 适配 9.99，差 7.8 倍，相机落进点云内部
    ⇒ showcase「萎缩一团」）。showcase 会自动走 bbox 兜底取景，用户可重新「保存镜头」。
    注意：LOD 重建（lod-meta.json）坐标不变，调用方不得走此函数。
    日志失败绝不影响转换主流程。
    """
    try:
        if getattr(mdl, "camera_params", None):
            mdl.camera_params = None
            logger.info(f"[convert] 模型 {getattr(mdl, 'id', '?')} 重新生成流式内容，已清除过期保存镜头")
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[convert] 清除过期镜头失败(忽略): {e}")


def _write_status(task_id: str, status: str, progress: int, message: str, **extra):
    """写入转换状态（status.json；碰撞体任务只更新内存 + DB，不落文件）。

    ★★ 2026-11-03（#62 用户诉求"LOD 转换遇到问题要能看出、能修"）两处加固：
      ① **进度单调**：阶段百分比映射本身不单调（实测 15%→8%→10%），用户会看到进度倒退。
         这里用 `_LAST_PROGRESS` 记忆并取 max（仅 running/queued 期间），终态时清空。
      ② **同步写 DB（只更新已存在行）**：此前只写 status.json ⇒ 转换记录页读 DB，
         进度永远停在启动时的 5%、失败态也不刷新，只能靠重启补。现每拍同步一次。
    """
    global _LAST_PROGRESS
    try:
        prog = max(0, min(int(progress), 100))
    except Exception:
        prog = 0
    if status in ("running", "queued", "paused"):
        prev = _LAST_PROGRESS.get(task_id)
        if prev is not None and prog < prev:
            prog = prev          # 单调：不倒退（真实原因见上方注释）
        _LAST_PROGRESS[task_id] = prog
    else:
        _LAST_PROGRESS.pop(task_id, None)

    # ★ 真实起点：仅在「本次运行第一次进入 running/queued」或「进度被打回 <=5（新一轮）」时重置。
    #   这样重跑/重试会重新计时，而 60s 心跳不会把起点一直往后推。
    _prev_status = (_LAST_STATUS.get(task_id) or {}).get("status")
    _prev_prog = (_LAST_STATUS.get(task_id) or {}).get("progress")
    if status in ("running", "queued"):
        if task_id not in _START_AT or (_prev_status not in ("running", "queued")) \
                or (_prev_prog is not None and _prev_prog > 5 and prog <= 5):
            _START_AT[task_id] = time.time()
    _started = _START_AT.get(task_id)

    data = {
        "task_id": task_id,
        "status": status,
        "progress": prog,
        "message": message,
        "updated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "started_at": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(_started)) if _started else "",
        "elapsed_sec": int(time.time() - _started) if _started else 0,
        **extra,
    }
    _LAST_STATUS[task_id] = {"status": status, "progress": prog,
                             "message": message, "extra": dict(extra)}

    # ② DB 实时同步（只 UPDATE 已存在行，绝不新建脏记录）
    try:
        import asyncio as _aio
        _coro = _touch_db_progress(task_id, status, prog, message)
        try:
            _loop = _aio.get_running_loop()
            _aio.ensure_future(_coro)          # 事件循环内：直接调度
        except RuntimeError:
            # 心跳线程等无 loop 上下文：回投到主循环（否则 DB 永远不刷新 updated_at）
            if _MAIN_LOOP is not None and not _MAIN_LOOP.is_closed():
                _aio.run_coroutine_threadsafe(_coro, _MAIN_LOOP)
            else:
                _coro.close()
    except Exception as e:      # noqa: BLE001
        logger.debug(f"[{task_id}] 调度进度写 DB 失败（不影响转换）: {e}")

    # ★ 碰撞体任务：状态只进 DB（_upsert_db_record）+ 内存，不落模型目录（保持目录干净）
    if _status_disabled(task_id):
        logger.debug(f"[{task_id}] status={status} progress={prog}（DB-only 任务）")
        return
    p = _status_path(task_id)
    try:
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        logger.debug(f"[{task_id}] status={status} progress={prog} msg={message}")
    except Exception as e:
        logger.warning(f"[{task_id}] 写状态文件失败: {e}")
    # ★★ 2026-11-20：任务终态后清掉 converted 根下的「纯日志目录」。
    #   新任务的 status/run.log 已写到 _task_logs/<task_id>/；旧目录若只剩这两样，
    #   把日志复制到新位置后删除目录（产物目录含其它文件 ⇒ 一律跳过，绝不误删）。
    if status in ("completed", "failed", "cancelled"):
        try:
            import shutil as _shutil
            _old = OUTPUT_DIR / task_id
            if _old.is_dir():
                _names = {x.name for x in _old.iterdir()}
                if _names <= {"status.json", "run.log"}:
                    _new = TASK_LOG_DIR / task_id
                    _new.mkdir(parents=True, exist_ok=True)
                    # ★ 只能补「新位置还没有」的文件：新 status.json 刚写过（终态），
                    #   若被旧 status.json 覆盖，界面会读回 running/旧进度；run.log 已存在时
                    #   也不覆盖（否则会把本次运行的日志整段冲掉）。
                    for _n in ("status.json", "run.log"):
                        _s = _old / _n
                        _d = _new / _n
                        if _s.exists() and not _d.exists():
                            _shutil.copy2(_s, _d)
                    _shutil.rmtree(_old, ignore_errors=True)
        except Exception:  # noqa: BLE001
            pass
    # ★ 任务级持久日志（2026-10-11）：status.json 是覆盖式快照、uvicorn.log 会被重启
    #   轮转覆盖——本次排查"成功案例走哪条通道"时两者都断档，只能靠 DB 时间戳反推。
    #   run.log 追加式记录任务全程（含每次状态变迁），随任务目录生命周期管理。
    try:
        with open(p.parent / "run.log", "a", encoding="utf-8") as _lf:
            _lf.write(f"[{data['updated_at']}] {status:>9} {min(progress,100):>3}% {message}\n")
    except Exception as e:  # noqa: BLE001 — 日志失败绝不影响主流程
        # 但不能全无声：run.log 是"成功案例走了哪条通道"的唯一追加式证据
        # （status.json 会被覆盖、uvicorn.log 会被重启轮转），丢了就没法复盘。
        logger.debug(f"[{task_id}] 写 run.log 失败（任务状态不受影响）: {type(e).__name__}: {e}")


def _channel_label(cfg: dict, src_ply: Path) -> str:
    """转换通道摘要（落转换记录 message 与任务 run.log，事后取证用）：
    渲染设备（WARP/GPU 索引）+ 源链路（PLY直转/归一化）+ 档位比例。
    2026-10-11 排查实录：历史成功案例因无通道记录，只能靠 DB 时长+文件 mtime 反推
    WARP 通道——此函数让每次转换完成后通道信息一目了然。"""
    _gm = str(cfg.get("gpu_mode") or "auto")
    _dev = "WARP" if _gm == "cpu" else f"GPU({_gm})"
    _sfx = src_ply.suffix.lower().lstrip(".") or "ply"
    _src = "原始PLY直转" if _sfx == "ply" else f"归一化({_sfx})"
    _ratios = "/".join(f"{r:g}" for r in (cfg.get("lod_ratios") or []))
    return f"通道:{_dev}|源:{_src}|比例:{_ratios}"


def _task_log(task_id: str, msg: str) -> None:
    """任务级持久日志统一写入口（run.log，追加式）。

    ★ 完整闭环轨迹的载体（2026-10-11）：任务头/状态变迁/CLI 命令与耗时/CLI 输出
      尾部/产物校验/原子发布/模型回写——全部经此落 run.log。run.log 随任务目录
      生命周期管理，不受 uvicorn 重启轮转影响，是排查"走了哪条通道、哪步慢/失败"
      的第一手证据（本次排查历史成功案例通道时，正因当年无此日志只能反推）。
      日志失败绝不影响主流程。
    """
    if not task_id:
        return
    # ★ 碰撞体任务不落 run.log（模型目录只保留产物）；日志走服务端 logger（uvicorn.log）
    if _status_disabled(task_id):
        logger.info(f"[{task_id}] {msg}")
        return
    try:
        _d = _status_path(task_id).parent
        _d.mkdir(parents=True, exist_ok=True)
        with open(_d / "run.log", "a", encoding="utf-8") as _lf:
            _lf.write(f"[{time.strftime('%H:%M:%S')}] {msg}\n")
    except Exception:  # noqa: BLE001
        pass


def _read_status(task_id: str) -> dict:
    """读取 status.json，文件不存在时返回 not_found（DB-only 任务恒为 not_found，由调用方回退查 DB）"""
    p = _status_path(task_id)
    if not p.exists():
        _legacy = OUTPUT_DIR / task_id / "status.json"
        if _legacy.exists():
            p = _legacy
        else:
            return {"task_id": task_id, "status": "not_found", "progress": 0, "message": "任务不存在"}
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception as e:
        return {"task_id": task_id, "status": "unknown", "progress": 0, "message": f"状态解析失败: {e}"}


# ==================== DB 持久化（解决刷新丢失问题）====================
# _write_status 只写磁盘文件（status.json），不写数据库。
# 历史记录接口只读 DB → 运行中/排队中的任务刷新后丢失。
# 此函数在任务创建和状态变更时同步写 DB，确保 history 接口能返回所有状态的任务。

async def _upsert_db_record(
    task_id: str,
    status: str,
    progress: int,
    message: str,
    file_name: str = "",
    source_format: str = "",
    target_format: str = "",
    file_size: str = "",
    output_path: str = "",
    model_id: str | None = None,
):
    """创建或更新 ConvertTask 数据库记录（幂等 upsert）。

    - 首次调用（上传时）：INSERT 新记录，status='running'
    - 后续调用（进度更新/完成/失败）：UPDATE 已有记录
    - 无论成功失败都保证 DB 里有记录，history 接口能查到
    - model_id（2026-10-18）：关联 models_3d.id，模型列表据此聚合 LOD 转换状态；
      老记录无此值不影响（列表只展示有进行中/失败任务的模型）。
    """
    from sqlalchemy import select
    from app.models.convert_task import ConvertTask
    from app.database import async_session_maker

    try:
        async with async_session_maker() as db:
            # 查找已有记录
            result = await db.execute(select(ConvertTask).where(ConvertTask.task_id == task_id))
            existing = result.scalar_one_or_none()

            if existing:
                # 更新已有记录
                existing.status = status
                existing.progress = min(progress, 100)
                existing.message = message
                if output_path:
                    existing.output_path = output_path
                if model_id and not existing.model_id:
                    existing.model_id = model_id
                # ★ 2026-10-11：完成/失败路径经 upsert 更新时同步元数据字段，
                #   否则 file_size/source_format/target_format 只在首次 INSERT 落值
                if file_name:
                    existing.file_name = file_name
                if source_format:
                    existing.source_format = source_format
                if target_format:
                    existing.target_format = target_format
                if file_size:
                    existing.file_size = file_size
                # ★ 2026-10-30 P0 修复：SQLAlchemy 只在**属性有变化**时才发 UPDATE，
                #   而 60s 心跳写的是完全相同的 status/progress/message ⇒ 一个 UPDATE 都不发
                #   ⇒ updated_at 永远不涨 ⇒ 前端 15 分钟"僵尸判定"会把正常运行的任务误标已中断。
                #   这里显式刷新 updated_at，保证心跳真的刷新时间戳。
                try:
                    from sqlalchemy import func as _func
                    existing.updated_at = _func.now()
                except Exception:  # noqa: BLE001
                    pass
            else:
                # 创建新记录（上传时首次调用）
                ct = ConvertTask(
                    id=task_id,  # 用 task_id 作为主键也行，保持一致
                    file_name=file_name or "未知文件",
                    source_format=source_format or "unknown",
                    target_format=target_format or "streaming",
                    file_size=file_size or "",
                    status=status,
                    progress=min(progress, 100),
                    message=message,
                    output_path=output_path or None,
                    quality="standard",
                    task_id=task_id,
                    model_id=model_id,
                )
                db.add(ct)
            await db.commit()
            logger.debug(f"[{task_id}] DB 记录已同步: status={status} progress={progress}")
    except Exception as e:
        # DB 写入失败不应阻塞主流程（磁盘 status.json 仍是主要状态源）
        logger.warning(f"[{task_id}] DB 持久化失败（非致命）: {e}")


async def _touch_db_progress(task_id: str, status: str, progress: int, message: str) -> None:
    """只更新**已存在**的 convert_tasks 行（绝不新建），用于把实时进度/失败态同步到 UI。

    ★ 2026-11-03（#62）：`_write_status` 原先只写 status.json，而转换记录页读 DB
    ⇒ 页面进度永远停在启动时的 5%、失败也不刷新（实测 status.json=18% / DB=5%）。
    这里由 `_write_status` 每拍 ensure_future 调用；无记录（例如记录已被删除或该任务
    从未落库）时静默返回，避免制造"未知文件"脏行。
    """
    from sqlalchemy import select
    from app.models.convert_task import ConvertTask
    from app.database import async_session_maker
    try:
        async with async_session_maker() as db:
            r = await db.execute(select(ConvertTask).where(ConvertTask.task_id == task_id))
            row = r.scalar_one_or_none()
            if row is None:
                return
            p = min(int(progress), 100)
            if row.status != status:
                row.status = status
            if row.progress != p:
                row.progress = p
            if message and (row.message or "") != message:
                row.message = message
            # 与 _upsert 同理：内容没变也要推进 updated_at（否则前端僵尸判定误杀）
            try:
                from sqlalchemy import func as _func
                row.updated_at = _func.now()
            except Exception:  # noqa: BLE001
                pass
            await db.commit()
    except Exception as e:  # noqa: BLE001
        logger.debug(f"[{task_id}] 进度写 DB 失败（非致命）: {e}")


# ==================== 转换引擎 ====================


def _convert_trimesh(input_path: Path, output_path: Path, target_ext: str, task_id: str = "") -> str:
    """trimesh 转换，成功返回 ''，失败返回错误信息"""
    import trimesh
    try:
        _write_status(task_id, "running", 10, "正在加载网格数据...")
        mesh = trimesh.load(str(input_path))
        _write_status(task_id, "running", 40, "正在导出...")
        mesh.export(str(output_path), file_type=target_ext.lstrip("."))
        if output_path.exists() and output_path.stat().st_size > 0:
            _write_status(task_id, "running", 90, "导出完成")
            return ""
        return "trimesh 导出失败"
    except Exception as e:
        return f"trimesh: {e}"


def _convert_pygltflib(input_path: Path, output_path: Path, task_id: str = "") -> str:
    """pygltflib 转换，成功返回 ''，失败返回错误信息"""
    import pygltflib
    try:
        _write_status(task_id, "running", 20, "正在加载 GLTF...")
        gltf = pygltflib.GLTF2().load(str(input_path))
        _write_status(task_id, "running", 50, "正在保存...")
        gltf.save(str(output_path))
        if output_path.exists() and output_path.stat().st_size > 0:
            _write_status(task_id, "running", 90, "保存完成")
            return ""
        return "pygltflib 导出失败"
    except Exception as e:
        return f"pygltflib: {e}"


def _convert_splat(input_path: Path, output_path: Path, quality: str = "standard", task_id: str = "") -> str:
    """
    splat-transform 转换
    优先通过 Node.js 服务（http://localhost:3001，使用GPU加速）调用，失败后回退到 CLI
    CLI 回退时优先使用 GPU 模式（去掉 -g cpu 让 splat-transform 自动检测），仅 GPU 失败时最后尝试 CPU

    ⚠ 代码质量红线：本函数是【同步+阻塞】的（内部 asyncio.new_event_loop() + proc.wait()），
      若被 async handler 直接调用会把事件循环冻死。如要恢复使用，必须经由
      loop.run_in_executor(_conversion_pool, _convert_splat, ...) 派发，禁止 await 直调。
    """
    import subprocess
    import threading
    import time
    import asyncio
    dst_ext = ''.join(output_path.suffixes).lower()

    # ★ 优先尝试 Node.js 服务（GPU 加速）
    _write_status(task_id, "running", 5, "尝试Node.js转换服务（GPU加速）...")
    try:
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        healthy = loop.run_until_complete(node_check())
        if healthy:
            logger.info(f"[{task_id}] Node.js服务可用，通过HTTP调用（GPU加速）")
            # ★ keep-alive 监控：Node.js 单次 HTTP 无中间进度，仅每 5s 更新耗时
            start_time = time.time()
            stop_monitor = threading.Event()

            def node_monitor():
                while not stop_monitor.is_set():
                    elapsed = int(time.time() - start_time)
                    _write_status(task_id, "running", 5, f"Node.js GPU 转换中... [{elapsed}s]")
                    stop_monitor.wait(5)

            node_monitor_thread = threading.Thread(target=node_monitor, daemon=True)
            node_monitor_thread.start()

            result = loop.run_until_complete(convert_auto(str(input_path), str(output_path)))
            stop_monitor.set()
            node_monitor_thread.join(timeout=2)

            loop.close()
            _write_status(task_id, "completed", 100, f"转换完成: {result.get('format', 'unknown')}")
            return ""
        loop.close()
    except Exception as e:
        logger.warning(f"[{task_id}] Node.js服务调用失败，回退CLI: {e}")

    # ★ 回退：CLI subprocess
    tool = shutil.which("splat-transform.cmd") or shutil.which("splat-transform")
    if not tool:
        return "splat-transform 未安装"

    _write_status(task_id, "running", 5, "正在启动 splat-transform (CLI)...")
    # ★ GPU 预检：无 CUDA 时直接跳过 GPU 尝试，避免每次白等数秒再降级
    # ★ 2026-10-08 修正：不再因 _check_gpu_available 仅认 CUDA 而误判 Intel 核显「无 GPU」强制 CPU。
    #   默认尝试 GPU（省略 -g 自动选核显），仅 GPU 真报错时由下方分支降级 CPU；SPLAT_FORCE_CPU=1 可强制跳过。
    _force_cpu = os.environ.get("SPLAT_FORCE_CPU") == "1"
    if _force_cpu:
        logger.info(f"[{task_id}] _convert_splat: SPLAT_FORCE_CPU=1，直接走 CPU 模式")

    def q(s):
        return f'"{s}"'

    # 优先使用 GPU 模式（显式 -g 0 = 本机 Intel Iris Xe，官方 --list-gpus 索引 0）。
    #   实测省略 -g 让官方自动选卡在本机会误选失败→回退 CPU 慢路径，故显式指定索引 0。
    #   CPU 模式比 GPU 慢 5-10 倍（根据官方文档）。SPLAT_FORCE_CPU=1 时强制 -g cpu 跳过 GPU。
    parts = [q(tool)]
    if _force_cpu:
        parts += ['-g', 'cpu']
    else:
        parts += ['-g', _resolve_gpu_mode()]
    parts += [q(str(input_path)), q(str(output_path))]

    _mode_label = "CPU" if _force_cpu else "GPU"
    if ".sog" in dst_ext:
        # ★ SH 迭代走动态配置（UI 抽屉「SH 迭代次数」，默认 1=实测最优），不再硬编码
        _it = int(_lod_convert_cfg_sync().get("iterations") or 1)
        parts += ["-i", str(_it)]
        _write_status(task_id, "running", 5, f"SOG转换 ({_mode_label}, {_it}次迭代)...")

    if ".compressed.ply" in dst_ext:
        n = {"standard": 512, "high": 1024, "ultra": 2048}.get(quality, 512)
        parts += ["-C", str(n)]

    parts.append("-w")
    cmd_str = ' '.join(parts)
    logger.info(f"[{task_id}] Running: {cmd_str}")

    try:
        # 启动子进程（无 text=True，避免 Windows 编码问题）
        proc = subprocess.Popen(
            cmd_str, shell=True,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            bufsize=0,
        )

        input_size = input_path.stat().st_size
        last_pct = 5
        prev_size = 0
        start_time = time.time()

        # ---------- 监控线程：每 5 秒检查输出文件 + 写 keep-alive ----------
        stop_monitor = threading.Event()

        def monitor():
            nonlocal last_pct, prev_size
            while not stop_monitor.is_set() and proc.poll() is None:
                elapsed = int(time.time() - start_time)
                # ★ 真实进度：基于已生成的流式纹理文件数 / 预期文件数
                scan = _scan_output_files(task_id)
                if scan["generated_count"] > 0:
                    # 用文件数计算真实进度（替代模糊的 5%/10% 硬编码）
                    file_progress = scan["progress_by_files"]
                    if file_progress > last_pct:
                        last_pct = file_progress
                    # 消息包含已生成文件清单
                    files_str = ", ".join(f["name"] for f in scan["output_files"][:6])
                    more = f" 等{scan['generated_count']}个" if scan["generated_count"] > 6 else ""
                    _write_status(task_id, "running", last_pct,
                                  f"转换中 ({last_pct}%)... 已生成: {files_str}{more} [{elapsed}s]",
                                  output_files=scan["output_files"],
                                  output_path=scan["output_path"],
                                  generated_count=scan["generated_count"],
                                  expected_count=scan["expected_count"])
                elif output_path.exists():
                    # 退化方案：无标准文件但目录有内容，用大小估算
                    cur_size = output_path.stat().st_size
                    if cur_size > prev_size + 512 * 1024:
                        prev_size = cur_size
                        ratio = min(int(cur_size / input_size * 50), 85)
                        if ratio > last_pct:
                            last_pct = ratio
                            _write_status(task_id, "running", last_pct,
                                          f"转换中 ({last_pct}%)... [{elapsed}s]",
                                          output_path=str(output_path.absolute()))
                else:
                    # 每 5 秒写一次 keep-alive（即使进度没变）
                    _write_status(task_id, "running", last_pct,
                                  f"处理中（准备输出）... [{elapsed}s]",
                                  output_path=str(output_path.absolute()))
                stop_monitor.wait(5)

        monitor_thread = threading.Thread(target=monitor, daemon=True)
        monitor_thread.start()

        # ---------- 主线程：读取 stdout ----------
        while True:
            raw = proc.stdout.readline() if proc.stdout else b""
            if not raw and proc.poll() is not None:
                break

            try:
                line = raw.decode("utf-8", errors="ignore").strip()
            except Exception:
                line = ""

            if not line:
                continue

            # 提取进度百分比
            m = re.search(r'(\d+)%', line)
            if m:
                pct = int(m.group(1))
                if 5 < pct <= 95 and pct > last_pct:
                    last_pct = pct
                    _write_status(task_id, "running", pct, f"转换中 ({pct}%)...")

        proc.wait()
        stop_monitor.set()
        monitor_thread.join(timeout=3)

        if proc.returncode != 0:
            remaining = ""
            try:
                remaining_data = proc.stdout.read() if proc.stdout else b""
                remaining = remaining_data.decode("utf-8", errors="ignore")[:2000]
            except Exception:
                pass
            err = remaining or "未知错误"
            # ★ GPU 模式失败，自动降级到 CPU 模式重试一次
            if "gpu" in err.lower() or "webgpu" in err.lower() or "adapter" in err.lower():
                logger.warning(f"[{task_id}] GPU 模式失败，降级到 CPU 模式重试: {err[:200]}")
                _write_status(task_id, "running", 5, "GPU不可用，降级到CPU模式重试...")
                cpu_parts = [q(tool), '-g', 'cpu', q(str(input_path)), q(str(output_path))]
                if ".sog" in dst_ext:
                    cpu_parts += ["-i", str(int(_lod_convert_cfg_sync().get("iterations") or 1))]
                cpu_parts.append("-w")
                cpu_cmd = ' '.join(cpu_parts)
                logger.info(f"[{task_id}] Retry (CPU): {cpu_cmd}")
                cpu_proc = subprocess.Popen(
                    cpu_cmd, shell=True,
                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                    bufsize=0,
                )
                # 简单等待
                cpu_proc.wait()
                if cpu_proc.returncode == 0 and output_path.exists():
                    return ""
                cpu_err = ""
                try:
                    cpu_err = (cpu_proc.stdout.read() if cpu_proc.stdout else b"").decode("utf-8", errors="ignore")[:2000]
                except Exception:
                    pass
                return f"GPU/CPU 均失败 (GPU:{err[:300]} | CPU:{cpu_err[:300]})"
            return f"执行失败 ({proc.returncode}): {err[:2000]}"

        if not output_path.exists():
            tmp_files = list(output_path.parent.glob(f"{output_path.stem}*.tmp"))
            if tmp_files:
                return "转换超时，已生成临时文件但未完成"
            return "输出文件未生成"
        return ""
    except Exception as e:
        try:
            _kill_tree(proc)
        except Exception:
            pass
        return f"异常: {e}"


# ==================== 后台转换任务 ====================


async def _run_background_conversion(
    task_id: str,
    input_path: Path,
    output_path: Path,
    converter: str,
    quality: str,
    dst_ext: str,
    original_name: str,
    source_format: str = "",
    file_size_str: str = "",
):
    """在线程池中执行转换，实时更新 status.json，完成后写入数据库"""
    from app.database import async_session_maker
    from app.models.convert_task import ConvertTask
    from sqlalchemy import select

    try:
        _write_status(task_id, "running", 0, "初始化...")
        loop = asyncio.get_running_loop()

        if converter == "trimesh":
            err = await loop.run_in_executor(
                _conversion_pool, _convert_trimesh, input_path, output_path, dst_ext, task_id,
            )
        elif converter == "pygltflib":
            err = await loop.run_in_executor(
                _conversion_pool, _convert_pygltflib, input_path, output_path, task_id,
            )
        elif converter == "splat_transform":
            err = await loop.run_in_executor(
                _conversion_pool, _convert_splat, input_path, output_path, quality, task_id,
            )
        else:
            err = "不支持的转换引擎"

        # 读取 status.json 中的额外信息
        stat = _read_status(task_id)
        src_fmt = source_format or stat.get("source_format", "")
        tgt_fmt = dst_ext.lstrip(".")
        fsize = file_size_str or stat.get("file_size_mb", "")

        if err:
            _write_status(task_id, "failed", 0, err)
            # 写入数据库（失败记录）
            async with async_session_maker() as db:
                ct = ConvertTask(
                    file_name=original_name,
                    source_format=src_fmt,
                    target_format=tgt_fmt,
                    file_size=str(fsize),
                    status="failed",
                    progress=0,
                    message=err[:500],
                    output_path="",
                    quality=quality,
                    task_id=task_id,
                )
                db.add(ct)
                await db.commit()
            return

        if output_path.exists():
            size_mb = output_path.stat().st_size / (1024 * 1024)
            output_path_str = str(output_path)
            _write_status(
                task_id, "completed", 100,
                f"转换成功 ({size_mb:.1f}MB)",
                output_path=output_path_str,
                file_name=original_name,
                file_size=round(size_mb, 2),
            )
            # 写入数据库
            async with async_session_maker() as db:
                ct = ConvertTask(
                    file_name=original_name,
                    source_format=src_fmt,
                    target_format=tgt_fmt,
                    file_size=f"{size_mb:.1f}MB",
                    status="completed",
                    progress=100,
                    message=f"转换成功 ({size_mb:.1f}MB)",
                    output_path=output_path_str,
                    quality=quality,
                    task_id=task_id,
                )
                db.add(ct)
                await db.commit()
            # 删除输入文件释放空间
            try:
                if input_path.exists():
                    input_path.unlink()
            except Exception:
                pass
        else:
            _write_status(task_id, "failed", 0, "输出文件未生成")
            async with async_session_maker() as db:
                ct = ConvertTask(
                    file_name=original_name,
                    source_format=src_fmt,
                    target_format=tgt_fmt,
                    file_size=str(fsize),
                    status="failed",
                    progress=0,
                    message="输出文件未生成",
                    output_path="",
                    quality=quality,
                    task_id=task_id,
                )
                db.add(ct)
                await db.commit()
    except Exception as e:
        logger.exception(f"[{task_id}] 后台转换异常: {e}")
        _write_status(task_id, "failed", 0, str(e)[:2000])
        async with async_session_maker() as db:
            ct = ConvertTask(
                file_name=original_name,
                source_format=source_format or "",
                target_format=dst_ext.lstrip("."),
                file_size=file_size_str,
                status="failed",
                progress=0,
                message=str(e)[:2000],
                output_path="",
                quality=quality,
                task_id=task_id,
            )
            db.add(ct)
            await db.commit()


async def _run_background_auto_convert(
    task_id: str,
    temp_dir: Path,
    input_path: Path,
    src_ext: str,
    file_name: str,
    file_size_mb: float,
    model_id: str = "",
    keep_input: bool = False,  # ★ 续传场景：保留 input.* 以便再次重试
    auto_lod: bool = True,    # ★ 单传/批量统一为 True；LOD 改由「文件大小≥30MB 强制」决定（见下方路由），此开关不再用于跳过
):
    """后台自动转换：源文件 → meta.json + .webp 纹理（流式格式）
    
    splat-transform v2.4.0 支持的输入格式（可直接转 meta.json）：
      .ply, .compressed.ply, .sog, .spz, meta.json, .ksplat, .splat
    不支持的格式（传统网格，非GSplat）：
      .glb, .gltf, .obj, .stl, .fbx

    优化：SPZ/SPLAT 等格式跳过 PLY 中间步骤，直接转 meta.json+webp
    如果 model_id 不为空，自动更新 models_3d 表的 stream_url 指向 meta.json
    """
    from app.database import async_session_maker
    from app.models.convert_task import ConvertTask

    # ★ 锁属主标志（2026-10-18）：放在 try 外防早退 NameError；finally 只释放
    #   自己确实持有过的锁（旧代码 `if locked(): release()` 无属主校验，排队中取消/
    #   强制启动的任务会误释放**他人**持有的锁 ⇒ 两个任务真并发 → 资源争抢卡死）。
    _is_large = False
    _alock_held = False   # 进程内大文件锁（_LARGE_FILE_LOCK）
    _xlock_held = False   # 跨进程机器级建造锁（_BUILD_LOCK_FILE）

    try:
        # splat-transform v2.4.0 可直接读取的 GSplat 格式
        gsplat_inputs = {'.ply', '.compressed.ply', '.sog', '.spz', '.splat', '.ksplat', '.lcc'}
        # 传统网格格式（不支持 GSplat 转换）
        mesh_only = {'.glb', '.gltf', '.obj', '.stl', '.fbx'}

        if src_ext in mesh_only:
            _write_status(task_id, "failed", 0,
                          f".{src_ext.lstrip('.')} 是传统网格格式，不支持GSplat流式转换")
            return

        # splat-transform v2.4.0 可以直接读取 SPZ/SOG/PLY/SPLAT 等格式
        # 无需经过 PLY 中间步骤
        source_for_meta = input_path
        if src_ext not in gsplat_inputs:
            # 未知格式，尝试用 splat-transform 读取
            _write_status(task_id, "failed", 0,
                          f"不支持的格式: .{src_ext.lstrip('.')}")
            return

        # ★ 大文件串行化：超大 GSplat 文件（如 78MB .sog）解码需数 GB 内存，
        # 并发两个即可能 OOM 崩溃(exit=0xC0000006)。超过阈值且串行开关开启时串行执行。
        # 串行开关由前端「暂停串行」按钮控制，默认开启（防 OOM），客户可关闭改并行。
        file_size_mb = input_path.stat().st_size / (1024 * 1024)
        _is_large = file_size_mb > _LARGE_FILE_THRESHOLD_MB
        if _is_large and _LARGE_FILE_SERIALIZE:
            logger.info(f"[{task_id}] 大文件 {file_size_mb:.1f}MB，串行模式开启，等待串行锁（排队中）...")
            _write_status(task_id, "queued", 0, f"排队等待中（大文件 {file_size_mb:.1f}MB，前一个任务完成后自动开始）")
            asyncio.create_task(_upsert_db_record(
                task_id, "queued", 0, f"排队等待中（大文件 {file_size_mb:.1f}MB）",
                file_name=file_name,
                source_format=src_ext.lstrip("."),
                target_format="streaming",
                file_size=f"{file_size_mb:.1f}MB",
            ))
            # 等待锁的过程中，检查取消/强制启动标记
            # ★ 2026-10-18 P0 锁序统一：先跨进程机器级锁 → 再进程内 asyncio 锁
            #   （与 _build_lod_official 同序，防倒序死锁；asyncio.Lock 在 workers=4 下
            #   仅进程内有效，跨进程锁才真正保证全机一次一个转换，防多 worker 争抢卡死）
            queue_start = time.time()
            _x_announced = False
            while True:
                if task_id in _CANCELLED_TASKS:
                    _write_status(task_id, "failed", 0, "已取消排队")
                    asyncio.create_task(_upsert_db_record(task_id, "failed", 0, "已取消排队"))
                    _CANCELLED_TASKS.discard(task_id)
                    return
                # ★ 强制启动：跳过进程内排队，但跨进程机器级锁仍生效（全机仍一次一个）
                if task_id in _FORCE_START_TASKS:
                    _FORCE_START_TASKS.discard(task_id)
                    logger.info(f"[{task_id}] 用户强制启动（跳过进程内排队，跨进程锁仍生效）")
                    while not _try_acquire_build_lock_file(task_id):
                        if task_id in _CANCELLED_TASKS:
                            _write_status(task_id, "failed", 0, "已取消排队")
                            asyncio.create_task(_upsert_db_record(task_id, "failed", 0, "已取消排队"))
                            _CANCELLED_TASKS.discard(task_id)
                            return
                        await asyncio.sleep(1.0)
                    _xlock_held = task_id in _BUILD_LOCK_HELD
                    break
                # 先取跨进程锁（单次试探一拍，保持取消响应），再取进程内锁
                if _try_acquire_build_lock_file(task_id):
                    _xlock_held = task_id in _BUILD_LOCK_HELD
                    try:
                        await asyncio.wait_for(_LARGE_FILE_LOCK.acquire(), timeout=1.0)
                        _alock_held = True
                        _ALOCK_OWNER.update(task_id=task_id, since=time.time())
                        break
                    except asyncio.TimeoutError:
                        # ★★ 2026-10-30 P0 修复：进程内大文件锁「泄漏自愈」。
                        #   旧代码只在锁释放时判断 `_is_large`，而**加锁是无条件的** ⇒ 任何
                        #   非大文件 CLI（例如碰撞体用 10KB 的 meta.json 做预处理）跑完都不会释放，
                        #   之后所有 CLI 调用都卡死在这 1 秒超时循环里（无子进程、无日志、无进度，
                        #   实测丽水莲都碰撞体就卡在这）。这里按"属主 + 存活进程"判定并强制重置。
                        _own = _ALOCK_OWNER.get("task_id")
                        _held_for = time.time() - float(_ALOCK_OWNER.get("since") or 0)
                        _owner_alive = bool(_own) and (_own in _RUNNING_PROCS)
                        if _LARGE_FILE_LOCK.locked() and not _owner_alive and _held_for > 900:
                            logger.warning(
                                f"[{task_id}] 进程内大文件锁疑似泄漏（属主={_own or '未知'}，已持有 "
                                f"{int(_held_for)}s 且无存活 CLI 进程）→ 强制重置后继续")
                            try:
                                _LARGE_FILE_LOCK.release()
                            except Exception as _e:  # noqa: BLE001
                                logger.warning(f"[{task_id}] 大文件锁强制重置时 release 失败（锁可能仍被占用，后续 CLI 会卡在等锁循环）: {type(_e).__name__}: {_e}")
                            _ALOCK_OWNER.update(task_id=None, since=0)
                            continue
                        # 等锁期间把跨进程锁还回去，别占着别人的路
                        if _xlock_held:
                            _release_build_lock_file(task_id)
                            _xlock_held = False
                        waited = int(time.time() - queue_start)
                        if waited % 5 == 0 and waited > 0:
                            _wmsg = (f"排队等待执行权限... 已等待 {waited}s"
                                     f"（大文件 {file_size_mb:.1f}MB）")
                            _write_status(task_id, "queued", 0, _wmsg)
                            # ★ 碰撞体任务 _write_status 是 no-op（DB-only）⇒ 这里必须同步落库，
                            #   否则用户在转换记录页看不到"在等锁"。
                            asyncio.create_task(_upsert_db_record(task_id, "queued", 0, _wmsg))
                        continue
                else:
                    if not _x_announced:
                        _x_announced = True
                        _write_status(task_id, "queued", 0, "排队等待中（另一模型正在转换，全机同一时间只执行一个）")
                        asyncio.create_task(_upsert_db_record(
                            task_id, "queued", 0, "排队等待中（全机同一时间只执行一个转换）"))
                    await asyncio.sleep(1.0)
            _CANCELLED_TASKS.discard(task_id)
            _write_status(task_id, "running", 30, "已获得执行权限，开始转换...")

        # ★ 官方一致性路由 + 用户决策(2026-10-17)：
        #   单文件须整包下载+解码才首帧（大模型冻结数秒~数十秒），LOD 让引擎先取最粗层(≤1MB)即首帧。
        #   —— 统一规则（单传/批量/转换页所有入口一致）：
        #     · 文件 ≥ 30MB：一律建造分级 LOD（不受 scale_split_enabled 开关影响，强制）；
        #     · 文件 < 30MB：维持单级流式（仅当 scale_split_enabled 开 且 点数≥阈值 才 LOD，默认关→单级）。
        #   注：历史注释「批量(auto_lod=False)跳过 LOD」已过时——当前所有调用点 auto_lod 均为 True。
        _lod_cfg = await _load_lod_convert_config()
        _file_mb = input_path.stat().st_size / (1024 * 1024)
        _force_lod_by_size = _file_mb >= 30  # 与 auto_convert.MIN_LOD_BYTES(30MB) 保持一致
        # ≥30MB 强制 LOD（不受 auto_lod 开关影响）；<30MB 才看 scale_split_enabled+auto_lod
        _enable_lod = _force_lod_by_size or (bool(_lod_cfg.get("scale_split_enabled")) and auto_lod)
        if _enable_lod and src_ext in (".ply", ".spz", ".compressed.ply"):
            _splats = _probe_ply_splats(input_path)
            _min_lod = int(_lod_cfg.get("min_lod_splats") or 1_000_000)
            _splats_disp = f"{_splats:,}" if _splats is not None else "未知"
            if _force_lod_by_size or (_splats is not None and _splats >= _min_lod):
                _write_status(
                    task_id, "running", 10,
                    f"源 {_splats_disp} 点 / {_file_mb:.1f}MB"
                    + (" ≥30MB 强制" if _force_lod_by_size else f" ≥ 分级阈值 {_min_lod:,}")
                    + "，改走分级 LOD ...",
                )
                await _auto_convert_to_lod(
                    task_id, input_path, temp_dir, file_name, src_ext, model_id or "", _lod_cfg,
                    # 大文件串行开启时调用方已持有 _LARGE_FILE_LOCK，跳过重复加锁防死锁
                    _skip_global_lock=bool(_is_large and _LARGE_FILE_SERIALIZE),
                )
                return
        elif _enable_lod and src_ext in (".sog", ".splat", ".ksplat", ".lcc"):
            # ★ 已压缩源直接建造分级 LOD（两步归一化）；≥30MB 强制，<30MB 仅 scale_split_enabled 开时
            _write_status(
                task_id, "running", 10,
                f"已压缩源(SOG/SPZ系) {_file_mb:.1f}MB"
                + (" ≥30MB 强制" if _force_lod_by_size else "，单传自检")
                + " 直接建造分级 LOD（两步：解码→tag-lod 组装）...",
            )
            await _auto_convert_to_lod(
                task_id, input_path, temp_dir, file_name, src_ext, model_id or "", _lod_cfg,
                _skip_global_lock=bool(_is_large and _LARGE_FILE_SERIALIZE),
            )
            return

        meta_path = temp_dir / "meta.json"
        _write_status(task_id, "running", 30, "正在生成流式渲染纹理 (meta.json + .webp)...")

        # ★ 优先尝试 Node.js 服务（开源 @playcanvas/splat-transform，GPU 加速）
        # 这是推荐的开源路径；本地 CLI 仅作为 Node 不可用时的兜底。
        node_ok = await _run_node_auto_convert(task_id, source_for_meta, meta_path)

        if not node_ok:
            tool = shutil.which("splat-transform.cmd") or shutil.which("splat-transform")
            if not tool:
                _write_status(task_id, "failed", 0,
                              "转换失败：Node 转换服务与本地 splat-transform 均不可用。"
                              "请启动 services/splat-convert-service（node src/index.js）"
                              "或全局安装 @playcanvas/splat-transform CLI。")
                return
            cli_success = await _run_cli_fallback(task_id, tool, source_for_meta, temp_dir, meta_path, file_size_mb)
            if not cli_success:
                return

        has_meta = meta_path.exists()
        # 收集生成的 .webp 文件
        webp_files = list(temp_dir.glob("*.webp"))

        # 验证 meta.json 内容完整性
        meta_valid = False
        meta_error = ""
        if has_meta:
            try:
                meta_data = json.loads(meta_path.read_text(encoding='utf-8'))
                meta_count = meta_data.get('count', 0)
                if meta_count <= 0:
                    meta_error = "meta.json count <= 0"
                else:
                    # 检查所有 files 字段引用的文件是否存在
                    missing = []
                    for key in ['means', 'quats', 'scales', 'sh0', 'shN', 'opacity']:
                        item = meta_data.get(key, {})
                        if isinstance(item, dict) and 'files' in item:
                            for f in item['files']:
                                if not (temp_dir / f).exists():
                                    missing.append(f)
                    if missing:
                        meta_error = f"meta.json 引用缺失文件: {missing[:5]}"
                    else:
                        meta_valid = True
            except json.JSONDecodeError as e:
                meta_error = f"meta.json JSON 解析失败: {e}"
            except Exception as e:
                meta_error = f"meta.json 验证异常: {e}"

        if has_meta and webp_files and meta_valid:
            total_size = sum(f.stat().st_size for f in webp_files) / (1024 * 1024)
            # ★ ★ ★ 先标记成功再执行 DB 操作，防止 DB 异常覆盖成功状态 ★ ★ ★
            # 先写 status.json 为 completed（记录转换成功的物理证据）
            success_msg = f"自动转换完成: meta.json + {len(webp_files)} 个webp纹理 ({total_size:.1f}MB)"
            _write_status(task_id, "completed", 100, success_msg,
                          output_path=str(meta_path),
                          file_name=file_name,
                          file_size=f"{total_size:.1f}MB",
                          format="streaming",
                          output_files=_scan_output_files(task_id)["output_files"],
                          task_dir=str((OUTPUT_DIR / task_id).absolute()))

            # ★ DB 写入失败不影响转换结果，只记日志 ★
            try:
                async with async_session_maker() as db:
                    ct = ConvertTask(
                        file_name=file_name,
                        source_format=src_ext.lstrip("."),
                        target_format="streaming",
                        file_size=f"{total_size:.1f}MB",
                        status="completed",
                        progress=100,
                        message=success_msg,
                        output_path=str(meta_path),
                        quality="standard",
                        task_id=task_id,
                    )
                    db.add(ct)
                    await db.commit()

                    # 如果提供了 model_id，同步更新 models_3d 的 stream_url
                    if model_id:
                        try:
                            from app.models.model import Model3D
                            from sqlalchemy import select
                            result = await db.execute(select(Model3D).where(Model3D.id == model_id))
                            mdl = result.scalar_one_or_none()
                            if mdl:
                                relative = str(meta_path.relative_to(MODELS_DIR)).replace("\\", "/")
                                stream_url = f"/static-models/{relative}"
                                mdl.stream_url = stream_url
                                _reset_stale_camera(mdl)  # ★ 重生成单级流式内容 → 清过期镜头
                                # ★ 方案A：转换完成后用 json+webp 流式包真实大小覆盖 file_size，
                                # 源文件大小（如原始 PLY 的 2.2GB）存入 metadata_json.source_file_size，
                                # 避免前端/列表把源格式大小误当成流式包大小显示。
                                pkg_bytes = meta_path.stat().st_size + sum(f.stat().st_size for f in webp_files)
                                src_meta = mdl.metadata_json or {}
                                if not src_meta.get("source_file_size"):
                                    src_meta["source_file_size"] = mdl.file_size
                                src_meta["streaming_package_size"] = pkg_bytes
                                mdl.metadata_json = src_meta
                                mdl.file_size = pkg_bytes
                                await db.commit()
                                logger.info(
                                    f"[{task_id}] 已更新模型 {model_id} stream_url -> {stream_url}, "
                                    f"file_size -> {pkg_bytes}B (流式包), "
                                    f"source_file_size={src_meta.get('source_file_size')}B"
                                )
                        except Exception as e:
                            logger.warning(f"[{task_id}] 更新模型 stream_url/file_size 失败: {e}")
            except Exception as e:
                logger.warning(f"[{task_id}] 写入 DB 失败（转换已成功）: {e}")

            # 删除输入文件（续传场景保留 keep_input=True）
            try:
                if input_path.exists() and not keep_input:
                    input_path.unlink()
            except Exception:
                pass
        else:
            reason = "未知错误"
            if not has_meta:
                reason = "未生成 meta.json"
            elif not meta_valid:
                reason = meta_error or "meta.json 验证失败"
            elif not webp_files:
                reason = "未生成 .webp 纹理"
            _write_status(task_id, "failed", 0, f"自动转换失败：{reason}")
            # ★ 同步更新 DB（确保 history 能查到）
            asyncio.create_task(_upsert_db_record(
                task_id, "failed", 0, f"自动转换失败：{reason}",
                file_name=file_name,
                source_format=src_ext.lstrip("."),
                target_format="streaming",
            ))

    except Exception as e:
        logger.exception(f"[{task_id}] 后台自动转换异常: {e}")
        _write_status(task_id, "failed", 0, str(e)[:2000])
        async with async_session_maker() as db:
            ct = ConvertTask(
                file_name=file_name,
                source_format=src_ext.lstrip("."),
                    target_format="streaming",
                    file_size=f"{file_size_mb}MB",
                    status="failed",
                progress=0,
                message=str(e)[:2000],
                output_path="",
                quality="standard",
                task_id=task_id,
            )
            db.add(ct)
            await db.commit()
    finally:
        # 大文件串行锁释放（所有退出路径都要释放，避免死锁后续转换）
        # ★ 2026-10-18 属主校验：只释放自己确实持有过的锁（防误释放他人锁 ⇒ 真并发）。
        # ★ 2026-10-30 P0 修复：原来这里还要求 `_is_large`，但**加锁是无条件的** ⇒
        #   非大文件 CLI 跑完不释放 ⇒ 后续所有 CLI 调用永久卡在等锁循环（本次丽水莲都实锤）。
        #   现在只按「自己是否真的持有过」判断。
        if _alock_held and _LARGE_FILE_LOCK.locked():
            try:
                _LARGE_FILE_LOCK.release()
                _ALOCK_OWNER.update(task_id=None, since=0)
            except Exception as _e:  # noqa: BLE001
                logger.warning(f"[{task_id}] 退出时释放进程内大文件锁失败（后续转换可能被误判为仍在占用）: {type(_e).__name__}: {_e}")
        if _xlock_held:
            _release_build_lock_file(task_id)
        # 进程句柄注销 + 取消标记清理（无论成功/失败/超时/取消，都清理注册表）
        _unregister_proc(task_id)
        _CANCELLED_TASKS.discard(task_id)


# ==================== 转换子函数（从 _run_background_auto_convert 抽取，行为不变）====================

async def _run_node_auto_convert(task_id: str, source_for_meta: Path, meta_path: Path) -> bool:
    """通过 Node.js 服务执行流式转换。返回 True=成功生成 meta.json+webp。"""
    try:
        healthy = await node_check()
        if healthy:
            logger.info(f"[{task_id}] Node.js服务可用，通过HTTP调用进行流式转换")
            await convert_auto(str(source_for_meta), str(meta_path))
            has_meta = meta_path.exists()
            webp_files = list(meta_path.parent.glob("*.webp"))
            if has_meta and webp_files:
                _write_status(task_id, "running", 70, "Node.js转换完成，写入数据库...")
                return True
            else:
                logger.warning(f"[{task_id}] Node.js返回成功但文件未生成，回退CLI")
    except Exception as e:
        logger.warning(f"[{task_id}] Node.js服务不可用，回退CLI: {e}")
    return False


async def _run_cli_fallback(
    task_id: str,
    tool: str,
    source_for_meta: Path,
    temp_dir: Path,
    meta_path: Path,
    file_size_mb: float,
) -> bool:
    """本地 splat-transform CLI 回退（含看门狗/超时/GPU降级）。返回 True=成功。"""
    for cli_attempt in range(2):
        is_gpu = (cli_attempt == 0)
        # ★ 2026-10-08 修正：_check_gpu_available 仅认 CUDA(nvidia-smi)，会误判 Intel/AMD 核显机器
        #   「无 GPU」→ 强制 CPU → 撞本机病态慢的 CPU SOG 编码（cat-new 206K 点 5min+ 零输出被看门狗杀）。
        #   改为默认尝试 GPU（省略 -g 让官方 CLI 自动选核显），仅 GPU 真报错时由下方 except/returncode 分支降级 CPU。
        if is_gpu and os.environ.get("SPLAT_FORCE_CPU") == "1":
            logger.info(f"[{task_id}] SPLAT_FORCE_CPU=1，跳过 GPU 尝试直接走 CPU")
            continue
        mode_label = "GPU" if is_gpu else "CPU"
        _write_status(task_id, "running", 30, f"正在生成流式渲染纹理 ({mode_label}模式)...")

        args = [tool]
        if is_gpu:
            # ★ 显式指定适配器 0（本机 Intel Iris Xe，官方 --list-gpus 索引 0）。
            #   省略 -g 让官方自动选卡在本机会误选失败→回退 CPU 慢路径，故显式指定。
            args += ['-g', _resolve_gpu_mode()]
        else:
            args += ['-g', 'cpu']
        args += [str(source_for_meta), str(meta_path), '-w', '-i', '1']

        import threading
        import subprocess as sp
        stop_monitor = threading.Event()
        monitor_start = time.time()
        prev_out_size = 0
        last_growth_time = monitor_start
        proc_holder: dict = {}
        STALL_TIMEOUT = 600  # 默认 10 分钟
        input_size = source_for_meta.stat().st_size
        # ★ 动态超时：大文件需要更长时间（78MB SOG CPU 转换可能需 30-60min）
        #   基准：10MB→10min, 每增加 10MB +5min，上限 90min
        input_size_mb = input_size / (1024 * 1024)
        if input_size_mb > _LARGE_FILE_THRESHOLD_MB:
            STALL_TIMEOUT = int(600 + (input_size_mb - _LARGE_FILE_THRESHOLD_MB) * 30)
            STALL_TIMEOUT = min(STALL_TIMEOUT, 5400)  # 上限 90 分钟
            logger.info(f"[{task_id}] 大文件 {input_size_mb:.1f}MB，看门狗超时调整为 {STALL_TIMEOUT//60}分钟")
        stalled = {"flag": False}

        def _total_output_size():
            # ★ 递归统计全部产物（含 0_0/ 等 LOD 分块子目录）。
            #   教训 2026-10-07：只统计顶层文件时，splat-transform 写入 0_0/ 子目录的
            #   webp 瓦片对监控不可见 → 顶层大小恒定 → 被误判"卡死"杀掉健康任务。
            # ★ 排除 input.* 源文件：源文件是静态输入，计入体积会让 vol_pct 一开局就≈85%
            #   （用户看到的"80%"假象），且会让 stall 基线失真。
            total = 0
            try:
                for root, _dirs, files in os.walk(temp_dir):
                    for name in files:
                        if name.startswith("input."):
                            continue
                        try:
                            total += os.stat(os.path.join(root, name)).st_size
                        except OSError:
                            pass
            except Exception:
                pass
            return total

        def monitor_progress():
            nonlocal prev_out_size, last_growth_time
            while not stop_monitor.is_set():
                now = time.time()
                elapsed = int(now - monitor_start)
                elapsed_str = f"{elapsed//60}分{elapsed%60}秒" if elapsed >= 60 else f"{elapsed}秒"
                cur_out = _total_output_size()
                scan = _scan_output_files(task_id)
                file_pct = scan["progress_by_files"]
                ratio = cur_out / max(1, input_size)
                vol_pct = min(30 + int(ratio * 50), 85)
                pct = max(file_pct, vol_pct)
                if cur_out > prev_out_size + 1024:
                    prev_out_size = cur_out
                    last_growth_time = now
                    _write_status(task_id, "running", pct,
                                  f"生成流式纹理中 ({pct}%)... 输出: {cur_out // 1024}KB"
                                  + (f"，已生成 {scan['generated_count']}/{scan['expected_count']} 文件" if scan['expected_count'] else ""))
                else:
                    if task_id in _PAUSED_TASKS:
                        last_growth_time = now
                        _write_status(task_id, "paused", 0, "已暂停（进程挂起，等待恢复）")
                        stop_monitor.wait(5)
                        continue
                    idle = int(now - last_growth_time)
                    # ★ CPU 模式不会增量落盘（官方 CPU 编码在【末尾】一次性写出全部产物），
                    #   用「文件体积增长」判定卡死会误杀正在正常计算的健康任务
                    #   （1b84873b 死因：跑满 STALL_TIMEOUT 被判无进展杀掉）。
                    #   故 CPU 模式改用总超时作为卡死上限；GPU 模式会渐进写盘，
                    #   保留原 STALL_TIMEOUT 的灵敏判定。
                    stall_limit = STALL_TIMEOUT if is_gpu else TOTAL_TIMEOUT
                    if idle >= stall_limit:
                        stalled["flag"] = True
                        _write_status(task_id, "running", 30,
                                      f"转换疑似卡死(已 {idle//60} 分钟无输出进展)，正在终止 ({mode_label})...")
                        p = proc_holder.get("proc")
                        if p and p.poll() is None:
                            try:
                                _kill_tree(p)
                            except Exception:
                                pass
                        stop_monitor.set()
                        return
                    elif idle > 30:
                        _write_status(task_id, "running", pct,
                                      f"正在生成流式渲染纹理 ({mode_label})... 已等待 {idle}秒 [{elapsed_str}]")
                    else:
                        _write_status(task_id, "running", pct,
                                      f"正在生成流式渲染纹理 ({mode_label})... [{elapsed_str}]")
                stop_monitor.wait(5)

        # ★ 总超时动态化：大文件 CPU 转换（80MB PLY 可达 30-60min）不应被 60min 硬顶误杀；
        #   小文件维持 60min；大文件给 120min。
        # ⚠ 必须在 monitor_thread 启动【之前】赋值：监控线程的 stall_limit 闭包会引用它，
        #   若在线程已运行后才赋值，可能出现 UnboundLocalError 致守护线程静默死亡（再无 keep-alive）。
        TOTAL_TIMEOUT = 3600 if input_size_mb <= _LARGE_FILE_THRESHOLD_MB else 7200

        monitor_thread = threading.Thread(target=monitor_progress, daemon=True)
        monitor_thread.start()

        def run_cli():
            p = sp.Popen(args, stdout=sp.PIPE, stderr=sp.PIPE)
            proc_holder["proc"] = p
            _register_proc(task_id, p)  # ★ 注册到全局表，供前端「停止」按钮使用
            try:
                stdout_b, stderr_b = p.communicate(timeout=TOTAL_TIMEOUT)
            except sp.TimeoutExpired:
                _kill_tree(p)
                stdout_b, stderr_b = p.communicate()
                raise
            return p, stdout_b, stderr_b

        try:
            loop = asyncio.get_running_loop()
            proc, stdout, stderr = await asyncio.wait_for(
                loop.run_in_executor(_conversion_pool, run_cli),
                timeout=TOTAL_TIMEOUT + 100,
            )
        except asyncio.TimeoutError:
            stop_monitor.set()
            monitor_thread.join(timeout=3)
            _write_status(task_id, "failed", 30,
                          f"流式纹理生成超时（>{TOTAL_TIMEOUT // 60}分钟）({mode_label})")
            return False
        except Exception as e:
            stop_monitor.set()
            monitor_thread.join(timeout=3)
            err_text = str(e)[:2000]
            if is_gpu and not stalled["flag"]:
                logger.warning(f"[{task_id}] GPU模式失败，降级CPU重试: {err_text[:200]}")
                continue
            else:
                _write_status(task_id, "failed", 30, f"流式纹理生成失败 ({mode_label}: {err_text})")
                return False
        finally:
            stop_monitor.set()
            monitor_thread.join(timeout=3)

        if stalled["flag"]:
            _stall_min = (STALL_TIMEOUT if is_gpu else TOTAL_TIMEOUT) // 60
            _write_status(task_id, "failed", 0,
                          f"转换卡死已终止（超过 {_stall_min} 分钟无进展），请尝试更小文件或检查源文件完整性")
            return False

        if proc.returncode == 0:
            return True
        else:
            err_text = ((stderr or stdout or b'').decode('utf-8', errors='replace'))[:2000]
            if is_gpu:
                logger.warning(f"[{task_id}] GPU模式失败 (exit={proc.returncode})，降级CPU重试: {err_text[:200]}")
                continue
            else:
                oom_codes = (3221225786, 0xC0000006, -1073741819)
                if proc.returncode in oom_codes or 'C0000006' in err_text:
                    fail_msg = (
                        f"内存不足（OOM）：文件 {input_size_mb:.1f}MB 过大，"
                        f"splat-transform 解码需要约 {int(input_size_mb*4)}-{int(input_size_mb*10)}MB 内存。"
                        f"建议：①使用 GPU 模式（需 NVIDIA 显卡）②减小源文件 ③增加系统内存"
                    )
                else:
                    fail_msg = f"流式纹理生成失败 ({mode_label} exit={proc.returncode}: {err_text})"
                _write_status(task_id, "failed", 30, fail_msg)
                return False
    return False


# ==================== 建造过程（多层级LOD生成）====================

def _probe_ply_splats(ply_path: Path):
    """从 PLY ASCII 头部解析顶点数（element vertex N），不加载整个大文件"""
    try:
        with open(ply_path, "rb") as f:
            head = f.read(65536)
        m = re.search(rb"element\s+vertex\s+(\d+)", head)
        return int(m.group(1)) if m else None
    except Exception as e:
        logger.warning(f"解析 PLY 头部失败 {ply_path}: {e}")
        return None


# 探测一次后缓存，避免每次转换都 spawn --version
_SPLAT_CLI_CACHE: dict = {}


def _parse_cli_version(text: str) -> tuple:
    """从 `splat-transform --version` 输出中提取版本号元组，用于按版本选优。"""
    import re as _re
    m = _re.search(r"(\d+)\.(\d+)\.(\d+)", text or "")
    return tuple(int(x) for x in m.groups()) if m else (0, 0, 0)


def _splat_transform_cmd() -> list:
    """
    splat-transform 调用命令（★ 2026-10-07 修订：只用官方最新版，按版本号自动选优）

    候选来源：
      ① PATH 全局 CLI（本项目已升级为 **官方 3.10.0**）
      ② 仓库根 node_modules 内的 CLI（保留作兜底）

    取两者中**版本号更高**者，保证 LOD(lod-meta.json) 输出走的是最新官方实现。

    ⚠ 教训：旧实现写死「优先仓库内 3.2.0、回退全局」，并注释称全局是 2.4.0
    ——该注释早已过期（全局现已升级为官方 3.10.0）。写死优先级 + 过期注释 = 实际跑在
    旧版本上却不自知。改为按实际版本号比较，后续升级依赖无需再改代码。
    """
    if _SPLAT_CLI_CACHE.get("cmd"):
        return list(_SPLAT_CLI_CACHE["cmd"])

    import subprocess as _sp
    local_cli = (
        PROJECT_ROOT / "node_modules" / "@playcanvas" / "splat-transform" / "bin" / "cli.mjs"
    )
    candidates = []

    # ① 仓库内 CLI：直接读 package.json，免起进程
    if local_cli.exists():
        try:
            pkg = json.loads(
                (local_cli.parent.parent / "package.json").read_text(encoding="utf-8")
            )
            candidates.append((_parse_cli_version(pkg.get("version", "")), ["node", str(local_cli)]))
        except Exception:
            candidates.append(((0, 0, 0), ["node", str(local_cli)]))

    # ② 全局 CLI：首次调用时探测版本
    global_tool = shutil.which("splat-transform.cmd") or shutil.which("splat-transform")
    if global_tool:
        try:
            r = _sp.run([global_tool, "--version"], capture_output=True, text=True, timeout=30)
            candidates.append((_parse_cli_version(r.stdout or r.stderr), [global_tool]))
        except Exception:
            candidates.append(((0, 0, 0), [global_tool]))

    if not candidates:
        return ["splat-transform"]  # 原行为：交给系统 PATH 解析

    candidates.sort(key=lambda x: x[0], reverse=True)
    ver, cmd = candidates[0]
    _SPLAT_CLI_CACHE["cmd"] = cmd
    logger.info(f"[splat-transform] 选用官方 v{'.'.join(map(str, ver))} → {cmd}")
    return cmd


# ==================== 设备选择（GPU/CPU）唯一真源 ====================
# 与 Node 服务 services/splat-convert-service/src/services/splat-service.js:resolveGpuAdapter
# 保持同一策略，避免 Python 侧与 Node 侧各自为政。
_SPLAT_GPU_CACHE: str | None = None


def _resolve_gpu_mode() -> str:
    """返回官方 -g 的取值：「适配器索引」或 'cpu'。

    严格按官方：CLI 的 -g 签名限定为「适配器索引 | 'cpu'」，**不存在 'auto'**；且本机实测
    省略 -g 让官方自动选卡会失败。故自行调用官方 --list-gpus 枚举适配器，跳过软件渲染器
    （Microsoft Basic Render Driver / WARP / SwiftShader / llvmpipe——比 CPU 还慢），
    返回第一块硬件卡的索引；无硬件卡或探测失败 → 'cpu'。

    ⚠ LOD 与 SOG 均【不是】官方 GPU-only 特性（官方 GPU-only 仅 --filter-cluster /
      --filter-floaters / .voxel.json 三类），因此 CPU 始终是一条官方支持的可用路径。
    """
    global _SPLAT_GPU_CACHE
    if _SPLAT_GPU_CACHE:
        return _SPLAT_GPU_CACHE
    if os.environ.get("SPLAT_FORCE_CPU") == "1":
        _SPLAT_GPU_CACHE = "cpu"
        return _SPLAT_GPU_CACHE
    env_gpu = os.environ.get("SPLAT_GPU")
    if env_gpu:
        _SPLAT_GPU_CACHE = env_gpu
        return _SPLAT_GPU_CACHE

    _sw_re = re.compile(
        r"microsoft basic render|warp|swiftshader|llvmpipe|softwarerasterizer|软件", re.I
    )
    try:
        import subprocess as _sp
        args = _splat_transform_cmd() + ["--list-gpus"]
        r = _sp.run(args, capture_output=True, text=True, timeout=30)
        for line in (r.stdout or "").splitlines():
            m = re.match(r"\[(\d+)\]\s*(.+)", line)
            if m and not _sw_re.search(m.group(2)):
                _SPLAT_GPU_CACHE = m.group(1)
                logger.info(
                    f"[splat-transform] 探测到硬件 GPU 适配器 [{m.group(1)}] "
                    f"{m.group(2).strip()} → 使用 GPU 编码"
                )
                return _SPLAT_GPU_CACHE
        _SPLAT_GPU_CACHE = "cpu"
        logger.info("[splat-transform] 未探测到硬件 GPU 适配器（仅软件渲染器）→ 走 CPU")
    except Exception as e:  # noqa: BLE001  探测失败必须降级而非中断转换
        _SPLAT_GPU_CACHE = "cpu"
        logger.warning(f"[splat-transform] GPU 探测失败 → 走 CPU: {e}")
    return _SPLAT_GPU_CACHE


# 配置读取失败时的兜底值（与 settings.BUILTIN_LOD_CONVERT_DEFAULTS 保持一致）
# ⚠ 注意：except 分支内不要再 import settings —— 若该模块本身不可用会二次抛错，
#    反而把本可正常进行的转换任务中断掉，兜底就失去意义了。
# ══════════ 高斯规模档位表（#62，2026-11-03）══════════
# 依据官方实现：
#   binSize = chunkCount*1024（每块高斯数）；split 条件 = count>binSize 或 (最大边>extent 且 count>binMin)；
#   每块纹理尺寸 = calcTextureSize(该块点数)（ceil√n × ceil(n/width)）**随块内点数自适应**。
# ⇒ 分块只影响「块数 / 每块 GPU 工作量 / 文件数 / 流式粒度」，**不改变点集与纹理精度（画质不变）**。
# 因此按「每块 ≤ ~10~22 万点」定档，目标是：单次 GPU 栅格化足够短（本机 TdrDelay=20s），
# 块数控制在 ~10~460 之间（文件数可控）。超过 1 亿点走兜底档。
# ==================== LOD 分块规格（2026-11-04：官方默认 / 实测成本 / 本机 TDR 三方对齐） ====================
# 【1】官方默认（splat-transform 3.10.0 --help，官方标准）：
#     --lod-chunk-count 512 (K/块)   --lod-chunk-extent 16 (m)   --lod-chunk-min 8 (K)
#     规则：某块「点数 > chunk-count」或「宽度 > chunk-extent 且点数 > chunk-min」时继续切。
#     官方文档示例甚至用 1024K/32m「提升性能」⇒ 官方口径是**块越少越好**（512K 起）。
#     若按官方 512K：1000万点(4档共1900万) ⇒ 约 36 块；3000万 ⇒ 约 110 块。
# 【2】本机实测成本（冰河期同一模型两轮对照）：
#     64K/2m ⇒ 760 块、k-means 中位 12.2s/块、整轮 11391s、产物 1639MiB（跑完）
#     96K/4m ⇒ 522 块、k-means 中位 32.7s/块（40 分钟挂）
#     ⇒ 单块耗时随 K **超线性**增长：t(K) ≈ 5.0e-4 · K^2.43 秒（K=千点）。
#       因此「块越大越省时间」不成立：总耗时 ≈ (总点数/K)·t(K) ∝ K^1.43，调大 K 反而更慢，
#       且单块 GPU 时间变长必然撞 TDR。体积 ≈ 块数 × 2.16MiB（54% 是每块一份的 SH 调色板），
#       即「块越少体积越小」。⇒ 本机是「耗时↓ ⇄ 体积↑」的取舍，64K 同时是 TDR 安全点与
#       总耗时最优点（代价：产物比官方 512K 大 ~8 倍的块数开销）。
# 【3】本机 TDR 预算：TdrDelay=20s，单块 GPU 提交留 40% 余量 ⇒ 预算 12s/块。
#     由 t(K) ≤ 12s 反解 K ≈ 63 ⇒ 取整 64K。**这个 64 是算出来的，不是拍的**。
# 【4】换到能跑官方 512K 的 GPU（单块 <12s）后，本函数自动回到 512K：
#     1000万 ⇒ 约 36 块 / 78MiB（vs 64K 的 290 块 / 626MiB），时间同为分钟级。
LOD_OFFICIAL_CHUNK_K = 512        # 官方默认 --lod-chunk-count（K/块）
LOD_OFFICIAL_EXTENT = 16          # 官方默认 --lod-chunk-extent（m）
LOD_CHUNK_TIME_A = 5.0e-4         # 实测拟合：t(K) = A·K^P（秒；K=千点）
LOD_CHUNK_TIME_P = 2.43
LOD_MIB_PER_CHUNK = 2.16          # 实测：每块产物 MiB
LOD_RATIO_SUM = 1.9               # [1.0, 0.6, 0.25, 0.05] 之和；改 lod_ratios 需同步
LOD_TDR_BUDGET_SEC = float(os.environ.get("LOD_TDR_BUDGET_SEC", "12"))  # 单块 GPU 预算（秒）

# ★ 2026-11-04（用户诉求：面板加「档位模板」页签，二选一，默认 safe）
#   safe     = 本机稳定 / 自动降档（64K / 2m / 8K）：本机 Intel 核显实测唯一跑通的档
#   official = 质量优先 / 官方默认（512K / 16m / 8K）：块少、体积小，但单块需好 GPU
LOD_CHUNK_PROFILES = {
    "safe": (64, 2, 8),
    "official": (512, 16, 8),
}

# 点数 → 档位名（仅展示用；K 由 auto_chunk_k 从 TDR 预算反解）
# 用「区间」命名：2999.8 万落在「2000万~3000万」，不会像旧版显示成上限"5000万档"
LOD_SCALE_TIERS = [
    (1_000_000, "≤100万"), (3_000_000, "100万~300万"), (5_000_000, "300万~500万"),
    (8_000_000, "500万~800万"), (10_000_000, "800万~1000万"), (20_000_000, "1000万~2000万"),
    (30_000_000, "2000万~3000万"), (50_000_000, "3000万~5000万"), (80_000_000, "5000万~8000万"),
    (100_000_000, "8000万~1亿"), (300_000_000, "1亿~3亿"), (1_000_000_000, "3亿~10亿"),
]


def chunk_encode_sec(k: float) -> float:
    """单块 GPU 栅格化耗时（秒）——实测拟合 t(K)=A·K^2.43，K 为千点。"""
    return LOD_CHUNK_TIME_A * (max(1.0, float(k)) ** LOD_CHUNK_TIME_P)


def auto_chunk_k(total_splats: int = 0) -> int:
    """自动档每块 K：先按 TDR 预算反解单块上限，再不超过官方默认 512K。

    LOD_CHUNK_K 可人工覆盖（确定 GPU 更强时）。只影响切块粒度，**不影响画质**。
    """
    try:
        _ov = int(os.environ.get("LOD_CHUNK_K", "0") or 0)
    except Exception:  # noqa: BLE001
        _ov = 0
    if _ov > 0:
        return _ov
    kmax = (LOD_TDR_BUDGET_SEC / LOD_CHUNK_TIME_A) ** (1.0 / LOD_CHUNK_TIME_P)
    kmax = min(float(LOD_OFFICIAL_CHUNK_K), kmax)
    return int(max(16, round(kmax / 8.0) * 8))     # 取整到 8K 一档


def lod_plan(total_splats: int, chunk_k: int | None = None) -> dict:
    """按实测成本模型估算「块数 / 单块耗时 / 总耗时 / 体积」，并给出官方 512K 的对照。"""
    k = int(chunk_k or auto_chunk_k(total_splats))
    n = max(0, int(total_splats or 0))
    total_pts = n * LOD_RATIO_SUM
    chunks = max(1, int(round(total_pts / max(1, k * 1024))))
    per_sec = chunk_encode_sec(k)
    off_chunks = max(1, int(round(total_pts / (LOD_OFFICIAL_CHUNK_K * 1024))))
    return {
        "chunk_k": k,
        "total_lod_points": int(total_pts),
        "est_chunks": chunks,
        "chunk_sec": round(per_sec, 1),
        "est_minutes": round(chunks * per_sec / 60, 1),
        "est_mib": round(chunks * LOD_MIB_PER_CHUNK, 0),
        "official_chunk_k": LOD_OFFICIAL_CHUNK_K,
        "official_chunks": off_chunks,
        "tdr_budget_sec": LOD_TDR_BUDGET_SEC,
    }


def gauss_tier_label(total_splats: int, chunk_k: int | None = None) -> str:
    """点数 → 「档位 · 每块 K」短文案（转换记录页自证用）。

    ★ 2026-11-04：K 必须优先用**产物真实值**（lod-meta.json 的 asset.chunkGaussians），
      否则选了官方 512K 档建出来的产品，标签还会写"64K/块"——自证就变成自欺。
    """
    try:
        n = int(total_splats)
    except Exception:
        return ""
    if n <= 0:
        return ""
    _k = int(chunk_k) if chunk_k else auto_chunk_k(n)
    for limit, name in LOD_SCALE_TIERS:
        if n <= limit:
            return f"{name} · {_k}K/块"
    return f"超大档 · {_k}K/块"


# lod-meta.json 解析缓存：path_str → (mtime, info)。转换记录页每几秒轮询 history，
# 不缓存的话每次都要重读 1MB JSON（冰河期 lod-meta.json 764KB）。
_LOD_META_INFO_CACHE: dict = {}


def _lod_meta_info(path) -> dict | None:
    """解析产物 lod-meta.json → 点数/档位/各档分块/实际 K 范围（按 mtime 缓存）。

    只描述产物事实，读不到/异常一律返回 None（调用方留空，不影响列表）。
    """
    try:
        _st = path.stat()
    except OSError:
        return None
    if _st.st_size > 4 * 1024 * 1024:
        return None
    _key = str(path)
    _hit = _LOD_META_INFO_CACHE.get(_key)
    if _hit and _hit[0] == _st.st_mtime:
        return _hit[1]
    try:
        _md = json.loads(path.read_text(encoding="utf-8"))
        _counts = [int(x) for x in (_md.get("counts") or []) if str(x).isdigit()]
        if not _counts:
            return None
        _per: dict = {}
        for _f in (_md.get("filenames") or []):
            _lv = str(_f).split("/")[0].split("_")[0]
            if _lv.isdigit():
                _per[_lv] = _per.get(_lv, 0) + 1
        _chunks = [int(_per.get(str(i), 0)) for i in range(len(_counts))]
        _asset = _md.get("asset") or {}
        try:
            # ★ K 按 1024 计（CLI 的 --lod-chunk-count 64 ⇒ chunkGaussians=65536）；
            #   这是**产物真实值**，可能与面板档位不同（撞 TDR 会自动降档）。
            _real_k = int(_asset.get("chunkGaussians") or 0) // 1024 or None
        except Exception:  # noqa: BLE001
            _real_k = None
        _info = {
            "gaussians": _counts[0],           # 最细层 = 源全量
            "lodLevels": len(_counts),
            "lodLevelCounts": _counts,
            "lodChunkCounts": _chunks,         # 各档实际碎片目录数
            "lodChunkTotal": sum(_chunks),
            # 档位标签用产物真实 K（不是面板/自动档），才能"界面如实自证"
            "chunkTier": gauss_tier_label(_counts[0], _real_k),
        }
        if _real_k:
            _info["lodChunkK"] = _real_k
        try:
            _info["lodChunkExtent"] = _asset.get("chunkExtent")
        except Exception:  # noqa: BLE001
            pass
        _LOD_META_INFO_CACHE[_key] = (_st.st_mtime, _info)
        return _info
    except Exception:  # noqa: BLE001
        return None


_FALLBACK_LOD_CONVERT_DEFAULTS = {
    "version": 1,
    "scale_split_enabled": False,
    "min_lod_splats": 1_000_000,
    # ★ 2026-11-03（#62）默认值定版（与 settings.BUILTIN_LOD_CONVERT_DEFAULTS 同步）：
    #   · chunk_count=512K 是**每块点数上限**占位；实际 auto 档由 auto_chunk_k() 钉 64K
    #     （2026-11-04 实测：本机 96K/192K 均 TDR，64K 稳；K 只影响块数/体积，不影响耗时），
    #     因为官方语义是"每块 K 高斯"——值越大单块越重、越易撞 TDR（本机 TdrDelay=20s）。
    #   · chunk_extent=8m：切得更细 ⇒ 每块更轻。
    #   · keep_intermediates=True：重试/重导只重跑 GPU 组装（代价：每模型多占数 GB~13GB）。
    #   全部只影响切块粒度与复用，不改变点集/纹理分辨率 ⇒ 画质不变。
    "chunk_count": 512,
    "chunk_extent": 8,
    "lod_ratios": [0.05, 0.25, 0.6, 1.0],
    "iterations": 1,
    "timeout_sec": 7200,
    "lod_chunk_min": 8,
    # ★ 2026-11-04：DB 读取失败走兜底时也要按档位模板（否则会退化成 512/8 的"半自动"口径）
    "chunk_profile": "safe",
    "keep_intermediates": False,  # ★ 2026-11-19 默认关闭：转换完成即清理 _lod_tmp（源文件已在上传目录）
    # ★ 2026-10-11 实锤修正：驱动版本与 DEVICE_HUNG 无关（更新驱动后仍 2 连挂）。
    #   真根因 = Windows TDR 默认 2s 掐死 k-means GPU 长计算；根治 = 注册表
    #   TdrDelay/TdrDdiDelay=20 + 重启整机（实录 GPU(auto) 组装 13m13s 一次通过，
    #   见 docs/03-技术文档/LOD转换GPU通道稳定化-闭环复盘-v1.0.md）。
    #   'auto' 会经 --list-gpus 探测到 Iris Xe 并返回索引 0，走 D3D12 快转；
    #   旧默认 'cpu'(WARP 软件渲染) 大模型小时级，仅排障用。
    "gpu_mode": "auto",
    "webp_effort": 4,
    # ★ 2026-11-23：与 settings.BUILTIN_LOD_CONVERT_DEFAULTS 同步——DB 读不到时按「手动 LOD」，
    #   绝不在兜底路径悄悄恢复「每个入库模型都自动建 LOD」的历史行为。
    "auto_lod_on_upload": False,
}


# 最近一次成功加载的动态配置快照：线程池里的同步 CLI 拼装（无事件循环）从这里读，
# 保证「单条转换/CPU 重试/单文件 SOG」与 UI 抽屉的动态参数同源，而不是各自硬编码。
_LOD_CONVERT_CFG_CACHE: dict = {}


def _lod_convert_cfg_sync() -> dict:
    """同步路径读取动态 LOD 配置：优先最近一次 DB 快照，无则内置默认。"""
    return _LOD_CONVERT_CFG_CACHE or dict(_FALLBACK_LOD_CONVERT_DEFAULTS)


async def _load_lod_convert_config() -> dict:
    """读取后台 LOD 转换配置；任何异常都回退内置默认，绝不因配置问题阻断转换"""
    global _LOD_CONVERT_CFG_CACHE
    from app.database import async_session_maker
    try:
        from app.api.v1.settings import _load_lod_convert_defaults

        async with async_session_maker() as db:
            cfg = await _load_lod_convert_defaults(db)
        _LOD_CONVERT_CFG_CACHE = cfg
        return cfg
    except Exception as e:
        logger.warning(f"读取 LOD 转换配置失败，回退内置默认: {e}")
        cfg = dict(_FALLBACK_LOD_CONVERT_DEFAULTS)
        _LOD_CONVERT_CFG_CACHE = cfg
        return cfg


async def _build_single_sog(
    task_id: str,
    model_dir: str,
    file_name: str,
    ply_path: Path,
    timeout_sec: int = 1800,
) -> None:
    """
    单文件 SOG 分支（规模分流用）。

    官方建议：<100万 Gaussian 用单文件 .sog（体积小 → 整体快速加载），
    ≥100万 才生成分级 Streamed SOG；小模型强转多级 LOD 反而被分块索引开销抵消。
    """
    from app.database import async_session_maker
    from app.models.convert_task import ConvertTask
    import subprocess

    out_sog = Path(model_dir) / "model.sog"
    # ★ SH 迭代走动态配置（UI 抽屉「SH 迭代次数」），不再硬编码 1
    lod_cfg = await _load_lod_convert_config()
    sh_iterations = int(lod_cfg.get("iterations") or 1)
    # ★ 设备选择同样走唯一真源 _resolve_gpu_mode()（旧代码此处写死 'cpu'，注释基于
    #   已过时的「本机 WebGPU 不可用」结论）。无硬件 GPU 时会干净回落到 cpu。
    cmd = _splat_transform_cmd() + ["-g", _resolve_gpu_mode(), str(ply_path), str(out_sog), "-i", str(sh_iterations)]
    try:
        _write_status(task_id, "running", 30, "正在生成单文件 SOG ...")
        loop = asyncio.get_running_loop()
        result = await loop.run_in_executor(
            _conversion_pool,
            lambda: subprocess.run(cmd, capture_output=True, text=True, timeout=timeout_sec),
        )
        if result.returncode != 0 or not out_sog.exists():
            err = (result.stderr or result.stdout or "未知错误")[:2000]
            _write_status(
                task_id, "failed", 0,
                f"单文件 SOG 生成失败 (exit={result.returncode}): {err}",
            )
            return

        size_mb = round(out_sog.stat().st_size / (1024 * 1024), 2)
        _write_status(
            task_id, "completed", 100,
            f"单文件 SOG 生成完成（{size_mb}MB，点数低于分级阈值）",
            output_path=str(out_sog),
            file_name=file_name,
            file_size=size_mb,
        )
        async with async_session_maker() as db:
            db.add(ConvertTask(
                file_name=file_name,
                source_format=(ply_path.suffix.lower().lstrip('.') or 'ply'),
                target_format="sog",
                file_size=f"{size_mb}MB",
                status="completed",
                progress=100,
                message="单文件SOG(规模分流)",
                output_path=str(out_sog),
                task_id=task_id,
            ))
            await db.commit()
    except subprocess.TimeoutExpired:
        _write_status(task_id, "failed", 0, f"单文件 SOG 生成超时 (> {timeout_sec // 60} 分钟)")
    except Exception as e:
        logger.exception(f"[{task_id}] 单文件 SOG 生成异常")
        _write_status(task_id, "failed", 0, f"单文件 SOG 异常: {e}")


def _verify_lod_product(meta_path: Path, task_id: str = "", expect_full: int | None = None,
                        ratios: list[float] | None = None) -> list:
    """校验官方 lod-meta 产物是否达到【引擎消费标准】（而非仅"文件都在"）。

    ★ 教训（2026-10-08 实测）：只检查「有没有任一分块目录存在」是不够的 ——
      转换被打断时会写出 0_0/ 与 2_0/ 而缺 1_0/，残缺产物照样能通过校验，
      前端加载却必然白屏/报错。必须按官方声明的 filenames 逐个核对。

    ★ 进一步（2026-10-09）：即使文件齐全，tree/lods 结构损坏仍会让引擎加载失败
      （bound 缺失→包围盒非法；file 索引越界→越界访问）。故按 viewer26 引擎
      GSplatOctree/GSplatOctreeResource 的实际读取路径逐字段校验。

    ★ 点数闸门（2026-11-01，expect_full/ratios 非空时生效）：结构合法 ≠ 清晰度没被砍。
      实锤案例「2026年丽水世界摄影」：组装那次被 1800s 看门狗 kill 后原地重试，发布出来的
      四档点数恰好全是应有值的 25%（14,490,378 → 3,622,594），lodLevels/filenames/tree 全部
      合规、引擎照常加载，但最细档只剩 1/4 高斯 ⇒ 小字/密排细节直接糊掉，且当时无任何校验
      能发现（用户误判为「模型本身采得差」）。故细档必须≈源全量、其余档必须≈细档×比例。
    """
    meta_path = Path(meta_path)
    try:
        data = json.loads(meta_path.read_text(encoding="utf-8"))
    except Exception as e:
        raise RuntimeError(f"lod-meta.json 不可解析: {e}")

    import math as _math

    lod_levels = data.get("lodLevels")
    if not isinstance(lod_levels, int) or lod_levels <= 0:
        raise RuntimeError(f"lod-meta.lodLevels 非法: {lod_levels!r}（引擎据此遍历层级）")

    declared = list(data.get("filenames") or [])
    if not declared:
        raise RuntimeError("lod-meta.json 未声明任何分块文件（filenames 为空）")

    tree = data.get("tree")
    if not isinstance(tree, dict):
        raise RuntimeError("lod-meta.tree 缺失或非法（引擎用它构造 octree 与包围盒）")

    # ② 包围盒：缺失或 NaN 会让 aabb.setMinMax 得到非法值，后续裁剪/排序全崩
    bound = tree.get("bound") or {}
    for key in ("min", "max"):
        vals = bound.get(key)
        if not isinstance(vals, (list, tuple)) or len(vals) != 3:
            raise RuntimeError(f"lod-meta.tree.bound.{key} 缺失或非长度 3 数组: {vals!r}")
        try:
            nums = [float(v) for v in vals]
        except (TypeError, ValueError) as e:
            raise RuntimeError(f"lod-meta.tree.bound.{key} 含非数值: {vals!r} ({e})")
        if not all(_math.isfinite(v) for v in nums):
            raise RuntimeError(f"lod-meta.tree.bound.{key} 含非有限值(NaN/Inf): {vals!r}")

    # ③ 与官方 _extractLeafNodes 同构抽叶子（有 lods 即叶子，否则递归 children）
    leaves: list = []

    def _walk(node) -> None:
        if not isinstance(node, dict):
            return
        if node.get("lods"):
            leaves.append(node)
        elif node.get("children"):
            for child in node["children"]:
                _walk(child)
        # 既无 lods 也无 children：官方同样静默跳过

    _walk(tree)
    if not leaves:
        raise RuntimeError("lod-meta.tree 未抽取出任何叶子节点（无 lods）→ 引擎将渲染空场景")

    problems: list[str] = []
    referenced = set()
    for idx, leaf in enumerate(leaves):
        if not isinstance(leaf.get("bound"), dict):
            problems.append(f"叶子#{idx} 缺少 bound")
        lods = leaf.get("lods") or {}
        for level in range(lod_levels):
            lod = lods.get(str(level))
            if not lod:
                problems.append(f"叶子#{idx} 缺 LOD{level}")
                continue
            f_idx = lod.get("file")
            if not isinstance(f_idx, int) or not (0 <= f_idx < len(declared)):
                problems.append(f"叶子#{idx}·LOD{level} 的 file 索引越界: {f_idx!r}")
                continue
            referenced.add(f_idx)
            cnt = lod.get("count") or 0
            if not isinstance(cnt, int) or cnt <= 0:
                problems.append(f"叶子#{idx}·LOD{level} 的 count 非法: {cnt!r}")
    if problems:
        detail = "；".join(problems[:8]) + ("…" if len(problems) > 8 else "")
        raise RuntimeError(f"lod-meta 结构不符合引擎消费标准（{len(problems)} 处）: {detail}")

    # ④ 被引用的文件必须真实落盘且非空（旧教训：缺某层目录也必须判失败）
    missing = []
    for i, f in enumerate(declared):
        p = meta_path.parent / f
        if not p.exists() or p.stat().st_size <= 0:
            missing.append(f"{f}(索引{i})" + ("【被引用】" if i in referenced else ""))
    if missing:
        raise RuntimeError(
            f"lod-meta 声明 {len(declared)} 个分块，缺失/为空 {len(missing)} 个: {missing}"
            f" —— 产物不完整（转换可能被打断），已按失败处理"
        )

    # ⑤ 点数闸门：逐叶子累加各档实际点数（引擎真正消费的就是这份数）
    per_level = [0] * lod_levels
    for leaf in leaves:
        for level in range(lod_levels):
            lod = (leaf.get("lods") or {}).get(str(level))
            if lod:
                per_level[level] += int(lod.get("count") or 0)

    if expect_full:
        got_full = per_level[0]
        if got_full < int(expect_full * 0.99):
            raise RuntimeError(
                f"LOD 细档点数不足：产物 {got_full:,} < 源全量 {expect_full:,} 的 99%"
                f"（只有 {got_full / max(1, expect_full):.1%}）—— 清晰度被砍，已按失败处理，"
                f"禁止发布（各档实际={per_level}）"
            )
        if ratios:
            for i, r in enumerate(ratios[:lod_levels]):
                want = round(got_full * float(r))
                tol = max(1, int(want * 0.02))
                if abs(per_level[i] - want) > tol:
                    raise RuntimeError(
                        f"LOD 第 {i} 档点数异常：实际 {per_level[i]:,}，应为细档的 {r:g}"
                        f"≈{want:,}（容差 {tol:,}）—— 档位配比被破坏，已按失败处理"
                    )
    _task_log(task_id, f"产物校验通过: lodLevels={lod_levels}, {len(declared)} 个声明分块全部落盘, "
                       f"{len(leaves)} 个叶子节点, 各档点数={per_level}"
                       + (f"（源全量 {expect_full:,}）" if expect_full else ""))
    return declared


def _publish_lod_product(stage_meta: Path, out_dir: Path, task_id: str = "") -> None:
    """把 _lod_tmp 内验证通过的 LOD 产物搬移进模型目录（2026-10-11 原子化）。

    ★ 背景：官方 CLI 渐进写出——组装一开始就会在输出目录写 lod-meta.json 与
      分块目录。此前直接指向模型目录，GPU hang/超时被杀时留下**残缺 lod-meta.json
      覆盖旧可用产物**（实测 13:26 残缺覆盖）。现改为：组装输出到 _lod_tmp →
      _verify_lod_product 逐文件校验 → 本函数搬移。任一时刻失败，模型目录零污染。

    顺序：先搬分块目录（同名整体替换，防新旧混装），最后覆盖 lod-meta.json——
    meta 始终最后落位，指向的永远是已就位的完整分块。
    """
    data = json.loads(stage_meta.read_text(encoding="utf-8"))
    tops: set[str] = set()
    for rel in data.get("filenames") or []:
        top = str(rel).replace("\\", "/").split("/")[0]
        if top and top not in (".", ".."):
            tops.add(top)

    # ★★ 发布前自动留一份可回退的旧产物（2026-11-02，做成机制而非人工快照）
    #   旧实现是 rmtree(旧分块) + 覆盖 lod-meta.json ⇒ 一旦新产物"校验全过但观感/
    #   清晰度反而退化"（本轮丽水的真实情形：结构合法、counts 却是源的 25%），现场
    #   就没有任何退路，只能拿源重烧一轮。现在把上一份整体挪进 _lod_prev/ 并留
    #   RESTORE.txt（含旧 counts 与恢复命令）。只保最近一份，避免盘上越堆越多。
    #   _lod_prev 不在 filenames 声明里 ⇒ 不进体积统计、不被引擎请求，纯运维目录。
    prev_dir = out_dir / "_lod_prev"
    old_meta = out_dir / "lod-meta.json"
    olds = [t for t in sorted(tops) if (out_dir / t).exists()]
    if old_meta.is_file():
        olds.append("lod-meta.json")
    if olds:
        try:
            if prev_dir.exists():
                shutil.rmtree(prev_dir, ignore_errors=True)
            prev_dir.mkdir(parents=True, exist_ok=True)
            _old_counts = None
            try:
                _old_counts = (json.loads(old_meta.read_text(encoding="utf-8")) if old_meta.is_file() else {}).get("counts")
            except Exception:  # noqa: BLE001
                _old_counts = None
            for _nm in olds:
                shutil.move(str(out_dir / _nm), str(prev_dir / _nm))
            (prev_dir / "RESTORE.txt").write_text(
                "发布前自动留档（上一版 LOD 产物）\n"
                f"旧 counts = {_old_counts}\n"
                f"新 counts = {data.get('counts')}\n"
                f"分块 {len([x for x in olds if x != 'lod-meta.json'])} 个 + lod-meta.json\n\n"
                "回退命令（在本模型目录内执行）：\n"
                "  把 _lod_prev/ 下的同名目录与 lod-meta.json 移回本目录覆盖即可。\n",
                encoding="utf-8")
            _task_log(task_id, f"旧产物已留档 _lod_prev/（旧 counts={_old_counts}），"
                               f"新版 counts={data.get('counts')}")
        except Exception as _be:  # noqa: BLE001 —— 留档失败绝不阻断发布，只告警
            logger.warning(f"[publish] 旧产物留档失败（不阻断发布）: {_be}")

    for top in sorted(tops):
        src = stage_meta.parent / top
        dst = out_dir / top
        if src.is_dir():
            if dst.exists():
                shutil.rmtree(dst, ignore_errors=True)
            shutil.move(str(src), str(dst))
        elif src.is_file():
            # 防御：filenames 若出现顶层为文件的形式（当前官方均为目录），同样搬移
            if dst.exists():
                dst.unlink()
            shutil.move(str(src), str(dst))
    shutil.move(str(stage_meta), str(out_dir / "lod-meta.json"))
    _task_log(task_id, f"原子发布完成: {len(tops)} 个分块目录 + lod-meta.json → {out_dir.name}/")
    logger.info(f"[publish] LOD 产物已原子搬移: {len(tops)} 个分块目录 + lod-meta.json → {out_dir.name}")


async def _run_cli_capture(
    args: list, timeout_sec: int, cpu_fallback: bool = True,
    task_id: str = "", stall_sec: int | None = 600,
) -> str:
    """执行官方 splat-transform CLI，返回合并输出；非 0 退出码抛 RuntimeError。

    设计约束（闭环正确性 · 2026-10-11 复盘）：
    ★ 统一入口：所有官方 CLI 调用都经过这里，保证错误处理/超时/编码一致。
    ★ 阻塞调用必须在线程池：proc 等待/读写全在 _once_sync 里，由 _once 用
      loop.run_in_executor(_conversion_pool, ...) 派发。严禁在协程直接 proc.wait()——
      否则事件循环被冻、状态轮询 8s 超时（本会话已踩坑一次，已修）。
    ★ 看门狗（stall）只用于捕获 GPU 卡死（device-hung：进程活着却 0 输出 0 CPU 永不动）：
      仅当本次为 GPU 运行（args 非 -g cpu）且 stall_sec 非 None 时生效。CPU 步骤是
      确定性静默计算（2.5GB PLY 抽稀常 >600s 无日志），不能用「无输出」判卡死，否则会
      误杀合法长任务——这正是上一版的隐藏缺陷。args 显式 -g cpu → stall 自动置 None，
      只受 timeout_sec 兜底；调用方也可显式 stall_sec=None 关闭看门狗。
    ★ 看门狗独立线程：_watchdog 只负责「判定并 tree-kill」并打标记；_once_sync 主体
      只 proc.wait() 阻塞到结束（被 kill 后 wait 返回）。二者解耦，消除 5s 轮询重入竞态。
    ★ 看门狗 kill 不抛异常、改为返回哨兵 returncode（-999=stall / -998=timeout），
      与下方「GPU 重试 → CPU 兜底」逻辑自然串联：GPU 真卡死时也能走兜底，而非直接失败。
    ★ GPU 兜底：本机 Intel 核显偶发 DEVICE_HUNG，适配器约 20-30s 自恢复 → 等后重试
      一次 GPU，仍失败才把 -g 替换为 cpu 重试。LOD/SOG 均非官方 GPU-only 特性，CPU 始终可用。
    ★ cpu_fallback=False：LOD 组装专用——WARP 软渲染对大 PLY 是小时级（实测 206K 点≈40min，
      1.93M 点需数小时），timeout 内必死，等于 GPU 失败后再白跑一整轮 CPU。组装失败直接
      抛错让用户重跑（偶发 hang 等 30s 自恢复后重试通常可过）。
    """
    import subprocess as _sp
    import threading

    # ★ GPU 运行才需要看门狗：args 显式 -g cpu 视为静默计算，关闭 stall 误杀
    _forced_cpu = any(args[i] == "-g" and i + 1 < len(args) and args[i + 1] == "cpu"
                      for i in range(len(args)))
    _stall = stall_sec if (stall_sec is not None and not _forced_cpu) else None

    _cli_log = lambda m: _task_log(task_id, m)  # noqa: E731 — 本函数内历史别名的薄封装

    def _once_sync(a: list) -> object:
        """同步执行 CLI（必须运行在线程池中，严禁直接在事件循环里调用）。"""
        _t0 = time.time()
        _cli_log(f"CLI 启动: {' '.join(a)}")
        # ★ 2026-11-03（#62）：把本次的上限一并写进 run.log，长任务能预估"还要等多久 / 会不会被截断"
        try:
            _cli_log("CLI 上限: 超时 %ds%s" % (
                int(timeout_sec),
                ("，卡死判定 %ds" % int(_stall)) if _stall else "，无卡死看门狗（CPU 静默计算）"))
        except Exception:
            pass
        # ★ Popen + stdout 活动监控（替代 subprocess.run）：既能完整捕获输出，
        #   又能在卡死/超时第一时间 tree-kill，不等满 timeout_sec。
        # ★ 2026-11-03（#62）：splat-transform 是 Node 进程，其默认 old-space 上限约 4GB；
        #   实测 30M 点模型 LOD2 抽稀 peak cpu=3.67GB 后 exit=1（疑似堆溢出，报错里带
        #   --scratch-dir 的栈）。这里给 node CLI 显式抬高堆上限（LOD_HEAP_MB 可覆盖）。
        #   非 node 命令不注入，避免影响其它工具。
        _env = None
        try:
            if a and os.path.basename(str(a[0])).lower() in ("node", "node.exe"):
                _heap = str(os.environ.get("LOD_HEAP_MB", "8192"))
                _env = dict(os.environ)
                _prev = _env.get("NODE_OPTIONS", "")
                _env["NODE_OPTIONS"] = (_prev + f" --max-old-space-size={_heap}").strip()
                _cli_log(f"node 堆上限 = {_heap}MB（NODE_OPTIONS 注入，防大模型抽稀 OOM）")
        except Exception as _ee:  # noqa: BLE001
            _env = None
            _cli_log(f"注入 NODE_OPTIONS 失败（忽略）: {_ee}")
        proc = _sp.Popen(
            a, stdout=_sp.PIPE, stderr=_sp.STDOUT,
            bufsize=1, text=True, encoding="utf-8", errors="ignore", env=_env,
        )
        _last_act = {"t": _t0}
        _out: list = []
        _last_log = {"t": 0.0}

        def _pump() -> None:
            try:
                for _line in proc.stdout:
                    if _line:
                        _out.append(_line)
                        _last_act["t"] = time.time()
                        # ★ 2026-11-03（#62「全程日志」）：把 CLI 的进度行**节流**落到 run.log。
                        #   此前只在 CLI **结束**时记一次"输出尾"⇒ 组装/抽稀跑 20~60 分钟期间
                        #   run.log 只有 60s 心跳，出了错看不出卡在哪一步。现在每 ≥15s 且行内
                        #   含进度标记时记一条，既能定位阶段、又不会刷爆日志。
                        if task_id and (time.time() - _last_log["t"]) >= 15.0:
                            _s = _line.strip()
                            if _s and ("▸" in _s or "%" in _s or "Writing" in _s or "Reading" in _s):
                                _last_log["t"] = time.time()
                                try:
                                    _task_log(task_id, "[CLI] " + _s[:200])
                                except Exception:
                                    pass
            except Exception:
                pass

        _pump_t = threading.Thread(target=_pump, daemon=True)
        _pump_t.start()

        # ★ 状态心跳（2026-10-17）：CLI 单步静默可 >1h（归一化/抽稀/组装），期间 status.json
        #   不更新会被 history 僵尸检测（>30min 未更新）误判为失败（叁月陶艺 LOD 实锤：
        #   建造实际在跑，转换页却显示"转换异常终止(68分钟未更新)"）。
        #   每 60s 重写最后已知 running 状态刷新 mtime；仅 task_id 存在且状态为 running 时生效。
        _hb_stop = threading.Event()

        def _hb_loop() -> None:
            while not _hb_stop.wait(60.0):
                # ★ 2026-11-03（#62）：心跳同时续命建造锁，防止 65 分钟"超龄"被抢占后并行建造
                try:
                    _refresh_build_lock(task_id)
                except Exception as _e:  # noqa: BLE001
                    logger.warning(f"[{task_id}] 心跳续期建造锁失败（超过 65 分钟可能被其它进程抢占，导致并行建造）: {type(_e).__name__}: {_e}")
                _last = _LAST_STATUS.get(task_id)
                if _last and _last.get("status") == "running":
                    _write_status(task_id, "running", _last.get("progress", 0),
                                  _last.get("message", ""), **(_last.get("extra") or {}))

        _hb_t = threading.Thread(target=_hb_loop, daemon=True)
        if task_id:
            _hb_t.start()

        # ★ GPU 遥测（2026-10-11）：GPU 运行期间每 5s 采样「3D 引擎利用率 + 进程显存」，
        #   目的 = DEVICE_HUNG 归因——hang 前最后几个采样点就是卡死瞬间的 GPU 负载画像
        #   （利用率 100%→hang = TDR 超时；利用率低位就 hang = 设备级故障）。
        #   fail-soft：计数器不可读（本地化差异/非 Windows）只记一次提示，绝不影响转换。
        _gpu_stop = threading.Event()
        _gpu_stat = {"n": 0, "peak_util": 0.0, "peak_mem": 0.0, "last": None, "dead": False}

        def _gpu_sample_once():
            try:
                r = _sp.run(
                    ["powershell", "-NoProfile", "-Command",
                     "$c=(Get-Counter '\\GPU Engine(*engtype_3D)\\Utilization Percentage' -ErrorAction Stop)"
                     ".CounterSamples|Measure-Object CookedValue -Sum;"
                     "$m=(Get-Counter '\\GPU Process Memory(*)\\Local Usage' -ErrorAction Stop)"
                     ".CounterSamples|Measure-Object CookedValue -Sum;"
                     "'{0:N0}|{1:N0}' -f $c.Sum,($m.Sum/1MB)"],
                    capture_output=True, text=True, timeout=15,
                )
                parts = r.stdout.strip().split("|")
                if len(parts) == 2:
                    return float(parts[0] or 0), float(parts[1] or 0)
            except Exception:
                pass
            return None

        def _gpu_telemetry():
            if _forced_cpu:
                return  # CPU 步骤（抽稀/morton）不占 GPU，无需采样
            _s = _gpu_sample_once()
            if _s is None:
                _gpu_stat["dead"] = True
                _cli_log("GPU 遥测不可用（Get-Counter 计数器不可读，不影响转换主流程）")
                return
            _gpu_stat["last"] = _s
            _cli_log(f"GPU 遥测起步: 3D利用率={_s[0]:.0f}% 显存={_s[1]:.0f}MB")
            while not _gpu_stop.wait(5.0):
                _s = _gpu_sample_once()
                if _s is None:
                    continue
                _gpu_stat["n"] += 1
                _gpu_stat["last"] = _s
                _gpu_stat["peak_util"] = max(_gpu_stat["peak_util"], _s[0])
                _gpu_stat["peak_mem"] = max(_gpu_stat["peak_mem"], _s[1])
                if _gpu_stat["n"] % 6 == 0:  # 每 ~30s 落一条过程采样
                    _cli_log(f"GPU 遥测: 3D={_s[0]:.0f}% 显存={_s[1]:.0f}MB "
                             f"(峰值 {_gpu_stat['peak_util']:.0f}%/{_gpu_stat['peak_mem']:.0f}MB)")

        _gpu_t = threading.Thread(target=_gpu_telemetry, daemon=True)
        _gpu_t.start()

        # 看门狗结果标记：normal / stall / timeout；_once_sync 据此决定返回值
        _kill_reason = {"reason": None}

        def _watchdog() -> None:
            # ★ timeout_sec 始终生效（CPU/GPU 通用硬上限）；stall 仅 GPU 路径
            import psutil as _ps  # noqa: PLC0415
            _cpu_last = 0.0
            _cpu_t_last = time.time()
            try:
                _proc = _ps.Process(proc.pid)
                _ct = _proc.cpu_times()
                _cpu_last = _ct.user + _ct.system
            except Exception:  # noqa: BLE001
                _proc = None
            while proc.poll() is None:
                # ★★ 2026-10-30 关键修复：「无输出」≠「卡死」。
                #   实测 splat-transform 的 ▸ Building BVH 阶段全程静默：
                #   17 万点 5 秒、30 万点 >5 分钟、100 万点 >10 分钟（CPU 一直在涨）。
                #   只看 stdout 会把合法长任务当 GPU 卡死杀掉（碰撞体反复"失败"的真因）。
                #   现在每 5 秒采一次进程 CPU 时间，只要 CPU 在推进就刷新活跃时间，
                #   真正的 DEVICE_HUNG 是"进程活着但 CPU 完全不涨"。
                now = time.time()
                if _proc is not None and now - _cpu_t_last >= 5:
                    try:
                        _ct = _proc.cpu_times()
                        _cpu_now = _ct.user + _ct.system
                        if _cpu_now - _cpu_last >= 0.2:      # 5 秒涨 ≥0.2s CPU ⇒ 在干活
                            _last_act["t"] = now
                        _cpu_last = _cpu_now
                    except Exception:  # noqa: BLE001
                        _proc = None
                    _cpu_t_last = now
                _idle = time.time() - _last_act["t"]
                if _stall is not None and _idle >= _stall:
                    _cli_log(f"CLI 卡死(> {_stall}s 无输出且 CPU 无推进)，tree-kill: {' '.join(a)}")
                    _kill_tree(proc)
                    _kill_reason["reason"] = "stall"
                    return
                if time.time() - _t0 >= timeout_sec:
                    _cli_log(f"CLI 超时被杀: 超过 {timeout_sec}s（进程已终止）")
                    _kill_tree(proc)
                    _kill_reason["reason"] = "timeout"
                    return
                time.sleep(2)

        _wd_t = threading.Thread(target=_watchdog, daemon=True)
        _wd_t.start()

        _rc = proc.wait()  # 阻塞到结束或被看门狗 kill（位于线程池，不冻事件循环）
        _wd_t.join(timeout=1)
        _pump_t.join(timeout=2)

        # ★ 停止 GPU 遥测并落汇总（hang/成功都有一条完整负载画像）
        _gpu_stop.set()
        _hb_stop.set()
        _gpu_t.join(timeout=3)
        if not _forced_cpu and not _gpu_stat["dead"] and _gpu_stat["n"] > 0:
            _last = _gpu_stat["last"]
            _cli_log(
                f"GPU 遥测汇总: 采样{_gpu_stat['n']}次 峰值3D={_gpu_stat['peak_util']:.0f}% "
                f"峰值显存={_gpu_stat['peak_mem']:.0f}MB "
                f"末次={_last[0]:.0f}%/{_last[1]:.0f}MB"
            )

        _full = "".join(_out)
        if _kill_reason["reason"] == "stall":
            _cli_log("CLI 因看门狗(stall)终止，交 GPU 兜底逻辑处理")
            _cp = type("CompletedProcess", (), {})()
            _cp.returncode = -999
            _cp.stdout = _full + "\n[WATCHDOG] CLI 卡死被 tree-kill(stall)"
            _cp.stderr = ""
            return _cp
        if _kill_reason["reason"] == "timeout":
            _cp = type("CompletedProcess", (), {})()
            _cp.returncode = -998
            _cp.stdout = _full + f"\n[WATCHDOG] CLI 超过 {timeout_sec}s 被终止(timeout)"
            _cp.stderr = ""
            return _cp

        _tail = _full[-500:].replace("\n", " | ")
        _cli_log(f"CLI 结束: exit={_rc} 耗时={time.time()-_t0:.1f}s 输出尾: {_tail}")
        # 兼容下层对 CompletedProcess 的字段访问（returncode/stdout/stderr）
        _cp = type("CompletedProcess", (), {})()
        _cp.returncode = _rc
        _cp.stdout = _full
        _cp.stderr = ""
        return _cp

    async def _once(a: list) -> object:
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(_conversion_pool, _once_sync, a)

    proc = await _once(args)
    out = f"{proc.stdout or ''}{proc.stderr or ''}"
    if proc.returncode == 0:
        return out

    err = out.lower()
    # ★ 看门狗哨兵（-999=stall 卡死 / -998=timeout 被杀）视为 GPU 失败，走下方兜底
    gpu_err = (proc.returncode in (-999, -998)) or any(k in err for k in (
        "gpu", "webgpu", "adapter", "dawn", "vulkan", "device removed", "device hung",
    ))
    # 已显式 -g cpu 的调用不再兜底（本来就是 CPU，失败即真失败）
    forced_cpu = any(args[i] == "-g" and i + 1 < len(args) and args[i + 1] == "cpu"
                     for i in range(len(args)))
    if not gpu_err or forced_cpu:
        raise RuntimeError(f"splat-transform 失败(exit={proc.returncode}): {out[-1500:]}")

    logger.warning(f"[splat-transform] GPU 失败(疑似 DEVICE_HUNG)，等 30s 自恢复后重试一次: {out[-200:]}")
    await asyncio.sleep(30)
    proc2 = await _once(args)
    out2 = f"{proc2.stdout or ''}{proc2.stderr or ''}"
    if proc2.returncode == 0:
        logger.info("[splat-transform] GPU 重试成功")
        return out2

    cpu_args: list = []
    i = 0
    while i < len(args):
        if args[i] == "-g" and i + 1 < len(args):
            cpu_args += ["-g", "cpu"]
            i += 2
            continue
        cpu_args.append(args[i])
        i += 1
    logger.warning("[splat-transform] GPU 重试仍失败，回退 CPU 重试")
    if not cpu_fallback:
        raise RuntimeError(
            f"splat-transform GPU 两轮均失败（LOD 组装禁用 CPU 兜底，WARP 小时级必超时）: {out2[-1200:]}"
        )
    proc3 = await _once(cpu_args)
    out3 = f"{proc3.stdout or ''}{proc3.stderr or ''}"
    if proc3.returncode == 0:
        logger.info("[splat-transform] CPU 兜底成功")
        return out3
    raise RuntimeError(f"splat-transform 失败(exit={proc3.returncode}): {out3[-1500:]}")


async def _build_lod_official(
    task_id: str,
    src_ply: Path,
    out_dir: Path,
    cfg: dict | None = None,
    timeout_sec: int = 1800,
    _skip_global_lock: bool = False,
    skip_if_exists: bool = False,
) -> Path:
    """★ LOD 唯一入口（全局串行包装）：机器级跨进程锁 + 进程内大文件锁。

    2026-10-11：LOD 建造（CLI 抽稀+分块编码）与 meta.json 转换同为分钟级重计算，
    并发会抢 GPU/CPU/内存。统一在大文件串行锁上排队；调用方已持锁时传
    _skip_global_lock=True（_auto_convert_to_lod 在大文件串行区内），防自锁死锁。
    ★ 2026-10-18 P0：uvicorn workers=4 下 asyncio.Lock 仅进程内有效 ⇒ 升级为
    机器级文件锁（_global_build_lock）：全机同一时间只跑一个 LOD 建造，其余任务
    DB 落「queued 排队等待中」，前一个完成自动开始（用户要求一个一个来）。
    锁序铁律：跨进程锁 → 进程内锁（_run_background_auto_convert 大文件区同序），
    _skip_global_lock=True 仅当调用方已按同序持有两把锁。
    ★ skip_if_exists=True（补建/续跑语义）：**拿到锁之后**再复查一次产物是否已就绪。
      调用方的 only_missing 是在排队前判的，等待期间前一个任务可能已经把同一模型
      建完——实测两次服务重启各续跑一条刘祠 LOD，第一条 11:25 建完发布，第二条
      11:29 拿到锁后不再复查就从头重跑，白烧一整轮抽稀+组装（~30 分钟全机独占）。
      手动「重导 LOD」不传这个参数，语义不变（该重导照样重导）。
    """
    if _skip_global_lock:
        return await _build_lod_official_impl(task_id, src_ply, out_dir, cfg, timeout_sec)
    async with _global_build_lock(task_id):
        async with _LARGE_FILE_LOCK:
            # ★ 2026-11-03（#63/#64）：走到这里才是**两把锁都过手**（跨进程文件锁 + 进程内建造槽位）。
            #   ① 消费 force-start 标记：它若残留，history 的僵尸判定会被永久豁免，
            #      死记录可以无限期挂着 running 且前端「已运行」一直累加（实测 1h18m 仍在涨）。
            #   ② 在这里翻 running：排队/等槽位期间保持 queued，页面不再把"等待"演成"在转换"。
            _FORCE_START_TASKS.discard(task_id)
            _write_status(task_id, "running", 5, "已获得本机建造槽位，开始 LOD 建造...")
            if skip_if_exists:
                # ★ 判"是否已就绪"必须拿源点数当尺子，否则薄档会被永久当作有效产物
                _exp_full = None
                try:
                    _sp = Path(src_ply)
                    if _sp.suffix.lower() == '.json':
                        _exp_full = int(json.loads(_sp.read_text(encoding='utf-8')).get('count') or 0) or None
                    elif _sp.suffix.lower() == '.ply':
                        _exp_full = _probe_ply_splats(_sp)
                except Exception as _se:  # noqa: BLE001 —— 探不到就不硬判，退化为旧行为
                    logger.warning(f"[{task_id}] 跳过复查时探测源点数失败（不硬判）: {_se}")
                    _exp_full = None
                ready = _existing_valid_lod(out_dir, expect_full=_exp_full)
                if ready is not None:
                    _task_log(task_id, f"排队期间已存在可用 LOD 产物，跳过重跑: {ready.name}")
                    logger.info(f"[{task_id}] 已有通过引擎消费标准的 LOD，跳过重跑: {out_dir}")
                    return ready
            return await _build_lod_official_impl(task_id, src_ply, out_dir, cfg, timeout_sec)


def _existing_valid_lod(out_dir: Path, expect_full: int | None = None) -> Path | None:
    """out_dir/lod-meta.json 存在**且通过引擎消费标准校验**才算就绪，返回其路径。

    必须用 _verify_lod_product 而不是 exists()：转换被打断会留下"文件齐全但
    tree/lods 结构损坏"或"缺中间档分块"的残缺产物，exists() 一律放行（历史实锤）。

    ★ 2026-11-02 补 expect_full：本函数是 `skip_if_exists`（排队后复查）的判据，
      原先不带源点数 ⇒ **一份被砍过清晰度的薄档只要结构合法就会被认成"已就绪"并跳过重建**，
      降级产物因此永久潜伏、再也无人重导。传了源点数就与建造路径同一把尺子。
    """
    meta = Path(out_dir) / "lod-meta.json"
    if not meta.is_file():
        return None
    try:
        _verify_lod_product(meta, expect_full=expect_full)
        return meta
    except Exception as e:  # noqa: BLE001 —— 残缺/损坏 ⇒ 不算就绪，照常重建
        logger.info(f"[lod-skip] {meta} 校验未通过（视为未就绪，重建）: {str(e)[:120]}")
        return None


async def _build_lod_official_impl(
    task_id: str,
    src_ply: Path,
    out_dir: Path,
    cfg: dict | None = None,
    timeout_sec: int = 1800,
) -> Path:
    """★ LOD 唯一实现（2026-10-07 统一）：100% 走官方 splat-transform 流式 LOD 流程。

    废弃并替代原自研脚本 scripts/build-multi-lod-v4.mjs（decimate→stackLods→
    writeLodSource）。自研脚本的问题是：产出格式对引擎 GSplatOctreeParser 的兼容性
    不可控，且依赖未锁定版本（scripts/ 下无 package.json，可能解析到旧包）。

    官方流程（两步，全部原生能力）：
      ① 抽稀各粗档：  tool src.ply -d <n> _coarse_i.ply
      ② 组装 lod-meta：tool src.ply --tag-lod 0 _coarse_1.ply --tag-lod 1 ... \
                       <out_dir>/lod-meta.json --lod-chunk-count <nK>
    tag 序号越小 = 越精细（tag0 为原始全量），与官方 --tag-lod 语义一致。
    产物：lod-meta.json + 0_0/ 等官方分块目录（各级 meta.json + webp）。
    """
    cfg = cfg or {}
    tool = _splat_transform_cmd()
    # ★ 路径防御：统一转绝对路径，避免不同 cwd（uvicorn / 脚本）下相对路径失效
    src_ply = Path(src_ply).resolve()
    out_dir = Path(out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    meta_path = out_dir / "lod-meta.json"

    ratios = [float(r) for r in (cfg.get("lod_ratios") or [0.05, 0.25, 0.6, 1.0])
              if isinstance(r, (int, float))]
    # 粗档：<1.0 的比例；由细到粗排列，使 tag 递增 = 精度递减
    coarse_ratios = sorted({r for r in ratios if 0 < r < 1.0}, reverse=True)
    chunk_count = int(cfg.get("chunk_count") or 256)
    # ★ 分块世界尺寸（官方 --lod-chunk-extent，单位米）：UI 抽屉/设置接口的动态参数。
    #   此前该键从未被消费（UI 填了也没用），现按官方参数真实下发。
    chunk_extent = int(cfg.get("chunk_extent") or 16)
    # ★ 官方 --lod-chunk-min：单块低于该高斯数(K)即不再按尺寸切分（默认 8）。
    #   体积与层数微调旋钮，UI 抽屉/设置接口可动态下发。
    lod_chunk_min = int(cfg.get("lod_chunk_min") or 8)
    # ★★ 2026-11-04（档位模板控制逻辑收口）：模板必须**在读入后、任何分支使用前**应用。
    #   旧实现把模板放在归一化/morton 之后，导致「已有 lod-meta → 官方原生长度重分组」这一支
    #   在模板生效前就用原始 cfg 值拼好了 CLI 命令（漏套模板）。
    _profile = str(cfg.get("chunk_profile") or "").lower()
    if _profile in LOD_CHUNK_PROFILES:
        chunk_count, chunk_extent, lod_chunk_min = (int(x) for x in LOD_CHUNK_PROFILES[_profile])
    # ★ -i(SH 迭代) 动态控制唯一真源 = 设置键 "iterations"（UI 抽屉/设置接口/DB 同名）。
    #   旧键 "sh_iterations" 仅作历史数据兼容回退——此前键错位导致 UI 的迭代次数被
    #   无视、永远硬回退 1（动态控制失效实锤，2026-10-09 修复）。
    sh_iterations = int(cfg.get("iterations") or cfg.get("sh_iterations") or 1)
    # ★ 设备选择：gpu_mode='auto'(默认) → 自适应探测硬件 GPU（无则干净回退 CPU）；
    #   'cpu' → 强制 CPU；数字索引 → 指定适配器。注意『auto』是配置语义，绝不能原样传给
    #   官方 CLI（其 -g 只接受「索引|cpu」，传 auto 会直接报错），故此处翻译。
    raw_gpu = str(cfg.get("gpu_mode") or "auto")
    gpu_mode = _resolve_gpu_mode() if (raw_gpu == "auto" or not raw_gpu) else raw_gpu

    tmp_dir = out_dir / "_lod_tmp"
    tmp_dir.mkdir(parents=True, exist_ok=True)

    # ★★ 2026-11-03（#62 用户诉求"LOD 转换遇到问题要能看出、能修"）：
    #   开工前**自检磁盘与内存**，不足就直接给出**可操作**的失败原因，而不是让 CLI
    #   跑到一半 exit=1（实测：D 盘 99% 时跑到 LOD2 才失败，白烧 20 分钟 + 17GB）。
    #   经验值：中间 PLY 约为源文件体积的 10~20 倍（30M 点 = 解码 7GB + morton 6.7GB
    #   + 各粗档 4GB+），这里按"至少 6GB 余量"把关；内存按可用 5GB 把关（堆上限 8GB）。
    try:
        import shutil as _shutil
        _free_gb = _shutil.disk_usage(str(tmp_dir)).free / 2**30
        if _free_gb < 6.0:
            raise RuntimeError(
                f"磁盘空间不足：目标盘仅剩 {_free_gb:.1f}GB，LOD 建造至少需 ~6GB 空闲"
                f"（中间 PLY 约为源文件的 10~20 倍）。请先清理 models/converted 下的 "
                f"_lod_tmp 残留（转换记录页可勾选删除失败产物）后重试。")
    except RuntimeError:
        raise
    except Exception as e:  # noqa: BLE001 —— 自检本身失败不阻断
        logger.debug(f"[lod] 磁盘自检跳过: {e}")
    try:
        import psutil as _psu
        _avail_gb = _psu.virtual_memory().available / 2**30
        if _avail_gb < 5.0:
            raise RuntimeError(
                f"可用内存不足：当前 {_avail_gb:.1f}GB，大模型 LOD 抽稀需 ≥5GB 可用"
                f"（node 堆上限已设为 {os.environ.get('LOD_HEAP_MB', '8192')}MB）。"
                f"请关闭其它占用内存的进程后重试。"
                f"（注：本闸门对所有尺寸一律硬拦，没有『小模型可忽略』的口子；"
                f"它只拦 LOD 建造，不影响碰撞体——碰撞可用原始 .sog 单独生成。）")
    except RuntimeError:
        raise
    except Exception as e:  # noqa: BLE001
        logger.debug(f"[lod] 内存自检跳过: {e}")

    _assembled_ok = False
    try:
        # ★ 输入归一化（2026-10-11 二次修复，实测 CLI 源码 cli.mjs:39407/52278）：
        #   getInputFormat 把 meta.json 与打包 .sog 都分类为 'sog'，而 lod-meta.json
        #   输出仅接受 single ∈ {'lod','lcc','lcc2'}（'lod'=已有 lod-meta.json）或本地
        #   PLY——「单 streamed-SOG 直转 lod-meta」该路径官方根本不存在（此前实测复现
        #   报错 lod-meta.json output requires...）。故统一归一化：
        #   - .sog（打包单文件）/ meta.json / .spz / .splat / .ksplat → CLI 直接读入
        #     转临时 PLY（实测 1.93M 点 1.4s），再走下方 PLY 粗档+tag-lod 组装管线
        #   - 已有 lod-meta.json（真 LOD 容器，single='lod'）→ 官方原生 lod→lod 重建
        _ext = src_ply.suffix.lower()
        # ★ 2026-11-03（用户诉求：避免 `_lod_tmp` 里「归一化临时 PLY」与「morton PLY」双份
        #   全量各 6.9GB 冗余）：只有本函数为外部源（sog/json/spz/splat/ksplat）解码出的
        #   **临时件**才允许在 morton 就绪后删除；外部直接传入的源 PLY / 模型源文件永不删除。
        _tmp_norm_ply: Path | None = None
        if _ext == ".json" and src_ply.name.lower().endswith("lod-meta.json"):
            _write_status(task_id, "running", 30, "已有 lod-meta 输入 → 官方原生重分组...")
            args = tool + ["-g", gpu_mode, "-w", str(src_ply), str(meta_path),
                           "--lod-chunk-count", str(chunk_count),
                           "--lod-chunk-extent", str(chunk_extent),
                           "--lod-chunk-min", str(lod_chunk_min),
                           "--webp-effort", str(int(cfg.get("webp_effort") or 4))]
            logger.info(f"[{task_id}] 官方 LOD(lod→lod) 命令: {' '.join(args)}")
            # ★ 同组装：WARP 对 lod→lod 重组也是小时级，GPU 失败直接报错（禁 CPU 兜底）
            out = await _run_cli_capture(args, max(int(timeout_sec), 3600), cpu_fallback=False, task_id=task_id)
            logger.info(f"[{task_id}] 官方 LOD 输出:\n{out[-4000:]}")
            # 重分组只改分块切法，不该动点数 ⇒ 以输入的细档点数为基准钉死（2026-11-01 点数闸门）
            _in_full: int | None = None
            try:
                _in_counts = json.loads(src_ply.read_text(encoding="utf-8")).get("counts") or []
                _in_full = int(_in_counts[0]) if _in_counts else None
            except Exception as _ie:
                logger.warning(f"[{task_id}] 读取输入 lod-meta.counts 失败，跳过点数闸门: {_ie}")
            _verify_lod_product(meta_path, task_id=task_id, expect_full=_in_full)
            return meta_path
        if _ext in (".sog", ".json", ".spz", ".splat", ".ksplat"):
            tmp_ply = tmp_dir / (src_ply.stem + ".ply")
            _write_status(task_id, "running", 15,
                          f"{_ext.lstrip('.')} → 临时 PLY（输入归一化）...")
            # ★ 强制 -g cpu（2026-10-11）：归一化=webp解码+写点，纯 CPU 操作，实测 CPU
            #   1.3~2.3s 反而快于 GPU 模式；不依赖 GPU 通道 → 与 GPU hang 完全解耦。
            await _run_cli_capture(
                tool + ["-g", "cpu", "-w", str(src_ply), str(tmp_ply)],
                max(int(timeout_sec), 3600),
                task_id=task_id,
            )
            if not tmp_ply.exists():
                raise RuntimeError(f"{_ext} 转临时 PLY 失败")
            # ★★ 归一化丢点硬闸门（#21 根因防护，2026-11-01）
            #   旧代码只判 exists() ⇒ CLI 被超时/看门狗 kill 在半截时，残缺 PLY 依然存在且
            #   头部可解析，于是拿这份"薄档"继续抽稀+组装整棵 LOD 树：产物结构完全合法、
            #   _verify_lod_product 全绿、任务日志"建造完成"，只有最终清晰度降级且**无人知晓**。
            #   实锤：丽水 源 14,490,378 点 → LOD counts[0]=3,622,594（正好 25%），
            #   其余三档 0.6/0.25/0.05 全是相对这个薄基准算的 ⇒ 比例配置没错，基准被砍。
            #   ⇒ 归一化必须逐点无损，源点数是唯一真值，差千分之五即失败重跑。
            _src_pts: int | None = None
            try:
                if _ext == ".json":
                    _src_pts = int(json.loads(src_ply.read_text(encoding="utf-8")).get("count") or 0) or None
            except Exception as _ce:
                logger.warning(f"[{task_id}] 源点数探测失败（跳过丢点闸门）: {_ce}")
            _norm_pts = _probe_ply_splats(tmp_ply)
            if _src_pts and _norm_pts and _norm_pts < int(_src_pts * 0.995):
                try:
                    tmp_ply.unlink()      # 删掉残缺件，重试时不会被任何复用逻辑捡走
                except OSError:
                    pass
                raise RuntimeError(
                    f"输入归一化丢点：源 {_src_pts:,} 点 → 临时 PLY 仅 {_norm_pts:,} 点"
                    f"（{_norm_pts / _src_pts:.1%}）。已拒绝用薄档建 LOD，请重跑本任务。")
            _task_log(task_id, f"归一化无损对账通过：源 {_src_pts or '未知'} 点 → PLY {_norm_pts or '未知'} 点")
            logger.info(f"[{task_id}] {_ext} → 临时 PLY 归一化: {tmp_ply.name} "
                        f"({tmp_ply.stat().st_size / (1024 * 1024):.0f}MB)")
            src_ply = tmp_ply
            _tmp_norm_ply = tmp_ply

        # ★ 2026-10-11：一次性 Morton(Z-order) 预排序（官方 --morton-order / -m）。
        #   官方抽稀在「空间不连贯」输入上会因 gather 读取碎成数百万短 run 而极慢
        #   （本会话 967MB PLY 抽稀 computing merge priorities 卡 2m22s 并触发官方
        #   incoherent 警告）。Morton 重排让空间相邻点在文件里物理相邻 → 抽稀
        #   IO/解码局部性大幅改善（官方源码 23347/34665 行以 runs-per-block 自检）。
        #   仅重排点序，不改几何/画质；结果落 tmp_dir 可缓存复用（同一源只排一次，
        #   3 档抽稀共享）。fail-soft：任一异常 → 回退读原 PLY（现状），不影响建造。
        _morton_ply = tmp_dir / f"{src_ply.stem}_morton.ply"
        _decimate_src = src_ply
        try:
            if _morton_ply.exists() and _morton_ply.stat().st_size > 0:
                _task_log(task_id, f"morton 预排序: 复用已存在 {_morton_ply.name}")
                _decimate_src = _morton_ply
            else:
                _write_status(task_id, "running", 8,
                              "一次性 Morton 预排序（官方 --morton-order，提速抽稀 IO）...")
                await _run_cli_capture(
                    tool + ["-g", "cpu", "-w", str(src_ply), "-m", str(_morton_ply)],
                    timeout_sec,
                    task_id=task_id,
                )
                if _morton_ply.exists() and _morton_ply.stat().st_size > 0:
                    _decimate_src = _morton_ply
                    _task_log(task_id, f"morton 预排序完成: {_morton_ply.name} "
                              f"({_morton_ply.stat().st_size / (1024 * 1024):.0f}MB)")
                else:
                    logger.warning(f"[{task_id}] morton 预排序未产出文件，回退原 PLY")
        except Exception as _me:
            logger.warning(f"[{task_id}] morton 预排序失败，回退原 PLY: {_me}")
        # 抽稀与组装统一消费 _decimate_src（含 tag0 基准层，保证整棵 LOD 树同序）

        total = _probe_ply_splats(src_ply) or 0

        # ★★ 2026-11-03（用户诉求：`_lod_tmp` 里源 PLY 与 morton PLY 双份 6.9GB 冗余）：
        #   归一化临时 PLY 到此已用完——其唯一剩余用途是上面这次点数探测(total)；而抽稀与
        #   组装全部消费 `_decimate_src`（morton 成功时即 `_morton.ply`，未重排的那份就成
        #   纯冗余）。满足以下三条即当场删除，省出约一份全量体积（本模型 ~6.9GB）：
        #     ① 它是本次归一化出来的临时件（`_tmp_norm_ply` 非空 ⇒ 绝不误删外部源 PLY）；
        #     ② morton 成功且被选为抽稀/组装源（`_decimate_src != src_ply`）；
        #     ③ 文件确实还在。
        #   不伤复用：下次重试会重新解码 SOG 生成临时 PLY(约 25s)，morton 与各粗档仍缓存复用。
        if _tmp_norm_ply is not None and _decimate_src != src_ply and src_ply.exists():
            try:
                _freed_mb = src_ply.stat().st_size / (1024 * 1024)
                src_ply.unlink()
                _task_log(task_id,
                          f"清理冗余中间 PLY：{src_ply.name}（已被 morton 预排序版本替代，"
                          f"释放 {_freed_mb:.0f}MB）")
            except OSError as _de:
                logger.warning(f"[{task_id}] 清理冗余中间 PLY 失败（不影响建造）: {_de}")

        # ★★ 2026-11-03（#62 档位表自动选择，用户要求"不要人工填参数"）；
        #   ★ 2026-11-04 按实测重校：auto 档钉 LOD_SAFE_CHUNK_K（本机 64K，实测 96K/192K 都会 TDR），
        #   面板 chunk_count 默认值 512 视为"自动"；显式改成别的值则尊重人工覆盖（高级通道）。
        #   选档只影响块数与 GPU 单次负载，**不影响点集/纹理精度**；并顺带打印预估块数/耗时/体积。
        try:
            _tier_k = auto_chunk_k(total)
            # ★★ 2026-11-04（用户诉求：面板「档位模板」页签）：选了模板就整组覆盖
            #   chunk_count/extent/min，且**不再走下面的 512 哨兵自动选档**（否则官方档会被降回 64）。
            if _profile in LOD_CHUNK_PROFILES:
                _pk, _pe, _pm = LOD_CHUNK_PROFILES[_profile]
                _plan = lod_plan(total, _pk)
                _task_log(
                    task_id,
                    f"档位模板：{'质量优先/官方(512K/16m)' if _profile == 'official' else '本机稳定/自动降档(64K/2m)'}"
                    f" ⇒ 每块 {_pk}K / extent {_pe}m / min {_pm}K；"
                    f"预计 {_plan['est_chunks']} 块 / 单块约 {_plan['chunk_sec']:.0f}s / "
                    f"总耗时约 {_plan['est_minutes']:.0f} 分钟 / 产物约 {_plan['est_mib'] / 1024:.2f} GiB"
                    + (f"；官方 512K 对照：约 {_plan['official_chunks']} 块"
                       f"（{_plan['official_chunks'] * LOD_MIB_PER_CHUNK / 1024:.2f} GiB）"
                       if _profile != "official" else "")
                )
            elif total and int(chunk_count) == 512:      # 512 = 出厂默认 = 自动
                if _tier_k != int(chunk_count):
                    _plan = lod_plan(total, _tier_k)
                    _task_log(
                        task_id,
                        f"分块自动选档：源 {total:,} 点 ⇒ 每块 {_tier_k}K"
                        f"（由 TDR 预算 {_plan['tdr_budget_sec']:.0f}s 反解，t(K)≈5e-4·K^2.43）；"
                        f"预计 {_plan['est_chunks']} 块 / 单块约 {_plan['chunk_sec']:.0f}s / "
                        f"总耗时约 {_plan['est_minutes']:.0f} 分钟 / 产物约 {_plan['est_mib'] / 1024:.2f} GiB；"
                        f"官方默认 512K 只需约 {_plan['official_chunks']} 块"
                        f"（{_plan['official_chunks'] * LOD_MIB_PER_CHUNK / 1024:.2f} GiB），"
                        f"但单块会超 TDR 预算，故本机降档。要覆盖请设 LOD_CHUNK_K 或面板手填"
                    )
                    chunk_count = int(_tier_k)
            elif total:
                _task_log(task_id, f"分块人工指定：{int(chunk_count)}K/块（源 {total:,} 点）")
        except Exception as _ce:
            logger.warning(f"[{task_id}] 分块自动选档失败（沿用面板值）: {_ce}")

        coarse_lvls: list[Path] = []
        # ★★ 2026-11-03（#62，真因）：深抽稀的**中间代**若超出内存预算，CLI 必须有落盘位置，
        #   否则直接抛 `decimation intermediate generation needs X, over the in-memory budget
        #   — a spill location is required (opts.spill / --scratch-dir)`
        #   （cli.mjs:23718，帮助里也写明 "Nothing is written without it"）。
        #   我们此前从未传 --scratch-dir ⇒ 30M 点模型 LOD2 连续两次 exit=1（7m25s，非 OOM）。
        _scratch = tmp_dir / "_scratch"
        try:
            _scratch.mkdir(parents=True, exist_ok=True)
        except Exception as _sce:  # noqa: BLE001
            logger.warning(f"[{task_id}] 创建 scratch 目录失败（继续尝试）: {_sce}")
        if total and coarse_ratios:
            n_lv = len(coarse_ratios)
            for i, r in enumerate(coarse_ratios):
                # ★ 钳制：抽稀目标不得超过源点数 —— 探测数若有偏差，绝不允许出现
                #   「粗档比全量还多」的层级倒挂（官方 -d 对超额目标不截断）
                n = min(total, max(1, round(total * r)))
                dst = tmp_dir / f"_coarse_{i}.ply"
                # ★ 重试复用：上轮若已抽稀成功（点数==目标且非空）则跳过，避免重跑 10+ 分钟
                if dst.exists() and dst.stat().st_size > 0 and _probe_ply_splats(dst) == n:
                    _task_log(task_id, f"抽稀 LOD{i + 1} 粗档复用已存在 {dst.name}（{n:,} 点）")
                    _write_status(
                        task_id, "running", 10 + int(i * 25 / n_lv),
                        f"复用 LOD{i + 1} 粗档（{n:,} 点 / {r:.0%}）...",
                    )
                    coarse_lvls.append(dst)
                    continue
                _write_status(
                    task_id, "running", 10 + int(i * 25 / n_lv),
                    f"抽稀 LOD{i + 1} 粗档（{n:,} 点 / {r:.0%}）...",
                )
                # ★ 强制 -g cpu（2026-10-11）：-d 是纯 CPU 随机采样（读 PLY 写 PLY），
                #   GPU 参数无意义且在驱动不稳时会引入 hang。实测 CPU 抽稀稳定完成。
                await _run_cli_capture(
                    tool + ["-g", "cpu", "-w", str(_decimate_src), "-d", str(n),
                            "--scratch-dir", str(_scratch), str(dst)],
                    timeout_sec,
                    task_id=task_id,
                )
                coarse_lvls.append(dst)

        # 组装：tag0 = 原始全量，其后按「由细到粗」依次 +1
        _write_status(task_id, "running", 45, "组装官方 lod-meta（流式分块）...")
        # ★ LOD 逐块 webp 栅格化为官方 GPU-only 特性（CLI 帮助明示 "via GPU rasterizer"）。
        #   本机三条路径实测（2026-10-11 复测）：
        #     -g cpu               → WARP 软渲染，产出合规但极慢（96K 点>5min，1.93M 点小时级），不可行；
        #     -g 0 (Iris Xe D3D12) → 间歇 DXGI_ERROR_DEVICE_HUNG：大负载跑 25min 挂、96K 小块也挂
        #                            （3 连挂，与负载无关）→ 驱动通道不稳，需升级/重装 Intel 显卡驱动；
        #     --gpu-backend vulkan → 缺 vulkan-1.dll（Error 87），dawn 回退 d3d12，无独立价值。
        #   归一化/抽稀已强制 CPU（与 GPU 解耦），GPU 依赖仅剩本步。GPU 两轮失败立即报错
        #   （禁 WARP 兜底），修复驱动后重试即可。
        webp_effort = int(cfg.get("webp_effort") or 4)
        # ★ 原子产物（2026-10-11）：CLI 渐进写出，直接指向模型目录时 GPU hang/超时
        #   被杀会留下残缺 lod-meta.json 覆盖旧可用产物（实测两轮 30 分钟白跑且残缺
        #   覆盖）。改为先写 _lod_tmp，逐文件校验通过后原子搬移进模型目录。
        # ★ 每次组装前清空 staging（2026-11-01）：_run_cli_capture 在 GPU 失败/看门狗 kill
        #   后会把**同一条命令原地再跑一遍**，而 CLI 是增量写出 —— 上一趟的残缺 lod-meta.json
        #   与分块目录会留在原地。「2026年丽水世界摄影」四档恰好全被写成应有值的 25% 就是
        #   这一趟（22:58 DEVICE_HUNG + 1800s 超时被 kill → 30s 后原地重试）的产物。
        for _stale in [tmp_dir / "lod-meta.json",
                       *[p for p in tmp_dir.iterdir() if re.fullmatch(r"\d+_\d+", p.name)]]:
            try:
                shutil.rmtree(_stale) if _stale.is_dir() else _stale.unlink(missing_ok=True)
            except OSError as _se:
                logger.warning(f"[{task_id}] 清理 staging 残缺产物 {_stale.name} 失败: {_se}")
        stage_meta = tmp_dir / "lod-meta.json"

        def _build_lod_args(_cc: int, _ce: int) -> list:
            _a = tool + ["-g", gpu_mode, "-w", "-i", str(sh_iterations),
                         str(_decimate_src), "--tag-lod", "0"]
            for _i, _p in enumerate(coarse_lvls):
                _a += [str(_p), "--tag-lod", str(_i + 1)]
            _a += [str(stage_meta), "--lod-chunk-count", str(_cc),
                   "--lod-chunk-extent", str(_ce),
                   "--lod-chunk-min", str(lod_chunk_min),
                   "--webp-effort", str(webp_effort),
                   # ★ 组装同样可能深合并 → 必须给落盘位置（同 #62 真因）
                   "--scratch-dir", str(_scratch)]
            return _a

        args = _build_lod_args(chunk_count, chunk_extent)
        logger.info(f"[{task_id}] 官方 LOD 命令: {' '.join(args)}")
        # ★ CPU/WARP 组装极慢，单独上调超时下限，避免合规产物被默认 1800s 误杀
        assemble_timeout = int(timeout_sec)
        if gpu_mode == "cpu":
            assemble_timeout = max(assemble_timeout, 3600)
            logger.warning(
                f"[{task_id}] LOD 组装走 -g cpu(WARP 软件渲染)，极慢；assemble 超时下限上调至 {assemble_timeout}s"
            )
        else:
            # ★ 2026-11-01：GPU 组装同样必须给足时长。默认 1800s 会把**合法但慢**的大场景
            #   组装中途 kill 掉（丽水世界摄影 1449 万点实测第二趟跑了 94 分钟）；被 kill 的
            #   那一趟正是留下残缺 staging、随后重试产出 25% 薄档的起点。真卡死由上面的
            #   CPU-推进 stall 哨兵负责（2026-10-30 已改成「无输出≠卡死」），故这里放宽硬上限。
            assemble_timeout = max(assemble_timeout, 14400)
        # ★★ 2026-11-03（#62 实测报错）：组装在 Intel 核显上跑 80 分钟后
        #   `DXGI_ERROR_DEVICE_HUNG (0x887A0006)`（驱动 TDR：单次 GPU 提交超过系统阈值被掐断）。
        #   ★ 画质红线（用户明确要求"不许偷工减料"）：
        #     本重试**不改任何画质要素** —— 点集、SH 阶数、`--webp-effort`(4=无损)、
        #     `--lod-chunk-min` 全部保持原值；仅调整**流式切片粒度**（块更小、数量更多），
        #     让每次 GPU 栅格化更短、低于 TDR 阈值。产物内容与分辨率不变，只是分块更细。
        _grid_attempts = [(chunk_count, chunk_extent)]
        if gpu_mode != "cpu":
            # ★ 修正（2026-11-03）：`--lod-chunk-count` 是"每块 K 点数"，**调小才变轻**。
            #   旧写法 *2 反而加重单块，方向错了。现在两块都减半（下限 64K / 4m）。
            # ★ 2026-11-04 修正（控制逻辑核对）：旧地板值 max(64,…)/max(4,…) 是给 8m/16m 时代写的，
            #   safe 档 extent=2 时 max(4, 2//2)=4 ⇒ **比原值还大**（方向反了，块更重）。
            #   改为「按比例变小、且永不超过原值」，地板降到 32K / 1m，保证每次重试都真的更轻。
            for _div in (2, 4):
                _cc = max(32, int(chunk_count) // _div)
                _ce = max(1, int(chunk_extent) // _div)
                _grid_attempts.append((min(_cc, int(chunk_count)), min(_ce, int(chunk_extent))))
        # ★ 2026-11-04（控制逻辑核对）：safe 档是 64K/2m，两次降半都被 floor 夹回原值
        #   ⇒ 三个 attempt 完全相同，会白跑 3 遍同样的必挂组装（每遍几十分钟）。
        #   这里按 (cc, ce) 去重，保持顺序；同参数的"等 20s 再试"已由 _run_cli_capture 内部
        #   的 GPU 兜底负责，这里不必重复。
        _seen_grid, _uniq_grid = set(), []
        for _g in _grid_attempts:
            if _g not in _seen_grid:
                _seen_grid.add(_g)
                _uniq_grid.append(_g)
        _grid_attempts = _uniq_grid
        if len(_grid_attempts) == 1:
            _task_log(task_id, f"组装无更细档可退（{_grid_attempts[0][0]}K/{_grid_attempts[0][1]}m 已是下限），"
                               f"TDR 时不再重复同参数重试")
        # ★ 2026-11-03（#62 用户诉求「转换进度条与进程是否匹配准确」）：组装阶段此前钉死 45%，
        #   大模型跑 1~2 小时界面纹丝不动，既看不出在推进、也看不出已卡死。
        #   进度源改用 staging 里**真实产出的分块目录**（官方 CLI 每完成一块建一个 `<lod>_<idx>/`）。
        #   分母优先取 staged `lod-meta.json` 声明的分块数 —— 官方在 chunking 一结束就把全表写完
        #   （冰河期 3000 万点实测：17:06 已声明 522 块，实际产出 20 块），比均分估算准；
        #   读不到再退回 Σ各档点数/每块点数（实测偏高 ~14%，因分块按空间聚类切分）。
        #   进度只映射到 45→90，收尾仍由校验/发布给 95→100，绝不虚报完成。
        _lvl_pts = [total or 0] + [max(1, round((total or 0) * r)) for r in (coarse_ratios or [])]

        def _declared_chunks() -> int:
            try:
                _d = json.loads((tmp_dir / "lod-meta.json").read_text(encoding="utf-8"))
                return len({str(f).split("/")[0] for f in _d.get("filenames") or []})
            except Exception:  # noqa: BLE001 — 表尚未写出/正在增量写盘，读不到就用估算
                return 0

        def _start_chunk_watch(_cc: int):
            import threading as _th
            _stop = _th.Event()
            _per = max(1, int(_cc) * 1000)
            _est0 = max(1, sum((n + _per - 1) // _per for n in _lvl_pts))

            def _loop():
                while not _stop.wait(10.0):
                    try:
                        _done = sum(1 for p in tmp_dir.iterdir()
                                    if p.is_dir() and re.fullmatch(r"\d+_\d+", p.name))
                    except OSError:
                        continue
                    _n = _declared_chunks() or _est0
                    _write_status(
                        task_id, "running", 45 + min(45, int(_done * 45 / _n)),
                        f"组装官方 lod-meta（流式分块）：已产出 {_done} / {_n} 块...")
            _t = _th.Thread(target=_loop, daemon=True)
            _t.start()
            return _stop

        out = None
        for _ai, (_cc, _ce) in enumerate(_grid_attempts):
            if _ai:
                _task_log(task_id,
                          f"GPU 组装 TDR 后重试 {_ai + 1}/{len(_grid_attempts)}：仅改分块粒度 "
                          f"count={_cc} extent={_ce}；画质点集/SH/webp-effort(4 无损) 均不变")
            args = _build_lod_args(_cc, _ce)
            logger.info(f"[{task_id}] 官方 LOD 命令: {' '.join(args)}")
            _watch_stop = _start_chunk_watch(_cc)
            try:
                out = await _run_cli_capture(args, assemble_timeout, cpu_fallback=False, task_id=task_id)
            except Exception as _ae:
                _msg = str(_ae)
                _hung = ("DEVICE_HUNG" in _msg) or ("DXGI_ERROR" in _msg) or ("createDevice" in _msg)
                if _hung and _ai < len(_grid_attempts) - 1:
                    _task_log(task_id, "检测到 GPU 驱动 TDR(DEVICE_HUNG) ⇒ 清理半产物，等 20s 驱动恢复后重试")
                    try:
                        for _it in list(tmp_dir.iterdir()):
                            if _it.is_dir() and re.fullmatch(r"\d+_\d+", _it.name):
                                shutil.rmtree(_it, ignore_errors=True)
                            elif _it.name == "lod-meta.json":
                                _it.unlink(missing_ok=True)
                    except Exception:  # noqa: BLE001
                        pass
                    await asyncio.sleep(20)
                    continue
                raise
            finally:
                _watch_stop.set()
            _write_status(task_id, "running", 90, "官方 lod-meta 分块组装完成，开始逐档校验...")
            break
        if out is None:
            raise RuntimeError("LOD 组装失败（GPU TDR 重试用尽；产物画质未降，可直接重试）")
        logger.info(f"[{task_id}] 官方 LOD 输出:\n{out[-4000:]}")

        # ★ 收尾校验：官方声明的分块必须全部落盘，否则视为失败（禁止产出半成品）。
        #   校验对象是 _lod_tmp 里的 staged 产物，通过后才搬移进模型目录。
        #   expect_full/ratios 同时把「细档=源全量、各档=细档×比例」钉死（2026-11-01 点数闸门）。
        _verify_lod_product(stage_meta, task_id=task_id, expect_full=(total or None),
                            ratios=([1.0] + coarse_ratios) if total else None)
        _publish_lod_product(stage_meta, out_dir, task_id=task_id)
        _assembled_ok = True
    finally:
        if _assembled_ok:
            # ★ keep_intermediates（2026-11-01 后台参数）：成功后也保留中间 PLY
            #   （归一化 + Morton 预排序 + 各粗档），下次重建秒级复用、只重跑 GPU 组装。
            #   分块与 lod-meta 已被 _publish_lod_product 搬走，这里只剩中间 PLY，不涉及产物污染。
            if cfg.get("keep_intermediates"):
                _kept = [p.name for p in tmp_dir.glob("*.ply") if p.is_file()] if tmp_dir.exists() else []
                _task_log(task_id, f"keep_intermediates=开：保留 {len(_kept)} 个中间 PLY 供下次复用 "
                                   f"({', '.join(_kept[:4])}{'…' if len(_kept) > 4 else ''})")
            else:
                # ★★ 2026-11-20（用户要求「真实检测完整后再删」）：删除前校验
                #   lod-meta + 每块 meta + 7 张纹理全部落盘；不完整就保留供重试。
                #   （发布前 _verify_lod_product 已校验过一遍，这里是删盘前的最终闸门）
                _complete = False
                try:
                    from app.services.collision_convert import _lod_product_complete
                    from app.utils.model_path import get_models_root
                    _rel = str(Path(out_dir).resolve().relative_to(get_models_root().resolve())).replace("\\", "/")
                    _complete = _lod_product_complete(_rel)
                except Exception as _ec:  # noqa: BLE001
                    _task_log(task_id, f"⚠ 完整性校验异常（保留中间件）: {_ec}")
                if _complete:
                    shutil.rmtree(tmp_dir, ignore_errors=True)
                    _task_log(task_id, "🧹 LOD 产物完整校验通过 → 已清理 _lod_tmp 中间文件")
                else:
                    _task_log(task_id, "⚠ LOD 产物完整性校验未通过 → 保留 _lod_tmp 以供重试（不删除）")
        else:
            # ★ 失败（典型 GLI 组装挂）：保留抽稀粗档 _coarse_*.ply 与 _morton.ply，
            #   仅清掉组装半产物（lod-meta.json + 0_0/ 等分块目录），供重试秒级复用，
            #   避免重跑 10+ 分钟抽稀白白烧（2026-10-11 塞尔维亚 967MB 实测：抽稀
            #   14 分钟全成功，仅 GPU 组装两轮挂，重试却要从头抽稀）。
            try:
                for _item in tmp_dir.iterdir():
                    if _item.is_file():
                        # 保留粗档与预排序结果，删其余（含半成品 lod-meta.json）
                        if not (_item.name.startswith("_coarse_")
                                or _item.name.endswith("_morton.ply")):
                            _item.unlink()
                    elif _item.is_dir():
                        shutil.rmtree(_item, ignore_errors=True)  # 0_0/ 等组装分块目录
            except Exception as _ce:
                logger.warning(f"[{task_id}] 失败保留粗档时清理半产物异常（忽略）: {_ce}")

    return meta_path


async def _run_background_lod_build(
    task_id: str,
    model_dir: str,
    file_name: str,
    model_id: str = "",
    src_ply_path: str | None = None,
):
    """
    后台执行建造过程：生成多层级 PlayCanvas octree LOD（lod-meta.json）
    ★ 2026-10-07：改为调用官方实现 _build_lod_official()（100% splat-transform 官方 CLI），
      自研脚本 scripts/build-multi-lod-v4.mjs 已下线。
    在模型源目录原地生成标准官方 octree 格式:
      - lod-meta.json (PlayCanvas octree 索引，含 tree.bound / tree.lods)
      - 0_0/ 等官方分块目录（各级 meta.json + .webp 纹理）
    档位由后台「LOD 转换参数」的 lod_ratios 控制（默认 0.05/0.25/0.6/1.0 四档，最粗 5% 作 L1 剪影）。
    """
    from app.database import async_session_maker
    from app.models.convert_task import ConvertTask
    import subprocess

    # 超时秒数先给内置默认，确保后续 except 分支引用时一定已定义
    timeout_sec = 1800

    try:
        _write_status(task_id, "running", 5,
                      "读取源 PLY，准备生成分级 LOD ...")

        # ★ 读取后台动态配置（LOD 阈值 / 分块粒度 / 级数比例 / 超时）
        cfg = await _load_lod_convert_config()
        timeout_sec = int(cfg.get("timeout_sec") or 1800)

        # 定位源 PLY。
        # ★ 优先用调用方显式传入的路径（用户选中的模型文件本身）——
        #   2026-10-08 修复张冠李戴：旧逻辑无视选中项，"目录里抓 output.ply / 第一个 ply"，
        #   对 models/ 根目录等平铺场景会转成完全不相干的模型（实测 cat-new 被转成了
        #   4aa7e495 的 LOD，90 分钟超时）。
        src_ply = None
        if src_ply_path:
            candidate = Path(src_ply_path)
            # ★ 2026-10-11 放宽：显式源不再限定 .ply——官方 splat-transform 原生支持
            #   sog/spz/meta.json 输入（无原始 PLY 时压缩源降级建造）。
            #   存在性校验保留，「目录里随便抓」的防张冠李戴逻辑不变（仍要求显式路径）。
            if candidate.exists() and candidate.suffix.lower() in (".ply", ".sog", ".spz", ".json"):
                src_ply = candidate
            else:
                logger.warning(
                    f"[{task_id}] 显式 src_ply_path 无效({src_ply_path})，回退目录解析"
                )
        if src_ply is None:
            src_ply = Path(model_dir) / "output.ply"
            if not src_ply.exists():
                plies = sorted(Path(model_dir).glob("*.ply"))
                if not plies:
                    _write_status(task_id, "failed", 0, f"源 PLY 不存在: {model_dir}")
                    # ★ 2026-10-18：早退也落 DB 终态（带 model_id）——否则列表聚合不到，
                    #   用户看不到这条路径的失败（审查 P0-4）
                    await _upsert_db_record(
                        task_id, "failed", 0, f"源 PLY 不存在: {model_dir}",
                        file_name=file_name, target_format="lod-sog", model_id=model_id,
                    )
                    return
                src_ply = plies[0]

        # ★★ 统一路径：按钮/批量/自动三处均直接建造分级 LOD，不再因 scale_split 退化单文件 SOG。
        #   小模型虽不必须 LOD，但保持「任意入口都产出 lod-meta.json」的一致语义，避免记录被
        #   来回改写（2026-10-11 去除 <1M 点单文件退化分支）。

        # ★ 开始时即把真实产物路径写入 DB（幂等 upsert）：转换记录路径列与 open-dir
        #   的 DB 回退依赖它，全程指向模型自身目录而非任务标记目录（2026-10-11，
        #   与批量 runner 行为对齐；status.json 会被中间进度覆盖式重写，DB 不会）
        # ★ 2026-10-18：改 await（原 create_task 与失败分支竞争写序，快速失败时终态可能
        #   被 running 覆盖成僵尸「转换中」；审查 P1-1）+ 补 model_id（审查 P0-1：
        #   该路径此前 model_id 恒 NULL，列表永远看不到它的转换状态）
        await _upsert_db_record(
            task_id, "running", 5, "读取源 PLY，准备生成分级 LOD ...",
            file_name=file_name, target_format="lod-sog",
            output_path=str((Path(model_dir) / "lod-meta.json").resolve()),
            model_id=model_id,
        )

        # ★★ 2026-10-07：LOD 唯一实现 —— 100% 官方 splat-transform 流式 LOD。
        #   原自研脚本 scripts/build-multi-lod-v4.mjs 已下线（见 _build_lod_official 说明）：
        #   其产出对引擎 GSplatOctreeParser 兼容性不可控 + 依赖版本未锁定。
        _write_status(task_id, "running", 10,
                      "生成官方多层级流式 LOD（抽稀粗档 + tag-lod 组装）...")
        try:
            await _build_lod_official(task_id, src_ply, Path(model_dir), cfg, timeout_sec)
        except Exception as e:
            error_msg = str(e)[:2000]
            logger.error(f"[{task_id}] 官方 LOD 生成失败: {error_msg}")
            _write_status(task_id, "failed", 0, f"LOD 生成失败: {error_msg}")

            # ★ 记录失败信息到数据库（2026-10-11 修复 UNIQUE 冲突）：
            #   任务启动时 _upsert_db_record 已插入同 task_id 记录，此处再 INSERT
            #   必触发 sqlite3.IntegrityError(UNIQUE) → 异常被外层 except 捕获后
            #   用「建造异常: sqlite...」覆盖 status.json，把真实 GPU 失败原因
            #   完全掩盖（房子结构图 5ad1c623 实录）。改用幂等 upsert 对齐启动路径。
            await _upsert_db_record(
                task_id, "failed", 0, error_msg[:500],
                file_name=file_name,
                source_format=(src_ply.suffix.lower().lstrip('.') or 'ply'),
                target_format="sog-lod",
                model_id=model_id,
            )
            return

        # 验证 lod-meta.json 是否生成
        lod_file = Path(model_dir) / "lod-meta.json"
        if not lod_file.exists():
            _write_status(task_id, "failed", 0,
                          "lod-meta.json 未生成，请检查脚本输出")
            # ★ 2026-10-18：早退落 DB 终态（审查 P0-4：否则 DB 停 running 成僵尸）
            await _upsert_db_record(
                task_id, "failed", 0, "lod-meta.json 未生成，请检查脚本输出",
                file_name=file_name, target_format="lod-sog", model_id=model_id,
            )
            return

        # ★ 完整性校验（对应文档 §9.4 合格判定）：逐个核对官方声明的分块文件。
        #   只查"有没有分块目录"会让残缺产物蒙混过关（2026-10-08 实测 0_0+2_0 存在、1_0 缺失）。
        try:
            declared_files = _verify_lod_product(lod_file, task_id=task_id)
        except Exception as e:
            _write_status(task_id, "failed", 0, f"LOD 产物不完整: {e}")
            await _upsert_db_record(
                task_id, "failed", 0, f"LOD 产物不完整: {str(e)[:500]}",
                file_name=file_name, target_format="lod-sog", model_id=model_id,
            )
            return
        chunk_dirs = sorted({(Path(model_dir) / f).parent for f in declared_files})

        # 计算总输出大小
        total_size = lod_file.stat().st_size
        for sub in chunk_dirs:
            for f in sub.rglob("*"):
                if f.is_file():
                    total_size += f.stat().st_size

        size_mb = round(total_size / (1024 * 1024), 2)
        # ★ 档位数从官方产物真实读取（lod-meta.json 的 lodLevels），不再写死 3
        try:
            _meta = json.loads(lod_file.read_text(encoding="utf-8"))
            lv = int(_meta.get("lodLevels") or len(chunk_dirs) or 1)
        except Exception:
            lv = len(chunk_dirs) or 1
        _ch = _channel_label(cfg, src_ply)
        _write_status(
            task_id, "completed", 100,
            f"建造完成！{lv} 档流式 LOD 已生成 (总大小 {size_mb}MB) [{_ch}]",
            output_path=str(lod_file),
            file_name=file_name,
            file_size=size_mb,
        )

        # 持久化到数据库
        # ★ 2026-10-11 修复 UNIQUE 冲突：任务启动已插入同 task_id 记录，原裸 INSERT
        #   在成功路径同样必炸（把成功结果误报成「建造异常: sqlite...」，但产物其实
        #   已落盘）。改幂等 upsert，与启动/失败路径统一。
        await _upsert_db_record(
            task_id, "completed", 100,
            f"{lv} 档官方流式 LOD 建造完成 [{_ch}]",
            file_name=file_name,
            source_format=(src_ply.suffix.lower().lstrip('.') or 'ply'),
            target_format="sog-lod",
            file_size=f"{size_mb}MB",
            output_path=str(lod_file),
            model_id=model_id,
        )

        # ★ 同步回写 Model3D：让模型列表/详情直接携带 LOD 产物 URL 与格式标记。
        #   即便不回写，models API 也会按 has_lod 动态重写 stream_url(lod-meta 优先)，
        #   此处写入是双保险 + 给前端显式 stream_format 信号（frontend-route 任务消费）。
        if model_id:
            async with async_session_maker() as db:
                try:
                    from app.models.model import Model3D as _M3D
                    from sqlalchemy import select as _select
                    _mdl = (await db.execute(
                        _select(_M3D).where(_M3D.id == model_id)
                    )).scalar_one_or_none()
                    if _mdl:
                        _rel = str(lod_file.relative_to(MODELS_DIR)).replace("\\", "/")
                        _mdl.stream_url = f"/static-models/{_rel}"
                        # ★ 2026-10-10 修正：同时写 stream_format 列（不只 metadata_json），
                        #   前端 frontend-route 任务按列路由 octree 渲染器，避免只读列时落空。
                        _mdl.stream_format = "lod-sog"
                        # ★ 2026-11-20：写入可查询的 LOD 完成标识（列表/碰撞/运维一眼可判）
                        _lmeta = {}
                        try:
                            _lmeta = json.loads(lod_file.read_text(encoding="utf-8"))
                        except Exception:  # noqa: BLE001
                            _lmeta = {}
                        from datetime import datetime as _dtb, timezone as _tzb
                        _mdl.metadata_json = {
                            **(_mdl.metadata_json or {}),
                            "stream_format": "lod-sog",
                            "lod": {
                                "complete": True,
                                "levels": _lmeta.get("lodLevels"),
                                "chunks": len(_lmeta.get("filenames") or []),
                                "points": _lmeta.get("count"),
                                "dir": _rel,
                                "built_at": _dtb.now(_tzb.utc).isoformat(timespec="seconds"),
                            },
                        }
                        await db.commit()
                        logger.info(
                            f"[{task_id}] 已回写模型 {model_id} stream_url={_mdl.stream_url} "
                            f"stream_format=lod-sog"
                        )
                except Exception as _e:
                    logger.warning(f"[{task_id}] 回写 Model3D LOD 标记失败: {_e}")

            # 注意: has_lod 是动态计算的（检查磁盘上 lod-meta.json 是否存在）
            # 脚本已在上方生成 lod-meta.json，下次 API 列表请求会自动返回 has_lod=true

        logger.info(f"[{task_id}] 建造过程完成, lod-meta.json: {lod_file}")

    except subprocess.TimeoutExpired:
        # 实际超时由后台配置 timeout_sec 控制（默认 1800s = 30 分钟），文案与实现保持一致
        _write_status(task_id, "failed", 0, f"建造过程超时 (> {timeout_sec // 60} 分钟)")
        # ★ 2026-10-18：外层异常也落 DB 终态（审查 P0-4：超时/未知异常曾只写 status.json，
        #   DB 停 running ⇒ 列表永久「转换中」僵尸）
        await _upsert_db_record(
            task_id, "failed", 0, f"建造过程超时 (> {timeout_sec // 60} 分钟)",
            file_name=file_name, target_format="lod-sog", model_id=model_id,
        )
    except Exception as e:
        logger.exception(f"[{task_id}] 建造过程异常")
        _write_status(task_id, "failed", 0, f"建造异常: {e}")
        await _upsert_db_record(
            task_id, "failed", 0, f"建造异常: {str(e)[:500]}",
            file_name=file_name, target_format="lod-sog", model_id=model_id,
        )


@router.get("/model-convert/system-memory", summary="本机内存信息（前端大文件提醒动态决策）")
async def get_system_memory():
    """返回本机总内存/可用内存（MB）。

    只读、无敏感信息，供前端把「大文件转换提醒」从写死 50MB 改为按真实内存动态判断：
    16GB 机器转数百 MB 乃至 1-3GB 模型不应误弹窗，只有估算峰值逼近可用内存时才确认。
    """
    try:
        import psutil
        vm = psutil.virtual_memory()
        return {
            "total_mb": round(vm.total / 1048576),
            "available_mb": round(vm.available / 1048576),
            "used_percent": vm.percent,
        }
    except Exception as e:  # noqa: BLE001  psutil 缺失等异常必须显式报错而非静默 0
        raise HTTPException(status_code=500, detail=f"读取内存信息失败: {e}")


async def _auto_convert_to_lod(
    task_id: str,
    input_path: Path,
    out_dir: Path,
    file_name: str,
    src_ext: str,
    model_id: str,
    cfg: dict,
    _skip_global_lock: bool = False,
) -> None:
    """自动转流式路径的【大模型】分支：官方分级 LOD。

    与 _run_background_lod_build 共用 _build_lod_official（100% 官方 splat-transform 流程），
    保证与官方代码完全一致。产出 lod-meta.json，并回写 models_3d.stream_url，
    使 showcase 直接走 octree 最粗层首帧（根治 L1 时延痛点）。

    仅对「自动转流式」中探测到 ≥ 分级阈值的高斯数的 PLY/SPZ 源调用。
    """
    from app.database import async_session_maker
    from app.models.model import Model3D
    from sqlalchemy import select

    out_dir = Path(out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    # ★ 2026-10-18：入口即把 DB 记录的 target_format 修正为 sog-lod 并落 5% 进度——
    #   上传 auto 模式的初始记录 target 是 "streaming"（路由未定），列表聚合按
    #   target_format 识别 LOD 任务；同时补 model_id（审查 P0-2：该路径此前恒 NULL）。
    await _upsert_db_record(
        task_id, "running", 5, "分级 LOD 建造中（自动路由）...",
        file_name=file_name, source_format=src_ext.lstrip("."),
        target_format="sog-lod", model_id=model_id,
    )
    try:
        lod_meta = await _build_lod_official(
            task_id, input_path, out_dir, cfg, int(cfg.get("timeout_sec") or 1800),
            _skip_global_lock=_skip_global_lock,
        )
    except Exception as e:
        _write_status(task_id, "failed", 0, f"自动分级 LOD 生成失败: {str(e)[:2000]}")
        # ★ 2026-10-18：失败落 DB 终态（审查 P0-2/P0-4）
        await _upsert_db_record(
            task_id, "failed", 0, f"自动分级 LOD 生成失败: {str(e)[:500]}",
            file_name=file_name, source_format=src_ext.lstrip("."),
            target_format="sog-lod", model_id=model_id,
        )
        return
    if not (lod_meta and lod_meta.exists()):
        # _build_lod_official 内部已写失败状态（status.json）；此处补 DB 终态防僵尸
        await _upsert_db_record(
            task_id, "failed", 0, "LOD 产物缺失（lod-meta.json 未生成）",
            file_name=file_name, source_format=src_ext.lstrip("."),
            target_format="sog-lod", model_id=model_id,
        )
        return

    total_bytes = lod_meta.stat().st_size + sum(
        f.stat().st_size for f in out_dir.rglob("*.webp")
    )
    size_mb = round(total_bytes / (1024 * 1024), 2)
    msg = f"自动转换完成(分级LOD): lod-meta.json + 分块 ({size_mb}MB)"
    _write_status(
        task_id, "completed", 100, msg,
        output_path=str(lod_meta), file_name=file_name,
        file_size=f"{size_mb}MB", format="lod-sog",
        output_files=_scan_output_files(task_id)["output_files"],
        task_dir=str((OUTPUT_DIR / task_id).absolute()),
    )
    try:
        # ★ upsert 而非盲插（2026-10-10 修复「完成后无 output_path → 预览/导入全废」）：
        #   提交时 _upsert_db_record 已按 task_id 建记录，完成后必须 UPDATE 同一条；
        #   盲 db.add 撞 task_id 唯一约束 → IntegrityError 被吞 → DB 永远停留在
        #   「已提交」文案、output_path 为空 → 预览「无法解析路径」/导入无路径可用。
        await _upsert_db_record(
            task_id, "completed", 100, msg,
            file_name=file_name, source_format=src_ext.lstrip("."),
            target_format="sog-lod", file_size=f"{size_mb}MB",
            output_path=str(lod_meta),
            model_id=model_id,
        )
        if model_id:
            async with async_session_maker() as db:
                mdl = (await db.execute(
                    select(Model3D).where(Model3D.id == model_id)
                )).scalar_one_or_none()
                if mdl:
                    rel = str(lod_meta.relative_to(MODELS_DIR)).replace("\\", "/")
                    mdl.stream_url = f"/static-models/{rel}"
                    mdl.metadata_json = {**(mdl.metadata_json or {}), "stream_format": "lod-sog"}
                    await db.commit()
    except Exception as e:
        logger.error(f"[{task_id}] LOD 结果回写 DB 失败(转换本身已成功): {e}")

    # ★ 成功后清理任务目录内的源副本（upload 入口的 input.ply 与产物并存属纯冗余；
    #   失败时不删，保留供续传重试）。防护：仅删任务目录内的 input.*，绝不碰模型库原文件。
    try:
        if input_path.exists() and input_path.resolve().parent == out_dir.resolve():
            input_path.unlink()
            logger.info(f"[{task_id}] 已清理任务目录内源副本 {input_path.name}（成功后不再保留）")
    except Exception as e:
        logger.warning(f"[{task_id}] 清理源副本失败（不影响转换结果）: {e}")


@router.post("/model-convert/upload", summary="上传并转换3D模型格式（异步）")
async def upload_and_convert(
    file: UploadFile = File(...),
    target_format: str = Form("auto"),
    quality: str = Form("standard"),
    model_id: str = Form(""),
    auto_lod: bool = Form(True),  # ★ 单传/批量统一；≥30MB 由「文件大小」强制 LOD（见 _auto_convert 路由），此开关不再用于跳过
    current_user: User = Depends(require_role("admin")),
):
    """
    上传3D模型文件并启动异步后台转换
    - target_format="auto"（默认）：自动转换所有流式渲染格式（推荐）
      自动生成 meta.json + .webp 纹理 + 更新 stream_url 到数据库
      用户只需上传文件，无需手动选择格式
    - 手动指定格式：按传统方式转换到指定格式
    """
    src_ext = Path(file.filename).suffix.lower()
    dst_ext = f".{target_format.lstrip('.')}"
    content = await file.read()
    task_id = str(uuid.uuid4())
    temp_dir = OUTPUT_DIR / task_id
    temp_dir.mkdir(parents=True, exist_ok=True)
    input_path = temp_dir / f"input{src_ext}"
    input_path.write_bytes(content)
    file_size_mb = round(len(content) / (1024 * 1024), 2)

    # ====== AUTO 模式：异步后台生成流式渲染数据 ======
    if target_format == "auto":
        # 注意：本地 splat-transform CLI 不是必须项。
        # 开源标准路径是 Node 微服务（@playcanvas/splat-transform v2.4.0，GPU 加速），
        # 仅当 Node 服务不可用时才回退本地 CLI。此处不提前硬性校验 CLI，
        # 由后台 _run_background_auto_convert 自行决策（Node → CLI → 报错），
        # 避免「Node 服务正常却因没装 CLI 直接报 未安装」的误判。
        tool = shutil.which("splat-transform.cmd") or shutil.which("splat-transform")

        # 定义 GSplat 格式（可转流式）和 网格格式（不可转流式）
        gsplat_inputs = {'.ply', '.compressed.ply', '.sog', '.spz', '.splat', '.ksplat', '.lcc'}
        mesh_only = {'.glb', '.gltf', '.obj', '.stl', '.fbx'}

        if src_ext in mesh_only:
            raise HTTPException(
                status_code=400,
                detail=f".{src_ext.lstrip('.')} 是传统网格格式（三角形面片），"
                       f"不是高斯泼溅格式（点云），无法转换为流式渲染数据。"
                       f"支持自动转换的 GSplat 格式: .ply .spz .sog .splat .ksplat"
            )
        if src_ext not in gsplat_inputs:
            raise HTTPException(
                status_code=400,
                detail=f".{src_ext.lstrip('.')} 不是支持的 3D 格式。"
                       f"支持自动转换的 GSplat 格式: .ply .spz .sog .splat .ksplat"
            )

        # 写入初始状态（磁盘 + 数据库双写，确保刷新不丢失）
        _write_status(
            task_id, "running", 0, "任务已提交，等待处理...",
            source_format=src_ext.lstrip("."),
            target_format="streaming",
            file_name=file.filename,
            file_size_mb=f"{file_size_mb}MB",
        )
        # ★ 立即写 DB 记录（history 接口能查到运行中的任务）
        # ★ 2026-10-18：补 model_id（审查 P0-2：上传路径的任务此前无归属，列表看不到进度）
        asyncio.create_task(_upsert_db_record(
            task_id, "running", 0, "任务已提交，等待处理...",
            file_name=file.filename,
            source_format=src_ext.lstrip("."),
            target_format="streaming",
            file_size=f"{file_size_mb}MB",
            model_id=model_id,
        ))

        # 后台执行自动转换（异步，不阻塞 HTTP 响应）
        asyncio.create_task(_run_background_auto_convert(
            task_id, temp_dir, input_path, src_ext,
            file.filename, file_size_mb, model_id=model_id, auto_lod=auto_lod,
        ))

        return {
            "task_id": task_id,
            "message": "自动转换任务已提交，请通过状态接口查询进度",
            "status_url": f"/api/v1/settings/model-convert/status/{task_id}",
        }

    # ====== 传统单格式转换 ======
    output_path = temp_dir / f"output{dst_ext}"

    # ====== 分级 LOD（官方流式）：上传直转 ======
    # ★ 2026-10-09：此前上传选 sog-lod 直接 400（"需从模型库发起"），用户在下拉里
    #   看得到却用不了。现上传源文件已在 temp_dir，直接复用官方建造器即可，与
    #   模型库「建造过程」走同一 _build_lod_official（100% 官方 splat-transform）。
    #   注：显式选择 LOD 时不再做 <100万点降级——用户点名要 LOD 就给他 LOD。
    if target_format == "sog-lod":
        gsplat_inputs = {'.ply', '.compressed.ply', '.sog', '.spz', '.splat', '.ksplat'}
        mesh_only = {'.glb', '.gltf', '.obj', '.stl', '.fbx'}
        if src_ext in mesh_only:
            raise HTTPException(
                status_code=400,
                detail=f".{src_ext.lstrip('.')} 是传统网格格式（三角形面片），无法建造分级 LOD。"
                       f"支持的高斯格式: .ply .spz .sog .splat .ksplat"
            )
        if src_ext not in gsplat_inputs:
            raise HTTPException(
                status_code=400,
                detail=f".{src_ext.lstrip('.')} 不是支持的高斯泼溅格式。"
                       f"支持建造分级 LOD 的格式: .ply .spz .sog .splat .ksplat"
            )

        _write_status(
            task_id, "running", 0, "分级 LOD 建造已提交，等待处理...",
            source_format=src_ext.lstrip("."),
            target_format="sog-lod",
            file_name=file.filename,
            file_size_mb=f"{file_size_mb}MB",
        )
        asyncio.create_task(_upsert_db_record(
            task_id, "running", 0, "分级 LOD 建造已提交，等待处理...",
            file_name=file.filename,
            source_format=src_ext.lstrip("."),
            target_format="sog-lod",
            file_size=f"{file_size_mb}MB",
            model_id=model_id,
        ))
        lod_cfg = await _load_lod_convert_config()
        asyncio.create_task(_auto_convert_to_lod(
            task_id, input_path, temp_dir, file.filename, src_ext, model_id or "", lod_cfg,
        ))
        return {
            "task_id": task_id,
            "message": "分级 LOD 建造任务已提交，请通过状态接口查询进度",
            "status_url": f"/api/v1/settings/model-convert/status/{task_id}",
        }

    converter = SUPPORTED_CONVERSIONS.get((src_ext, dst_ext))
    if not converter:
        raise HTTPException(status_code=400, detail=f"不支持 {src_ext} → {dst_ext} 转换")

    _write_status(
        task_id, "running", 0, "任务已提交，等待处理...",
        source_format=src_ext.lstrip("."),
        target_format=dst_ext.lstrip("."),
        file_name=file.filename,
        file_size_mb=file_size_mb,
    )
    # ★ 立即写 DB 记录
    asyncio.create_task(_upsert_db_record(
        task_id, "running", 0, "任务已提交，等待处理...",
        file_name=file.filename,
        source_format=src_ext.lstrip("."),
        target_format=dst_ext.lstrip("."),
        file_size=f"{file_size_mb}MB",
    ))
    asyncio.create_task(_run_background_conversion(
        task_id, input_path, output_path, converter, quality, dst_ext,
        f"{Path(file.filename).stem}{dst_ext}",
        source_format=src_ext.lstrip("."),
        file_size_str=f"{file_size_mb}MB",
    ))

    return {
        "task_id": task_id,
        "message": "转换任务已提交，请通过状态接口查询进度",
        "status_url": f"/api/v1/settings/model-convert/status/{task_id}",
    }


@router.post("/model-convert/from-library", summary="从模型库中选择模型进行格式转换（异步）")
async def convert_from_library(
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """
    从模型库中选择模型进行异步后台格式转换
    接受 JSON body: {"model_id": "...", "target_format": "auto|glb|...", "quality": "standard|high|ultra"}
    """
    from sqlalchemy import select
    body = await request.json()
    model_id = body.get("model_id", "")
    target_format = body.get("target_format", "glb")
    quality = body.get("quality", "standard")
    if not model_id:
        raise HTTPException(status_code=422, detail="model_id 不能为空")
    result = await db.execute(select(Model3D).where(Model3D.id == model_id))
    model = result.scalar_one_or_none()
    if not model:
        raise HTTPException(status_code=404, detail="模型不存在")

    src_ext = f".{model.format}"
    dst_ext = f".{target_format.lstrip('.')}"

    # 查找模型文件：将 /static-models/{path} 映射到 {PROJECT_ROOT}/models/{path}
    # ★ 先解码 URL 编码（中文文件名如 %E6%9D%91%E8%90%BD → 村落），再解析路径
    from urllib.parse import unquote
    raw_url = model.model_url or ""
    raw_url_decoded = unquote(raw_url)
    if raw_url_decoded.startswith("/static-models/"):
        rel_path = raw_url_decoded[len("/static-models/"):]
        model_path = PROJECT_ROOT / "models" / rel_path
    elif raw_url.startswith("/static-models/"):
        rel_path = raw_url[len("/static-models/"):]
        model_path = PROJECT_ROOT / "models" / rel_path
    else:
        # 直接使用原始路径尝试
        model_path = Path(raw_url)

    if not model_path.exists():
        logger.error(f"模型文件路径无效: {raw_url} -> tried {model_path}")
        raise HTTPException(status_code=404, detail=f"模型文件不存在: {raw_url}")

    task_id = str(uuid.uuid4())
    output_dir = OUTPUT_DIR / task_id
    output_dir.mkdir(parents=True, exist_ok=True)

    # 获取模型文件大小
    try:
        msize = model_path.stat().st_size / (1024 * 1024)
        file_size_str = f"{msize:.1f}MB"
    except Exception:
        file_size_str = "-"

    # ====== AUTO 模式 ======
    if target_format == "auto":
        src_ext_val = src_ext.lstrip(".")
        gsplat_inputs = {'.ply', '.compressed.ply', '.sog', '.spz', '.splat', '.ksplat'}
        mesh_only = {'.glb', '.gltf', '.obj', '.stl', '.fbx'}
        if src_ext in mesh_only:
            raise HTTPException(
                status_code=400,
                detail=f".{src_ext.lstrip('.')} 是传统网格格式（三角形面片），"
                       f"不是高斯泼溅格式（点云），无法转换为流式渲染数据。"
                       f"支持自动转换的 GSplat 格式: .ply .spz .sog .splat .ksplat"
            )
        if src_ext not in gsplat_inputs:
            raise HTTPException(
                status_code=400,
                detail=f".{src_ext.lstrip('.')} 不是支持的 3D 格式。"
                       f"支持自动转换的 GSplat 格式: .ply .spz .sog .splat .ksplat"
            )

        _write_status(
            task_id, "running", 0, "任务已提交，等待处理...",
            source_format=src_ext_val,
            target_format="streaming",
            file_name=f"{model.name}_auto",
            file_size_mb=file_size_str,
        )

        # 拷贝模型文件到临时目录
        # ★ 所有点云源格式（已在 models/ 下）直接复用原路径，不复制；
        #   mesh 格式(.glb/.obj/.gltf)本就不会进此分支（流式只支持点云）
        POINT_CLOUD_EXTS = {'.ply', '.spz', '.sog', '.splat', '.ksplat'}
        if model_path.suffix.lower() not in POINT_CLOUD_EXTS:
            shutil.copy2(str(model_path), str(output_dir / f"input{src_ext}"))
            task_input = output_dir / f"input{src_ext}"
        else:
            task_input = model_path

        asyncio.create_task(_run_background_auto_convert(
            task_id, output_dir, task_input, src_ext,
            f"{model.name}_auto", msize, model_id=model.id,
        ))

        return {
            "task_id": task_id,
            "message": "自动转换任务已提交，请通过状态接口查询进度",
            "status_url": f"/api/v1/settings/model-convert/status/{task_id}",
        }

    # ====== 建造过程 (多层级LOD) ======
    if target_format == "sog-lod":
        model_dir = _lod_publish_dir(model_path, model_path.parent)  # models/supersplat/{id}/ 或 converted/{stem}/
        # ★ 单一权威源解析（与批量 batch-lod 共用 _resolve_lod_source_for_model）：
        #   优先原始 PLY（model_url_fallback / original_url / 同目录 / models 根），
        #   无原始 PLY 才降级用压缩源（sog/spz/meta.json）本身建造（二次量化、更慢）。
        #   避免 from-library 与批量各写一套解析导致行为分叉（用户要求去重）。
        src_ply, lod_degraded = await _resolve_lod_source_for_model(model, model_dir)
        if src_ply is None:
            raise HTTPException(
                status_code=400,
                detail="未找到可建造 LOD 的源文件（需原始 PLY / SOG / meta.json 之一存在）",
            )
        _write_status(
            task_id, "running", 0,
            "建造过程已提交，等待处理..." + (
                "（无原始 PLY，使用压缩源降级建造，较慢）" if lod_degraded else ""
            ),
            source_format=model_path.suffix.lstrip("."),
            target_format="sog-lod",
            file_name=f"{model.name}_LOD建造",
            file_size_mb=file_size_str,
        )

        # ★ 显式传入已解析的源文件，杜绝后台协程再做一次"目录里随便抓"的解析
        if lod_degraded:
            logger.warning(
                f"[{task_id}] 模型 {model.name} 无原始 PLY，以压缩源 {src_ply.name} 降级建造 LOD"
                f"（webp 重解码 + 二次量化，建议后续补传原始 PLY）"
            )
        asyncio.create_task(_run_background_lod_build(
            task_id, str(model_dir), f"{model.name}_LOD建造", model_id=model.id,
            src_ply_path=str(src_ply),
        ))

        return {
            "task_id": task_id,
            "message": "建造过程任务已提交，请通过状态接口查询进度" + (
                "（无原始 PLY，已用压缩源降级建造）" if lod_degraded else ""
            ),
            "status_url": f"/api/v1/settings/model-convert/status/{task_id}",
        }

    # ====== 传统单格式转换 ======
    converter = SUPPORTED_CONVERSIONS.get((src_ext, dst_ext))
    if not converter:
        raise HTTPException(status_code=400, detail=f"不支持 {src_ext} → {dst_ext} 转换")

    output_path = output_dir / f"output{dst_ext}"

    # 写入初始状态
    _write_status(
        task_id, "running", 0, "任务已提交，等待处理...",
        source_format=model.format,
        target_format=dst_ext.lstrip("."),
        file_name=f"{model.name}_{target_format}",
        file_size_mb=file_size_str,
    )

    # 后台执行转换（含数据库持久化）
    asyncio.create_task(_run_background_conversion(
        task_id, model_path, output_path, converter, quality, dst_ext,
        f"{model.name}_{target_format}",
        source_format=model.format,
        file_size_str=file_size_str,
    ))

    return {
        "task_id": task_id,
        "message": "转换任务已提交，请通过状态接口查询进度",
        "status_url": f"/api/v1/settings/model-convert/status/{task_id}",
    }


@router.get("/model-convert/status/{task_id}", summary="查询转换任务状态")
@limiter.exempt
async def get_convert_status(task_id: str, request: Request):
    """
    查询转换任务的实时状态
    返回: { task_id, status(running/completed/failed), progress(0-100), message, ... }
    """
    status = _read_status(task_id)
    now = time.time()

    # 检测卡住任务：running 超过 2 小时且无 meta.json → 标记为失败
    if status["status"] == "running":
        task_dir = OUTPUT_DIR / task_id
        has_meta = task_dir.exists() and (task_dir / "meta.json").exists()
        updated_at_str = status.get("updated_at", "")
        is_stale = False
        if updated_at_str:
            try:
                updated_ts = time.mktime(time.strptime(updated_at_str, "%Y-%m-%d %H:%M:%S"))
                if now - updated_ts > 7200 and not has_meta:
                    is_stale = True
            except Exception:
                pass
        if is_stale:
            _write_status(task_id, "failed", 0, "转换超时或进程崩溃")
            return {"task_id": task_id, "status": "failed", "progress": 0, "message": "转换超时或进程崩溃"}
        if has_meta:
            _write_status(task_id, "completed", 100, "转换已完成")
            return {"task_id": task_id, "status": "completed", "progress": 100, "message": "转换已完成"}

    if status["status"] == "not_found":
        # ★ 2026-10-30：碰撞体任务的状态文件已随产物移入「模型目录/collision/」，
        #   进程重启后注册表为空 → 这里先回退查 DB（ConvertTask 是持久真源），
        #   避免「转换记录」页把已完成的历史任务误标成 failed/状态丢失。
        try:
            from sqlalchemy import select as _sel0
            from app.database import async_session_maker as _asm0
            from app.models.convert_task import ConvertTask as _CT0
            async with _asm0() as _db0:
                _row = (await _db0.execute(
                    _sel0(_CT0).where(_CT0.task_id == task_id)
                )).scalar_one_or_none()
            if _row is not None:
                return {
                    "task_id": task_id,
                    "status": _row.status,
                    "progress": _row.progress or 0,
                    "message": _row.message or "",
                    "output_path": _row.output_path or "",
                    "outputPath": _row.output_path or "",
                    "target_format": _row.target_format,
                    "targetFormat": _row.target_format,
                    "from_db": True,
                }
        except Exception as _e0:  # noqa: BLE001 — DB 不可用则继续走旧回退
            logger.debug(f"[{task_id}] 状态 DB 回退失败: {_e0}")

        # 回退：检查是否有已完成文件的遗留任务目录
        task_dir = OUTPUT_DIR / task_id
        if task_dir.exists():
            # 检查是否有 meta.json（流式格式）
            meta_path = task_dir / "meta.json"
            if meta_path.exists():
                webp_files = list(task_dir.glob("*.webp"))
                size_mb = sum(f.stat().st_size for f in webp_files) / (1024 * 1024) if webp_files else 0
                return {
                    "task_id": task_id,
                    "status": "completed",
                    "progress": 100,
                    "message": f"自动转换完成: meta.json + {len(webp_files)} 个纹理 ({size_mb:.1f}MB)",
                    "output_path": str(meta_path),
                    "outputPath": str(meta_path),
                    "target_format": "streaming",
                    "targetFormat": "streaming",
                    "format": "streaming",
                    "file_size": round(size_mb, 2),
                }
            # 回退：检查 output.* 文件
            output_files = [f for f in task_dir.iterdir() if f.is_file() and f.name.startswith("output")]
            if output_files:
                of = output_files[0]
                size_mb = of.stat().st_size / (1024 * 1024)
                return {
                    "task_id": task_id,
                    "status": "completed",
                    "progress": 100,
                    "message": f"转换成功 ({size_mb:.1f}MB)",
                    "output_path": str(of),
                    "file_size": round(size_mb, 2),
                }
            return {"task_id": task_id, "status": "running", "progress": 0, "message": "正在处理..."}
    return status


@router.get("/model-convert/download/{task_id}", summary="下载转换后的模型文件")
async def download_converted(task_id: str):
    """下载指定转换任务的输出文件

    - 流式格式(meta.json+webp): 打包为 zip 返回
    - 单一文件格式: 直接返回该文件
    """
    task_dir = OUTPUT_DIR / task_id
    if not task_dir.exists():
        raise HTTPException(status_code=404, detail="任务不存在")

    # 优先检测流式输出目录
    meta_file = task_dir / "meta.json"
    if meta_file.exists():
        # 打包 meta.json + webp 纹理
        zip_path = task_dir / f"{task_id}-streaming.zip"
        with zipfile.ZipFile(zip_path, 'w', zipfile.ZIP_DEFLATED) as zf:
            for f in task_dir.iterdir():
                if f.is_file() and f.suffix in {'.json', '.webp'}:
                    zf.write(f, arcname=f.name)
        return FileResponse(
            path=str(zip_path),
            filename=f"{task_id}-streaming.zip",
            media_type="application/zip",
            headers={"Content-Disposition": f'attachment; filename="{task_id}-streaming.zip"'}
        )

    output_files = [f for f in task_dir.iterdir() if f.is_file() and f.name.startswith("output")]
    if not output_files:
        raise HTTPException(status_code=404, detail="输出文件不存在")

    output_path = output_files[0]
    return FileResponse(
        path=str(output_path),
        filename=output_path.name,
        media_type="application/octet-stream",
        headers={"Content-Disposition": f'attachment; filename="{output_path.name}"'},
    )


def _convert_failure_kind(msg: str) -> str:
    """把失败文案归类，前端据此显示「内存不足·可重试 / 服务中断·可重试」等，避免一律红"失败"。

    memory       : LOD 建造内存闸门（可用内存 < 5GB）—— 释放内存后重试即可
    orphan       : 源模型已删除（孤儿记录）
    interrupted  : 进程被杀 / 服务重启 / 心跳超时（只到"已获得槽位"或超时）
    error        : 其它真错误
    """
    m = str(msg or "")
    if "可用内存不足" in m:
        return "memory"
    if "孤儿记录" in m or "源模型已删除" in m:
        return "orphan"
    if "已获得本机建造槽位" in m:
        return "interrupted"
    if "status.json" in m or "心跳" in m or "超时" in m or "中断" in m:
        return "interrupted"
    return "error"


@router.get("/model-convert/history", summary="获取转换历史记录")
async def get_convert_history(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """
    获取所有转换历史记录（已持久化到数据库，刷新不丢失）
    - 读取 DB 中的 ConvertTask 记录
    - 合并扫描 output 目录中未记录到 DB 的遗留任务
    """
    from sqlalchemy import select, desc
    from app.models.convert_task import ConvertTask

    items = []

    # 1. 读取数据库记录
    result = await db.execute(
        select(ConvertTask).order_by(desc(ConvertTask.created_at)).limit(200)
    )
    db_records = result.scalars().all()
    seen_task_ids = set()
    # ★ 2026-11-04（「高斯点数/分块」列）：model_id → converted 目录名，一次性建索引。
    #   批量/碰撞记录的 file_name 带后缀（_LOD生成 / 碰撞体 · x），直接拿 stem 对不上目录，
    #   而 models_3d 的 stream_url/model_url 里一定有 converted/<name>/，以此为准。
    _mid2dir: dict = {}
    try:
        from sqlalchemy import select as _sel3
        for _mr in (await db.execute(_sel3(Model3D.id, Model3D.model_url, Model3D.stream_url))).all():
            for _u in (_mr[2], _mr[1]):
                _uu = str(_u or "")
                if "/static-models/" not in _uu:
                    continue
                import urllib.parse as _up
                _rel = _up.unquote(_uu.split("/static-models/", 1)[1].split("?")[0]).strip("/")
                _parts = _rel.split("/")
                if len(_parts) >= 2 and _parts[0] == "converted":
                    _mid2dir[_mr[0]] = _parts[1]
                    break
    except Exception as _e:  # noqa: BLE001
        logger.debug(f"[history] 建立 model→converted 目录索引失败（忽略）: {_e}")
    # 现存模型 id 集合：**源模型已删除的失败记录不再展示**（它们是巡检归档的孤儿记录，
    # 留着只会让用户以为"这么多失败"，实际无可操作对象）。
    try:
        from app.models.model import Model3D as _M3
        _alive_ids = set((await db.execute(select(_M3.id))).scalars().all())
    except Exception as _e:  # noqa: BLE001
        logger.debug(f"[history] 读取现存模型 id 失败（跳过滤孤儿）: {_e}")
        _alive_ids = None

    for r in db_records:
        if (r.status == "failed" and _alive_ids is not None
                and r.model_id and r.model_id not in _alive_ids):
            continue   # 孤儿记录：模型已删，不展示
        seen_task_ids.add(r.task_id)
        # ★ 自动修正：DB 里 status 仍为 running 但实际已完成的任务（进程退出后未更新 DB）
        EXPECTED_WEBP_COUNT = 6  # means_l/u, quats, scales, opacities, sh0
        if r.status == "running":
            task_dir = OUTPUT_DIR / r.task_id
            if task_dir.exists():
                meta_path = task_dir / "meta.json"
                status_path = task_dir / "status.json"
                # 实际已完成：有 meta.json 或 status.json 标记 completed
                actually_completed = False
                if meta_path.exists():
                    actually_completed = True
                elif status_path.exists():
                    try:
                        sd = json.loads(status_path.read_text(encoding="utf-8"))
                        if sd.get("status") == "completed":
                            actually_completed = True
                    except Exception:
                        pass
                if actually_completed:
                    r.status = "completed"
                    r.progress = 100
                    r.message = r.message or "转换完成"
                    try:
                        output_meta = task_dir / "meta.json"
                        if output_meta.exists():
                            r.output_path = str(output_meta)
                        await db.commit()
                        logger.info(f"[history] 自动修正任务 {r.task_id} status: running → completed")
                    except Exception as e:
                        logger.warning(f"[history] 修正任务 {r.task_id} DB 状态失败: {e}")
                else:
                    # ★ 僵尸检测：status=running 但进程已死 + 超时无输出
                    # 根据实际生成文件数返回精确状态（而非简单标 failed）
                    is_zombie = False
                    zombie_reason = ""
                    actual_webp_count = 0

                    # ★ 前置检查：任务是否在活跃队列中（正在运行 → 绝非僵尸）
                    #   _RUNNING_PROCS 是已注册子进程的运行中任务表（即 _ACTIVE_TASKS 的真源）
                    # ★ 2026-11-03（#64）：force-start 标记只说明"用户要求跳过排队"，**不证明进程还活着**。
                    #   旧写法把该标记直接当活跃 ⇒ 标记泄漏的记录永久豁免僵尸检测，页面挂着 running
                    #   且「已运行」按 started_at 一直涨（冰河期实测 1h18m 无一次状态刷新）。
                    #   现在只有「子进程在册」算硬活跃；仅有 force 标记时还要求 status.json 近 10 分钟有更新。
                    _force_live = False
                    if r.task_id in _FORCE_START_TASKS and status_path.exists():
                        try:
                            _force_live = (time.time() - status_path.stat().st_mtime) < 600
                        except OSError:
                            _force_live = False
                    is_actively_running = (
                        r.task_id in _RUNNING_PROCS
                        or (r.task_id in _FORCE_START_TASKS and _force_live)
                    )

                    if not is_actively_running:
                        # 检查1: status.json 超过 30 分钟未更新（SOG 大文件解码可能需较长时间）
                        if status_path.exists():
                            try:
                                mtime = status_path.stat().st_mtime
                                stale_secs = time.time() - mtime
                                if stale_secs > 1800:  # 30 分钟（原 10 分钟对 SOG 太短）
                                    zombie_reason = f"status.json 已 {stale_secs//60} 分钟未更新"
                                    # ★ 2026-11-06（《千年处州入画来》实锤）：磁盘若已写明**终态 + 可操作原因**
                                    #   （实测 status.json=failed「可用内存不足 2.2GB，需 ≥5GB」），
                                    #   就不许再用「心跳超时」盖掉它——否则用户看到超时、真因只躺在磁盘里，
                                    #   重试方向直接被带偏（本例 DB 挂了近 2 小时 running/5% 后就被改成超时）。
                                    try:
                                        _sd = json.loads(status_path.read_text(encoding="utf-8"))
                                    except Exception:  # noqa: BLE001 —— 读不动就沿用通用超时文案
                                        _sd = {}
                                    if str(_sd.get("status") or "").lower() == "failed" and _sd.get("message"):
                                        zombie_reason = (f"磁盘已记失败：{str(_sd['message'])[:180]}"
                                                         f"（{stale_secs // 60} 分钟未更新）")
                                    is_zombie = True
                            except Exception:
                                pass
                        # 检查2: 有 webp 文件但缺 meta.json（OOM 在最后一步 kill）
                        if not is_zombie and not meta_path.exists():
                            webp_files = list(task_dir.glob("*.webp"))
                            actual_webp_count = len(webp_files)
                            if actual_webp_count >= 1:
                                zombie_reason = f"已生成 {actual_webp_count}/{EXPECTED_WEBP_COUNT} 个 webp 但缺 meta.json"
                                is_zombie = True

                    if is_zombie:
                        # 根据实际完成度设置状态
                        if actual_webp_count >= EXPECTED_WEBP_COUNT - 1:
                            # 几乎完成，只差 meta → partial（部分完成）
                            r.status = "partial"
                            r.progress = 95
                            r.message = f"部分完成({actual_webp_count}/{EXPECTED_WEBP_COUNT} webp 已生成，缺 meta.json)"
                        elif actual_webp_count > 0:
                            # 部分生成
                            r.status = "partial"
                            r.progress = min(50 + actual_webp_count * 8, 90)
                            r.message = f"部分完成({actual_webp_count}/{EXPECTED_WEBP_COUNT} webp)"
                        else:
                            # 完全没生成 webp（解码阶段就 OOM）
                            r.status = "failed"
                            r.progress = 0
                            r.message = f"转换异常终止({zombie_reason})"
                        try:
                            await db.commit()
                            logger.info(f"[history] 僵尸任务 {r.task_id} 标记 {r.status}: {r.message}")
                        except Exception as e:
                            logger.warning(f"[history] 僵尸任务 DB 更新失败: {e}")
        item = r.to_dict()
        if str(item.get("status") or "") == "failed":
            item["failureKind"] = _convert_failure_kind(item.get("message") or "")
        # ★ 2026-11-03（#62 展示准确性）：
        #   ① 真实耗时：合并 status.json 的 started_at/elapsed_sec（前端此前从"页面打开"计时）；
        #   ② 大小补全：auto-lod 记录创建时未写 file_size ⇒ 页面显示空/0.0MB。
        #      这里按源文件名在 models/ztx、uploads 下找真实源文件大小并格式化（<1MB 用 KB）。
        try:
            _sp = OUTPUT_DIR / r.task_id / "status.json"
            if _sp.exists():
                _st = json.loads(_sp.read_text(encoding="utf-8"))
                if _st.get("started_at"):
                    item["started_at"] = _st["started_at"]
                if isinstance(_st.get("elapsed_sec"), int) and _st["elapsed_sec"] >= 0:
                    item["elapsed_sec"] = _st["elapsed_sec"]
        except Exception:  # noqa: BLE001
            pass
        try:
            _fs = (item.get("file_size") or "").strip()
            if (not _fs) or _fs.startswith("0.0"):
                _sz = _lookup_source_size(r.file_name)
                if _sz:
                    item["file_size"] = item["fileSize"] = _fmt_bytes(_sz)
        except Exception:  # noqa: BLE001
            pass
        # ★★ 2026-11-04（用户诉求）：转换记录要能**自证**「高斯点数 / 点数档位 / 分块碎片数」是否对得上。
        #   目录解析：优先按 model_id 从 models_3d 的 URL 反推 converted/<name>/（批量/碰撞记录
        #   的 file_name 带「_LOD生成」「碰撞体 · x」后缀，直接拿 stem 对不上）；退回用 stem。
        #   解析结果按 lod-meta.json 的 mtime 缓存，history 每几秒轮询不会重复读 1MB JSON。
        try:
            # ★ 只给「LOD 类且已出产物」的记录挂点数/分块：碰撞体记录、失败记录不挂，
            #   否则会把模型的当前 LOD 产物张冠李戴到一条碰撞/失败记录上（例：「未知文件」）。
            _is_lod_rec = (
                str(item.get("targetFormat") or "").lower().find("lod") >= 0
                or str(r.task_id or "").startswith(("auto-lod-", "batch-lod-"))
            )
            _dir = _mid2dir.get(r.model_id) or os.path.splitext(r.file_name or "")[0]
            if _is_lod_rec and item.get("status") in ("completed", "partial") and _dir:
                _info = _lod_meta_info(MODELS_DIR / "converted" / _dir / "lod-meta.json")
                if _info:
                    item.update(_info)
        except Exception:  # noqa: BLE001
            pass
        # ★ 对 running/partial 状态的任务，扫描实际生成的 webp 文件数
        if item.get("status") in ("running", "partial", "converting"):
            scan_dir = OUTPUT_DIR / r.task_id
            if scan_dir.exists():
                wp_count = len(list(scan_dir.glob("*.webp")))
                if wp_count > 0:
                    item["generatedCount"] = wp_count
                    item["expectedCount"] = EXPECTED_WEBP_COUNT
                    # 如果 message 没包含文件数信息，补充
                    if "webp" not in (item.get("message") or ""):
                        item["message"] = f"已生成 {wp_count}/{EXPECTED_WEBP_COUNT} 个 webp"
        items.append(item)

    # 2. 扫描 output 目录中遗留的已完成任务（有 output 文件但没有 DB 记录）
    if OUTPUT_DIR.exists():
        for task_dir in sorted(OUTPUT_DIR.iterdir(), reverse=True):
            if not task_dir.is_dir():
                continue
            tid = task_dir.name
            if tid in seen_task_ids:
                continue
            # ★ 优先检测流式格式 (meta.json)
            meta_path = task_dir / "meta.json"
            if meta_path.exists():
                webp_files = list(task_dir.glob("*.webp"))
                total_size = meta_path.stat().st_size + sum(f.stat().st_size for f in webp_files)
                items.append({
                    "id": tid,
                    "file_name": "流式格式 (meta.json + webp)",
                    "source_format": "ply",
                    "target_format": "streaming",
                    "targetFormat": "streaming",
                    "sourceFormat": "ply",
                    "fileName": "流式格式 (meta.json + webp)",
                    "file_size": f"{total_size / (1024 * 1024):.1f}MB",
                    "fileSize": f"{total_size / (1024 * 1024):.1f}MB",
                    "status": "completed",
                    "progress": 100,
                    "message": f"流式格式: meta.json + {len(webp_files)} 个纹理",
                    "output_path": str(meta_path),
                    "outputPath": str(meta_path),
                    "quality": "standard",
                    "task_id": tid,
                    "taskId": tid,
                    "created_at": "",
                    "createdAt": "",
                    "updated_at": "",
                    "updatedAt": "",
                })
                seen_task_ids.add(tid)
                continue
            output_files = [f for f in task_dir.iterdir() if f.is_file() and f.name.startswith("output")]
            if not output_files:
                continue
            of = output_files[0]
            tgt_fmt = ''.join(Path(of.name).suffixes).lstrip(".")
            size_mb = of.stat().st_size / (1024 * 1024)
            items.append({
                "id": tid,
                "file_name": f"output.{tgt_fmt}",
                "source_format": "",
                "target_format": tgt_fmt,
                "targetFormat": tgt_fmt,
                "sourceFormat": "",
                "fileName": f"output.{tgt_fmt}",
                "file_size": f"{size_mb:.1f}MB",
                "fileSize": f"{size_mb:.1f}MB",
                "status": "completed",
                "progress": 100,
                "message": f"转换成功 ({size_mb:.1f}MB)",
                "output_path": str(of),
                "outputPath": str(of),
                "quality": "standard",
                "task_id": tid,
                "taskId": tid,
                "created_at": "",
                "createdAt": "",
                "updated_at": "",
                "updatedAt": "",
            })

    items.sort(key=lambda x: x.get("created_at", ""), reverse=True)
    return items


@router.delete("/model-convert/history/{record_id}", summary="删除单条转换记录（可选删失败产物）")
async def delete_convert_history(
    record_id: str,
    delete_artifacts: bool = False,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """
    删除数据库中的转换记录，并同步清理对应的输出目录（run.log/status.json）。

    ★★ 2026-11-03 用户明确的硬约束（不得违反）：
      · **模型源文件永不删除**（上传的 .sog/.ply/.spz 等是用户资产）⇒ 本接口**没有**
        也不会有 delete_source 参数；任何路径都不会 unlink 源文件。
      · 只清理**转换过程生成的**文件；且其中只有**失败/未完成**任务的产物可删
        （`delete_artifacts=true`）。已完成任务的产物正被 models_3d.model_url 引用，
        删掉会打断线上展示 ⇒ 明确拒绝并给出提示。
      · 运行中的任务一律不删文件（避免删掉正在写的产物）。
    安全边界：只接受 MODELS_DIR/converted 下的路径（realpath 校验，防 `../` 穿越）。
    """
    from app.models.convert_task import ConvertTask
    from sqlalchemy import select

    task_id_for_cleanup = record_id
    deleted_db = False
    file_name = None
    rec_status = None
    rec_model_id = None

    try:
        result = await db.execute(select(ConvertTask).where(ConvertTask.id == record_id))
        rec = result.scalar_one_or_none()
        if rec is None:
            result = await db.execute(select(ConvertTask).where(ConvertTask.task_id == record_id))
            rec = result.scalar_one_or_none()
        if rec is not None:
            task_id_for_cleanup = rec.task_id
            file_name = rec.file_name
            rec_status = rec.status
            rec_model_id = rec.model_id
            # ★ 2026-11-03（#65）：删除 DB 行**不会**终止已在跑的进程。实测用户 15:53:33 删掉
            #   batch-lod-c4ab996b-1 的行后，splat-transform 照跑（PID 6528 至今仍在组装），
            #   但转换记录页再也看不到它 ⇒ 真进度失踪、机器白烧且无人知晓。
            #   因此运行中任务的记录一律先「停止」再删，与产物删除同一条尺子。
            if rec.status == "running":
                raise HTTPException(
                    status_code=409,
                    detail="该任务仍在运行：删除记录并不会终止进程，会变成「页面看不到、机器还在烧」的"
                           "隐形建造。请先点「停止」，或等它结束再删。")
            await db.delete(rec)
            await db.commit()
            deleted_db = True
    except HTTPException:
        raise
    except Exception as e:
        logger.warning(f"删除数据库转换记录失败 record_id={record_id}: {e}")
        await db.rollback()

    info = {"artifacts": [], "skipped": [], "freed_bytes": 0}

    # ① run.log / status.json 目录（原有行为，仅状态文件，不含模型数据）
    try:
        task_dir = OUTPUT_DIR / task_id_for_cleanup
        ok, _why = _safe_under(task_dir, [OUTPUT_DIR])
        if ok and task_dir.exists() and task_dir.is_dir():
            info["freed_bytes"] += _dir_bytes(task_dir)
            shutil.rmtree(task_dir, ignore_errors=True)
            logger.info(f"已删除任务状态目录: {task_dir}")
    except Exception as e:
        logger.warning(f"删除任务状态目录失败 {task_id_for_cleanup}: {e}")

    # ② 失败任务的产物 + _lod_tmp（**绝不触碰源文件**）
    if delete_artifacts:
        stem = os.path.splitext(file_name)[0] if file_name else None
        if not stem:
            info["skipped"].append("产物：记录缺少文件名，无法定位目录")
        elif rec_status == "completed":
            info["skipped"].append("产物：该记录已完成，产物正被模型引用；如需释放空间请先删除对应模型")
        else:
            # ★★ 2026-11-03 安全闸（防误删线上产物）：
            #   同目录可能已被"重导/重试"重新建好并被 models_3d.model_url 引用；
            #   此时若按"失败记录"把整个 converted/<stem>/ 删掉，会直接打断线上模型。
            #   判据：该记录关联模型的 model_url/stream_url 是否指向 converted/<stem>/。
            _used_by_model = False
            try:
                if rec_model_id:
                    from app.database import async_session_maker as _asm2
                    from app.models.model import Model3D as _M3b
                    from sqlalchemy import select as _sel2
                    async with _asm2() as _db2:
                        _mr = (await _db2.execute(_sel2(_M3b).where(_M3b.id == rec_model_id))).scalar_one_or_none()
                    if _mr is not None:
                        _u = ((getattr(_mr, "model_url", "") or "") + " " + (getattr(_mr, "stream_url", "") or ""))
                        if (f"converted/{stem}" in _u) or (f"converted%2F{stem}" in _u) or (f"converted/{stem}/" in _u):
                            _used_by_model = True
            except Exception:  # noqa: BLE001
                _used_by_model = True      # 查不到就保守拒绝，宁可不删
            art = OUTPUT_DIR / stem
            ok, why = _safe_under(art, [OUTPUT_DIR])
            if not ok:
                info["skipped"].append(f"产物：{why}")
            elif _used_by_model:
                info["skipped"].append("产物：该目录正被模型引用（model_url 指向它），已拒绝删除，避免打断线上展示")
            elif not art.exists():
                info["skipped"].append(f"产物：目录不存在（{art.name}）")
            else:
                n = _dir_bytes(art)
                shutil.rmtree(art, ignore_errors=True)
                info["freed_bytes"] += n
                info["artifacts"].append({"path": str(art), "bytes": n})
                logger.info(f"已删除失败转换产物（含 _lod_tmp）: {art} ({n/2**30:.2f}GB)")

    return {
        "success": True,
        "deleted_db": deleted_db,
        "task_id": task_id_for_cleanup,
        "file_name": file_name,
        "record_status": rec_status,
        "delete_artifacts": delete_artifacts,
        "freed_gb": round(info["freed_bytes"] / 2**30, 3),
        "artifacts": info["artifacts"],
        "skipped": info["skipped"],
        "note": "源文件永不删除（仅清理转换生成的文件）",
        "message": "记录已删除" if deleted_db else "本地记录/目录已清理",
    }


@router.post("/model-convert/register-local", summary="从本地文件路径注册模型（免上传）")
async def register_local_file(
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """
    从本地文件系统路径直接注册一个模型文件到转换记录列表
    不需要上传，直接引用已有文件路径（如 models/supersplat/xxx/output.splat）
    注册后可直接预览、转换、导入模型库
    请求体: { file_path: "/absolute/path/to/file.splat", name?: "自定义名称" }
    """
    from app.models.convert_task import ConvertTask

    body = await request.json()
    file_path_str = body.get("file_path", "").strip()
    custom_name = body.get("name", "").strip()

    if not file_path_str:
        raise HTTPException(status_code=400, detail="file_path 不能为空")

    fp = Path(file_path_str)
    if not fp.exists():
        raise HTTPException(status_code=404, detail=f"文件不存在: {file_path_str}")
    if not fp.is_file():
        raise HTTPException(status_code=400, detail="路径必须指向一个文件")

    # 解析格式
    ext = fp.suffix.lower()
    valid_exts = {".ply", ".splat", ".sog", ".glb", ".gltf", ".obj", ".stl", ".spz"}
    if ext not in valid_exts and ".ply" not in fp.suffixes and ".sog" not in "".join(fp.suffixes):
        raise HTTPException(status_code=400, detail=f"不支持的文件格式: {ext}")

    # 格式规范化
    fmt = ext.lstrip(".")
    if ".compressed.ply" in "".join(fp.suffixes):
        fmt = "compressed.ply"
    elif ".sog" in "".join(fp.suffixes):
        fmt = "sog"

    name = custom_name or fp.name
    size_mb = fp.stat().st_size / (1024 * 1024)
    file_name = name
    task_id = str(uuid.uuid4())

    # 写入 status.json（标记为已完成，直接可预览）
    _write_status(
        task_id, "completed", 100,
        f"本地文件已注册 ({size_mb:.1f}MB)",
        output_path=str(fp),
        file_name=name,
        file_size=round(size_mb, 2),
    )

    # 写入数据库
    ct = ConvertTask(
        file_name=name,
        source_format=fmt,
        target_format=fmt,
        file_size=f"{size_mb:.1f}MB",
        status="completed",
        progress=100,
        message=f"本地文件已注册 ({size_mb:.1f}MB)",
        output_path=str(fp),
        quality="standard",
        task_id=task_id,
    )
    db.add(ct)
    await db.commit()

    logger.info(f"Local file registered: {fp} ({size_mb:.1f}MB) by {current_user.username}")

    return {
        "success": True,
        "task_id": task_id,
        "file_name": name,
        "format": fmt,
        "file_size": f"{size_mb:.1f}MB",
        "output_path": str(fp),
        "message": f"文件已注册到转换列表，可直接预览",
    }


@router.get("/model-convert/scan-local-dirs", summary="扫描本地模型文件目录")
async def scan_local_dirs():
    """
    扫描 models/supersplat/ 和 models/converted/ 目录下的模型文件
    返回文件列表供前端选择，无需手动输入路径
    """
    scanned = []
    valid_exts = {".ply", ".splat", ".sog", ".glb", ".gltf", ".obj", ".stl", ".spz"}

    scan_dirs = [
        ("supersplat", PROJECT_ROOT / "models" / "supersplat"),
        ("converted", OUTPUT_DIR),
    ]

    for label, scan_dir in scan_dirs:
        if not scan_dir.exists():
            continue
        for entry in sorted(scan_dir.iterdir(), reverse=True):
            fp = Path(entry)
            if fp.is_file():
                ext = fp.suffix.lower()
                if ext in valid_exts or ".sog" in "".join(fp.suffixes) or ".compressed.ply" in "".join(fp.suffixes):
                    fmt = ext.lstrip(".")
                    if ".compressed.ply" in "".join(fp.suffixes):
                        fmt = "compressed.ply"
                    elif ".sog" in "".join(fp.suffixes):
                        fmt = "sog"
                    scanned.append({
                        "name": fp.name,
                        "path": str(fp),
                        "format": fmt,
                        "size_bytes": fp.stat().st_size,
                        "size_mb": round(fp.stat().st_size / (1024 * 1024), 1),
                        "dir": label,
                        "has_meta": False,
                    })
            elif fp.is_dir():
                # converted 子目录：只包含有 meta.json 的完成目录
                has_meta = (fp / "meta.json").exists()
                if label == "converted" and not has_meta:
                    continue  # 跳过失败/卡住目录
                # 扫描子目录中的 output.* 文件和 meta.json
                for sub_file in fp.iterdir():
                    if not sub_file.is_file():
                        continue
                    sf = sub_file.name.lower()
                    if sf == "meta.json" or any(sf.startswith("output." + ext) for ext in ["ply", "splat", "sog", "glb", "gltf", "obj"]):
                        fmt = "meta" if sf == "meta.json" else sf.split(".")[-1]
                        scanned.append({
                            "name": f"{fp.name}/{sub_file.name}",
                            "path": str(sub_file),
                            "format": fmt,
                            "size_bytes": sub_file.stat().st_size,
                            "size_mb": round(sub_file.stat().st_size / (1024 * 1024), 1),
                            "dir": label,
                            "has_meta": has_meta,
                        })

    scanned.sort(key=lambda x: (-x["size_bytes"] if x["format"] in ("ply", "splat") else 0, x["name"]))
    return scanned


def _resolve_models_ply(file_path: str) -> Path:
    """把入参解析成 **models/ 目录内的真实 .ply 文件**（越界一律拒绝）。

    Why（2026-11-05 安全审计）：本端点原实现只做 `Path(file_path)`，仅当文件不存在
    且以 `/static-models/` 开头时才映射到 models 根 ⇒ 管理员可传任意绝对路径
    （如 `C:/Windows/win.ini`、`models/../backend/web3d.db`），读取任意文件并在其
    **同目录**写出 `*_a{qq}.ply`。同文件的 `delete_convert_history` 早就有 realpath
    包含性校验，这里漏了 ⇒ 统一成同一把尺子。

    规则：
      · `/static-models/<rel>` → models/<rel>；相对路径 → 相对仓库根；
      · realpath 解析后必须位于 models/ 之内（防 `../` 与符号链接逃逸）；
      · 必须是 .ply（本压缩器只吃 3DGS PLY，别的一律不读，少一层"读任意文件"的面）。
    """
    from app.utils.model_path import get_models_root

    raw = (file_path or "").strip()
    if not raw:
        raise HTTPException(status_code=400, detail="file_path 不能为空")
    if raw.startswith("/static-models/"):
        cand = get_models_root() / raw[len("/static-models/"):]
    else:
        cand = Path(raw)
        if not cand.is_absolute():
            cand = PROJECT_ROOT / cand
    try:
        real = cand.resolve(strict=True)
    except (OSError, RuntimeError):
        raise HTTPException(status_code=404, detail=f"文件不存在: {file_path}")
    root = get_models_root().resolve()
    try:
        real.relative_to(root)
    except ValueError:
        raise HTTPException(status_code=403,
                            detail="只允许访问 models 目录内的文件（拒绝越界路径）")
    if real.suffix.lower() != ".ply":
        raise HTTPException(status_code=400, detail=f"仅支持 .ply 输入: {file_path}")
    return real


@router.post("/model-convert/anchor-compress", summary="Anchor 3DGS 压缩")
async def anchor_compress(
    request: Request,
    current_user: User = Depends(require_role("admin")),
):
    """
    Anchor-based 3DGS 压缩：通过体素锚点 + 贡献度排序减少高斯数量
    
    请求体:
    {
        "file_path": "/static-models/supersplat/{id}/output.ply",  // 必填
        "quality": "balanced",  // ultra | high | balanced | fast (默认 balanced)
        "voxel_size": null,     // 自定义体素大小(m)，覆盖 quality 预设
        "target_count": null,   // 自定义目标高斯数，覆盖 quality 预设
        "reconvert": false      // 压缩后是否自动重新生成流式数据
    }
    
    质量预设:
    - ultra: 2M → 800K (40%)，体素 0.8cm
    - high:  2M → 400K (20%)，体素 1.5cm
    - balanced: 2M → 250K (12.5%)，体素 2cm
    - fast: 2M → 150K (7.5%)，体素 3cm
    """
    body = await request.json()
    file_path = body.get("file_path", "").strip()
    quality = body.get("quality", "balanced")
    voxel_size = body.get("voxel_size")
    target_count = body.get("target_count")
    reconvert = body.get("reconvert", False)

    if not file_path:
        raise HTTPException(status_code=400, detail="file_path 不能为空")

    if quality not in QUALITY_PRESETS:
        raise HTTPException(
            status_code=400,
            detail=f"无效的 quality: {quality}。可选: {list(QUALITY_PRESETS.keys())}"
        )

    # 映射到绝对路径（★ 2026-11-05 安全加固：realpath 必须落在 models/ 内，且必须是 .ply）
    fp = _resolve_models_ply(file_path)

    input_path = str(fp)
    output_path = str(fp.with_stem(fp.stem + f'_a{quality[:2]}'))

    # 执行压缩
    stats = compress_ply(
        input_path=input_path,
        output_path=output_path,
        quality=quality,
        voxel_size=voxel_size,
        target_count=target_count,
    )

    if 'error' in stats:
        raise HTTPException(status_code=500, detail=stats['error'])

    # 如果请求重新转换流式数据
    stream_result = None
    if reconvert:
        try:
            import subprocess
            tool = shutil.which("splat-transform.cmd") or shutil.which("splat-transform")
            if not tool:
                stream_result = {'error': 'splat-transform 未安装'}
            else:
                meta_path = str(fp.parent / f"{fp.stem}_a{quality[:2]}.json")
                cmd = [tool, str(fp), meta_path, '-w', '-i', '1']
                # ★ 必须丢进线程池：subprocess.run 是阻塞调用，跑在 async handler 里会
                #   冻死事件循环（最多 300s 内所有接口/状态轮询全超时）。
                result = await asyncio.to_thread(
                    subprocess.run, cmd, capture_output=True, text=True, timeout=300
                )
                if result.returncode == 0:
                    rel = fp.relative_to(PROJECT_ROOT / "models")
                    stream_result = {
                        'stream_url': f"/static-models/{rel.parent.as_posix()}/{fp.stem}_a{quality[:2]}.json",
                        'meta_path': meta_path,
                    }
                else:
                    stream_result = {'error': result.stderr[:200]}
        except Exception as e:
            stream_result = {'error': str(e)}

    return {
        **stats,
        'stream_convert': stream_result,
    }


@router.post("/model-convert/auto-optimize", summary="自动优化模型至流式格式")
async def auto_optimize(
    request: Request,
    current_user: User = Depends(require_role("admin")),
):
    """
    全格式自动优化：输入本地文件路径，自动转换为 SOG 格式
    - .sog → 直接返回原路径（已是最优）
    - .ply / .splat → 自动转换为 .sog
    - .compressed.ply → 自动转换为 .sog
    - .glb / .obj → 暂不支持高斯转换（返回提示）
    """
    body = await request.json()
    file_path_str = body.get("file_path", "").strip()

    if not file_path_str:
        raise HTTPException(status_code=400, detail="file_path 不能为空")

    fp = Path(file_path_str)
    # HTTP URL → 文件系统路径转换
    if not fp.exists() and file_path_str.startswith('/static-models/'):
        rel = file_path_str[len('/static-models/'):]
        fp = PROJECT_ROOT / "models" / rel

    if not fp.exists():
        raise HTTPException(status_code=404, detail=f"文件不存在: {file_path_str}")

    ext = fp.suffix.lower()
    # 判断是否已是最优格式
    if ext == '.sog' or '.sog' in ''.join(fp.suffixes):
        return {
            "optimized": True,
            "already_optimized": True,
            "output_path": str(fp),
            "format": "sog",
            "message": "该文件已是 SOG 格式，可直接使用全部技术",
        }

    # 非高斯格式 → 提示
    if ext in ('.glb', '.gltf', '.obj', '.stl', '.fbx'):
        return {
            "optimized": False,
            "not_supported": True,
            "message": f".{ext.lstrip('.')} 为传统网格格式，不支持高斯泼溅渲染。请使用模型画廊的 WebGL 预览。",
        }

    # PLY / SPLAT / compressed.ply → 自动转换为流式格式
    task_id = str(uuid.uuid4())
    temp_dir = OUTPUT_DIR / task_id
    temp_dir.mkdir(parents=True, exist_ok=True)

    _file_mb_ao = fp.stat().st_size / (1024 * 1024)
    _gsplat = ext in ('.ply', '.splat', '.compressed.ply', '.sog', '.spz', '.ksplat', '.lcc')
    # ★ 用户决策(2026-10-17)：≥30MB 强制分级 LOD，<30MB 维持单级 SOG
    if _file_mb_ao >= 30 and _gsplat:
        cfg = await _load_lod_convert_config()
        asyncio.create_task(_auto_convert_to_lod(
            task_id, fp, temp_dir, fp.name, ext, "", cfg
        ))
        return {
            "optimized": False,
            "optimizing": True,
            "task_id": task_id,
            "output_path": str(temp_dir / "lod-meta.json"),
            "source_format": ext.lstrip("."),
            "target_format": "lod-sog",
            "message": f"正在自动优化(分级LOD) .{ext.lstrip('.')} → lod-meta.json，请轮询状态",
            "status_url": f"/api/v1/settings/model-convert/status/{task_id}",
        }

    # <30MB：后台执行 SOG 转换（标准质量，快速）
    output_path = temp_dir / "output.sog"
    _write_status(task_id, "running", 0, "自动优化中...",
                  source_format=ext.lstrip("."),
                  target_format="sog",
                  file_name=fp.name,
                  file_size_mb=f"{_file_mb_ao:.1f}MB")
    asyncio.create_task(_run_background_conversion(
        task_id, fp, output_path, "splat_transform", "standard", ".sog",
        f"{fp.stem}.sog",
        source_format=ext.lstrip("."),
        file_size_str=f"{_file_mb_ao:.1f}MB",
    ))

    return {
        "optimized": False,
        "optimizing": True,
        "task_id": task_id,
        "output_path": str(output_path),
        "source_format": ext.lstrip("."),
        "target_format": "sog",
        "message": f"正在自动优化 .{ext.lstrip('.')} → .sog，请轮询状态",
        "status_url": f"/api/v1/settings/model-convert/status/{task_id}",
    }


@router.post("/model-convert/build-lod", summary="生成分层流式 LOD 数据")
async def build_lod_streaming(
    request: Request,
    current_user: User = Depends(require_role("admin")),
):
    """
    从单个 .ply/.splat 文件生成多级 LOD 的分层流式数据
    生成 3 个精度级别的 SOG 文件，然后合并为 lod-meta.json
    加载时使用: ?content=/path/to/output.lod-meta.json
    """
    import subprocess, json as json_mod
    body = await request.json()
    file_path_str = body.get("file_path", "").strip()

    if not file_path_str:
        raise HTTPException(status_code=400, detail="file_path 不能为空")

    fp = Path(file_path_str)
    if not fp.exists() and file_path_str.startswith('/static-models/'):
        rel = file_path_str[len('/static-models/'):]
        fp = PROJECT_ROOT / "models" / rel

    if not fp.exists():
        raise HTTPException(status_code=404, detail=f"文件不存在: {file_path_str}")

    ext = fp.suffix.lower()
    # ★ 2026-10-07：lod-meta 输出只接受本地 .ply 输入（splat-transform 3.10.0 对
    #   .sog/.spz/meta.json 一律拒绝，见方案文档 §5.0 修正表 #2）
    if ext != '.ply' and '.compressed.ply' not in ''.join(fp.suffixes):
        raise HTTPException(
            status_code=400,
            detail=f"流式 LOD 生成仅支持 .ply 输入（当前 .{ext.lstrip('.')}）。"
                   f"请先将源文件还原/转换为 PLY（splat-transform x.sog x.ply），再生成分层流式数据。",
        )

    # ★ CLI 由 _splat_transform_cmd() 按版本号择优（官方最新版优先），不再写死
    task_id = str(uuid.uuid4())
    lod_dir = OUTPUT_DIR / task_id
    lod_dir.mkdir(parents=True, exist_ok=True)

    # ★★ 2026-10-07：与「建造过程」共用同一套官方实现 _build_lod_official()，
    #   避免两处各写一份导致逻辑漂移。旧实现（固定 75000 点 + shell=True 拼命令行）
    #   已废弃；注意 lod-meta 输出只接受本地 .ply 输入（.sog/.spz 一律被拒）。
    # ★ 2026-10-18：先落 DB 记录（带 file_name），避免争用时由跨进程锁的 upsert
    #   创建「未知文件」垃圾行（审查 P1-5）
    await _upsert_db_record(
        task_id, "queued", 0, "流式 LOD 生成排队中...",
        file_name=fp.name, target_format="lod-sog",
    )
    try:
        meta_path = await _build_lod_official(
            task_id, fp, lod_dir, {"lod_ratios": [0.25, 1.0]}, timeout_sec=1800
        )

        _write_status(task_id, "completed", 100,
                      "流式 LOD 生成完成（官方 octree：全量 + 粗档剪影）",
                      output_path=str(meta_path))

        return {
            "task_id": task_id,
            "status": "completed",
            "lod_meta_path": str(meta_path),
            "lod_url": f"/static-models/converted/{task_id}/lod-meta.json",
            "levels": 2,
            "message": f"流式 LOD 已生成，使用 ?content=/static-models/converted/{task_id}/lod-meta.json 加载",
        }

    except Exception as e:
        logger.exception(f"[{task_id}] LOD build error: {e}")
        _write_status(task_id, "failed", 0, str(e)[:300])
        return {"task_id": task_id, "status": "failed", "message": str(e)[:300]}


def _lod_publish_dir(src: Path, prefer: Path) -> Path:
    """LOD 发布目录：只有「模型独占目录」才原地发布，否则落到 converted/<源主名>/。

    ★★ 2026-10-31 审查修复（P0）：批量/单模型「转 LOD」用 `源文件.parent` 当发布目录，
      对**扁平上传**（models/xxx.spz → parent=models 根）和**共用库目录**
      （models/可爱玩偶/penguin.spz、models/ztx/... → parent 里放着几十个模型）来说，
      会把 lod-meta.json + `0_0/` 分块目录发布进所有模型共享的目录：
        ① 兄弟模型的 lod-meta.json 被互相覆盖；
        ② _publish_lod_product 对同名分块目录是先 `shutil.rmtree` 再 move
           ⇒ 直接把别人的分块删掉（不可恢复）；
        ③ 碰撞体侧 resolve_collision_dir 仍判该目录「非独占」⇒ 拿不到落点。
      现存产物实测：models 根与共享目录里均无 lod-meta.json ⇒ 属**尚未引爆**的隐患，
      此处收口不影响任何一个已发布好的模型（独占目录分支与原来完全一致）。
    """
    from app.utils.model_path import _is_per_model_dir
    try:
        rel_parent = prefer.resolve().relative_to(MODELS_DIR.resolve())
    except (OSError, ValueError):
        return prefer
    top = rel_parent.parts[0] if rel_parent.parts else ""
    if top in ("converted", "supersplat"):     # 天然一模型（或一任务）一目录
        return prefer
    if _is_per_model_dir(src.name):            # output.ply / input.ply / model.sog …
        return prefer
    return OUTPUT_DIR / src.stem               # 共享目录 ⇒ 另立门户（与上传自动 LOD 同约定）


async def _resolve_lod_source_for_model(model, model_dir: Path):
    """4 级回退定位 LOD 建造源（与 from-library sog-lod 路径一致）：
    ① model_url_fallback / metadata.original_url / original_sog_url（原始 PLY）
    ② 同目录 *.ply
    ③ models 根按 stem 匹配 <stem>.ply
    ④ 都没有 → 压缩源本身（stream_url/model_url 指向的 meta.json/sog/spz）降级建造
    返回 (src_ply: Path, degraded: bool)
    """
    from urllib.parse import unquote as _uq

    def _static_to_ply(u):
        if not u:
            return None
        s = _uq(str(u))
        if "/static-models/" in s:
            rel = s.split("/static-models/", 1)[1].split("?")[0]
            cand = PROJECT_ROOT / "models" / rel
            return cand if cand.exists() and cand.suffix.lower() == ".ply" else None
        return None

    md = model.metadata_json if isinstance(model.metadata_json, dict) else {}
    ply_path = None
    for u in (model.model_url_fallback, md.get("original_url"), md.get("original_sog_url")):
        cand = _static_to_ply(u)
        if cand:
            ply_path = cand
            break
    if ply_path is None:
        plies = sorted(model_dir.glob("*.ply"))
        if plies:
            ply_path = plies[0]
    if ply_path is None:
        # ★ ③ 增强匹配（2026-10-11）：除 <完整目录名>.ply 外，兼容 <uuid前8位>_output.ply
        #   等历史命名——实测 4aa7e495_output.ply（455MB 原始 PLY）因精确匹配失败被漏掉，
        #   导致悟空永远走 sog 归一化降级链（慢+二次量化），而 PLY 直转才是黄金通道。
        cand = PROJECT_ROOT / "models" / f"{model_dir.stem}.ply"
        if cand.exists():
            ply_path = cand
        else:
            stem8 = model_dir.stem[:8]
            if len(model_dir.stem) > 8 and stem8:
                plies8 = sorted(PROJECT_ROOT.glob(f"models/{stem8}*.ply"))
                if plies8:
                    ply_path = plies8[0]
                    logger.info(f"[resolve] ③ 前缀匹配命中原始 PLY: {ply_path.name}")
    degraded = False
    if ply_path is None:
        # ④ 降级：用模型当前流式/单文件源本身（sog/spz/meta.json 官方 CLI 原生支持）
        # ★ 必须排除 lod-meta.json（2026-10-11 逻辑炸弹修复）：_upsert_model_lod 成功
        #   后会把 stream_url 改写为 lod-meta.json——不过滤的话下次「转 LOD」重建会把
        #   旧产物当源走 lod→lod 原生重组分支，新 lod_ratios 永远不生效（实测推演实锤）。
        #   跳过后自然落到 model_url（converted/<id>/output.sog）→ 走完整重建管线。
        for u in (model.stream_url, model.model_url):
            if not u or not str(u).startswith("/static-models/"):
                continue
            # ★ 2026-10-17：URL 解码——中文目录名被百分号编码，不解码 exists() 恒 False
            rel = _uq(str(u)).split("/static-models/", 1)[1].split("?")[0]
            if rel.lower().endswith("lod-meta.json"):
                continue
            cand = PROJECT_ROOT / "models" / rel
            if cand.exists():
                ply_path = cand
                degraded = True
                break
    return ply_path, degraded


async def _upsert_model_lod(model_id: str, lod_meta_path: Path, degraded: bool) -> None:
    """LOD 建造成功后回写 Model3D（与建造过程路径同口径：stream_url + stream_format 列 + metadata）"""
    from app.database import async_session_maker
    from app.models.model import Model3D as _M3D
    from sqlalchemy import select as _select
    async with async_session_maker() as db:
        _mdl = (await db.execute(_select(_M3D).where(_M3D.id == model_id))).scalar_one_or_none()
        if not _mdl:
            return
        _rel = str(lod_meta_path.relative_to(MODELS_DIR)).replace("\\", "/")
        _mdl.stream_url = f"/static-models/{_rel}"
        _mdl.stream_format = "lod-sog"          # ★ 同步写列，保证前端标签/路由正确
        _mdl.metadata_json = {
            **(_mdl.metadata_json or {}),
            "stream_format": "lod-sog",
            "lod_degraded": degraded,
        }
        await db.commit()
        _lod_url_local = _mdl.stream_url
        logger.info(f"[batch-lod] 已回写模型 {model_id} → {_mdl.stream_url}")
    # ★★ 2026-11-04（与 auto-lod 同一条尺子）：批量 LOD 发布后也自动重探碰撞体判定，
    #   否则上传时写的探针（可能 shared_dir）一直挂着，列表「可生成」标签是错的。
    #   只分析不生成（auto_build=False），碰撞仍由用户手动触发。
    try:
        from app.services.collision_convert import probe_and_store
        _p = await probe_and_store(model_id, _lod_url_local, auto_build=False)
        logger.info(f"[batch-lod] 碰撞体判定已刷新: {model_id} → {_p.get('reason')} "
                    f"eligible={_p.get('eligible')}")
    except Exception as _pe:  # noqa: BLE001
        logger.warning(f"[batch-lod] 碰撞体判定刷新跳过（忽略）: {_pe}")


# batch-lod 内存状态：batch_id → {status,total,done,skipped,failed,current,last_error,summary,...}
# 仅进程内可见（重启清空），供 /model-convert/batch-lod/status 查询，前端按钮显示进度用。
_LOD_BATCH_STATUS: dict[str, dict] = {}


async def _batch_lod_runner(batch_id: str, model_ids: list[str], only_missing: bool, lod_quality: int | None = None,
                            keep_intermediates: bool | None = None) -> None:
    """顺序处理（并发=1）：避免多任务抢 GPU/CPU 把服务器拖垮；单模型失败不影响下一个。

    2026-10-11 增强：① 状态实时写入 _LOD_BATCH_STATUS（/batch-lod/status 可查询，
    前端按钮可见进度）；② 每个模型同步写 ConvertTask 记录（转换页转换记录可见）；
    ③     建造走 _build_lod_official 全局串行锁（与大文件转换排队，防资源争抢）。
    """
    from urllib.parse import unquote as _uq
    from app.database import async_session_maker
    from app.models.model import Model3D as _M3D
    from sqlalchemy import select as _select

    def _mark(**kw) -> None:
        st = _LOD_BATCH_STATUS.setdefault(batch_id, {})
        st.update(kw, updated_at=time.strftime("%Y-%m-%d %H:%M:%S"))

    total = len(model_ids)
    done = skipped = failed = 0
    _mark(status="running", total=total, done=0, skipped=0, failed=0,
          current="", last_error="", model_ids=model_ids)
    for idx, mid in enumerate(model_ids, 1):
        _mark(current=f"{idx}/{total} {mid}")
        btask = f"batch-lod-{batch_id[:8]}-{idx}"
        try:
            async with async_session_maker() as db:
                _mdl = (await db.execute(_select(_M3D).where(_M3D.id == mid))).scalar_one_or_none()
            if not _mdl:
                logger.warning(f"[batch-lod] 模型不存在: {mid}")
                failed += 1
                # ★ 2026-10-17：失败也写转换记录（转换页可见），不再静默消失
                await _upsert_db_record(
                    btask, "failed", 0, f"模型不存在: {mid}",
                    file_name=f"{mid}_LOD建造", target_format="lod-sog", model_id=mid,
                )
                continue
            # ★ 2026-11-23（用户诉求）：批次中途点「暂不转换」后，未开始的项必须真跳过。
            #   这里**不能**清标记（此前版本在 runner 里清 ⇒ 用户点了暂不转换，下一项又把标记
            #   抹掉继续转，按钮形同虚设）；清标记只发生在用户显式提交批次的入口（batch_build_lod）。
            if isinstance(_mdl.metadata_json, dict) and _mdl.metadata_json.get("lod_deferred"):
                skipped += 1
                _mark(skipped=skipped, last_error=f"{_mdl.name}: 已标记暂不转换，跳过")
                logger.info(f"[batch-lod] 跳过（用户已标记暂不转换）: {mid} {_mdl.name}")
                await _upsert_db_record(
                    btask, "failed", 0, "已按要求暂不转换（批次内跳过）",
                    file_name=f"{_mdl.name}_LOD建造", target_format="lod-sog", model_id=mid,
                )
                continue
            abs_p = None
            for u in (_mdl.model_url, _mdl.stream_url):
                if u and str(u).startswith("/static-models/"):
                    # ★ 2026-10-17：URL 解码——中文目录名被百分号编码，
                    #   不解码 exists() 恒 False（叁月陶艺等中文目录模型秒失败根因）
                    rel = _uq(str(u)).split("/static-models/", 1)[1].split("?")[0]
                    cand = PROJECT_ROOT / "models" / rel
                    if cand.exists():
                        abs_p = cand
                        break
            if abs_p is None:
                _msg = f"模型无有效源路径（model_url/stream_url 均无法定位本地文件）: {_mdl.name}"
                logger.warning(f"[batch-lod] {_msg}")
                failed += 1
                _mark(failed=failed, last_error=f"{_mdl.name}: 无有效源路径")
                await _upsert_db_record(
                    btask, "failed", 0, _msg,
                    file_name=f"{_mdl.name}_LOD建造", target_format="lod-sog", model_id=mid,
                )
                continue
            # ★ 2026-10-31 P0：发布目录收口（理由见 _lod_publish_dir）——共享库目录 / 扁平
            #   上传不再原地发布 LOD（否则覆盖兄弟模型的 lod-meta.json、并 rmtree 同名分块），
            #   独占目录（converted/*、supersplat/*、output.* 等）行为与原来完全一致。
            model_dir = _lod_publish_dir(abs_p, abs_p.parent)
            if only_missing and (model_dir / "lod-meta.json").exists():
                logger.info(f"[batch-lod] 已有 LOD，跳过: {_mdl.name} ({mid})")
                skipped += 1
                _mark(skipped=skipped)
                continue
            # ★ await 修复（2026-10-11）：_resolve_lod_source_for_model 是 async def，
            #   此前漏 await 导致 "cannot unpack non-iterable coroutine object"，
            #   batch-lod 所有模型全部秒失败（完成=0 失败=N）
            src_ply, degraded = await _resolve_lod_source_for_model(_mdl, model_dir)
            if src_ply is None:
                logger.warning(f"[batch-lod] 找不到建造源: {_mdl.name} ({mid})")
                failed += 1
                _mark(failed=failed, last_error=f"{_mdl.name}: 找不到建造源")
                await _upsert_db_record(
                    btask, "failed", 0, f"找不到 LOD 建造源（无原始 PLY 且压缩源不可用）: {_mdl.name}",
                    file_name=f"{_mdl.name}_LOD建造", target_format="lod-sog", model_id=mid,
                )
                continue
            cfg = await _load_lod_convert_config()
            # ★ 单批次质量覆盖：前端「重导 LOD」可选 effort（0-9），不写全局设置，
            #   向后兼容（缺省 lod_quality=None → 用后台 LOD 转换参数默认 effort）。
            #   典型用途：现网近景涂抹模型用 effort=8 重导修复（实证清晰度高 10×）。
            if lod_quality is not None:
                try:
                    cfg = {**cfg, "webp_effort": max(0, min(9, int(lod_quality)))}
                except (TypeError, ValueError):
                    logger.warning(f"[batch-lod] webp_effort 非法({lod_quality})，忽略覆盖，回落全局默认")
            # ★ 单批次开关覆盖：保留中间 PLY（下次重建只重跑组装），同样不写全局设置
            if keep_intermediates is not None:
                cfg = {**cfg, "keep_intermediates": bool(keep_intermediates)}
            timeout = int(cfg.get("timeout_sec") or 1800)
            logger.info(f"[batch-lod] ({idx}/{total}) 开始: {_mdl.name} 源={src_ply.name} degraded={degraded}")
            _src_mb = src_ply.stat().st_size / (1024 * 1024)
            # ★ 2026-10-18：改 await（审查 P1-1/P1-2：create_task 与终态记录竞争写序，
            #   快速失败时 running 可能后于 failed 落库 ⇒ 僵尸「转换中」；裸 Task 还有 GC 风险）
            await _upsert_db_record(
                btask, "running", 10,
                f"分级 LOD 建造中（源 {src_ply.name}{'，压缩源降级' if degraded else ''}）",
                file_name=f"{_mdl.name}_LOD建造",
                source_format=src_ply.suffix.lstrip(".") or "ply",
                target_format="lod-sog",
                file_size=f"{_src_mb:.1f}MB",
                # ★ 开始时即写真实产物路径：转换记录「路径/消息」列与「打开目录」
                #   全程指向模型自身目录（converted/<model-id>/），而非 batch 标记目录
                output_path=str((model_dir / "lod-meta.json").resolve()),
                model_id=mid,
            )
            try:
                meta = await _build_lod_official(
                    btask, src_ply, model_dir, cfg, timeout,
                    skip_if_exists=only_missing)
                _verify_lod_product(meta, task_id=btask)
                # ★ 同步写 status.json 的 output_path：批量路径绕过了 _run_background_lod_build 包装器，
                #   否则「打开目录」按钮读不到产物路径，会回退到仅含 status.json 的批量任务标记目录
                #   （batch-lod-<id>-<idx>），用户看到空目录（2026-10-11 修复，对齐单模型路径）
                _ch = _channel_label(cfg, src_ply)
                _msg = f"分级 LOD 建造完成 [{_ch}]"
                _write_status(btask, "completed", 100, _msg, output_path=str(meta))
                await _upsert_model_lod(mid, meta, degraded)
                _task_log(btask, f"模型回写完成: stream_format='lod-sog', stream_url → {_mdl.stream_url}")
                done += 1
                _mark(done=done)
                await _upsert_db_record(
                    btask, "completed", 100, _msg,
                    output_path=str(meta),
                    model_id=mid,
                )
                logger.info(f"[batch-lod] ({idx}/{total}) 完成: {_mdl.name}")
            except Exception as e:  # noqa: BLE001
                failed += 1
                _mark(failed=failed, last_error=f"{_mdl.name}: {str(e)[:300]}")
                # ★ 补写 status.json（2026-10-11）：此前批量失败分支只写 DB，
                #   status.json 停在最后一步 running，转换记录页永远显示"组装中"
                _write_status(btask, "failed", 0, f"LOD 建造失败: {str(e)[:300]}")
                await _upsert_db_record(btask, "failed", 0, f"LOD 建造失败: {str(e)[:500]}", model_id=mid)
                logger.warning(f"[batch-lod] ({idx}/{total}) 失败: {_mdl.name} — {e}")
        except Exception as e:  # noqa: BLE001
            failed += 1
            _mark(failed=failed, last_error=f"{mid}: {str(e)[:300]}")
            logger.warning(f"[batch-lod] ({idx}/{total}) 异常: {mid} — {e}")
            try:
                await _upsert_db_record(
                    btask, "failed", 0, f"LOD 批次异常: {str(e)[:300]}",
                    file_name=f"{mid}_LOD建造", target_format="lod-sog", model_id=mid,
                )
            except Exception:
                pass
    _mark(status="done", current="",
          summary=f"完成={done} 跳过={skipped} 失败={failed} 总计={total}")
    logger.info(f"[batch-lod] 批次 {batch_id} 结束: 完成={done} 跳过={skipped} 失败={failed} 总计={total}")


@router.post("/model-convert/batch-lod", summary="批量将已有模型建造为分级 LOD 流式（服务端顺序后台处理）")
async def batch_build_lod(
    request: Request,
    current_user: User = Depends(require_role("admin")),
):
    """批量转 LOD：服务端后台顺序执行（并发=1，避免抢 GPU）。

    body: {"model_ids": [...], "only_missing": true, "webp_effort": 8}
      - webp_effort 可选（0-9）：本批次覆盖全局 webp 质量，用于「重导 LOD」修复近景涂抹；缺省回落后台默认
      - keep_intermediates 可选（true/false）：本批次覆盖「成功后保留 _lod_tmp 中间 PLY」，
        开启后下次重建跳过 归一化/Morton/抽稀 三步（约省 35 分钟/1449 万点），代价是磁盘按规模占用；
        不传 = 用后台 LOD 转换参数默认值
      - model_ids 为空 → 自动选取「已 approved 且尚未建 LOD 的大模型」（file_size≥30MB 或有流式源）
      - only_missing=true → 已存在 lod-meta.json 的模型跳过（幂等）
    返回 batch_id，处理进度见服务端日志（[batch-lod]）。
    注意：转换是分钟级重计算，必须在服务端执行，禁止在手机端/浏览器端发起实时批量。
    """
    body = await request.json()
    model_ids = body.get("model_ids") or []
    # ★ 2026-11-23：用户**显式**提交这批模型建造 LOD ⇒ 清掉「暂不转换」标记（语义：我现在要转了）。
    #   注意只在显式传了 model_ids 时清；空 model_ids 是"自动挑全库"，绝不能把别人标记的也清掉。
    if model_ids:
        for _mid0 in model_ids:
            await _set_lod_deferred(str(_mid0), False)
    only_missing = bool(body.get("only_missing", True))
    # ★ 可选：本批次覆盖 webp 质量（0-9），用于「重导 LOD」修复近景涂抹；缺省回落全局默认
    lod_quality = body.get("webp_effort")
    # ★ 可选：本批次覆盖「保留中间 PLY」（true/false）；缺省（不传）回落后台 LOD 转换参数
    keep_inter = body.get("keep_intermediates")
    keep_intermediates = None if keep_inter is None else bool(keep_inter)
    if not model_ids:
        from app.database import async_session_maker
        from app.models.model import Model3D as _M3D
        from sqlalchemy import select as _select
        async with async_session_maker() as db:
            rows = (await db.execute(
                _select(_M3D).where(_M3D.status == "approved")
            )).scalars().all()
        picked = []
        for m in rows:
            # 已建 LOD 的跳过
            has_lod = False
            from urllib.parse import unquote as _uq2
            for u in (m.model_url, m.stream_url):
                if u and str(u).startswith("/static-models/"):
                    rel = _uq2(str(u)).split("/static-models/", 1)[1].split("?")[0]
                    if (PROJECT_ROOT / "models" / rel).parent.joinpath("lod-meta.json").exists():
                        has_lod = True
                        break
            if has_lod:
                continue
            big = (m.file_size or 0) >= 30 * 1024 * 1024
            streaming = bool(m.stream_url) or m.format == "streaming"
            if big or streaming:
                picked.append(m.id)
        model_ids = picked
    if not model_ids:
        return {"batch_id": "", "message": "没有符合条件的模型需要转 LOD", "total": 0}
    batch_id = str(uuid.uuid4())
    asyncio.create_task(_batch_lod_runner(batch_id, model_ids, only_missing, lod_quality,
                                          keep_intermediates))
    return {
        "batch_id": batch_id,
        "message": f"已提交批量 LOD 建造任务（共 {len(model_ids)} 个，服务端顺序后台执行）",
        "total": len(model_ids),
    }


@router.get("/model-convert/batch-lod/status", summary="查询 batch-lod 批次实时状态")
async def batch_lod_status(current_user: User = Depends(require_role("admin"))):
    """返回最近批次状态列表（最新在前）。前端轮询以显示「建造中/完成/失败」。"""
    items = sorted(_LOD_BATCH_STATUS.items(), key=lambda kv: kv[1].get("updated_at", ""), reverse=True)
    # 只保留最近 20 个批次，防内存膨胀
    for stale_id, _ in items[20:]:
        _LOD_BATCH_STATUS.pop(stale_id, None)
    return {"batches": [{"batch_id": bid, **st} for bid, st in items[:20]]}


@router.post("/model-convert/build-collision", summary="生成碰撞体（体素碰撞，供引擎行走模式 walk 使用）")
async def build_collision(
    request: Request,
    current_user: User = Depends(require_role("admin")),
):
    """生成/重建碰撞体（服务端后台串行执行，与 LOD 建造共用全机机器级锁排队）。

    body: {"model_ids": [...]} 或 {"model_id": "..."}；可选 {"force": true} 强制重建。
      - 已就绪且 force=false → 自动跳过（幂等，避免白跑分钟级重计算）
      - 水平占地 < 5m（引擎 WALK_MIN_HORIZONTAL_RANGE）或无源文件 → 跳过并回报原因
    产物：<模型目录>/scene.voxel.json + scene.voxel.bin（引擎 ?collision= 直接消费）
    说明：碰撞体是 splat-transform 后处理产物，与训练无关；本接口不改 model_url/format。
    """
    body = await request.json()
    ids = body.get("model_ids") or []
    if not ids and body.get("model_id"):
        ids = [body["model_id"]]
    force = bool(body.get("force", False))
    # ★ P1 生成参数（可选）：voxel_size / voxel_opacity / carve_h / carve_r / fill_size / fill_mode
    #   服务端会用 sanitize_opts 夹紧到安全区间（carve 不得小于运行时胶囊 1.5m/0.2m 等）
    opts = body.get("opts") if isinstance(body.get("opts"), dict) else None
    from app.services.collision_convert import submit_collision_batch
    return await submit_collision_batch(ids, force=force, opts=opts)


@router.post("/model-convert/build-room-collision",
             summary="生成【合成房间碰撞】（地面碎片/拥挤/超大模型的稳定兜底·碰撞专用）")
async def build_room_collision_api(
    request: Request,
    current_user: User = Depends(require_role("admin")),
):
    """把碰撞做成"地板+四周墙"的空心房间壳——数据差/拥挤/超大也能稳定走进室内。

    body: {"model_id": "...", "wall_h"?: 3.0, "voxel_size"?: 0.14}
    安全：先备份旧产物(.colbak)；只写 scene.voxel.*；walk_verdict 不达标自动回滚；不改渲染/model_url。
    代价：房间内部为空、展品不参与碰撞、地面近似平面（见返回 auto_voxel_note）。
    """
    body = await request.json()
    mid = str(body.get("model_id") or "").strip()
    if not mid:
        return {"ok": False, "message": "需要 model_id"}
    from app.services.collision_convert import build_room_collision
    vs = body.get("voxel_size")
    gy = body.get("ground_y")
    return await build_room_collision(
        mid,
        wall_h=float(body.get("wall_h") or 3.0),
        voxel_size=(float(vs) if vs else None),
        ground_y=(float(gy) if gy is not None and str(gy).strip() != "" else None),
        clip_mode=str(body.get("clip_mode") or "auto"),
        clip_half=float(body.get("clip_half") or 0),
    )


@router.post("/model-convert/build-hybrid-collision",
             summary="生成【混合碰撞】(真实几何+合成地板·保留展品/墙碰撞，地面连续)")
async def build_hybrid_collision_api(
    request: Request,
    current_user: User = Depends(require_role("admin")),
):
    """真实点云粗体素 + 合成连续地板，一次体素化 —— 比"空房间"更贴近真实。

    body: {"model_id": "...", "wall_h"?: 3.0, "voxel_size"?: 0.2, "ground_y"?: 0.42}
    安全：先备份(.colbak)；只写 scene.voxel.*；walk_verdict 不达标自动回滚；不改渲染/model_url。
    """
    body = await request.json()
    mid = str(body.get("model_id") or "").strip()
    if not mid:
        return {"ok": False, "message": "需要 model_id"}
    from app.services.collision_convert import build_hybrid_collision
    vs = body.get("voxel_size")
    gy = body.get("ground_y")
    return await build_hybrid_collision(
        mid,
        wall_h=float(body.get("wall_h") or 3.0),
        voxel_size=(float(vs) if vs else None),
        ground_y=(float(gy) if gy is not None and str(gy).strip() != "" else None),
    )


@router.get("/model-convert/build-collision/status", summary="查询碰撞体生成批次状态")
async def build_collision_status(current_user: User = Depends(require_role("admin"))):
    """返回最近批次状态列表（最新在前），前端轮询显示「生成中/排队中/完成/失败」。"""
    from app.services.collision_convert import collision_batch_status
    return collision_batch_status()


@router.get("/model-convert/collision-audit",
            summary="碰撞体检：全库已有产物按生成期同一 walk_verdict 口径复核汇总")
async def collision_audit(current_user: User = Depends(require_role("admin"))):
    """只读体检：对每个"已有碰撞产物"的模型，用**与生成时同一套** walk_verdict 复算结论，
    汇总达标/不达标、按做法(hybrid/room/carve)分类、并列出不达标的模型（可直接定位去重建）。
    目的：让"碰撞是否真的安全"可随时自证，不依赖口头承诺。"""
    import asyncio
    from sqlalchemy import select
    from app.database import async_session_maker
    from app.models.model import Model3D
    from app.services.collision_convert import home_dir, walk_verdict, _saved_camera
    async with async_session_maker() as db:
        rows = (await db.execute(
            select(Model3D.id, Model3D.name, Model3D.model_url, Model3D.metadata_json)
        )).all()
    total = len(rows)
    okc = bad = 0
    by_kind: dict = {}
    items = []
    for rid, name, url, meta in rows:
        m = (meta if isinstance(meta, dict) else {}).get("collision") or {}
        if not m.get("has_collision"):
            continue
        kind = m.get("source_kind") or "?"
        by_kind[kind] = by_kind.get(kind, 0) + 1
        d = home_dir(rid, url or "")
        try:
            cam = await _saved_camera(rid)
            v = await asyncio.to_thread(walk_verdict, d, cam, m.get("size")) if d else {"ok": False, "issues": ["no_dir"]}
        except Exception as e:  # noqa: BLE001
            v = {"ok": False, "issues": [f"audit_error:{str(e)[:80]}"]}
        ok = bool(v.get("ok"))
        okc += 1 if ok else 0
        bad += 0 if ok else 1
        items.append({"id": rid, "name": name, "source_kind": kind, "walk_ok": ok,
                      "horizontal": m.get("horizontal"), "issues": v.get("issues") or []})
    return {
        "total": total, "with_product": okc + bad, "walk_ok": okc, "walk_bad": bad,
        "by_kind": by_kind,
        "bad_items": [i for i in items if not i["walk_ok"]],
        "items": items,
    }


@router.post("/model-convert/build-collision/auto-batch",
             summary="自动挑选全库「可生成碰撞体」的模型并排队（服务端串行，不影响前台）")
async def build_collision_auto_batch(
    request: Request,
    current_user: User = Depends(require_role("admin")),
):
    """【批量 B】不必手工勾选：自动挑 approved + 无产物 + 探针未判死的模型，按体积升序排队。

    body（全部可选）：{"limit": 50, "opts": {...同 build-collision...}}
      - limit 默认 50：一批最多 50 个（分钟级 × N，靠「队列暂停/继续」随时叫停）
      - 返回 candidates / truncated / skipped_reasons，前端据此解释「为什么只有 N 个」
    ★ 并发恒为 1（与 LOD 建造共用机器级锁），项间还有空档，前台渲染不受影响。
    """
    try:
        body = await request.json()
    except Exception:  # noqa: BLE001
        body = {}
    limit = int(body.get("limit") or 50)
    limit = max(1, min(limit, 500))
    opts = body.get("opts") if isinstance(body.get("opts"), dict) else None
    from app.services.collision_convert import submit_auto_batch
    return await submit_auto_batch(limit=limit, opts=opts)


@router.get("/model-convert/active-tasks",
            summary="正在转换/生成的任务列表（模型名 + 类型 + 进度），列表页「转换中」条展示")
async def active_convert_tasks(
    limit: int = 30,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """返回 running/queued/paused 的转换任务（碰撞体 / LOD / 流式），带模型名。

    列表页顶部「转换中 N」点开后就是这份数据：不用点进某个模型也能看到"谁在转、转到哪了"。
    进度优先取 status.json 的实时值（DB 只在跳与跳之间写）。
    """
    from sqlalchemy import select as _sel
    from app.models.convert_task import ConvertTask as _CT
    from app.models.model import Model3D as _M3D
    # 实时进度取自 models.py 的 _read_live_progress（读 status.json）；
    # 用延迟 import 避免模块级循环依赖，取不到就退回 DB 值。
    try:
        from app.api.v1.models import _read_live_progress as _live_prog
    except Exception:  # noqa: BLE001
        _live_prog = None

    limit = max(1, min(int(limit or 30), 100))
    rows = (await db.execute(
        _sel(_CT)
        .where(_CT.status.in_(("running", "queued", "partial", "paused")))
        .order_by(_CT.updated_at.desc())
        .limit(limit)
    )).scalars().all()

    names = {}
    ids = [r.model_id for r in rows if r.model_id]
    if ids:
        for mid, name in (await db.execute(
            _sel(_M3D.id, _M3D.name).where(_M3D.id.in_(ids))
        )).all():
            names[mid] = name

    out = []
    for r in rows:
        prog = r.progress or 0
        msg = r.message or ""
        live = _live_prog(r.task_id) if _live_prog else None
        if live:
            prog = live.get("progress", prog)
            msg = live.get("message") or msg
        out.append({
            "task_id": r.task_id,
            "model_id": r.model_id,
            "model_name": names.get(r.model_id) or r.file_name or "未知模型",
            "target_format": r.target_format,
            "kind": ("collision" if r.target_format == "collision"
                     else "lod" if r.target_format in ("lod-sog", "sog-lod")
                     else "streaming"),
            "status": r.status,
            "progress": prog,
            "message": msg,
            "updated_at": r.updated_at.isoformat() if r.updated_at else "",
            "file_name": r.file_name or "",
        })
    return {"total": len(out), "tasks": out}


@router.get("/debug/logs", summary="全局 Debug 日志查询（按功能域 / 级别 / 关键字过滤）")
async def debug_logs(
    scope: str = "",
    q: str = "",
    level: str = "",
    lines: int = 300,
    current_user: User = Depends(require_role("admin")),
):
    """统一调试日志入口（admin/ai/logs →「Debug 日志」页签）。

    scope 见 services/debug_log.SCOPES（collision=碰撞调试 …）；
    level 传 debug/info/warn/error 表示"只看该级别及以上"；
    未开启的 scope 不产生任何日志（`dbg()` 直接返回）⇒ 没测到就没有输出。
    """
    from app.services.debug_log import query
    return query(scope=scope, keyword=q, lines=lines, level=level)


@router.post("/debug/push", summary="前端/公开页动作打点（进入同一条 Debug 时间线，前缀 [UI]）")
async def debug_push(request: Request):
    """让"界面动作"与"后端处理"落在同一条时间线上，便于对照排查。

    body: {"scope": "collision", "message": "点了重建碰撞体", "fields": {"model_id": "..."}}
    受同一套开关控制：scope 未开启则不记录。

    ★ 2026-11-02 去掉 require_role("admin")（本轮探针实测出来的因果链，不写下来一定会再踩）：
      带 admin 闸门时，公开入口（showcase 等）的访客没有 token ⇒ 每条 viewer 诊断都吃 401，
      而 admin axios 实例的响应拦截器把 401 一律当"登录过期"，清 token 并 `location.href =
      /admin/login` ⇒ 用户"点开 3D 模型"几秒后被踢到后台登录页，日志一条没进、交互还被打断。
      这也解释了 #48 两轮"遥测一条不出"：页面已经不在 showcase 上了。
      公开可达之后的边界都在 debug_log.push 里把：scope 白名单（兼防 `"../"` 拼进日志文件名）、
      换行压平（防日志注入）、60s 窗口限流、未开启的 scope 仍然一条不写。
    """
    try:
        body = await request.json()
    except Exception:  # noqa: BLE001 —— 观测通道不该因畸形请求报错
        return {"ok": False, "reason": "bad-json"}
    if not isinstance(body, dict):
        return {"ok": False, "reason": "bad-body"}
    from app.services.debug_log import SCOPES, push
    scope = str(body.get("scope") or "collision")
    if scope not in SCOPES:
        return {"ok": False, "reason": "unknown-scope"}
    fields = body.get("fields") if isinstance(body.get("fields"), dict) else {}
    push(scope, str(body.get("message") or ""),
         level=str(body.get("level") or "info"), **(fields or {}))
    return {"ok": True}


@router.get("/debug/flags", summary="Debug 日志开关状态（全局 + 各功能域）")
async def debug_flags(current_user: User = Depends(require_role("admin"))):
    from app.services.debug_log import flags
    return flags()


@router.post("/debug/flags", summary="设置 Debug 日志开关（scope 为空 = 全局总闸）")
async def debug_set_flags(request: Request, current_user: User = Depends(require_role("admin"))):
    body = await request.json()
    from app.services.debug_log import set_flags
    return set_flags(scope=str(body.get("scope") or ""), enabled=bool(body.get("enabled", True)))


@router.post("/debug/clear", summary="清空调试日志（scope 为空 = 全部）")
async def debug_clear(request: Request, current_user: User = Depends(require_role("admin"))):
    body = await request.json()
    from app.services.debug_log import clear
    return clear(scope=str(body.get("scope") or ""))


@router.get("/model-convert/build-collision/log/{task_id}",
            summary="查看碰撞体任务的诊断日志（提交参数 / 每档尝试 / 判定原因）")
async def collision_task_log(
    task_id: str,
    lines: int = 300,
    current_user: User = Depends(require_role("admin")),
):
    """★ 2026-10-30：碰撞体任务出问题时，用户不必翻服务器控制台。

    返回该任务的诊断日志尾部（logs/collision/<task_id>.log）：
      · 提交参数、源文件、场景类型、包围盒、seed 候选；
      · 每档尝试的完整 CLI 命令 + CLI 统计（mixed leaves / seed 是否越界）；
      · 每档判定结论、最终产物指标或失败原因。
    另外 task_id 传 `_submit` 可看提交入口汇总（含被跳过的模型及原因）。
    """
    from app.services.collision_convert import diag_path, read_diag
    try:
        path = str(diag_path(task_id))
    except Exception:  # noqa: BLE001
        path = ""
    rows = read_diag(task_id, lines)
    return {
        "task_id": task_id,
        "path": path,
        "lines": rows,
        "message": ("暂无日志（任务可能还没开始，或由旧版本代码创建）" if not rows else f"{len(rows)} 行"),
    }


@router.get("/model-convert/generation-overview",
            summary="生成任务总览（碰撞体候选/已就绪/进行中 + LOD 待建）——列表页「执行生成」抽屉用")
async def generation_overview(current_user: User = Depends(require_role("admin"))):
    from app.services.collision_convert import overview
    return await overview()


@router.get("/model-convert/build-collision/queue", summary="碰撞体队列状态（暂停/自动生成开关）")
async def build_collision_queue(current_user: User = Depends(require_role("admin"))):
    from app.services.collision_convert import queue_state
    return queue_state()


@router.post("/model-convert/build-collision/pause",
             summary="暂停碰撞体生成队列（在「两个模型之间」生效，不中断已在跑的体素化）")
async def build_collision_pause(
    request: Request,
    current_user: User = Depends(require_role("admin")),
):
    try:
        body = await request.json()
    except Exception:  # noqa: BLE001
        body = {}
    from app.services.collision_convert import set_queue_paused
    return set_queue_paused(True, str(body.get("reason") or "手动暂停"))


@router.post("/model-convert/build-collision/resume",
             summary="继续碰撞体生成队列")
async def build_collision_resume(current_user: User = Depends(require_role("admin"))):
    from app.services.collision_convert import set_queue_paused
    return set_queue_paused(False)


@router.post("/model-convert/probe-collision", summary="批量分析模型是否可生成碰撞体（打标记）")
async def probe_collision_models(
    request: Request,
    current_user: User = Depends(require_role("admin")),
):
    """批量探针：把「能不能生成碰撞体 / 已就绪没有」写进 metadata_json.collision。

    body: {"model_ids": [...]}（可选；缺省扫描全部 approved 且尚未分析过的模型）
    返回 {probed, ready, eligible, message, results}。
    只分析不生成 —— 生成由 /build-collision 触发（用户手动决定，符合"打标记方便后续手动生成"）。
    """
    try:
        body = await request.json()
    except Exception:  # noqa: BLE001 —— 允许空 body
        body = {}
    ids = body.get("model_ids") or None
    only_missing = bool(body.get("only_missing", True))
    from app.services.collision_convert import probe_models
    return await probe_models(ids, only_missing=only_missing)


@router.post("/model-convert/reaudit-collision",
             summary="按现行标准复审已有碰撞体产物（只读判定；apply=true 才回写）")
async def reaudit_collision_products(
    request: Request,
    current_user: User = Depends(require_role("admin")),
):
    """闭环复审：判据升级后，旧产物的 walk_ok 会过期，这里用**生成时同一套口径**重算。

    body: {"model_ids": [...]}（可选，缺省扫全部 approved 且有碰撞体的）、
          {"apply": true}（缺省 false = 试运行，只出结论不落库）
    ★ 缺 metadata.collision.size 的旧产物只出 partial 结论且**不回写**：覆盖/范围判据
      的分母必须是生成当期同一取法的尺寸，跨口径回填会把正常产物误判成孤岛，
      还会冲掉生成期的真实结论。这类产物走重建补齐（size 随新产物一起落库）。
    """
    try:
        body = await request.json()
    except Exception:  # noqa: BLE001 —— 允许空 body
        body = {}
    ids = body.get("model_ids") or None
    apply = bool(body.get("apply", False))
    from app.services.collision_convert import reaudit
    return await reaudit(ids, apply=apply)


@router.post("/model-convert/analyze", summary="分析模型文件获取包围盒和中心点")
async def analyze_model(
    request: Request,
    current_user: User = Depends(require_role("admin")),
):
    """
    分析模型文件结构：
    - .ply: 采样 1% 点估算包围盒和中心
    - SOG 目录: 读取 meta.json 提取包围盒
    - .splat: 暂不支持
    返回 { center, bounds_min, bounds_max, point_count }
    """
    body = await request.json()
    file_path_str = body.get("file_path", "").strip()

    if not file_path_str:
        raise HTTPException(status_code=400, detail="file_path 不能为空")

    fp = Path(file_path_str)
    if not fp.exists() and file_path_str.startswith('/static-models/'):
        rel = file_path_str[len('/static-models/'):]
        fp = PROJECT_ROOT / "models" / rel

    if not fp.exists():
        raise HTTPException(status_code=404, detail=f"文件不存在: {file_path_str}")

    ext = fp.suffix.lower()
    result = {}

    if ext == '.ply':
        result = analyze_ply_bounds(fp)
        result["format_type"] = "ply"
    elif fp.is_dir():
        meta = fp / "meta.json"
        if meta.exists():
            result = analyze_meta_json(meta)
            result["format_type"] = "sog_dir"
        else:
            raise HTTPException(status_code=400, detail="目录中没有找到 meta.json")
    else:
        raise HTTPException(status_code=400, detail=f"暂不支持分析格式: .{ext}")

    # 计算统计信息
    bounds = result.get("bounds_min", [0,0,0]), result.get("bounds_max", [0,0,0])
    if bounds[0] and bounds[1]:
        size_x = abs(bounds[1][0] - bounds[0][0])
        size_y = abs(bounds[1][1] - bounds[0][1])
        size_z = abs(bounds[1][2] - bounds[0][2])
        result["size"] = [round(size_x, 3), round(size_y, 3), round(size_z, 3)]
        result["volume"] = round(size_x * size_y * size_z, 3)

    return result


@router.post("/model-convert/sort-by-contribution", summary="按贡献度重排 PLY 点序")
async def sort_ply_contribution(
    request: Request,
    current_user: User = Depends(require_role("admin")),
):
    """
    按"距中心距离 + 不透明度 × 尺度"贡献度重排 PLY 点序
    重排后的文件在生成 SOG 时，中心高贡献区域会被优先加载
    请求体: { file_path: "/path/to/input.ply" }
    """
    body = await request.json()
    file_path_str = body.get("file_path", "").strip()
    if not file_path_str:
        raise HTTPException(status_code=400, detail="file_path 不能为空")

    fp = Path(file_path_str)
    if not fp.exists() and file_path_str.startswith('/static-models/'):
        rel = file_path_str[len('/static-models/'):]
        fp = PROJECT_ROOT / "models" / rel

    if not fp.exists():
        raise HTTPException(status_code=404, detail=f"文件不存在: {file_path_str}")

    ext = fp.suffix.lower()
    if ext != '.ply':
        raise HTTPException(status_code=400, detail=f"仅支持 .ply 格式排序，当前: .{ext}")

    task_id = str(uuid.uuid4())
    output_dir = OUTPUT_DIR / task_id
    output_dir.mkdir(parents=True, exist_ok=True)
    output_path = output_dir / f"{fp.stem}_sorted.ply"

    loop = asyncio.get_running_loop()
    try:
        result = await loop.run_in_executor(
            _conversion_pool,
            sort_ply_by_contribution, fp, output_path, None
        )
        return {
            "task_id": task_id,
            "status": "completed",
            "point_count": result["point_count"],
            "sorted": result["sorted"],
            "output_path": str(result["output_path"]),
            "output_url": f"/static-models/converted/{task_id}/{output_path.name}",
            "message": f"已重排 {result['point_count']} 个点，中心高贡献区域优先",
        }
    except Exception as e:
        logger.exception(f"Sort error: {e}")
        raise HTTPException(status_code=500, detail=str(e)[:2000])


@router.post("/model-convert/generate-viewer-settings", summary="生成注视点优化 settings.json")
async def generate_viewer_settings(
    request: Request,
    current_user: User = Depends(require_role("admin")),
):
    """
    生成自定义 settings.json，配置：
    - camera position: 自动对准模型中心
    - highPrecisionRendering: 开启
    - 注视点参数（与 Spark 2.0 coneFov 对齐）
    """
    import json as json_mod
    body = await request.json()
    file_path_str = body.get("file_path", "").strip()
    cone_fov0 = body.get("coneFov0", 30)
    cone_fov = body.get("coneFov", 60)
    hpr = body.get("highPrecisionRendering", True)

    # 尝试获取模型中心
    center = None
    bounds_min, bounds_max = None, None
    if file_path_str:
        fp = Path(file_path_str)
        if not fp.exists() and file_path_str.startswith('/static-models/'):
            fp = PROJECT_ROOT / "models" / file_path_str[len('/static-models/'):]
        if fp.exists():
            if fp.suffix.lower() == '.ply':
                analysis = analyze_ply_bounds(fp)
            elif fp.is_dir() and (fp / "meta.json").exists():
                analysis = analyze_meta_json(fp / "meta.json")
            else:
                analysis = {}
            center = analysis.get("center")
            bounds_min = analysis.get("bounds_min")
            bounds_max = analysis.get("bounds_max")

    # 构建 settings
    settings = {
        "version": 2,
        "highPrecisionRendering": hpr,
        "tonemapping": "aces",
        "annotations": [],
        "animTracks": [],
        "postEffectSettings": {
            "bloom": {"enabled": False, "intensity": 0.5, "blurLevel": 5},
            "sharpness": {"enabled": False, "amount": 0.5},
        },
    }

    # 添加注视点 camera
    if center:
        settings["cameras"] = [
            {
                "initial": {
                    "position": [center[0] + 3, center[1], center[2]],
                    "target": [center[0], center[1], center[2]],
                    "fov": cone_fov0,
                }
            }
        ]

    # 写入自定义 settings（存在 models/viewer-settings/ 下，通过 /static-models/ 可访问）
    settings_dir = PROJECT_ROOT / "models" / "viewer-settings"
    settings_dir.mkdir(parents=True, exist_ok=True)
    sid = str(uuid.uuid4())[:8]
    settings_path = settings_dir / f"foveated-{sid}.json"
    settings_path.write_text(json_mod.dumps(settings, indent=2), encoding='utf-8')

    return {
        "task_id": sid,
        "settings_url": f"/static-models/viewer-settings/foveated-{sid}.json",
        "settings_path": str(settings_path),
        "center": center,
        "coneFov0": cone_fov0,
        "coneFov": cone_fov,
        "cameras": settings.get("cameras", []),
        "message": f"注视点 settings 已生成 (FOV₀={cone_fov0}°)",
        "viewer_url_snippet": f"?settings=/configs/viewer-settings/foveated-{sid}.json&content=...",
    }


@router.get("/model-convert/memory-pool/status", summary="GPU 内存池状态")
async def memory_pool_status():
    """获取内存池当前状态：使用率、命中率、淘汰数"""
    return memory_pool.status()


@router.post("/model-convert/memory-pool/configure", summary="配置 GPU 内存池")
async def memory_pool_configure(
    request: Request,
    current_user: User = Depends(require_role("admin")),
):
    """配置内存池参数：max_pages, page_size, eviction_threshold"""
    body = await request.json()
    memory_pool.configure(
        max_pages=body.get("max_pages"),
        page_size=body.get("page_size"),
        threshold=body.get("eviction_threshold"),
    )
    return {"message": "Memory pool configured", "config": memory_pool.get_config()}


@router.post("/model-convert/memory-pool/reset", summary="重置内存池")
async def memory_pool_reset(
    current_user: User = Depends(require_role("admin")),
):
    """清空所有页面和统计"""
    memory_pool.reset()
    return {"message": "Memory pool reset", "status": memory_pool.status()}


@router.get("/model-convert/range-check", summary="检查文件是否支持 HTTP Range 分块")
async def check_file_range(
    request: Request,
    current_user: User = Depends(require_role("admin")),
):
    """
    检查模型文件是否支持 HTTP Range 分块请求
    通过实际发送 Range 请求验证服务器支持
    """
    import httpx
    file_url = request.query_params.get("url", "").strip()
    if not file_url:
        raise HTTPException(status_code=400, detail="url 参数不能为空")

    results = {}
    for size in [1024, 65536, 1048576]:  # 1KB, 64KB, 1MB
        try:
            async with httpx.AsyncClient(timeout=10) as client:
                headers = {"Range": f"bytes=0-{size-1}"}
                resp = await client.get(file_url, headers=headers)
                supported = resp.status_code == 206
                results[f"range_{size}"] = {
                    "supported": supported,
                    "status": resp.status_code,
                    "content_length": resp.headers.get("content-length"),
                    "content_range": resp.headers.get("content-range"),
                }
        except Exception as e:
            results[f"range_{size}"] = {"supported": False, "error": str(e)[:2000]}

    all_supported = all(r.get("supported", False) for r in results.values())
    return {
        "url": file_url,
        "range_supported": all_supported,
        "recommendation": "支持分块加载" if all_supported else "建议检查服务器 Range 配置",
        "details": results,
    }


@router.get("/model-convert/health", summary="转换环境健康检查")
async def convert_health_check():
    """检查 splat-transform 和 trimesh 是否可用"""
    checks = {}
    tool = shutil.which("splat-transform.cmd") or shutil.which("splat-transform")
    checks["splat_transform"] = "可用" if tool else "未安装 (npm install -g @playcanvas/splat-transform)"
    try:
        import trimesh
        checks["trimesh"] = "可用"
    except ImportError:
        checks["trimesh"] = "未安装"
    try:
        import pygltflib
        checks["pygltflib"] = "可用"
    except ImportError:
        checks["pygltflib"] = "未安装"
    checks["output_dir"] = str(OUTPUT_DIR)
    checks["output_dir_exists"] = OUTPUT_DIR.exists()
    return checks


@router.post("/model-convert/models/{model_id}/prepare-stream", summary="生成流式渲染数据并更新数据库")
async def prepare_stream(
    model_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """
    为指定模型生成流式渲染数据（meta.json + .webp 纹理 / .sog）
    完成后自动更新数据库的 stream_url 字段

    流程:
    1. 从 model_url 解析原始文件路径
    2. 使用 splat-transform 生成流式格式
    3. 更新数据库 stream_url 指向新格式
    """
    from sqlalchemy import select
    from app.services.sog_service import get_meta_json_url
    import subprocess
    from pathlib import Path

    # 查询模型
    result = await db.execute(select(Model3D).where(Model3D.id == model_id))
    model = result.scalar_one_or_none()
    if not model:
        raise HTTPException(status_code=404, detail="模型不存在")

    model_url = model.model_url
    if not model_url:
        raise HTTPException(status_code=400, detail="模型没有文件路径")

    # 解析本地路径（★ 先解码 URL 编码的中文文件名）
    from urllib.parse import unquote
    model_url_decoded = unquote(model_url)
    if model_url_decoded.startswith('/static-models/'):
        rel_path = model_url_decoded.replace('/static-models/', '')
        resolved = PROJECT_ROOT / 'models' / rel_path
    elif model_url.startswith('/'):
        resolved = Path(model_url.lstrip('/'))
    else:
        resolved = Path(model_url)
    resolved = resolved.resolve() if hasattr(resolved, 'resolve') else resolved

    if not resolved or not resolved.exists():
        raise HTTPException(status_code=400, detail=f"模型文件不存在: {model_url}")

    input_path = resolved
    model_dir = input_path.parent
    meta_json_path = model_dir / "meta.json"
    sog_path = model_dir / "output.sog"

    # 检查是否已有流式数据
    stream_url = None
    if sog_path.exists():
        stream_url = model_url.replace(input_path.name, "output.sog")
    elif meta_json_path.exists():
        stream_url = model_url.replace(input_path.name, "meta.json")

    if stream_url:
        # 已有流式数据，直接更新数据库
        if model.stream_url != stream_url:
            model.stream_url = stream_url
            _reset_stale_camera(model)  # ★ 重新指向不同流式内容 → 清过期镜头
        await db.commit()
        return {"success": True, "stream_url": stream_url, "note": "已有流式数据"}

    # splat-transform v2.4.0 可直接读取的 GSplat 格式（无需 PLY 中间步骤）
    gsplat_supported = {'.ply', '.compressed.ply', '.sog', '.spz', '.splat', '.ksplat', '.lcc'}
    if input_path.suffix.lower() not in gsplat_supported:
        raise HTTPException(status_code=400, detail=f"不支持的格式: {input_path.suffix}")

    # 运行 splat-transform 生成 meta.json + .webp 纹理（流式 LOD）
    # ★ 不再生成 .sog（GPU 超时风险高），直接使用 meta.json 流式格式
    tool = shutil.which("splat-transform.cmd") or shutil.which("splat-transform")
    if not tool:
        raise HTTPException(status_code=500, detail="splat-transform 未安装")

    meta_path = model_dir / "meta.json"
    stream_url = None

    # ★ 优先 GPU 模式，失败后自动降级 CPU
    for cli_attempt in range(2):
        is_gpu = (cli_attempt == 0)
        mode_label = "GPU" if is_gpu else "CPU"

        args = [tool]
        if is_gpu:
            # ★ 必须显式指定（实测省略 -g 让官方自动选卡在本机会失败→浪费一次 GPU 机会）
            args += ['-g', _resolve_gpu_mode()]
        else:
            args += ['-g', 'cpu']
        args += [str(input_path), str(meta_path), '-w', '-i', '1']

        proc = await asyncio.create_subprocess_exec(
            *args, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
        )

        try:
            stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=3600)
        except asyncio.TimeoutError:
            if is_gpu:
                logger.warning(f"prepare_stream GPU 超时，降级 CPU 重试")
                continue  # 降级 CPU 重试
            raise HTTPException(status_code=500, detail="流式纹理生成超时（>60分钟）")
        finally:
            if proc.returncode != 0:
                # 确保子进程已终止
                if proc.returncode is None:
                    _kill_tree(proc)

        if proc.returncode == 0:
            if meta_path.exists() and meta_path.stat().st_size > 0:
                stream_url = model_url.replace(input_path.name, "meta.json")
                model.format = "streaming"
            break  # 成功
        else:
            err = (stderr or stdout or b'').decode('utf-8', errors='replace')[:2000]
            if is_gpu:
                # GPU 失败，降级 CPU 重试
                logger.warning(f"prepare_stream GPU 失败 (exit={proc.returncode})，降级 CPU 重试: {err[:200]}")
                continue
            else:
                # CPU 也失败
                raise HTTPException(status_code=500, detail=f"流式纹理生成失败 (exit={proc.returncode}): {err}")

    if not stream_url:
        raise HTTPException(status_code=500, detail="流式纹理生成失败：输出文件未生成")

    # ★ 清理旧 output.sog 文件（避免旧格式"污染"系统，确保只用 meta.json 流式格式）
    if sog_path.exists():
        try:
            sog_path.unlink()
            logger.info(f"已清理旧 output.sog 文件: {sog_path}")
        except Exception as e:
            logger.warning(f"清理旧 output.sog 失败: {e}")

    # 更新数据库
    model.stream_url = stream_url
    model.format = "streaming"
    _reset_stale_camera(model)  # ★ 重生成单级流式内容 → 清过期镜头
    # ★ 方案A：流式转换完成后用 meta.json + .webp 真实包大小覆盖 file_size，
    # 源文件大小存入 metadata_json.source_file_size，避免前端显示虚高的源格式大小。
    try:
        webp_files = list(model_dir.glob("*.webp"))
        pkg_bytes = meta_path.stat().st_size + sum(f.stat().st_size for f in webp_files)
        src_meta = model.metadata_json or {}
        if not src_meta.get("source_file_size"):
            src_meta["source_file_size"] = model.file_size
        src_meta["streaming_package_size"] = pkg_bytes
        model.metadata_json = src_meta
        model.file_size = pkg_bytes
    except Exception as e:
        logger.warning(f"更新 file_size (流式包) 失败: {e}")
    await db.commit()

    return {"success": True, "stream_url": stream_url, "format": "streaming", "source": "meta_json"}


@router.post("/model-convert/auto-convert-full", summary="全自动转换：源文件→流式渲染+更新数据库")
async def auto_convert_full(
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """
    一键全自动转换：输入任意源文件路径或 model_id
    自动完成所有流程：
    1. 非GSplat格式(.glb/.obj) → 跳过
    2. ≥30MB 强制生成分级 LOD（lod-meta.json 多档流式）；<30MB 生成单级 meta.json + .webp 纹理
    3. GPU 模式优先，失败自动降级 CPU（消除 GPU 超时 bug）
    4. 更新数据库 stream_url 指向 meta.json
    5. 清理临时中间文件
    ★ 不再生成 .sog（GPU 超时风险高）

    用户只需要上传文件 → 调用此API → 全部完成
    """
    body = await request.json()
    file_path = body.get("file_path", "").strip()
    model_id = body.get("model_id", "").strip()

    # 1. 定位源文件
    input_path = None
    model = None

    if model_id:
        from sqlalchemy import select
        result = await db.execute(select(Model3D).where(Model3D.id == model_id))
        model = result.scalar_one_or_none()
        if not model:
            raise HTTPException(status_code=404, detail="模型不存在")
        file_path = model.model_url

    if file_path:
        # 解析路径（★ 先解码 URL 编码的中文文件名）
        from urllib.parse import unquote
        file_path_decoded = unquote(file_path)
        if file_path_decoded.startswith('/static-models/'):
            rel = file_path_decoded.replace('/static-models/', '')
            input_path = PROJECT_ROOT / 'models' / rel
        else:
            input_path = Path(file_path)

        if not input_path or not input_path.exists():
            raise HTTPException(status_code=404, detail=f"文件不存在: {file_path}")

    if not input_path:
        raise HTTPException(status_code=400, detail="请提供 file_path 或 model_id")

    ext = input_path.suffix.lower()
    gsplat_inputs = {'.ply', '.compressed.ply', '.sog', '.spz', '.splat', '.ksplat', '.lcc'}
    if ext in ('.glb', '.gltf', '.obj', '.stl', '.fbx'):
        return {"success": False, "message": f".{ext.lstrip('.')} 是传统网格格式，不支持GSplat流式转换。支持: .ply .spz .sog .splat"}
    if ext not in gsplat_inputs:
        return {"success": False, "message": f".{ext.lstrip('.')} 不是支持的 3D 格式。支持: .ply .spz .sog .splat .ksplat"}

    model_dir = input_path.parent
    tool = shutil.which("splat-transform.cmd") or shutil.which("splat-transform")
    if not tool:
        raise HTTPException(status_code=500, detail="splat-transform 未安装")

    # ★ 用户决策(2026-10-17)：≥30MB 强制走分级 LOD，<30MB 维持单级流式
    #   （与 schedule_auto_convert / _auto_convert 的 30MB 门槛保持一致，所有入口统一）
    _file_mb_acf = input_path.stat().st_size / (1024 * 1024)
    if _file_mb_acf >= 30:
        cfg = await _load_lod_convert_config()
        _write_status("convert", "running", 20, f"源 {_file_mb_acf:.1f}MB ≥30MB，强制建造分级 LOD ...")
        # ★ 2026-10-18：先落 DB 记录（带 file_name），避免争用时由跨进程锁的 upsert
        #   创建「未知文件」垃圾行（审查 P1-5）
        await _upsert_db_record(
            "convert", "queued", 0, f"源 {_file_mb_acf:.1f}MB ≥30MB，强制建造分级 LOD ...",
            file_name=input_path.name, target_format="lod-sog",
        )
        try:
            lod_meta = await _build_lod_official(
                "convert", input_path, model_dir, cfg, int(cfg.get("timeout_sec") or 1800)
            )
        except Exception as e:
            _write_status("convert", "failed", 0, f"分级 LOD 生成失败: {str(e)[:2000]}")
            return {"success": False, "error": f"分级 LOD 生成失败: {str(e)[:2000]}"}
        if not (lod_meta and lod_meta.exists()):
            _write_status("convert", "failed", 0, "分级 LOD 生成失败：lod-meta.json 未生成")
            return {"success": False, "error": "分级 LOD 生成失败：lod-meta.json 未生成"}
        _write_status("convert", "running", 60, "正在更新数据库...")
        webp_files = list(model_dir.rglob("*.webp"))
        pkg_bytes = lod_meta.stat().st_size + sum(f.stat().st_size for f in webp_files)
        stream_url = None
        if lod_meta.is_relative_to(MODELS_DIR):
            stream_url = f"/static-models/{str(lod_meta.relative_to(MODELS_DIR)).replace('\\', '/')}"
        elif lod_meta.is_relative_to(PROJECT_ROOT / 'models'):
            stream_url = f"/static-models/{str(lod_meta.relative_to(PROJECT_ROOT / 'models')).replace('\\', '/')}"
        if model:
            model.stream_url = stream_url or model.stream_url
            model.format = "lod-sog"
            src_meta = model.metadata_json or {}
            if not src_meta.get("source_file_size"):
                src_meta["source_file_size"] = model.file_size
            src_meta["streaming_package_size"] = pkg_bytes
            src_meta["stream_format"] = "lod-sog"
            model.metadata_json = src_meta
            model.file_size = pkg_bytes
            await db.commit()
        return {
            "success": True,
            "message": "全自动转换完成(分级LOD)",
            "stream_url": stream_url,
            "format": "lod-sog",
            "has_meta_json": True,
            "splat_transform": "v2.4.0",
        }

    # 直接使用源文件生成 meta.json + .webp（跳过冗余的 PLY 中间步骤）
    # ★ GPU→CPU 降级循环：消除 GPU 超时 bug
    meta_path = model_dir / "meta.json"

    if not meta_path.exists():
        for cli_attempt in range(2):
            is_gpu = (cli_attempt == 0)
            mode_label = "GPU" if is_gpu else "CPU"
            _write_status("convert", "running", 20, f"正在生成流式渲染纹理 ({mode_label}, -i 1)...")

            args = [tool]
            if is_gpu:
                # ★ 必须显式指定（实测省略 -g 让官方自动选卡在本机会失败→浪费一次 GPU 机会）
                args += ['-g', _resolve_gpu_mode()]
            else:
                args += ['-g', 'cpu']
            args += [str(input_path), str(meta_path), '-w', '-i', '1']

            proc = await asyncio.create_subprocess_exec(
                *args, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
            )
            try:
                stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=3600)
            except asyncio.TimeoutError:
                if is_gpu:
                    _write_status("convert", "running", 20, f"GPU 超时，降级 CPU 重试...")
                    continue
                _write_status("convert", "failed", 20, "流式纹理生成超时（>60分钟）")
                return {"success": False, "error": "流式纹理生成超时（>60分钟）"}
            finally:
                if proc.returncode is None:
                    _kill_tree(proc)

            if proc.returncode == 0:
                break  # 成功
            else:
                err = (stderr or stdout or b'').decode('utf-8', errors='replace')[:2000]
                if is_gpu:
                    _write_status("convert", "running", 20, f"GPU 失败 (exit={proc.returncode})，降级 CPU 重试...")
                    continue
                _write_status("convert", "failed", 0, f"流式纹理生成失败 (exit={proc.returncode}): {err}")
                return {"success": False, "error": f"流式纹理生成失败 (exit={proc.returncode}): {err}"}

        if not meta_path.exists() or meta_path.stat().st_size == 0:
            _write_status("convert", "failed", 0, "流式纹理生成失败：输出文件未生成")
            return {"success": False, "error": "流式纹理生成失败：输出文件未生成"}

    _write_status("convert", "running", 60, "正在更新数据库...")

    # 4. 计算stream_url
    has_meta = meta_path.exists()
    has_webp = len(list(model_dir.glob("*.webp"))) > 0
    stream_url = None
    file_url = f"/static-models/{input_path.relative_to(PROJECT_ROOT / 'models').as_posix()}" if input_path.is_relative_to(PROJECT_ROOT / 'models') else file_path

    if has_meta:
        stream_url = file_url.replace(input_path.name, "meta.json")

    # ★ 清理旧 output.sog 文件（避免旧格式污染系统）
    sog_path = model_dir / "output.sog"
    if sog_path.exists():
        try:
            sog_path.unlink()
        except Exception as _e:  # noqa: BLE001
            logger.warning(f"删除旧 output.sog 失败（该文件会继续占磁盘，SOG→PLY 已转换完成不受影响）: {type(_e).__name__}: {_e}")  # 非致命错误，继续

    # 5. 更新数据库
    if model:
        if stream_url:
            model.stream_url = stream_url
            _reset_stale_camera(model)  # ★ 重生成单级流式内容 → 清过期镜头
        if has_meta:
            model.format = "streaming"
            # ★ 方案A：流式转换完成后用 meta.json + .webp 真实包大小覆盖 file_size，
            # 源文件大小存入 metadata_json.source_file_size。
            try:
                webp_files = list(model_dir.glob("*.webp"))
                pkg_bytes = meta_path.stat().st_size + sum(f.stat().st_size for f in webp_files)
                src_meta = model.metadata_json or {}
                if not src_meta.get("source_file_size"):
                    src_meta["source_file_size"] = model.file_size
                src_meta["streaming_package_size"] = pkg_bytes
                model.metadata_json = src_meta
                model.file_size = pkg_bytes
            except Exception as e:
                logger.warning(f"更新 file_size (流式包) 失败: {e}")
        await db.commit()

    return {
        "success": True,
        "message": "全自动转换完成",
        "stream_url": stream_url,
        "format": "streaming",
        "has_meta_json": has_meta,
        "has_webp_textures": has_webp,
        "splat_transform": "v2.4.0"
    }

