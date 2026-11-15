# -*- coding: utf-8 -*-
"""平台健康巡检 API（后台自动化能力）。

挂在 /api/v1/system 下，仅管理员可调用：
  GET  /health/registry       已注册的巡检项清单（含 scope/fixable/是否仅深度）
  GET  /health/checks         执行巡检（只读；deep=true 才跑 tsc 等慢检查）
  POST /health/fix            执行三类安全自修（必须 confirm=true；可 dry_run 预演）
  GET  /health/audit          读取 outputs/AUTO-MODE.md 审计尾部

所有逻辑在 app/services/platform_health.py（唯一真源），与
scripts/ops_health_check.py（cron 调用）共用同一套检查器/修复器/审计。
插件化：任何模块 `from app.services.platform_health import register_check` 即可注册自己的巡检项。
"""
from typing import Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from app.models.user import User
from app.dependencies import require_role
from app.services import platform_health as ph
from app.services import health_store as hs
from app.services import health_state as hstate
from app.services import health_notify as hn

router = APIRouter()


@router.get("/health/registry", summary="已注册的巡检项清单（含说明/边界/默认级别/可修）")
async def health_registry(current_user: User = Depends(require_role("admin"))):
    return {"checks": ph.registered(), "count": len(ph.registered())}


@router.get("/health/plugins", summary="插件市场：按插件模块归组的检查项 + 契约/加载状态")
async def health_plugins(current_user: User = Depends(require_role("admin"))):
    """插件化清单：把每个检查项按"来源插件模块"归组，附契约违规与加载失败，供第三方接入/迁移查看。

    数据源同 registered()（唯一真源）；不读盘、不执行任何检查，秒级。
    """
    checks = ph.registered()
    groups: dict = {}
    violations = 0
    for c in checks:
        mod = c.get("plugin_module") or ""
        builtin = (mod == "app.services.platform_health")
        short = "内置(builtin)" if builtin else (mod.rsplit(".", 1)[-1] or "unknown")
        violations += len(c.get("contract_errors") or [])
        g = groups.setdefault(short, {"plugin": short, "module_path": mod, "builtin": builtin, "checks": []})
        g["checks"].append({
            "name": c["name"], "title": c["title"], "scope_cn": c.get("scope_cn", c.get("scope")),
            "module": c.get("module", ""), "fixable": c["fixable"], "only_deep": c["only_deep"],
            "default_severity": c.get("default_severity"), "route": c.get("route", ""),
            "contract_errors": c.get("contract_errors") or [],
        })
    try:
        from app.services import health_plugins as hp
        load_errors = [{"module": m, "error": str(e)[:200]} for m, e in hp.load_errors()]
    except Exception:  # noqa: BLE001
        load_errors = []
    plugins = sorted(groups.values(), key=lambda g: (g["builtin"], g["plugin"]))
    return {
        "counts": {"checks": len(checks), "plugin_modules": len(plugins),
                   "violations": violations, "load_errors": len(load_errors)},
        "plugins": plugins,
        "load_errors": load_errors,
        "template": "backend/app/services/health_plugins/TEMPLATE.py.tpl",
        "howto": "第三方接入：把 .py 丢进 backend/app/services/health_plugins/ 即自动发现；"
                 "或迁移到自己的包后 `from app.services.platform_health import register_check` 注册。",
    }


@router.get("/health/checks", summary="执行平台健康巡检（只读）")
async def health_checks(
    deep: bool = False,
    full: bool = False,
    scope: Optional[str] = None,
    kinds: Optional[str] = None,
    persist: bool = True,
    refresh: bool = False,
    current_user: User = Depends(require_role("admin")),
):
    """只读巡检：不会修改任何东西。deep=true 才跑 tsc 等慢检查（约 1~2 分钟）。

    scope：只跑某个功能域（infra/pipeline/frontend/backend/media）——支持"局部针对"；
    kinds：逗号分隔的检查项名，只跑指定项（更细的定向排查）；
    persist：是否把本次结果记入运行历史/生命周期台账。**页面打开时的预览应传 persist=false**
             （避免"每开一次页面就多一条历史"的噪声，只有显式运行/自动/CLI 才记录）。
    """
    kind_list = [k.strip() for k in (kinds or "").split(",") if k.strip()] or None
    # ★ persist=false（页面打开预览）走 stale-while-revalidate：立即返回最近结果并后台刷新，
    #   避免把全量扫描塞进请求链路拖慢全站。显式运行（persist=true）仍为实时全量。
    if not persist:
        return await ph.get_preview(trigger="manual", force=bool(refresh))
    rep = await ph.run_checks(deep=deep, fix=False, scope=scope, kinds=kind_list,
                              trigger="manual", persist=persist, full_scan=full)
    return rep


class FixBody(BaseModel):
    confirm: bool = False
    dry_run: bool = True
    kinds: Optional[list] = None
    deep: bool = False


@router.post("/health/fix", summary="执行三类安全自修（需 confirm=true）")
async def health_fix(body: FixBody, current_user: User = Depends(require_role("admin"))):
    """安全自修：僵尸记录 / 终态不一致 / 服务掉线。

    安全约束（服务层统一实现，不因调用方而变）：
      · 必须 confirm=true 才真正动手；dry_run=true（默认）只预演；
      · 有 splat-transform 建造进程时，服务重启类修复一律跳过（只报告），
        避免打断几小时的 LOD/碰撞任务；
      · 每次决策（含预演）写入 outputs/AUTO-MODE.md 审计。
    """
    if not body.confirm:
        return {"success": False, "message": "需要 confirm=true 才执行自修（可先用 dry_run=true 预演）"}
    rep = await ph.run_checks(deep=body.deep, fix=not body.dry_run, kinds=body.kinds,
                              trigger="manual")
    rep["success"] = True
    return rep


@router.get("/health/audit", summary="读取自动决策审计（outputs/AUTO-MODE.md 尾部）")
async def health_audit(lines: int = 80, current_user: User = Depends(require_role("admin"))):
    n = max(1, min(int(lines or 80), 500))
    return {"lines": ph.audit_tail(n)}


# ==================== 列表信息记录（历史）+ 手自一体配置 ====================
@router.get("/health/history", summary="巡检运行历史（后台列表记录）")
async def health_history(limit: int = 50, current_user: User = Depends(require_role("admin"))):
    return {"runs": hs.list_runs(limit)}


@router.get("/health/history/{run_id}", summary="单次巡检详情（含全量 issues）")
async def health_history_detail(run_id: int, current_user: User = Depends(require_role("admin"))):
    d = hs.get_run(run_id)
    if not d:
        return {"found": False}
    d["found"] = True
    return d


class SettingsBody(BaseModel):
    enabled: Optional[bool] = None
    auto_fix: Optional[bool] = None
    interval_min: Optional[int] = None
    deep: Optional[bool] = None
    scope: Optional[str] = None
    disabled_checks: Optional[list] = None


@router.get("/health/settings", summary="读取自动巡检配置")
async def health_get_settings(current_user: User = Depends(require_role("admin"))):
    st = hs.get_settings()
    try:
        from app.services import health_scheduler as sched
        st["scheduler_running"] = sched.is_running()
    except Exception:  # noqa: BLE001
        st["scheduler_running"] = False
    return st


@router.post("/health/settings", summary="更新自动巡检配置（手自一体开关）")
async def health_set_settings(body: SettingsBody, current_user: User = Depends(require_role("admin"))):
    patch = {k: v for k, v in body.dict().items() if v is not None}
    st = hs.set_settings(patch)
    try:
        from app.services import health_scheduler as sched
        st["scheduler_running"] = sched.is_running()
    except Exception:  # noqa: BLE001
        st["scheduler_running"] = False
    return st


# ==================== 告警通知（检测→通知闭环，借鉴 Uptime Kuma / Alertmanager） ====================
class NotifyBody(BaseModel):
    enabled: Optional[bool] = None
    channels: Optional[list] = None          # [{type,url,name?}] type: wecom|dingtalk|feishu|slack|generic
    flap_threshold: Optional[int] = None     # 连续 N 次不健康才告警（防抖动）
    notify_recovery: Optional[bool] = None


@router.get("/health/notify", summary="读取告警通知配置（渠道/防抖阈值/恢复通知）")
async def health_get_notify(current_user: User = Depends(require_role("admin"))):
    return hn.get_config()


@router.post("/health/notify", summary="更新告警通知配置（默认关闭，零影响）")
async def health_set_notify(body: NotifyBody, current_user: User = Depends(require_role("admin"))):
    patch = {k: v for k, v in body.dict().items() if v is not None}
    return hn.set_config(patch)


@router.post("/health/notify/test", summary="发送测试通知（验证渠道是否真能通）")
async def health_test_notify(current_user: User = Depends(require_role("admin"))):
    cfg = hn.get_config()
    if not cfg.get("channels"):
        return {"success": False, "message": "尚未配置任何通知渠道", "results": []}
    results = hn.send_test(cfg)
    return {"success": any(r.get("ok") for r in results),
            "message": "已发送，请查看目标群是否收到" if any(r.get("ok") for r in results)
                       else "全部渠道发送失败，请检查 url/网络",
            "results": results}


# ==================== 问题生命周期台账（新/持续/已恢复） ====================
@router.get("/health/issues/states", summary="问题台账（按指纹归并的持续事件）")
async def health_issue_states(
    status: Optional[str] = None,
    limit: int = 200,
    current_user: User = Depends(require_role("admin")),
):
    """把多次巡检归并成"事件"：每条含 first_seen/last_seen/occurrences/status(new|ongoing|resolved)。

    status 可选过滤；默认按 新→持续→已恢复、再按最近活跃排序。
    """
    return {"states": hstate.list_states(status=status, limit=limit), "counts": hstate.counts()}


# ==================== 静默规则（带到期，自动恢复） ====================
class SilenceBody(BaseModel):
    target_type: str          # kind | scope | fingerprint
    target: str
    hours: int = 24
    reason: str = ""


@router.get("/health/silences", summary="静默规则：生效中的 + 历史（含到期/解除留痕）")
async def list_silences(limit: int = 100, current_user: User = Depends(require_role("admin"))):
    from app.services import health_silence as hsil
    return {"active": hsil.active(), "history": hsil.history(limit=limit),
            "max_hours": hsil.MAX_HOURS, "target_types": list(hsil.TARGET_TYPES)}


@router.post("/health/silences", summary="新建静默规则（必须带到期时间，最长 30 天）")
async def create_silence(body: SilenceBody, current_user: User = Depends(require_role("admin"))):
    from fastapi import HTTPException
    from app.services import health_silence as hsil
    try:
        rule = hsil.add(body.target_type, body.target, hours=body.hours,
                        reason=body.reason, created_by=current_user.username)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except RuntimeError as e:
        raise HTTPException(status_code=503, detail=str(e))
    return {"ok": True, "rule": rule}


@router.post("/health/silences/{sid}/revoke", summary="解除静默（保留历史，不删除）")
async def revoke_silence(sid: int, current_user: User = Depends(require_role("admin"))):
    from fastapi import HTTPException
    from app.services import health_silence as hsil
    if not hsil.revoke(sid, by=current_user.username):
        raise HTTPException(status_code=404, detail="规则不存在或已结束")
    return {"ok": True, "id": sid}


# ==================== 诊断卡（AI 结论留存） ====================
class DiagnosisBody(BaseModel):
    fingerprint: str
    summary: str
    check_name: str = ""
    kind: str = ""
    subject: Optional[str] = None
    title: str = ""
    root_cause: str = ""
    actions: Optional[list] = None
    confidence: str = "medium"
    source: str = "ai"
    model: str = ""


@router.post("/health/diagnoses", summary="写入诊断卡（按问题指纹留存 AI 结论）")
async def create_diagnosis(body: DiagnosisBody, current_user: User = Depends(require_role("admin"))):
    from fastapi import HTTPException
    from app.services import health_diagnosis as hdiag
    try:
        card = hdiag.add(
            fingerprint=body.fingerprint, summary=body.summary, check_name=body.check_name,
            kind=body.kind, subject=body.subject, title=body.title, root_cause=body.root_cause,
            actions=body.actions or [], confidence=body.confidence, source=body.source,
            model=body.model, created_by=current_user.username,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except RuntimeError as e:
        raise HTTPException(status_code=503, detail=str(e))
    return {"ok": True, "card": card}


@router.get("/health/diagnoses", summary="诊断卡：按指纹查历史 / 不传指纹则返回最近")
async def list_diagnoses(fingerprint: Optional[str] = None, limit: int = 30,
                         current_user: User = Depends(require_role("admin"))):
    from app.services import health_diagnosis as hdiag
    if fingerprint:
        return {"items": hdiag.list_for(fingerprint, limit=limit)}
    return {"items": hdiag.recent(limit=limit)}


@router.get("/health/diagnoses/counts", summary="诊断卡计数（按指纹批量）")
async def diagnosis_counts(fingerprints: str = "", current_user: User = Depends(require_role("admin"))):
    from app.services import health_diagnosis as hdiag
    fps = [f for f in (fingerprints or "").split(",") if f]
    return {"counts": hdiag.counts_by_fingerprint(fps)}


@router.get("/health/runtime", summary="后端进程自证（启动时间/次数/uptime/上次是否正常退出）")
async def health_runtime(current_user: User = Depends(require_role("admin"))):
    from app.services import runtime_meta as rt
    return rt.info()
