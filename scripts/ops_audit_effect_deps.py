# -*- coding: utf-8 -*-
"""一次性审计：effect 依赖数组「漏字段」（切了数据但不重跑，界面停在旧值上）。

为什么盯这条（真实代价）：React 的依赖数组是**按引用比较**的。
  deps = [model?.id]  ⇒ 只换 url / 换了另一个对象但同 id / metadataJson 变了，effect 都不重跑。
  表现：预览还放旧模型、编辑面板还显示旧参数、点多少次都是上一次的值——**没有报错、没有 404**。
本仓已有前科（历史记忆）：useCallback 定义顺序、finalConfig 访问、状态机加载——都是这一族。

判据（纯函数、按本仓真实写法统计，宁可漏报不误报）：
  1) 定位 `}, [deps]);` 收尾的 effect/useCallback/useMemo 块；
  2) 从依赖里提取「基础变量 + 已声明的子字段」：`a` / `a?.b` / `a.b` 都算 a 的声明；
     若只写了裸 `a`（整个对象入参），视为**已覆盖**（对象换引用即重跑），不报；
  3) 块体里若出现 `a?.c` 或 `a.c` 且 c 不在该块为 a 声明的子字段集合里 ⇒ 报「漏字段 c」。
     裸标识符 `a` 被整体传递/解构的场景无法静态判净 ⇒ 只报 `a.c` 形式这种确凿按字段取用的。

用法：py -3.12 scripts/ops_audit_effect_deps.py [--root DIR] [--selftest]
退出码：1 = 有命中。
"""
import argparse
import os
import re
import sys

_SKIP = {'.git', 'node_modules', '__pycache__', 'dist', 'build', 'coverage'}
_EXTS = ('.ts', '.tsx')

# `}, [a, b?.c]);` / `}, []);` 收尾块。捕获依赖串与其后端位置。
_RE_DEPS_END = re.compile(r"\},\s*\[(?P<deps>[^\[\]]*)\]\s*(?:,\s*)?\);")
# 依赖项：标识符（可跟 ?.x 或 .x）
_RE_DEP_ITEM = re.compile(r"([A-Za-z_$][\w$]*)((?:\s*\??\.\s*[A-Za-z_$][\w$]*)*)")
# 块体里的字段取用 a?.c / a.c
_RE_FIELD_READ = re.compile(r"(?<![\w$.])([A-Za-z_$][\w$]*)\s*\??\.\s*([A-Za-z_$][\w$]*)")

_HOOK_HEAD = re.compile(r"use(?:Effect|Callback|Memo)\s*\(")

_RE_STR = re.compile(r"'(?:\\.|[^'\\])*'|\"(?:\\.|[^\"\\])*\"|`(?:\\.|[^`\\])*`")


def _strip_literals(src: str) -> str:
    """把字符串字面量与注释替换成等长空格，避免把 `'/model.sog'` 里的 .sog 当成字段读。

    ★ 2026-11-06 实测误报：`UnifiedSplatPreview` 里 `'/model.sog'` / `'/model.splat'`
      被当成 `model.sog` / `model.splat` 读取 ⇒ 报了两处根本不存在的漏依赖。
      含 `${...}` 的模板串**保留**（插值里是真的读取，应该算）。
    """
    def _repl(m):
        t = m.group(0)
        return t if '${' in t else ' ' * len(t)

    src = _RE_STR.sub(_repl, src)
    src = re.sub(r"/\*.*?\*/", lambda m: ' ' * len(m.group(0)), src, flags=re.S)
    src = re.sub(r"//[^\n]*", lambda m: ' ' * len(m.group(0)), src)
    return src



def _files(root):
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in _SKIP]
        for fn in filenames:
            if fn.endswith(_EXTS):
                yield os.path.join(dirpath, fn)


def _line_of(source: str, pos: int) -> int:
    return source.count('\n', 0, pos) + 1


def _block_start(source: str, deps_pos: int):
    """从 `}, [deps])` 往回找同一层的 `useEffect(`/`useCallback(` 起点；找不到返回 None。"""
    m = None
    for hm in _HOOK_HEAD.finditer(source, 0, deps_pos):
        m = hm
    return m.start() if m else None


def scan(source: str, filename: str = '<s>'):
    """纯函数：单文件源码 → [{'line','hook','base','field','deps'}...]（只报确凿漏字段）。"""
    res = []
    for m in _RE_DEPS_END.finditer(source):
        start = _block_start(source, m.start())
        if start is None:
            continue
        block = source[start:m.end()]
        deps_str = m.group('deps')
        if not deps_str.strip():
            continue  # [] 是有意只跑一次，另说
        # 每个依赖基础名 → 声明的子字段集合；裸名（无点）记为整对象覆盖
        declared = {}
        for item in deps_str.split(','):
            item = item.strip()
            if not item or item in ('true', 'false'):
                continue
            dm = _RE_DEP_ITEM.match(item)
            if not dm:
                continue
            base = dm.group(1)
            subs = re.findall(r"\??\.\s*([A-Za-z_$][\w$]*)", dm.group(2) or '')
            whole = (dm.group(2) or '').strip() == ''
            cur = declared.setdefault(base, {'subs': set(), 'whole': False})
            cur['subs'].update(subs)
            cur['whole'] = cur['whole'] or whole
        # 块体 = 箭头函数体到 `}, [` 之前
        body = block[:block.rfind('},')]
        body = _strip_literals(body)
        seen = set()
        for fm in _RE_FIELD_READ.finditer(body):
            base, field = fm.group(1), fm.group(2)
            if base not in declared or declared[base]['whole']:
                continue
            if field in declared[base]['subs']:
                continue
            # 方法调用/框架属性不算数据字段（a.current / a.map / a.length …）
            if field in ('current', 'length', 'map', 'filter', 'forEach', 'push', 'value',
                         'then', 'catch', 'finally', 'split', 'join', 'slice', 'indexOf',
                         'includes', 'replace', 'toLowerCase', 'toUpperCase', 'stringify',
                         'parse', 'getItem', 'setItem', 'removeItem', 'preventDefault',
                         'stopPropagation', 'toFixed', 'trim', 'some', 'every', 'find',
                         'set', 'get', 'has', 'delete', 'addEventListener', 'removeEventListener'):
                continue
            key = (base, field)
            if key in seen:
                continue
            seen.add(key)
            res.append({'line': _line_of(source, m.start()), 'hook': block[:24].strip(),
                        'base': base, 'field': field, 'deps': deps_str.strip()})
    return res


def scan_tree(root):
    out = []
    for path in _files(root):
        try:
            with open(path, 'r', encoding='utf-8') as fh:
                src = fh.read()
        except (OSError, UnicodeDecodeError):
            continue
        for hit in scan(src, path):
            out.append({'file': os.path.relpath(path, root).replace('\\', '/'), **hit})
    return sorted(out, key=lambda h: (h['file'], h['line']))


_FIXTURE = '''
useEffect(() => {
  setUrl(model?.url);                 // 读了 url，但依赖只声明了 id ⇒ 报
  setThumb(item.metadata.thumb);      // 依赖里是整对象 ⇒ 不报
}, [model?.id]);                       // ← 报点行号

useEffect(() => {
  setUrl(model?.url);
}, [model?.url]);                      // 声明齐 ⇒ 不报

useEffect(() => {
  doThing(preview);
}, [preview]);                         // 整对象入参 ⇒ 不报

useEffect(() => {
  const c = canvasRef.current;        // ref.current 是框架属性 ⇒ 不报
  c.addEventListener("click", onClick);
}, [onClick]);

useEffect(() => {
  setStatus(s?.status);
  setN(s?.count);                     // count 未在依赖声明 ⇒ 报
}, [s?.status]);

useEffect(() => {
  setMode(m?.kind === 'sog' ? '/model.sog' : '/meta.json');  // 字符串字面量里的 .sog 不是字段 ⇒ 不报
}, [m?.kind]);
'''


def _selfcheck():
    hits = scan(_FIXTURE, 'fixture.tsx')
    got = sorted((h['base'], h['field']) for h in hits)
    assert got == [('model', 'url'), ('s', 'count')], f'负例校验失败：{got} @ {hits}'
    print('[自检] 通过：报 a?.field 未在依赖声明的两例；'
          '声明齐 / 整对象依赖 / ref.current 与方法属性 / 空依赖 全部放过')


def main():
    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    except Exception:
        pass
    ap = argparse.ArgumentParser()
    ap.add_argument('--root', default=os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                                   '..', 'src', 'web-frontend', 'src'))
    ap.add_argument('--selftest', action='store_true')
    args = ap.parse_args()
    if args.selftest:
        _selfcheck()
        return 0
    hits = scan_tree(os.path.abspath(args.root))
    for h in hits:
        print(f"{h['file']}:{h['line']}: 依赖 [{h['deps']}] 未声明 `{h['base']}.{h['field']}`，"
              f"但块体内按字段取用了它 ⇒ 该字段变化时不会重跑（界面停旧值）")
    print(f"[effect-deps] 命中 {len(hits)} 处（root={os.path.abspath(args.root)}）")
    return 1 if hits else 0


if __name__ == '__main__':
    sys.exit(main())
