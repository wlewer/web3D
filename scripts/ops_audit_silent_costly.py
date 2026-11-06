# -*- coding: utf-8 -*-
"""只读审计：静默 `except: pass` 里哪些"有真实代价"。

判据：handler 体只有 pass/continue（真静默），且 try 体里出现 commit/write/send/
release/fire/kill/rename/copy 之类的副作用调用 ⇒ 失败会静默丢数据/丢锁/留进程。

为什么存在：静默 except 最危险的形态不是报错，而是**把失败伪装成成功**（此前实测：
缺 import 的 NameError 被吞成「数据丢失」、建造锁心跳写失败会让两个建造并行）。

2026-11-06 基线：12 处 → 已为 2 处高危加日志（建造锁心跳 / 子进程终止）→ 余 10 处
逐条复核为"失败代价低或属正常控制流"（缓存拷贝、可写性探针、run.log、sha256 扫描、
float 解析、锁创建降级、诊断日志截断、历史列表装饰）。

用法：py scripts/ops_audit_silent_costly.py [root]，默认扫 backend/app。
"""
import ast, os, sys

COST = ('commit', 'flush', 'write', 'write_text', 'write_bytes', 'send', 'post',
        'release', 'acquire', 'heartbeat', 'fire', 'probe', 'record', 'persist', 'save',
        'update', 'insert', 'delete', 'copy', 'copy2', 'rename', 'replace', 'kill', 'terminate')

def is_silent(h):
    body = [n for n in h.body if not (isinstance(n, ast.Expr) and isinstance(n.value, ast.Constant))]
    return len(body) == 0 or (len(body) == 1 and isinstance(body[0], (ast.Pass, ast.Continue)))

def cost_of(node):
    hits = []
    for n in ast.walk(node):
        if isinstance(n, ast.Call):
            f = n.func
            name = f.attr if isinstance(f, ast.Attribute) else (f.id if isinstance(f, ast.Name) else '')
            if name in COST:
                hits.append(name)
    return sorted(set(hits))

rows = []
ROOT = sys.argv[1] if len(sys.argv) > 1 else 'app'
for dp, dn, fn in os.walk(ROOT):
    for f in fn:
        if not f.endswith('.py'):
            continue
        p = os.path.join(dp, f)
        try:
            tree = ast.parse(open(p, encoding='utf-8').read())
        except Exception:
            continue
        for node in ast.walk(tree):
            if isinstance(node, ast.Try):
                for h in node.handlers:
                    if is_silent(h):
                        c = cost_of(node)
                        if c:
                            rows.append((p, h.lineno, c))
rows.sort(key=lambda r: (-len(r[2]), r[0]))
print(f'静默 except 且 try 体含"有代价调用"：{len(rows)} 处')
for p, ln, c in rows[:25]:
    print(f'  {p}:{ln}  {",".join(c)}')
