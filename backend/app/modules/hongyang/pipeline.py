# -*- coding: utf-8 -*-
"""[HONGYANG] 一键自动化流水线（全自动档）· 2026-12-08 立项（方案 v2 §8.4）。

目标：用户选好档案 → 点「一键自动化」→ 自动闭环：
  选配方（按 3D/4D 自动分组取达标最好的验证配方）→ 排队训练（复用现有串行队列）
  → 质检（assess_moment_quality + §8.2 高清档位标注）→ 交付判定（fail 自动加码重训一次）。

设计纪律：
  - 训练执行复用 generation.py 现有队列/重试/巡检，不新造轮子（函数内延迟导入避免循环依赖）；
  - 流水线状态持久化为 JSON（models/opensplat/pipelines/<uid>.json），与队列持久化同模式；
  - 每环 uid 可回查真实记录，防伪造；配方来源透明（来源记录 uid + PSNR）。
"""
from __future__ import annotations

import json
import re
import statistics
import time
import uuid
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, Form, HTTPException
from sqlalchemy import select as _select
from sqlalchemy.ext.asyncio import AsyncSession

from app.dependencies import get_current_user
from app.database import get_db
from app.models.user import User

pipeline_router = APIRouter(prefix="/pipeline", tags=["generation-pipeline"])

# 流水线状态目录（与训练 PLY 同根：web3D/models/opensplat/pipelines/）
# ★ 本地计算，不模块级导入 generation.py（避免循环导入；函数内才延迟导入其工具函数）
PIPE_DIR = Path(__file__).resolve().parents[4] / "models" / "opensplat" / "pipelines"

# §8.2 高清档位硬标准（仅作标注与交付判定参考；pass/retrain 判定走 assess_moment_quality）
HD_TIER = {"psnr": 30.0, "ssim": 0.96}


def _now() -> str:
    return time.strftime("%Y-%m-%d %H:%M:%S", time.localtime())


def _load_pipeline(pid: str) -> dict | None:
    p = PIPE_DIR / f"{pid}.json"
    if not p.is_file():
        return None
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return None


def _save_pipeline(state: dict) -> None:
    PIPE_DIR.mkdir(parents=True, exist_ok=True)
    (PIPE_DIR / f"{state['uid']}.json").write_text(
        json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")


def _openslat_dir() -> Path:
    """训练产物根目录（与 generation.OPENSLAT_DIR 同一定义，函数内延迟导入避免循环依赖）。"""
    from app.api.v1.generation import OPENSLAT_DIR
    return OPENSLAT_DIR


async def _profile_of(profile_id: str, db: AsyncSession, user: User):
    from app.models.orbit_capture import OrbitCaptureProfile
    prof = await db.get(OrbitCaptureProfile, profile_id) if profile_id else None
    if prof is None:
        raise HTTPException(status_code=404, detail="录制档案不存在")
    if prof.created_by != str(user.id) and getattr(user, "role", "") != "admin":
        raise HTTPException(status_code=404, detail="录制档案不存在")
    return prof


def _profile_mode(prof) -> str:
    """3D/4D 自动识别：档案 summary.mode 权威；缺失按 3dgs 处理并标注。"""
    try:
        s = json.loads(prof.summary) if isinstance(prof.summary, str) else (prof.summary or {})
    except Exception:
        s = {}
    mode = str((s or {}).get("mode") or "").lower()
    return mode if mode in ("3dgs", "4dgs") else "3dgs"


def _display_name(raw) -> str:
    """档案展示名：model_name 解 URL 编码（与档案库 decodeName 同规则）。"""
    if not raw:
        return ""
    try:
        from urllib.parse import unquote
        return unquote(str(raw))
    except Exception:
        return str(raw)


async def _budget_block_reason(frames: int, res: int, densify: int) -> str | None:
    """R5 验收：full-auto 排队前预算前置。返回 None=可跑；否则返回拦截理由。

    与 generation M3 预检同源同参（check_memory_budget + hardware_audit 实测 WSL）。
    前置动机：拦在 worker 阶段会产生反复 enqueue→failed 的垃圾循环；前置后
    full-auto 一次给出 blocked 理由，不再产生假任务。
    """
    if frames <= 0:
        return None
    try:
        from app.services.train_memory import check_memory_budget, format_reject_message
        limit = 9948
        try:
            import asyncio as _aio
            from app.services.hardware_audit import get_hardware_audit
            hw = await _aio.to_thread(get_hardware_audit)
            mb = int((hw.get("wsl") or {}).get("memory_mb") or 0)
            if mb > 0:
                limit = mb
        except Exception:
            pass
        chk = check_memory_budget(frames, res, densify, limit)
        return None if chk.get("ok") else format_reject_message(chk)
    except Exception:
        return None  # 预检自身异常不挡训练（与 F1 语义一致）


def _max_safe_frames(frames: int, res: int, densify: int, limit_mb: int) -> int | None:
    """预算降档：在 48~frames 区间二分搜「能通过内存预算」的最大帧数；搜不到返回 None。

    均匀抽帧（wrapper 保首尾）环覆盖不偏侧；48 帧下限保证足量机位（低于该值画质塌）。
    """
    if frames <= 48:
        return None
    try:
        from app.services.train_memory import check_memory_budget
    except Exception:
        return None
    lo, hi, best = 48, frames, None
    while lo <= hi:
        mid = (lo + hi) // 2
        try:
            chk = check_memory_budget(mid, res, densify, limit_mb)
        except Exception:
            return None
        if chk.get("ok"):
            best = mid
            lo = mid + 1
        else:
            hi = mid - 1
    return best


# ── 多维选配方模型（2026-12-08 用户定调：真实有效、多维体现、顶尖水准）──────────
# 硬否决（一票淘汰）→ 六维加权评分（0~100）→ 候选 Top3 全透明输出
RECIPE_VETO_ITERS = 500      # <500 步是预览级，永不作交付配方
RECIPE_MEM_FRAMES = 48       # 可行性按最坏 48 帧估（>48 帧训练时另有 M3 预检兜底）
RECIPE_MEM_BUDGET_MB = 9152  # = WSL 9948 × 0.92 安全系数（与 M3 同源）


def _norm_mk(s: str) -> str:
    return re.sub(r"[^\w]", "", str(s or "").lower(), flags=re.UNICODE)


def select_best_recipe(rows: list[dict], rec_mode: str,
                       model_key: str = "", shape_kind: str = "") -> dict:
    """从训练档案多维评分选最优配方（全部可解释、可溯源）。

    采信硬门槛：provenance_complete=True + 有真实 PSNR。
    组级硬否决（透明进 vetoed 清单）：V0 res∉{960,1440}（480 调试档/1920 不可行）；
    V1 iters<500（预览级）；V2 内存超预算（按 48 帧最坏估，1440p 自动出局）。
    六维评分（满分 100）：
      D1 可靠性 25  —— 组内样本量（n≥5 满分 / n≥2 良 / n=1 孤证低分）
      D2 画质   30  —— PSNR 中位（24）+ SSIM 中位（6）
      D3 一致性 10  —— PSNR 标准差（波动小=可复现；n=1 记 3 分未知）
      D4 适配   25  —— 同模型验证记录（15）+ 同形状（10；shape_kind 尚无数据源，暂恒 0）
      D5 时效   10  —— 组内最新记录距今（7 天/30 天/90 天阶梯）
    """
    from app.services.train_memory import estimate_train_memory_mb

    now = time.time()
    cand = [r for r in rows
            if (r.get("rec_mode") or "") == rec_mode
            and isinstance(r.get("psnr"), (int, float))
            and r.get("provenance_complete") is True]
    groups: dict[tuple, list[dict]] = {}
    for r in cand:
        key = (int(r["res"]), int(r.get("densify_until") or 0), int(r.get("iters") or 0),
               str(r.get("seed_mode") or "auto"))
        groups.setdefault(key, []).append(r)

    cur_mk = _norm_mk(model_key)
    scored: list[dict] = []
    for key, rs in groups.items():
        res, densify, iters, seed = key
        veto = None
        if res not in (960, 1440):
            # R2 审查 F4：480 为调试档（PSNR 实测 13.9）、1920 内存不可行——
            # 此前静默消失，用户看不到"为什么最好的配方没被选"，必须透明进否决清单。
            veto = f"res {res} 不在验证区间（960/1440）：480 为调试档，1920 内存不可行"
        elif iters < RECIPE_VETO_ITERS:
            veto = f"iters {iters} < {RECIPE_VETO_ITERS}（预览级配方不作交付）"
        else:
            mem = estimate_train_memory_mb(RECIPE_MEM_FRAMES, res, densify)
            if mem > RECIPE_MEM_BUDGET_MB:
                veto = f"内存不可行（48帧est {mem:.0f}MB > {RECIPE_MEM_BUDGET_MB}MB）"
        if veto:
            scored.append({"key": key, "n": len(rs), "veto": veto})
            continue
        psnrs = [float(r["psnr"]) for r in rs]
        ssims = [float(r["ssim"]) for r in rs if isinstance(r.get("ssim"), (int, float))]
        med_p = statistics.median(psnrs)
        med_s = statistics.median(ssims) if ssims else 0.0
        n = len(rs)
        d1 = 25 if n >= 5 else (18 if n >= 2 else 6)
        d2 = max(0.0, min(24.0, (med_p - 20) / 15 * 24)) + \
             max(0.0, min(6.0, (med_s - 0.90) / 0.08 * 6)) if med_s else max(0.0, min(24.0, (med_p - 20) / 15 * 24))
        if n >= 2:
            std = statistics.pstdev(psnrs)
            d3 = 10 if std <= 0.5 else (6 if std <= 1.0 else (3 if std <= 1.5 else 0))
        else:
            d3 = 3
        d4 = 0.0
        if cur_mk and any(_norm_mk(r.get("model_key") or "") == cur_mk for r in rs):
            d4 += 15
        if shape_kind and any((r.get("shape_kind") or "") == shape_kind for r in rs):
            d4 += 10
        # 时效：非回填记录的 meta mtime = 训练脚本写盘时刻（真实训练时间）；
        # 回填记录（l5_env.backfilled）mtime 是回填时刻而非训练时刻 → 时效未知记中性分 5，
        # 禁止用回填时间冒充"最新样本"（2026-12-08 审计实证：90 条 complete 记录 mtime 全是回填当天）。
        if any(r.get("backfilled") for r in rs):
            age_days = None
            d5 = 5
        else:
            mtimes = []
            for r in rs:
                mp = _openslat_dir() / f"{r.get('uid')}.meta.json"
                try:
                    mtimes.append(mp.stat().st_mtime)
                except OSError:
                    pass
            newest = max(mtimes) if mtimes else 0
            age_days = (now - newest) / 86400 if newest else 9999
            d5 = 10 if age_days <= 7 else (7 if age_days <= 30 else (4 if age_days <= 90 else 2))
        total = round(d1 + d2 + d3 + d4 + d5, 1)
        top = max(rs, key=lambda r: float(r["psnr"]))
        scored.append({
            "key": key, "n": n, "veto": None,
            "score": total,
            "detail": {"可靠性": round(d1, 1), "画质": round(d2, 1), "一致性": d3,
                       "适配": round(d4, 1), "时效": d5},
            "psnr_median": round(med_p, 2), "ssim_median": round(med_s, 4),
            "psnr_std": round(statistics.pstdev(psnrs), 2) if n >= 2 else None,
            "age_days": round(age_days, 1) if age_days is not None else None,
            "age_note": "回填记录时效未知" if age_days is None else None,
            "source": str(top.get("uid") or "?"),
            "source_psnr": round(float(top["psnr"]), 2),
        })

    ok = [s for s in scored if not s.get("veto")]
    ok.sort(key=lambda s: -s["score"])
    if not ok:
        return {"res": 960, "densify_until": 800, "iters": 0, "seed": "auto",
                "source": "default", "source_psnr": None, "n": 0,
                "score": 0.0, "detail": {}, "note": "无充分验证样本，走默认配方",
                "vetoed": [f"{s['key']}: {s['veto']}" for s in scored]}
    best = ok[0]
    key = best["key"]
    recipe = {"res": key[0], "densify_until": key[1], "iters": key[2], "seed": key[3],
              "source": best["source"], "source_psnr": best["source_psnr"],
              "n": best["n"], "score": best["score"], "detail": best["detail"],
              "psnr_median": best["psnr_median"], "psnr_std": best["psnr_std"],
              "age_days": best["age_days"],
              "age_note": best.get("age_note"),
              "candidates": [{"res": s["key"][0], "densify_until": s["key"][1],
                              "iters": s["key"][2], "score": s["score"],
                              "n": s["n"], "psnr_median": s["psnr_median"]}
                             for s in ok[1:4]],
              "vetoed": [f"{s['key']}: {s['veto']}" for s in scored if s.get("veto")]}
    return recipe


def _iters_for(session, recipe: dict) -> int:
    """训练步数：验证配方带步数则直接用；否则按帧数自动（与 by-profile 同口径：≥48v 用 1500）。"""
    if int(recipe.get("iters") or 0) > 0:
        return int(recipe["iters"])
    return 1500 if int(getattr(session, "frame_count", 0) or 0) >= 48 else 1000


async def _best_run(imp: str, db: AsyncSession):
    """取该导入包最优已完成训练（与 by-profile 同判据：final_step 最大，且 PLY 真实存在）。"""
    from app.models.dev_knowledge import DevModelRun
    runs = (await db.execute(
        _select(DevModelRun).where(DevModelRun.import_uid == imp,
                                   DevModelRun.status == "completed")
    )).scalars().all()
    best = None
    for r in runs:
        snap = r.snapshot_json or {}
        step = int((snap.get("params") or {}).get("final_step") or 0)
        key = (step, str(r.finished_at or r.created_at or ""))
        if best is None or key > best[0]:
            best = (key, r)
    if best is not None and not (_openslat_dir() / f"{best[1].uid}.ply").is_file():
        return None
    return best[1] if best else None


@pipeline_router.post("/full-auto")
async def pipeline_full_auto(
    profile_id: str = Form(...),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """一键全自动：选配方 → 排队训练 → 质检 → 交付判定（全自动档，零人工）。"""
    from app.api.v1.generation import _enqueue_cpu_imports
    from app.models.orbit_capture import OrbitCaptureSession
    from app.services.moment_quality import assess_moment_quality

    prof = await _profile_of(profile_id, db, current_user)
    rec_mode = _profile_mode(prof)
    # mode 回退标注：summary 没写 mode 时按 3dgs 处理（宁缺毋假，前端提示需补录）
    try:
        _sum = json.loads(prof.summary) if isinstance(prof.summary, str) else (prof.summary or {})
    except Exception:
        _sum = {}
    mode_fallback = not str((_sum or {}).get("mode") or "").strip()
    model_key = prof.model_key or prof.model_name or ""

    # ① 选配方
    from app.api.v1.generation import _load_training_rows
    rows = _load_training_rows()
    recipe = select_best_recipe(rows, rec_mode,
                                model_key=prof.model_key or prof.model_name or "")

    # ② 定位本档案的动作包（未训练/质检不达标的才排队；已达标跳过）
    sessions = (await db.execute(
        _select(OrbitCaptureSession).where(
            OrbitCaptureSession.profile_id == profile_id,
            OrbitCaptureSession.status.in_(("imported", "archived")))
    )).scalars().all()
    items: list[dict] = []
    skipped = 0
    for s in sessions:
        imp = str(s.import_uid or "")
        if not imp:
            continue
        best = await _best_run(imp, db)
        if best is not None:
            mp = _openslat_dir() / f"{best.uid}.meta.json"
            meta = {}
            if mp.is_file():
                try:
                    meta = json.loads(mp.read_text(encoding="utf-8"))
                except Exception:
                    meta = {}
            hold = meta.get("holdout_eval") or {}
            qa = assess_moment_quality(psnr=hold.get("psnr"), ssim=hold.get("ssim"),
                                       gaussians=best.gaussians)
            if qa.get("verdict") == "pass":
                skipped += 1
                items.append({"import_uid": imp, "train_uid": best.uid,
                              "qa_verdict": "pass", "retrained": True})
                continue
        items.append({"import_uid": imp, "train_uid": None, "qa_verdict": None,
                      "retrained": False, "iters": _iters_for(s, recipe)})

    created = []
    pending = [it for it in items if it["train_uid"] is None]
    if pending:
        # ★ 预算前置 + 自动降帧（R5 验收 / R7 增强）：先按原帧数预检；超预算时
        #   在 48~原帧数 区间二分搜最大安全帧数（均匀抽样保首尾，环覆盖不偏侧），
        #   ≥48 帧则带 max_frames 子采样入队（画质损失小、闭环不断）；搜不到才 blocked。
        #   动机：心脏 113f 曾因预算拦成孤儿包（实测 9282MB 曾成功，预检保守）。
        from app.api.v1.generation import _import_frame_count
        from app.services.train_memory import check_memory_budget
        _limit_mb = 9948
        try:
            import asyncio as _aio
            from app.services.hardware_audit import get_hardware_audit
            _hw = await _aio.to_thread(get_hardware_audit)
            _mb = int((_hw.get("wsl") or {}).get("memory_mb") or 0)
            if _mb > 0:
                _limit_mb = _mb
        except Exception:
            pass
        for it in pending:
            _fr = await _import_frame_count(it["import_uid"])
            _reason = await _budget_block_reason(_fr, int(recipe["res"]),
                                                 int(recipe["densify_until"]))
            if _reason is None:
                continue
            _safe = _max_safe_frames(_fr, int(recipe["res"]),
                                     int(recipe["densify_until"]), _limit_mb)
            if _safe and _safe >= 48 and _fr > _safe:
                it["subsampled_to"] = _safe
                it["subsample_reason"] = _reason
            else:
                it["blocked"] = _reason
        queueable = [it for it in pending if "blocked" not in it]
        # 不同动作包帧数不同 → 自动步数按帧数分组排队（配方带步数时组内同值）；
        # 子采样包与全帧包分开排（(iters, max_frames) 二元组分组，互不串帧数口径）
        by_group: dict[tuple[int, int], list[str]] = {}
        for it in queueable:
            by_group.setdefault((int(it["iters"]), int(it.get("subsampled_to") or 0)), []).append(
                it["import_uid"])
        for (_iters, _mf), uids in by_group.items():
            created.extend(await _enqueue_cpu_imports(
                uids, _iters, recipe["res"], recipe["densify_until"], recipe["seed"],
                max_frames=_mf))
        cmap = {c["import_uid"]: c["uid"] for c in created}
        for it in queueable:
            if it["import_uid"] in cmap:
                it["train_uid"] = cmap[it["import_uid"]]

    pid = f"pipeline_{uuid.uuid4().hex[:8]}"
    state = {
        "uid": pid,
        "profile_id": profile_id,
        # R5 验收修复：OrbitCaptureProfile 无 name 属性（handler 首次真跑才暴露），
        # 档案名权威字段是 model_name（可能 URL 编码，展示前解码）
        "profile_name": _display_name(prof.model_name),
        "model_key": model_key,
        "rec_mode": rec_mode,
        "mode_fallback": mode_fallback,
        "recipe": recipe,
        "items": items,
        "skipped_passed": skipped,
        "stages": {
            "recipe": {"status": "done", "ts": _now()},
            "train": {"status": "running" if created else ("done" if items else "failed"),
                      "ts": _now()},
            "qa": {"status": "pending"},
            "deliver": {"status": "pending"},
        },
        "created_at": _now(),
        "updated_at": _now(),
    }
    if not items:
        state["stages"]["train"] = {"status": "failed", "ts": _now(),
                                    "error": "档案下没有可训练的动作包（先从录制棚导出帧导入）"}
    _save_pipeline(state)
    return state


@pipeline_router.get("/{pid}")
async def pipeline_status(pid: str, current_user: User = Depends(get_current_user),
                          db: AsyncSession = Depends(get_db)):
    """流水线实时状态：训练/质检/交付三环按真实记录推导，QA fail 自动加码重训一次。"""
    from app.api.v1.generation import _enqueue_cpu_imports
    from app.services.moment_quality import assess_moment_quality

    state = _load_pipeline(pid)
    if state is None:
        raise HTTPException(status_code=404, detail="流水线不存在")
    # ★ 属主校验（R1 审查 F3）：state 内含 profile_name 等信息，跨用户不可见（与其他端点同 404 语义）
    await _profile_of(str(state.get("profile_id") or ""), db, current_user)
    from app.api.v1.generation import get_task_store
    recipe = state.get("recipe") or {}
    items = state.get("items") or []
    changed = False

    train_states, qa_flags = [], []
    for it in items:
        imp, tuid = it.get("import_uid"), it.get("train_uid")
        # 无成品：查任务真实状态（失败标记；还在跑/排队 → running）
        if tuid and not it.get("train_failed"):
            task = await get_task_store().get_task(tuid) or {}
            if str(task.get("status")) == "failed":
                it["train_failed"] = True
                it["train_error"] = str(task.get("message") or "")[:200]
                changed = True
        best = await _best_run(imp, db) if imp else None
        if best is None:
            train_states.append("failed" if it.get("train_failed") else "running")
            qa_flags.append(None)
            continue
        it["train_uid"] = best.uid
        train_states.append("done")
        mp = _openslat_dir() / f"{best.uid}.meta.json"
        meta = {}
        if mp.is_file():
            try:
                meta = json.loads(mp.read_text(encoding="utf-8"))
            except Exception:
                meta = {}
        hold = meta.get("holdout_eval") or {}
        qa = assess_moment_quality(psnr=hold.get("psnr"), ssim=hold.get("ssim"),
                                   gaussians=best.gaussians)
        verdict = qa.get("verdict")
        it["qa_verdict"] = verdict
        it["psnr"] = round(float(hold["psnr"]), 2) if isinstance(hold.get("psnr"), (int, float)) else None
        it["ssim"] = round(float(hold["ssim"]), 4) if isinstance(hold.get("ssim"), (int, float)) else None
        it["hd_tier"] = bool(isinstance(hold.get("psnr"), (int, float))
                             and hold["psnr"] >= HD_TIER["psnr"]
                             and isinstance(hold.get("ssim"), (int, float))
                             and hold["ssim"] >= HD_TIER["ssim"])
        qa_flags.append(verdict)
        # ★ QA fail 自动加码重训一次（本流水线内防循环：retrained 标记只允许一次）
        if verdict != "pass" and not it.get("retrained"):
            it["retrained"] = True
            # ★ 加码上限（R1 审查 F5）：runner 硬护栏 iters>=2000 需 WSL≥12GB；
            #   10GB 机器上 1500 配方加码 500 步 = 2000 必被 runner exit 4 → 死路。
            #   按 hardware_audit 实测 WSL 内存决定上限（查不到按 9948 保守）。
            _wsl_mb = 9948
            try:
                import asyncio as _aio
                from app.services.hardware_audit import get_hardware_audit
                _hw = await _aio.to_thread(get_hardware_audit)
                _wsl_mb = int((_hw.get("wsl") or {}).get("memory_mb") or 9948)
            except Exception:
                pass
            _iters_cap = 1900 if _wsl_mb >= 11500 else 1500
            if int(recipe.get("iters") or 0) >= _iters_cap:
                # R4 审查 G2：配方步数已达本机硬件上限时，min/max 钳位会把"加码"
                # 变成降级重训（如 1900→1500）；seed=auto 确定性下降参重训大概率
                # 复现同一结果 → 白烧训练时长。诚实标注，不排队。
                it["retrain_note"] = (f"质检不达标；配方 {recipe.get('iters')} 步已达本机"
                                      f"硬件上限（{_iters_cap}），无法加码重训")
                changed = True
            else:
                new_iters = min(max(1500, int(recipe.get("iters") or 1000) + 500), _iters_cap)
                new_dens = min(max(1200, int(recipe.get("densify_until") or 800) + 200), new_iters)
                # 加码配置同样预算前置（96f/1500 步心脏包 est 9295 会撞预算线）
                from app.api.v1.generation import _import_frame_count
                _fr = await _import_frame_count(imp)
                _reason = await _budget_block_reason(_fr, int(recipe.get("res") or 960), new_dens)
                if _reason:
                    it["retrain_note"] = f"质检不达标；加码重训预检未通过：{_reason}"
                    changed = True
                else:
                    created = await _enqueue_cpu_imports([imp], new_iters,
                                                         int(recipe.get("res") or 960),
                                                         new_dens, str(recipe.get("seed") or "auto"))
                    if created:
                        it["train_uid"] = created[0]["uid"]
                        train_states[-1] = "running"
                        it["retrain_note"] = f"质检不达标自动重训 {new_iters}步/densify{new_dens}"
                    else:
                        it["retrain_note"] = "质检不达标；重训排队被拒（可能已在队列中）"
                    changed = True

    if items:
        if all(s == "done" for s in train_states):
            state["stages"]["train"]["status"] = "done"
            state["stages"]["qa"]["status"] = ("done" if all(v == "pass" for v in qa_flags)
                                               else "failed")
            state["stages"]["deliver"]["status"] = ("done" if all(v == "pass" for v in qa_flags)
                                                    else "failed")
        elif any(s == "failed" for s in train_states):
            state["stages"]["train"]["status"] = "failed"
    state["updated_at"] = _now()
    if changed or state["stages"]["train"]["status"] in ("done", "failed"):
        _save_pipeline(state)
    return state
