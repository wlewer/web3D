# -*- coding: utf-8 -*-
"""运维中心 API（任务管理 / 运维管理）

  GET    /system/ops/summary                 总览（数据库、调度器、任务/作业计数）
  GET    /system/ops/tasks                   定时任务列表
  POST   /system/ops/tasks                   新增/更新任务（code 唯一）
  DELETE /system/ops/tasks/{id}              删除任务
  POST   /system/ops/tasks/{id}/enable       启用/停用 ?enabled=true|false
  POST   /system/ops/tasks/{id}/run          立即执行一次
  GET    /system/ops/runs                    执行记录（?task_id=&status=&limit=）
  GET    /system/ops/jobs                    运维作业列表（?kind=pack&limit=）
  POST   /system/ops/pack                    一键打包 {kind: pack_backend|pack_offline, confirm:true}
  GET    /system/ops/jobs/{id}/log           作业日志尾巴
  GET    /system/ops/db                      当前数据库状态（引擎/体积/表数/行数）
"""
import asyncio
from typing import Optional

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field

from app.dependencies import require_role
from app.models.user import User
from app.services import ops_center

router = APIRouter(prefix="/system/ops", tags=["运维中心"])


class TaskBody(BaseModel):
    code: str = Field(..., min_length=1, max_length=64)
    name: str = Field(..., min_length=1, max_length=80)
    cron: str = Field("", max_length=64)
    handler: str = Field("", max_length=20000, description="内置处理器 code；自定义代码仅存档不执行")
    params: dict = Field(default_factory=dict)
    enabled: bool = True
    skip_if_running: bool = True
    max_instances: int = Field(1, ge=1, le=20)


class ConvertBody(BaseModel):
    emit_sql: bool = Field(True, description="导出 PG 可执行 .sql（默认，无需本机 PostgreSQL）")
    pg_url: str = Field("", max_length=500, description="可选：直接写入该 PostgreSQL（postgresql+asyncpg://…）")
    mode: str = Field("upsert", description="写入 PG 时的 upsert | overwrite")
    confirm: bool = Field(False, description="写操作，必须显式 true")


class MigrateBody(BaseModel):
    pg_url: str = Field(..., min_length=12, max_length=500, description="postgresql+asyncpg://用户:密码@主机:5432/库名")
    mode: str = Field("upsert", description="upsert | overwrite")
    confirm: bool = Field(False, description="写操作，必须显式 true")


class SourceBackupBody(BaseModel):
    include_db: bool = Field(True, description="是否把开发库 backend/web3d.db（约 98MB）打进源码包")
    confirm: bool = Field(False, description="写操作，必须显式 true")


class PackBody(BaseModel):
    kind: str = Field("pack_backend", description="pack_backend | pack_offline")
    confirm: bool = Field(False, description="必须显式 true：会在本机真实执行构建脚本")


class RevealBody(BaseModel):
    path: str = Field(..., min_length=1, max_length=1000, description="仓库内的产物路径（文件/目录）")


class PackVerifyBody(BaseModel):
    path: str = Field("", max_length=1000, description="留空=核对 release-source 下最新源码包")


@router.get("/summary", summary="运维总览")
async def summary(current_user: User = Depends(require_role("admin"))):
    return ops_center.summary()


@router.get("/db", summary="当前数据库状态")
async def db(current_user: User = Depends(require_role("admin"))):
    return ops_center.db_status()


@router.post("/scheduler/start", summary="启动调度器")
async def scheduler_start(current_user: User = Depends(require_role("admin"))):
    return {"ok": ops_center.start_scheduler(), "state": ops_center.scheduler_state()}


@router.post("/scheduler/stop", summary="停止调度器（任务不再按 cron 触发，手动执行仍可用）")
async def scheduler_stop(current_user: User = Depends(require_role("admin"))):
    ops_center.stop_scheduler()
    return {"ok": True, "state": ops_center.scheduler_state()}


@router.get("/tasks", summary="定时任务列表")
async def tasks(current_user: User = Depends(require_role("admin"))):
    return {"items": ops_center.list_tasks(), "handlers": [
        {"code": k, "title": v[0]} for k, v in ops_center.HANDLERS.items()]}


@router.post("/tasks", summary="新增/更新定时任务")
async def save_task(body: TaskBody, current_user: User = Depends(require_role("admin"))):
    res = ops_center.save_task(body.model_dump())
    return res


@router.delete("/tasks/{tid}", summary="删除定时任务")
async def delete_task(tid: str, current_user: User = Depends(require_role("admin"))):
    return ops_center.delete_task(tid)


@router.post("/tasks/{tid}/enable", summary="启用/停用任务")
async def enable_task(tid: str, enabled: bool = Query(True), current_user: User = Depends(require_role("admin"))):
    return ops_center.set_enabled(tid, enabled)


@router.post("/tasks/{tid}/run", summary="立即执行一次")
async def run_task(tid: str, current_user: User = Depends(require_role("admin"))):
    # ★ 必须放线程池：任务可能跑几秒（如健康巡检 ~5s），在 async 端点里同步调用会**阻塞整个事件循环**
    #   （表现为"点执行后全站卡住"）。与 pack/migrate 一致走 to_thread。
    return await asyncio.to_thread(ops_center.run_task, tid, "manual")


@router.get("/runs/{run_id}/log", summary="单次任务执行日志")
async def run_log(run_id: str, tail: int = Query(300, ge=1, le=2000),
                  current_user: User = Depends(require_role("admin"))):
    return ops_center.run_log(run_id, tail)


@router.post("/source-backup", summary="源码备份包（前后端+手机端+数据库，排除模型/开源库/构建产物）")
async def source_backup(body: SourceBackupBody, current_user: User = Depends(require_role("admin"))):
    if not body.confirm:
        return {"ok": False, "error": "源码备份会写 release-source/*.zip，请带 confirm=true"}
    return ops_center.start_source_backup(body.include_db, created_by=str(getattr(current_user, "username", "")))


@router.post("/selfcheck", summary="闭环自检（数据转换 + 打包前置/产物）")
async def selfcheck(current_user: User = Depends(require_role("admin"))):
    return ops_center.start_selfcheck(created_by=str(getattr(current_user, "username", "")))


@router.get("/runs", summary="执行记录")
async def runs(task_id: str = Query(""), status: str = Query(""),
               limit: int = Query(50, ge=1, le=200), current_user: User = Depends(require_role("admin"))):
    return {"items": ops_center.list_runs(task_id, status, limit)}


@router.get("/jobs", summary="运维作业列表")
async def jobs(kind: str = Query(""), limit: int = Query(20, ge=1, le=100),
               current_user: User = Depends(require_role("admin"))):
    return {"items": ops_center.list_jobs(kind, limit)}


@router.post("/pack", summary="一键打包（真实执行构建脚本）")
async def pack(body: PackBody, current_user: User = Depends(require_role("admin"))):
    if not body.confirm:
        return {"ok": False, "error": "这是会真实构建镜像的写操作，请带 confirm=true 再调用"}
    return ops_center.start_pack(body.kind, created_by=str(getattr(current_user, "username", "")))


@router.post("/db-convert", summary="数据转换 SQLite → PostgreSQL（导出 SQL / 写入 PG，作业化）")
async def db_convert(body: ConvertBody, current_user: User = Depends(require_role("admin"))):
    if not body.confirm:
        return {"ok": False, "error": "数据转换会生成 SQL/写入目标库，请带 confirm=true"}
    return ops_center.start_convert(body.pg_url.strip(), body.mode, body.emit_sql,
                                    created_by=str(getattr(current_user, "username", "")))


@router.get("/db-convert/preview", summary="数据转换预检（ORM 表 + 源表行数）")
async def db_convert_preview(current_user: User = Depends(require_role("admin"))):
    return ops_center.convert_preview()


@router.get("/artifacts", summary="交付产物（release-offline / 前端 dist / 转换 SQL）")
async def artifacts(current_user: User = Depends(require_role("admin"))):
    return ops_center.pack_artifacts()


@router.post("/migrate", summary="（兼容旧名）迁移 SQLite → PostgreSQL")
async def migrate(body: MigrateBody, current_user: User = Depends(require_role("admin"))):
    if not body.confirm:
        return {"ok": False, "error": "迁移是写操作，请带 confirm=true"}
    return ops_center.start_convert(body.pg_url, body.mode, emit_sql=False,
                                    created_by=str(getattr(current_user, "username", "")))


@router.get("/jobs/{job_id}/log", summary="作业日志（尾巴）")
async def job_log(job_id: str, tail: int = Query(200, ge=1, le=2000),
                  current_user: User = Depends(require_role("admin"))):
    return ops_center.job_log(job_id, tail)


@router.post("/reveal", summary="在本机文件管理器定位产物（打开所在文件夹 / 选中文件）")
async def reveal(body: RevealBody, current_user: User = Depends(require_role("admin"))):
    return await asyncio.to_thread(ops_center.reveal_path, body.path)


@router.get("/pack-contract", summary="打包必需项清单（每次打包都按它核对完整性）")
async def pack_contract(current_user: User = Depends(require_role("admin"))):
    return ops_center.pack_contract()


@router.post("/pack-verify", summary="核对源码包完整性（缺项即失败）")
async def pack_verify(body: PackVerifyBody, current_user: User = Depends(require_role("admin"))):
    return await asyncio.to_thread(ops_center.verify_source_package, body.path)
