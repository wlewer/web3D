"""前后端接口契约核对（只读，单一真源）。

背景：前端写死字符串调用后端，路径改名不会编译报错 ⇒ 表现为"点按钮 404/静默失败"。
本轮实测 5 处（生成 4 张卡片的 endpoint、轮询/下载地址、根本不存在的 docker 停止请求）。

口径：
  · 前端：从 `src/web-frontend/src` 抽取引号内的 `/api/v1/...` 字面量，`${...}` 归一成 X；
  · 后端：运行时 `app.routes`（含 WebSocket），参数段视为任意非空段；
  · 真实缺失 = 两边都不匹配；"去掉结尾 X 才匹配"归为 template（`${qs}` 拼接，属漏报）。

调用方：scripts/ops_audit_api_contract.py（CLI）与 health_plugins/api_contract.py（巡检）。
"""
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parents[3]
_PAT = re.compile(r"['\"`](/api/v1/[^'\"`\s]*)['\"`]")


def route_regex(path: str):
    out = ""
    for seg in re.split(r"(\{[^}]+\})", path):
        out += "[^/]+" if seg.startswith("{") else re.escape(seg)
    return re.compile("^" + out + "$")


def collect_frontend_paths(fe_root: pathlib.Path) -> set:
    paths = set()
    for p in pathlib.Path(fe_root).rglob("*"):
        if p.suffix not in (".ts", ".tsx", ".js", ".jsx"):
            continue
        try:
            s = p.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        for m in _PAT.finditer(s):
            u = m.group(1).split("?")[0]
            u = re.sub(r"\$\{[^}]*\}", "X", u)
            if "..." in u:
                continue
            paths.add(u)
    return paths


def audit(fe_root: pathlib.Path) -> dict:
    """返回 {frontend_paths, missing[], template_suspects[], backend_routes}。不写任何东西。"""
    from fastapi.routing import APIRoute, APIWebSocketRoute
    from app.main import app  # 懒导入：应用内调用时 app 已构建完毕

    comp = [(route_regex(r.path), r.path) for r in app.routes
            if isinstance(r, (APIRoute, APIWebSocketRoute))]
    fe = collect_frontend_paths(pathlib.Path(fe_root))
    missing, template = [], []
    for u in sorted(fe):
        if any(rx.match(u) for rx, _ in comp):
            continue
        if u.endswith("X") and any(rx.match(u[:-1]) for rx, _ in comp):
            template.append(u)
            continue
        missing.append(u)
    return {"frontend_paths": len(fe), "missing": missing,
            "template_suspects": template, "backend_routes": len(comp)}


def default_fe_root() -> pathlib.Path:
    return ROOT / "src" / "web-frontend" / "src"


_CALLPAT = re.compile(r"""(?:fetch|apiUrl)\(\s*[`'"](/api/v1/[^`'"]+)[`'"](.{0,240})""", re.S)
_METH = re.compile(r"method:\s*[`'\"](\w+)")


def audit_method_mismatch(fe_root: pathlib.Path) -> dict:
    """前端 fetch/apiUrl 的 HTTP 方法是否被该路径允许（GET/POST/PUT/DELETE 写错 = 405 静默失败）。

    与路径判据同思路：只判**能唯一对上后端模板**的字面量；对不上或跨多段的动态路径跳过。
    返回 {sites, mismatches:[(文件, 方法, 路径, 允许的方法)]}。
    """
    from fastapi.routing import APIRoute, APIWebSocketRoute

    from app.main import app
    table = []
    for r in app.routes:
        if isinstance(r, APIWebSocketRoute):
            table.append((re.sub(r"\{[^}]+\}", "X", r.path), {"WS"}))
        elif isinstance(r, APIRoute):
            table.append((re.sub(r"\{[^}]+\}", "X", r.path), set(r.methods or set())))

    sites, bad = 0, []
    for p in pathlib.Path(fe_root).rglob("*"):
        if p.suffix not in (".ts", ".tsx"):
            continue
        try:
            s = p.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        for m in _CALLPAT.finditer(s):
            u = re.sub(r"\$\{[^}]*\}", "X", m.group(1)).split("?")[0]
            hit = [t for t in table if t[0] == u]
            if not hit:
                continue
            sites += 1
            allowed = set().union(*[h[1] for h in hit])
            mm = _METH.search(m.group(2))
            meth = mm.group(1).upper() if mm else "GET"
            if meth not in allowed:
                bad.append((p.name, meth, u, sorted(allowed)))
    return {"sites": sites, "mismatches": bad}


_QPAT = re.compile(r"['\"`](/api/v1/[^'\"`\s]*\?[^'\"`\s]*)['\"`]")
_KEY = re.compile(r"(?:^|&)\s*([A-Za-z_][A-Za-z0-9_]*)\s*=")


def audit_query_keys(fe_root: pathlib.Path) -> dict:
    """字面量里**内联**的查询键（如 `?page_size=100`）是否被后端声明。

    ★ 只处理内联字面量；`?${qs}` / URLSearchParams 拼接的动态键无法静态判定，一律跳过
      （宁可漏报不误报——本轮实测 5 处「未匹配」全是这种拼接，人工核对键名后全部正确）。
    返回 {sites, unknown:[(文件, base路径, 未知键, 已声明键)]}。
    """
    import json as _json
    from fastapi.routing import APIRoute

    from app.main import app
    spec = app.openapi()
    comp = []
    for path, ops in spec.get("paths", {}).items():
        declared = set()
        for _m, op in ops.items():
            for prm in op.get("parameters", []) or []:
                if prm.get("in") == "query":
                    declared.add(prm["name"])
        comp.append((route_regex(path), path, declared))

    sites, unknown = 0, []
    for p in pathlib.Path(fe_root).rglob("*"):
        if p.suffix not in (".ts", ".tsx", ".js", ".jsx"):
            continue
        try:
            s = p.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        for m in _QPAT.finditer(s):
            url = m.group(1)
            if "${" in url:
                continue                      # 动态拼接，跳过
            base, qs = url.split("?", 1)
            base = base.split("#")[0]
            hit = [c for c in comp if c[0].match(base)]
            if not hit:
                continue
            sites += 1
            declared = set().union(*[h[2] for h in hit]) if hit else set()
            keys = set(_KEY.findall(qs))
            bad = keys - declared
            if bad:
                unknown.append((p.name, base, sorted(bad), sorted(declared)))
    return {"sites": sites, "unknown": unknown}
