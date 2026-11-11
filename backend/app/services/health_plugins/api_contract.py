# -*- coding: utf-8 -*-
"""插件：前后端接口契约（前端调了后端不存在的路径）。

★ 2026-11-06：实测 5 处「点击必 404」——生成页 4 张卡片的 endpoint 全错（/generation/sf3d
  等，后端其实是 /sf3d/upload）、轮询/下载指向 /experimental/...、OpenSplat 停止还并发
  POST 一个根本不存在的 /docker/containers/stop。这些都不是类型错误，编译期完全看不见。

判据/实现：app/services/api_contract.py 同一真源，三类一起查——
  ① 前端调用了后端没有的路径（必 404）；
  ② 内联字面量的查询键后端未声明（参数被忽略）；
  ③ HTTP 方法不在该路径允许集合内（405/静默失败）。
此处只负责把结果转成巡检 issue。template（`${qs}` 拼接）不算问题，仅真实缺失才报。

边界：只读前端源码文件与路由表；不请求任何接口、不改文件、不写库。
"""
from app.services.platform_health import register_check, Ctx
from app.services.api_contract import (audit, audit_method_mismatch, audit_query_keys,
                                        default_fe_root)


@register_check("api_contract", scope="pipeline", order=34, cache_ttl=300, full_scan=True,
                title="前后端接口契约（前端调用了不存在的路径）", default_severity="medium",
                module="后端 API / 路由", route="/admin/platform-health",
                description="抽取前端 `/api/v1/...` 字面量，与运行时 app.routes 比对："
                            "前端调用后端不存在的路径即报（历史事故：生成页 4 个端点全错、"
                            "轮询/下载地址错、/docker/containers/stop 从未存在）。",
                boundary="只读前端源码与路由表做静态匹配；不请求接口、不改代码、不写库不写文件。")
def check_api_contract(ctx: Ctx) -> list:
    try:
        r = audit(default_fe_root())
    except Exception:  # noqa: BLE001 —— 取不到前端源码/路由表就不下结论（宁可漏报不误报）
        return []
    miss = r.get("missing") or []
    issues = []
    if miss:
        shown = "、".join(miss[:5])
        issues.append({
            "kind": "api_path_missing", "severity": "medium", "subject": "frontend→backend",
            "detail": f"{len(miss)} 条前端调用的路径后端没有对应路由（{shown}）"
                      f" ⇒ 该按钮/轮询会 404；改前端路径或补后端路由",
        })
    # 查询键：只判**内联字面量**（?${qs} 这类动态拼接跳过，避免误报）
    try:
        q = audit_query_keys(default_fe_root())
    except Exception:  # noqa: BLE001
        q = {"unknown": []}
    if q.get("unknown"):
        u = q["unknown"]
        shown = "；".join(f"{f} → {b} 未知键 {','.join(k)}" for f, b, k, _d in u[:3])
        issues.append({
            "kind": "api_query_key_unknown", "severity": "medium", "subject": "frontend→backend",
            "detail": f"{len(u)} 处前端字面量查询键后端未声明（{shown}）"
                      f" ⇒ 参数会被忽略（分页/过滤静默失效）",
        })
    # 方法：fetch/apiUrl 的 HTTP 方法必须在后端该路径允许集合内
    try:
        mm = audit_method_mismatch(default_fe_root())
    except Exception:  # noqa: BLE001
        mm = {"mismatches": []}
    if mm.get("mismatches"):
        u = mm["mismatches"]
        shown = "；".join(f"{f}: {m} {p}（仅允许 {','.join(a)}）" for f, m, p, a in u[:3])
        issues.append({
            "kind": "api_method_mismatch", "severity": "medium", "subject": "frontend→backend",
            "detail": f"{len(u)} 处前端用的方法后端该路径不允许（{shown}）⇒ 必 405/静默失败",
        })
    return issues
