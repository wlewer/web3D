# -*- coding: utf-8 -*-
"""一次性审计：漏了 await 的协程调用（写成 `foo(...)` 不报错，但那件事永远不会执行）。

判据（刻意保守，宁可漏报不误报）：
  只看**裸表达式语句** `foo(...)` —— 语句值是协程就一定是 bug（Python 会丢 "never awaited"
  RuntimeWarning，运行时不抛，界面/日志毫无痕迹）。
  赋值/返回/传参/await/gather 一律不报，避免误伤把协程对象当值传递的合法写法。

用法：py -3.12 scripts/ops_audit_unawaited_coroutines.py [--root DIR] [--json]
退出码：1 = 有命中。
"""
import argparse
import ast
import json
import os
import sys


def _files(root):
    skip = {'.git', 'node_modules', '__pycache__', '.venv', 'venv', 'env',
            'dist', 'build', '.pytest_cache', '.mypy_cache'}
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in skip]
        for fn in filenames:
            if fn.endswith('.py'):
                yield os.path.join(dirpath, fn)


class _Calls(ast.NodeVisitor):
    """收集一个模块里的 async def / 普通 def / class 名字，以及全部裸语句调用。"""

    def __init__(self):
        self.async_names = set()    # async def 的名字
        self.sync_names = set()     # 普通 def / class 的名字（同名 ⇒ 不确定，跳过）
        self.imported = set()       # 导入的模块/别名（asyncio.run(...) 不是漏 await）
        self.bare_calls = []        # (lineno, callee_repr, func_id, recv_is_imported)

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
            name, disp, is_mod = f.id, f.id, False
        elif isinstance(f, ast.Attribute):
            name, disp = f.attr, ast.dump(f)
            # `asyncio.run(run())` 这类：接收者是导入的模块，被调的不是本模块协程
            is_mod = self._base_name(f) in self.imported
        else:
            return
        self.bare_calls.append((node.lineno, disp, name, is_mod))

    # 只有「整条语句就是一个调用」才算；其余形态（await X、await foo()、x = foo()）都不命中
    visit_Expr = _stmt_call


def _covered_by_await(tree):
    """已 await 的调用不可能是漏 await；但 NodeVisitor 只抓裸 Expr，天然排除了 await。"""
    return tree


def audit(root):
    # 第一遍：全局 async 名字表（跨文件调用少见，但要包含同名定义的可能性检查）
    mods = {}
    for path in _files(root):
        try:
            with open(path, 'r', encoding='utf-8') as fh:
                tree = ast.parse(fh.read(), filename=path)
        except (SyntaxError, UnicodeDecodeError, OSError):
            continue
        vis = _Calls()
        vis.visit(tree)
        mods[path] = vis

    hits = []
    for path, vis in mods.items():
        for lineno, disp, name, is_mod in vis.bare_calls:
            if is_mod or name not in vis.async_names:
                continue
            if name in vis.sync_names:
                continue  # 同名既有 async 又有普通定义 ⇒ 无法判定，跳过
            hits.append({'file': os.path.relpath(path, root), 'line': lineno,
                         'call': disp, 'name': name})
    return sorted(hits, key=lambda h: (h['file'], h['line']))


def _selfcheck():
    """负例：合法写法必须零命中，漏 await 必须命中。"""
    import tempfile
    src = '''
import asyncio

async def do_a(): ...
def do_b(): ...
async def alias(): ...
def alias(): ...   # 同名歧义：不报

async def main():
    do_a()                  # ← 应命中（漏 await）
    await do_a()            # 合法
    asyncio.create_task(do_a())  # 合法
    t = do_a()              # 赋值形态：不报（保守）
    do_b()                  # 普通函数：不报
    alias()                 # 同名歧义：不报
    asyncio.run(run())      # 模块函数调用（接收者=导入模块）：不报 ← 曾经的误报
'''
    with tempfile.TemporaryDirectory() as d:
        with open(os.path.join(d, 'm.py'), 'w', encoding='utf-8') as fh:
            fh.write(src)
        hits = audit(d)
    lines = sorted(h['line'] for h in hits)
    expected = next(i for i, l in enumerate(src.splitlines(), 1) if '应命中' in l)
    assert lines == [expected], f'负例校验失败：期望只命中第 {expected} 行（漏 await），实际 {lines} {hits}'
    print('[自检] 负例通过：只命中漏 await 的裸语句（await/create_task/赋值/普通函数/同名歧义 全部放过）')


def main():
    try:
        # 重定向到文件时默认按 GBK 编码，中文会抛 UnicodeEncodeError 并中断脚本
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    except Exception:
        pass
    ap = argparse.ArgumentParser()
    ap.add_argument('--root', default=os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'backend'))
    ap.add_argument('--json', action='store_true')
    ap.add_argument('--selftest', action='store_true')
    args = ap.parse_args()
    if args.selftest:
        _selfcheck()
        return 0
    hits = audit(os.path.abspath(args.root))
    if args.json:
        print(json.dumps(hits, ensure_ascii=False, indent=2))
    else:
        for h in hits:
            print(f"{h['file']}:{h['line']}: 协程 `{h['name']}` 被当普通函数调用，结果被丢弃 → 永不执行")
        print(f"[unawaited] 命中 {len(hits)} 处（root={os.path.abspath(args.root)}）")
    return 1 if hits else 0


if __name__ == '__main__':
    sys.exit(main())
