# -*- coding: utf-8 -*-
"""一次性审计：SQLAlchemy JSON 列的「浅拷贝 + 就地改嵌套键」⇒ 写了等于没写。

为什么盯这条（2026-11-06 实测代价）：
  Column(JSON) 没有 MutableDict 跟踪。`meta = dict(row.metadata_json)` 只拷**顶层**，
  `col = meta["collision"]` 拿到的仍是**同一个内层对象**；随后 `col["pending"]=True`
  会把 session 里的"旧值"一起改掉 ⇒ 新旧比对相等 ⇒ **不发 UPDATE、不抛异常**。
  实测表现：接力标记从未落库，「转完 LOD 自动生成碰撞体」的承诺整条断掉，
  且函数返回一切正常、日志一句不报（本类缺陷最难发现的一点）。

判据（AST，保守：三个条件同时成立才报）
  ① 形如 `X = dict(EXPR)` 或 `X = EXPR`，EXPR 是 `某行对象.<JSON 列名>`
     （列名匹配 metadata_json / *_json / *_metadata）；
  ② 同一函数体内 `Y = X[...]/X.get(...)` 取出内层值，随后存在 `Y[k] = ...` / `Y.append(...)`
     这类**就地改写内层对象**的语句；
  ③ 之后又 `行对象.<同一列> = X` 赋回（说明确实想持久化）。
  缺 ② 或 ③ 都不报（只读拷贝、或根本没打算写回，都不算 bug）。

用法：py -3.12 scripts/ops_audit_json_shallow_mutate.py [--root DIR] [--selftest]
退出码：1 = 有命中。
"""
import argparse
import ast
import os
import re
import sys

_SKIP = {'.git', '__pycache__', 'node_modules', '.venv', 'venv', 'dist', 'build'}
_JSON_COL = re.compile(r"(metadata_json|\w+_json|\w*_?metadata)$")


def _files(root):
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in _SKIP]
        for fn in filenames:
            if fn.endswith('.py'):
                yield os.path.join(dirpath, fn)


def _scoped_nodes(fn):
    """遍历本函数节点，但**不进嵌套 def**（否则外层会把内层的浅拷贝改写算成自己的 ⇒ 重复/错归属）。"""
    stack = list(fn.body)
    while stack:
        node = stack.pop()
        yield node
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        for child in ast.iter_child_nodes(node):
            stack.append(child)


def _copy_targets(fn):
    """①：返回 {拷贝变量名: (列名, 行对象表达式)}。"""
    out = {}
    for node in _scoped_nodes(fn):
        if not isinstance(node, ast.Assign) or len(node.targets) != 1:
            continue
        t = node.targets[0]
        if not isinstance(t, ast.Name):
            continue
        for v in _unwrap(node.value):
            src = None
            if isinstance(v, ast.Call) and isinstance(v.func, ast.Name) and v.func.id == 'dict' and v.args:
                src = v.args[0]
            elif isinstance(v, ast.Attribute):
                src = v
            if isinstance(src, ast.Attribute) and _JSON_COL.search(src.attr):
                out[t.id] = (src.attr, ast.unparse(src))
                break
    return out


def _unwrap(expr):
    """把 `A if COND else B` / 括号嵌套 展开成候选表达式列表。
    ★ 真代码常用 `col = meta.get("collision") if isinstance(meta.get("collision"), dict) else {}`
      —— 只认直接 Call 会整类漏检（本仓实测：修复前那版就是这么漏掉的）。"""
    if isinstance(expr, ast.IfExp):
        return _unwrap(expr.body) + _unwrap(expr.orelse)
    return [expr]


def _nested_mutations(fn, copies):
    """②：返回 {拷贝变量名: [被就地改写的内层名]}，以及内层名的取值来源。"""
    inner = {}          # 内层变量名 -> 拷贝变量名
    for node in _scoped_nodes(fn):
        if not isinstance(node, ast.Assign) or len(node.targets) != 1:
            continue
        if not isinstance(node.targets[0], ast.Name):
            continue
        for v in _unwrap(node.value):
            base_name = None
            if isinstance(v, ast.Subscript) and isinstance(v.value, ast.Name):
                base_name = v.value.id
            elif (isinstance(v, ast.Call) and isinstance(v.func, ast.Attribute)
                  and v.func.attr in ('get', 'setdefault') and isinstance(v.func.value, ast.Name)):
                base_name = v.func.value.id
            if base_name in copies:
                inner[node.targets[0].id] = base_name
                break
    hits = {}
    for node in _scoped_nodes(fn):
        mut_of = None
        if isinstance(node, ast.Assign):
            for t in node.targets:
                if isinstance(t, ast.Subscript) and isinstance(t.value, ast.Name):
                    mut_of = t.value.id
        elif isinstance(node, ast.AugAssign) and isinstance(node.target, ast.Subscript) \
                and isinstance(node.target.value, ast.Name):
            mut_of = node.target.value.id
        elif isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) \
                and node.func.attr in ('append', 'update', 'setdefault', 'pop', 'clear', 'extend') \
                and isinstance(node.func.value, ast.Name):
            mut_of = node.func.value.id
        if mut_of in inner:
            hits.setdefault(inner[mut_of], set()).add(mut_of)
    return hits


def _written_back(fn, copies):
    """③：行对象.<同一列> = 拷贝变量。"""
    done = set()
    for node in _scoped_nodes(fn):
        if not isinstance(node, ast.Assign):
            continue
        v = node.value
        if not (isinstance(v, ast.Name) and v.id in copies):
            continue
        for t in node.targets:
            if isinstance(t, ast.Attribute) and _JSON_COL.search(t.attr) and t.attr == copies[v.id][0]:
                done.add(v.id)
    return done


def scan(source: str, filename: str = '<s>'):
    try:
        tree = ast.parse(source, filename=filename)
    except (SyntaxError, ValueError):
        return []
    res = []
    for fn in ast.walk(tree):
        if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        copies = _copy_targets(fn)
        if not copies:
            continue
        mutated = _nested_mutations(fn, copies)
        back = _written_back(fn, copies)
        for var in sorted(set(mutated) & back):
            col, owner = copies[var]
            # 顶层拷贝 + 内层就地改 + 赋回同一列 ⇒ 内层改动不会被持久化
            res.append({'line': fn.lineno, 'func': fn.name, 'var': var, 'column': col,
                        'owner': owner, 'inner': sorted(mutated[var])})
    return res


def scan_tree(root):
    out = []
    for path in _files(root):
        try:
            with open(path, 'r', encoding='utf-8') as fh:
                src = fh.read()
        except (OSError, UnicodeDecodeError):
            continue
        for h in scan(src, path):
            out.append({'file': os.path.relpath(path, root).replace('\\', '/'), **h})
    return sorted(out, key=lambda h: (h['file'], h['line']))


_BAD = '''
def apply(row):
    meta = dict(row.metadata_json)
    col = meta.get("collision")
    col["pending"] = True
    meta["collision"] = col
    row.metadata_json = meta
'''

_BAD_TERNARY = '''
def _mark(model_id):
    def apply(row) -> None:
        meta = dict(row.metadata_json) if isinstance(row.metadata_json, dict) else {}
        col = meta.get("collision") if isinstance(meta.get("collision"), dict) else {}
        col["pending"] = True
        meta["collision"] = col
        row.metadata_json = meta
'''

_GOOD_DEEP = '''
import copy

def apply(row):
    meta = copy.deepcopy(row.metadata_json)
    col = meta.get("collision")
    col["pending"] = True
    meta["collision"] = col
    row.metadata_json = meta
'''

_GOOD_READONLY = '''
def show(row):
    meta = dict(row.metadata_json)
    col = meta.get("collision")
    print(col["pending"])
    row.metadata_json = meta
'''

_GOOD_NOBACK = '''
def build(row):
    meta = dict(row.metadata_json)
    col = meta.get("collision")
    col["pending"] = True
    return meta
'''


def _selfcheck():
    bad = scan(_BAD, 'bad.py')
    assert len(bad) == 1 and bad[0]['var'] == 'meta' and bad[0]['column'] == 'metadata_json', \
        f'应命中浅拷贝改写：{bad}'
    # ★ 盲点回归：内层取值用三元式（真代码 70efbfa 之前就是这一形，曾被漏检）
    tern = scan(_BAD_TERNARY, 'bad2.py')
    assert len(tern) == 1 and tern[0]['inner'] == ['col'], f'三元式取内层应命中：{tern}'
    assert scan(_GOOD_DEEP, 'good1.py') == [], '深拷贝写法不该被报'
    assert scan(_GOOD_READONLY, 'good2.py') == [], '只读内层不该被报'
    assert scan(_GOOD_NOBACK, 'good3.py') == [], '没有赋回同一列不该被报'
    print('[自检] 通过：报"顶层浅拷贝 + 就地改内层 + 赋回同一 JSON 列"（含三元式取内层）；'
          '深拷贝 / 只读 / 不写回 全部放过')


def main():
    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    except Exception:
        pass
    ap = argparse.ArgumentParser()
    ap.add_argument('--root', default=os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'backend', 'app'))
    ap.add_argument('--selftest', action='store_true')
    args = ap.parse_args()
    if args.selftest:
        _selfcheck()
        return 0
    hits = scan_tree(os.path.abspath(args.root))
    for h in hits:
        print(f"{h['file']}:{h['line']}: {h['func']}() 里 `{h['var']} = dict({h['owner']})`（列 {h['column']}）"
              f"是顶层浅拷贝，内层 {h['inner']} 被就地改写后又赋回同一列 "
              f"⇒ SQLAlchemy 认为未变化，不发 UPDATE、不报错（需 copy.deepcopy）")
    print(f"[json-shallow] 命中 {len(hits)} 处（root={os.path.abspath(args.root)}）")
    return 1 if hits else 0


if __name__ == '__main__':
    sys.exit(main())
