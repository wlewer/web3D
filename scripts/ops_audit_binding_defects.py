# -*- coding: utf-8 -*-
"""一次性审计：两类「一写就对、一改就炸」的 Python 静默缺陷。

① 可变默认参数 `def f(x=[] / {} / set())`
   默认值在**函数定义时求值一次**，之后所有调用共享同一个对象。
   典型表现：进度列表越积越长、上次任务的参数泄漏到这次任务，且单测单次通过、连跑失败。
② 循环内定义的函数/推导式引用了循环变量（晚绑定）
   闭包读的是变量当前值而非定义时值 ⇒ 全部拿到最后一次迭代；
   若函数在循环外被异步/延后调用（回调、线程池、create_task）必然错位。

判据保守：
  · ① 只报 list/dict/set 字面量与 set() 调用（`None`/不可变/工厂模式 `= None` 都不报）。
  · ② 只报「循环体内 def/lambda，且函数体引用了该循环的_targets，且循环体没把值绑定成默认参数」。
        显式 `def cb(i=i)` 的惯用写法不报；同迭代内立即调用（for 里 def 完就调用）不报。

用法：py -3.12 scripts/ops_audit_binding_defects.py [--root DIR]
退出码：1 = 有命中。
"""
import argparse
import ast
import os
import sys

_SKIP = {'.git', 'node_modules', '__pycache__', '.venv', 'venv', 'env',
         'dist', 'build', '.pytest_cache', '.mypy_cache'}
_MUTABLE_CALLS = {'set', 'collections.defaultdict', 'defaultdict'}


def _py_files(root):
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in _SKIP]
        for fn in filenames:
            if fn.endswith('.py'):
                yield os.path.join(dirpath, fn)


_MUTATORS = {'append', 'extend', 'insert', 'pop', 'remove', 'clear', 'sort',
             'update', 'setdefault', 'add', 'discard'}


def _param_mutated(fn, pname: str) -> bool:
    """函数体内是否**真的改写**了这个参数（只读遍历不算缺陷 ⇒ 报了就是误报）。"""
    for node in ast.walk(fn):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
            if node.func.attr in _MUTATORS and \
               isinstance(node.func.value, ast.Name) and node.func.value.id == pname:
                return True
        elif isinstance(node, (ast.AugAssign, ast.Delete)):
            t = node.target
            if isinstance(t, ast.Name) and t.id == pname:
                return True
            if isinstance(t, ast.Subscript) and isinstance(t.value, ast.Name) and t.value.id == pname:
                return True
        elif isinstance(node, ast.Assign):
            for t in node.targets:
                if isinstance(t, ast.Subscript) and isinstance(t.value, ast.Name) and t.value.id == pname:
                    return True
    return False


def _mutable_default_kind(node):
    """默认值是否是可变对象：返回可读类型名，否则 None。"""
    if isinstance(node, (ast.List, ast.Dict, ast.Set)):
        return {ast.List: 'list', ast.Dict: 'dict', ast.Set: 'set'}[type(node)]
    if isinstance(node, ast.Call):
        f = node.func
        name = f.id if isinstance(f, ast.Name) else None
        if name in ('set', 'defaultdict'):
            return name + '()'
    return None


def _names_used(tree):
    return {n.id for n in ast.walk(tree) if isinstance(n, ast.Name)}


def _self_bound_params(fn):
    """惯用修复写法 `def cb(i=i)` / `lambda i=i: i`：形参名 == 自己的默认值名 ⇒ 定义时已定格，不报。"""
    a = fn.args
    bound = set()
    pairs = (list(zip(a.args[-len(a.defaults):], a.defaults)) if a.defaults else [])
    if a.kwonlyargs:
        pairs += list(zip(a.kwonlyargs, a.kw_defaults))
    for arg, d in pairs:
        if d is not None and isinstance(d, ast.Name) and d.id == arg.arg:
            bound.add(arg.arg)
    return bound


def _called_inline_in_loop(loop, names):
    """循环体内是否**在同一次迭代里**调用了该函数（那就不是晚绑定问题）。"""
    for node in ast.walk(loop):
        if isinstance(node, ast.Call):
            f = node.func
            if (isinstance(f, ast.Name) and f.id in names) or \
               (isinstance(f, ast.Attribute) and f.attr in names):
                return True
    return False


def scan(source: str, filename: str = '<s>'):
    """纯函数：单份源码 → [{'kind','line','detail'}...]。解析失败返回 []。"""
    try:
        tree = ast.parse(source, filename=filename)
    except (SyntaxError, ValueError):
        return []
    res = []

    for node in ast.walk(tree):
        # ① 可变默认参数
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            a = node.args
            pairs = list(zip(a.args[-len(a.defaults):], a.defaults)) if a.defaults else []
            if a.kwonlyargs:
                pairs += [(arg, d) for arg, d in zip(a.kwonlyargs, a.kw_defaults) if d is not None]
            for arg, d in pairs:
                kind = _mutable_default_kind(d)
                if kind and _param_mutated(node, arg.arg):
                    res.append({'kind': 'mutable_default', 'line': d.lineno,
                                'detail': f'{node.name}() 的参数 `{arg.arg}` 默认值是 {kind}'
                                          f' 且函数体会改写它（定义时只创建一次，所有调用共享）'})

        # ② 循环内闭包引用循环变量
        if isinstance(node, (ast.For, ast.AsyncFor)):
            targets = {t.id for t in node.target.elts if isinstance(t, ast.Name)} if isinstance(
                node.target, ast.Tuple) else {n.id for n in ast.walk(node.target) if isinstance(n, ast.Name)}
            if not targets:
                continue
            for sub in ast.walk(node):
                if not isinstance(sub, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
                    continue
                free = (_names_used(sub) - _self_bound_params(sub)) & targets
                if not free:
                    continue
                if isinstance(sub, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    if _called_inline_in_loop(node, {sub.name}):
                        continue          # 同迭代内就调用了 ⇒ 值是对的
                    nm, line = sub.name, sub.lineno
                else:
                    nm, line = '<lambda>', sub.lineno
                res.append({'kind': 'late_binding_closure', 'line': line,
                            'detail': f'循环内定义的 `{nm}` 引用循环变量 '
                                      f'{"、".join(sorted(free))} ⇒ 延后调用时拿到最后一次迭代的值'})
    return sorted(res, key=lambda r: (r['line'], r['kind']))


def scan_tree(root: str):
    out = []
    for path in _py_files(root):
        try:
            with open(path, 'r', encoding='utf-8') as fh:
                src = fh.read()
        except (OSError, UnicodeDecodeError):
            continue
        for hit in scan(src, path):
            out.append({'file': os.path.relpath(path, root).replace('\\', '/'), **hit})
    return sorted(out, key=lambda h: (h['file'], h['line']))


_FIXTURE = '''
def ok_none(x=None): ...                               # 惯用写法：不报
def ok_immutable(p=1, q="s", r=(1, 2)): ...            # 不可变：不报

def ok_readonly(fmts=["obj", "glb"]):                  # 只遍历不改写 ⇒ 不报（TripoSR gradio_app 同形态）
    return [f for f in fmts]

def bad_acc(items=[], bucket={}):                      # ← 报两条（函数体真的改写）
    items.append(1)
    bucket["k"] = 2

def bad_set(flag=set()):                               # ← 报一条
    flag.add(1)

def build():
    cbs = []
    for i in range(3):
        def cb():                          # ← 报：延后调用时 i 已是 2
            return i
        cbs.append(cb)
    return cbs

def build_fixed():
    cbs = []
    for i in range(3):
        def cb(i=i):                       # 显式绑定：不报
            return i
        cbs.append(cb)
    return cbs

def build_inline():
    total = 0
    for i in range(3):
        def step():
            return i
        total += step()                    # 同迭代内调用：不报
    return total
'''


def _selfcheck():
    hits = scan(_FIXTURE, 'fixture.py')
    joined = "\n".join(h['detail'] for h in hits)
    n_mut = sum(1 for h in hits if h['kind'] == 'mutable_default')
    n_close = sum(1 for h in hits if h['kind'] == 'late_binding_closure')
    assert n_mut == 3, f'可变默认参数应命中 3 条（items/bucket/flag），实际 {n_mut}:\n{joined}'
    assert n_close == 1, f'晚绑定闭包应命中 1 条（build 的 cb），实际 {n_close}:\n{joined}'
    for must_absent in ('ok_readonly', 'ok_none', 'ok_immutable', 'build_fixed', 'build_inline', 'step'):
        assert must_absent not in joined, f'误报：{must_absent} 不该被报，出现在 {joined}'
    print(f'[自检] 通过：{len(hits)} 条命中 = 3 个真改写的可变默认 + 1 个延后调用的晚绑定闭包；'
          f'None 默认/不可变/只读遍历/显式绑定(i=i)/同迭代内调用 全部放过')


def main():
    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    except Exception:
        pass
    ap = argparse.ArgumentParser()
    ap.add_argument('--root', default=os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'backend'))
    ap.add_argument('--selftest', action='store_true')
    args = ap.parse_args()
    if args.selftest:
        _selfcheck()
        return 0
    hits = scan_tree(os.path.abspath(args.root))
    for h in hits:
        print(f"{h['file']}:{h['line']}: [{h['kind']}] {h['detail']}")
    print(f"[binding] 命中 {len(hits)} 处（root={os.path.abspath(args.root)}）")
    return 1 if hits else 0


if __name__ == '__main__':
    sys.exit(main())
