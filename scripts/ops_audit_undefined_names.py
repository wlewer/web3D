"""只读普查：代码里"用了、但从所在作用域一路到模块层都没有绑定"的名字（NameError 隐患）。

为什么需要它（实测教训）：这类缺陷的可怕之处在于**它常常正好落在 except 分支里**，
于是错误本身又被那个分支吞掉，表现成"功能静默降级"而不是报错：
  · database/migrate.py 用 logger 却没导入 → "禁用 CHECK 约束失败"这条防御分支会抛
    NameError，与本意"不阻断迁移"相反（整表 PG 迁移被打断）；
  · api/v1/render_engines.py 用 json 却没导入 → mobile-config 里 supported_formats
    是字符串形态时 NameError 被外层 except 吞成 [] ⇒ 引擎声明的格式静默丢弃；
  · scripts/import_models.py 用 logger 却没导入 → 只有"路径需要自愈纠正"时才走，一走就中断。

判据（宁可漏报不误报）：
  · 只看一份**常见名字清单**（logger/json/os/Path/sqlite3/... 见 WATCH），避免把局部变量当缺陷；
  · 绑定 = import 别名 / 赋值目标 / def/class 名 / 形参 / with·except 目标，**逐级作用域上都算**；
  · 命中 = 该名字被 Load 使用，但模块层没有绑定。

用法：
  py -3.12 scripts/ops_audit_undefined_names.py            # 人类可读
  py -3.12 scripts/ops_audit_undefined_names.py --json
退出码：发现可疑项返回 1，否则 0。安全：只读源码，不改动任何文件。
"""
import argparse
import ast
import builtins
import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
BUILTIN = set(dir(builtins))
WATCH = {
    "logger", "json", "os", "sys", "re", "time", "math", "uuid", "shutil", "subprocess",
    "traceback", "asyncio", "sqlite3", "Path", "datetime", "date", "timedelta",
    "Optional", "Any", "List", "Dict", "Tuple", "Union", "BaseModel", "Field",
    "HTTPException", "UploadFile", "File", "Form", "Query", "Request", "BackgroundTasks",
    "get_db", "select", "text",
}


def _bindings(node):
    """收集一个作用域内的绑定名（import 别名、赋值目标、函数/类名、形参、with/except 目标）。"""
    names = set()
    for n in ast.walk(node):
        if n is node and isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            continue
        if isinstance(n, (ast.Import, ast.ImportFrom)):
            for alias in n.names:
                names.add((alias.asname or alias.name).split(".")[0])
        elif isinstance(n, ast.Name) and isinstance(n.ctx, ast.Store):
            names.add(n.id)
        elif isinstance(n, ast.arg):
            names.add(n.arg)
        elif isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            names.add(n.name)
        elif isinstance(n, ast.alias):
            names.add((n.asname or n.name).split(".")[0])
        elif isinstance(n, ast.ExceptHandler) and n.name:
            names.add(n.name)
    return names


def scan_file(path: pathlib.Path):
    """按作用域判：名字在**任何外层作用域**都找不到绑定，才算可疑。

    ★ 只按"模块层绑定"判会把函数形参/局部导入误判成缺陷（实测 4 处 `text` 全是形参），
      那种误报会让人不再相信这个工具，比漏报更糟。
    """
    try:
        src = path.read_text(encoding="utf-8", errors="ignore")
        tree = ast.parse(src)
    except (OSError, SyntaxError):
        return []

    parent = {}
    for node in ast.walk(tree):
        for child in ast.iter_child_nodes(node):
            parent[child] = node

    scopes = [tree] + [n for n in ast.walk(tree)
                       if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))]
    bound = {id(s): _bindings(s) for s in scopes}

    hits = {}
    for n in ast.walk(tree):
        if not (isinstance(n, ast.Name) and isinstance(n.ctx, ast.Load)):
            continue
        if n.id not in WATCH or n.id in BUILTIN:
            continue
        cur, found = n, False
        while cur is not None and not found:
            if n.id in bound.get(id(cur), ()):
                found = True
                break
            cur = parent.get(cur)
        if not found:                       # 从当前作用域一路到模块层都没绑定
            hits.setdefault(n.id, n.lineno)
    return sorted((name, ln) for name, ln in hits.items())


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default=str(ROOT / "backend" / "app"))
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args()

    out = []
    for p in sorted(pathlib.Path(a.root).rglob("*.py")):
        for name, ln in scan_file(p):
            out.append({"file": p.as_posix(), "name": name, "line": ln})
    if a.json:
        print(json.dumps(out, ensure_ascii=False, indent=2))
    else:
        print(f"扫描目录：{a.root}")
        print(f"可疑『用了但没有任何绑定』的名字：{len(out)} 处")
        for x in out:
            print(f"  ✗ {x['file']}:{x['line']}  使用 {x['name']}，但从所在作用域到模块层都没有 import/定义")
    return 1 if out else 0


if __name__ == "__main__":
    raise SystemExit(main())
