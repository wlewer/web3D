# -*- coding: utf-8 -*-
"""插件：路由遮蔽（同一方法下，前序通配路由吞掉后序具体路径）。

★ 2026-11-06（防复发）：实测两起同类事故
  ① users.py 的 `GET /stats` 写在 `GET /{user_id}` 之后，且 `user_id: str` 能通过路径校验
     ⇒ `/api/v1/users/stats` 永远命中 get_user（查库 "stats" → 404），统计接口从未可达；
  ② 同族问题是「同一路由注册两次」「装饰器绑错函数」（封面端点曾整条丢失）。
  前两者已被逐条修掉，本项负责**盯住回归**：只在"前序路由能吞掉后序路由且方法相交"时报。

判据（可复现、纯函数）：
  · 把路径按 `{param}` 切段，参数段视为 `[^/]+`，其余段转义；得到该路由的匹配正则。
  · 若第 i 条路由的正则能匹配第 j 条（j>i）路由的"具体化样本"（把 {x} 替换成常量 X），
    且两者方法集合相交 ⇒ j 在 FastAPI 里永远匹配不到（注册顺序即优先级）。

边界：只读 `app.routes` 元数据；不调用任何端点、不改路由、不写文件。
"""
import re

from app.services.platform_health import register_check, Ctx


def _route_regex(path: str):
    out = ""
    for seg in re.split(r"(\{[^}]+\})", path):
        out += "[^/]+" if seg.startswith("{") else re.escape(seg)
    return re.compile("^" + out + "$")


def _concrete_sample(path: str) -> str:
    return re.sub(r"\{[^}]+\}", "X", path)


def scan_route_shadows(routes) -> list:
    """纯函数：routes 为 FastAPI APIRoute 列表（按注册顺序）。返回 [(前序路径, 方法, 被遮蔽路径)]。"""
    res = []
    try:
        for i, a in enumerate(routes):
            ra = _route_regex(a.path)
            ma = a.methods or set()
            for b in routes[i + 1:]:
                if a.path == b.path:
                    continue      # 同路径重复由 scan_duplicate_routes 单独报，避免一条问题计两次
                if not (ma & (b.methods or set())):
                    continue
                if ra.match(_concrete_sample(b.path)):
                    res.append((a.path, ",".join(sorted(ma & (b.methods or set()))), b.path))
    except Exception:  # noqa: BLE001 —— 扫描失败不拖垮巡检
        pass
    return res


def scan_duplicate_routes(routes) -> list:
    """纯函数：同一 (方法, 路径) 被注册多次 ⇒ 后者永不生效（OpenAPI 也会去重，肉眼看不见）。

    返回 [(方法, 路径, [各次注册的端点名...])]。历史事故：force-start 装饰器写了两行；
    media 的 matted/{filename} 定义了两遍（第二份的路径校验永远不生效）。
    """
    seen = {}
    try:
        for r in routes:
            for m in sorted(r.methods or set()):
                seen.setdefault((m, r.path), []).append(getattr(r.endpoint, "__name__", "?"))
    except Exception:  # noqa: BLE001
        return []
    return [(m, p, names) for (m, p), names in seen.items() if len(names) > 1]


def scan_helper_endpoints(routes) -> list:
    """纯函数：端点函数名以下划线开头 ⇒ 路由很可能被绑到了内部辅助函数上（装饰器写错位置）。

    历史事故：封面保存端点曾把 @router.post 绑到 `_normalize_thumb_bytes` 上，
    真端点消失、helper 变成接口（表现为 POST 该路径返回 422「缺 query 参数」）。
    返回 [(方法, 路径, 端点名)]。
    """
    res = []
    try:
        for r in routes:
            name = getattr(r.endpoint, "__name__", "")
            # ★ 2026-11-23：`/system/errors/__selftest` 是**故意**的内部自测入口（异常上报链路演练），
            #   端点名 `_selftest_raise` 以下划线开头属设计，不是"装饰器绑错"⇒ 白名单，避免长期假红。
            if "__selftest" in (r.path or ""):
                continue
            if name.startswith("_"):
                res.append((",".join(sorted(r.methods or set())), r.path, name))
    except Exception:  # noqa: BLE001
        pass
    return res


@register_check("route_shadow", scope="pipeline", order=33, cache_ttl=300, full_scan=True,
                title="路由遮蔽/重复注册/绑错函数（端点不可达）", default_severity="medium",
                module="后端 API / 路由", route="/admin/platform-health",
                description="检查 app.routes 三件事：① 同方法下，前序通配路由（如 /users/{user_id}）"
                            "能否吞掉后序具体路径（如 /users/stats）；② 同一 (方法,路径) 是否被注册多次"
                            "（后者永不生效，OpenAPI 去重后肉眼不可见）；③ 端点函数名是否以下划线开头"
                            "（说明路由被绑到了内部辅助函数上）。"
                            "历史事故：/users/stats 从未可达；封面端点因装饰器绑错整条丢失；"
                            "force-start 与 matted/{filename} 各被注册两次。",
                boundary="只读路由表做静态匹配；不请求端点、不改路由、不写库不写文件。")
def check_route_shadow(ctx: Ctx) -> list:
    try:
        from fastapi.routing import APIRoute
        from app.main import app  # 懒导入：插件在应用内运行，此时 app 已构建完毕
        routes = [r for r in app.routes if isinstance(r, APIRoute)]
    except Exception:  # noqa: BLE001 —— 拿不到路由表就不下结论（宁可漏报不误报）
        return []
    issues = []
    bad = scan_route_shadows(routes)
    if bad:
        shown = "；".join(f"{a} [{m}] 吞掉 {b}" for a, m, b in bad[:4])
        issues.append({
            "kind": "route_shadowed", "severity": "medium", "subject": "app.routes",
            "detail": f"{len(bad)} 条端点被前序通配路由遮蔽、永远不可达（{shown}）"
                      f" ⇒ 把具体路径注册到通配之前，或收敛通配类型",
        })
    dups = scan_duplicate_routes(routes)
    if dups:
        shown = "；".join(f"{m} {p} ×{len(n)}（{','.join(n[:3])}）" for m, p, n in dups[:4])
        issues.append({
            "kind": "route_duplicated", "severity": "medium", "subject": "app.routes",
            "detail": f"{len(dups)} 条 (方法,路径) 被重复注册，后注册的实现永不生效（{shown}）"
                      f" ⇒ 删掉重复那一份，否则改的是死代码",
        })
    helpers = scan_helper_endpoints(routes)
    if helpers:
        shown = "；".join(f"{m} {p} → {n}" for m, p, n in helpers[:4])
        issues.append({
            "kind": "route_helper_bound", "severity": "high", "subject": "app.routes",
            "detail": f"{len(helpers)} 条路由的端点函数名以下划线开头（{shown}）"
                      f" ⇒ 装饰器很可能被绑到了内部辅助函数上，真端点已丢失",
        })
    return issues
