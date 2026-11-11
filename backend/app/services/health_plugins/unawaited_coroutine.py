# -*- coding: utf-8 -*-
"""插件：漏了 await 的协程调用（写了等于没写，运行时零痕迹）。

★ 为什么单独盯这一类：`foo()` 里 foo 是 `async def` 时，Python 不报错，只丢一条
  "coroutine ... was never awaited" 的 RuntimeWarning（默认还被 warnings 过滤器吞掉）。
  表现就是「接口 200、日志干净、但那件事从来没发生」——和巡检平台立项目的完全同类：静默失效。
  一次全仓扫描（backend/scripts/tools）当前 0 命中，本项负责盯住回归。

判据（纯函数、刻意保守，宁可漏报不误报）：
  · 只看**裸表达式语句** `foo(...)`：整条语句的值就是协程对象 ⇒ 一定是 bug。
    await / create_task / 赋值 / 传参 / 返回 全部放过（这些形态可能是把协程当值传递的合法写法）。
  · 被调名必须在本模块是 `async def`，且本模块没有同名普通 def/class（同名歧义 ⇒ 不判）。
  · 接收者是导入的模块（`asyncio.run(...)`、`os.path.join(...)`）⇒ 不判：
    实测这类写法与模块内 `async def run` 撞名，是唯一的误报来源。

边界：只读源码文件做 AST 静态匹配；不执行任何代码、不改文件、不写库、不请求接口。
"""
import ast
import os

from app.services.platform_health import register_check, Ctx

_SKIP = {'.git', 'node_modules', '__pycache__', '.venv', 'venv', 'env',
         'dist', 'build', '.pytest_cache', '.mypy_cache', 'logs', 'uploads'}


def _py_files(root):
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in _SKIP]
        for fn in filenames:
            if fn.endswith('.py'):
                yield os.path.join(dirpath, fn)


class _Collector(ast.NodeVisitor):
    def __init__(self):
        self.async_names = set()
        self.sync_names = set()
        self.imported = set()
        self.bare_calls = []          # (lineno, 可读调用, 被调名, 接收者是否导入模块)

    def visit_FunctionDef(self, node):
        self.sync_names.add(node.name)
        self.generic_visit(node)

    def visit_AsyncFunctionDef(self, node):
        self.async_names.add(node.name)
        self.generic_visit(node)

    def visit_ClassDef(self, node):
        self.sync_names.add(node.name)
        self.generic_visit(node)

    def visit_Import(self, node):
        for a in node.names:
            self.imported.add((a.asname or a.name).split('.')[0])
        self.generic_visit(node)

    def visit_ImportFrom(self, node):
        for a in node.names:
            if a.name != '*':
                self.imported.add(a.asname or a.name)
        self.generic_visit(node)

    @staticmethod
    def _base_name(f):
        while isinstance(f, ast.Attribute):
            f = f.value
        return f.id if isinstance(f, ast.Name) else None

    def _stmt_call(self, node):
        v = node.value
        if not isinstance(v, ast.Call):
            return
        f = v.func
        if isinstance(f, ast.Name):
            name, is_mod = f.id, False
        elif isinstance(f, ast.Attribute):
            name, is_mod = f.attr, self._base_name(f) in self.imported
        else:
            return
        self.bare_calls.append((node.lineno, name, is_mod))

    # 只有「整条语句就是一个调用」才算；await X / x = foo() / gather(foo()) 都不命中
    visit_Expr = _stmt_call


def scan_unawaited(source: str, filename: str = '<s>') -> list:
    """纯函数：单份源码 → [(行号, 被调协程名)]。解析失败返回空（宁可漏报不误报）。"""
    try:
        tree = ast.parse(source, filename=filename)
    except (SyntaxError, ValueError):
        return []
    c = _Collector()
    c.visit(tree)
    return [(ln, name) for ln, name, is_mod in c.bare_calls
            if not is_mod and name in c.async_names and name not in c.sync_names]


def scan_tree(root: str) -> list:
    """纯函数：目录 → [{'file','line','name'}...]。"""
    res = []
    for path in _py_files(root):
        try:
            with open(path, 'r', encoding='utf-8') as fh:
                src = fh.read()
        except (OSError, UnicodeDecodeError):
            continue
        for ln, name in scan_unawaited(src, path):
            res.append({'file': os.path.relpath(path, root).replace('\\', '/'),
                        'line': ln, 'name': name})
    return sorted(res, key=lambda h: (h['file'], h['line']))


def default_src_root() -> str:
    return os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))  # backend/app


@register_check("unawaited_coroutine", scope="pipeline", order=35, cache_ttl=300, full_scan=True,
                title="漏 await 的协程调用（写了等于没写）", default_severity="medium",
                module="后端 API / 服务", route="/admin/platform-health",
                description="AST 扫 backend/app 源码：整条语句直接调用本模块的 async def 且没 await "
                            "⇒ 协程被丢弃、那件事永不执行，运行时只留一条可被吞掉的 RuntimeWarning。"
                            "同族脚本 scripts/ops_audit_unawaited_coroutines.py 可独立复核。",
                boundary="只读源码做静态匹配；不执行代码、不改文件、不写库不请求接口。")
def check_unawaited_coroutine(ctx: Ctx) -> list:
    try:
        hits = scan_tree(default_src_root())
    except Exception:  # noqa: BLE001 —— 读不到源码就不下结论（宁可漏报不误报）
        return []
    if not hits:
        return []
    shown = "、".join(f"{h['file']}:{h['line']} {h['name']}()" for h in hits[:5])
    return [{
        "kind": "coroutine_not_awaited", "severity": "medium", "subject": "backend/app",
        "detail": f"{len(hits)} 处把协程当普通函数调用且丢弃返回值（{shown}）"
                  f" ⇒ 该语句永远不会执行（接口照常返回 200，副作用却没发生）；补 await 或 asyncio.create_task",
    }]
