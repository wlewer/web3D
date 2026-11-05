# -*- coding: utf-8 -*-
"""插件：前后端接口契约（前端调了后端不存在的路径）。

★ 2026-11-06：实测 5 处「点击必 404」——生成页 4 张卡片的 endpoint 全错（/generation/sf3d
  等，后端其实是 /sf3d/upload）、轮询/下载指向 /experimental/...、OpenSplat 停止还并发
  POST 一个根本不存在的 /docker/containers/stop。这些都不是类型错误，编译期完全看不见。

判据/实现：app/services/api_contract.py 同一真源（前端字面量路径 vs 运行时 app.routes）；
此处只负责把结果转成巡检 issue。template（`${qs}` 拼接）不算问题，仅真实缺失才报。

边界：只读前端源码文件与路由表；不请求任何接口、不改文件、不写库。
"""
from app.services.platform_health import register_check, Ctx
from app.services.api_contract import audit, default_fe_root


@register_check("api_contract", scope="pipeline", order=34,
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
    if not miss:
        return []
    shown = "、".join(miss[:5])
    return [{
        "kind": "api_path_missing", "severity": "medium", "subject": "frontend→backend",
        "detail": f"{len(miss)} 条前端调用的路径后端没有对应路由（{shown}）"
                  f" ⇒ 该按钮/轮询会 404；改前端路径或补后端路由",
    }]
