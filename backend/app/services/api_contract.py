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
