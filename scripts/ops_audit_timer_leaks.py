# -*- coding: utf-8 -*-
"""一次性审计：定时器与事件监听器没配对释放（页面切走后仍在跑）。

为什么值得单独查：这类缺陷不会报错、不会 500，表现是**越用越卡 / 轮询翻倍 / 卸载后 setState 报警**。
在 3D 长驻页面里代价最高（多个查看器实例同时活着，每个都在自转轮询）。

判据（文件级配对，宁可漏报不误报）：
① setInterval：记下被赋值的句柄名（局部变量 / ref.current / window.xxx），
   同一文件里必须出现 clearInterval(同名)；`const t = setInterval` 而 t 从未出现 ⇒ 报。
② addEventListener(type, …)：同一文件里必须出现 removeEventListener(同名 type)。
   事件名比对（不是函数名比对）——因为常见写法是匿名函数 + 独立清理。
③ setTimeout 不查：单次回调、跑完自然释放，除非重复调度（那是逻辑问题不是资源问题）。

误报已知来源（人工复核即可，不试图在静态层消灭）：
  · 句柄存进 Map/数组后统一遍历清理
  · 通过外层封装（stopAllTimers() 之类）集中释放
用法：py -3.12 scripts/ops_audit_timer_leaks.py [--root DIR] [--only timer|listener]
退出码：1 = 有命中。
"""
import argparse
import os
import re
import sys

_SKIP = {'.git', 'node_modules', '__pycache__', 'dist', 'build', 'coverage'}
_EXTS = ('.ts', '.tsx', '.js', '.mjs', '.vue')

_RE_SET_INTERVAL = re.compile(
    r"(?:(?:const|let|var)\s+)?([\w.$]+)\s*=\s*(?:window\.)?setInterval\s*\(")
_RE_CLEAR_INTERVAL = re.compile(r"clearInterval\s*\(\s*([\w.$]+)")
_RE_ADD_LISTENER = re.compile(r"addEventListener\s*\(\s*['\"`]([A-Za-z0-9_.-]+)['\"`]")
_RE_REMOVE_LISTENER = re.compile(r"removeEventListener\s*\(\s*['\"`]([A-Za-z0-9_.-]+)['\"`]")


def _files(root):
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in _SKIP]
        for fn in filenames:
            if fn.endswith(_EXTS):
                yield os.path.join(dirpath, fn)


def _strip_line_comment(line: str) -> str:
    # 注释里的 setInterval("...") 之类不算真实调度
    idx = line.find('//')
    return line if idx < 0 else line[:idx]


def scan(source: str, filename: str = '<s>'):
    """纯函数：单文件源码 → [{'kind','line','detail'}...]"""
    res = []
    cleared = {}          # 句柄名 -> 首次释放行号
    for i, line in enumerate(source.splitlines(), 1):
        code = _strip_line_comment(line)
        for h in _RE_CLEAR_INTERVAL.findall(code):
            cleared.setdefault(h, i)
    removed_types = {}
    for i, line in enumerate(source.splitlines(), 1):
        code = _strip_line_comment(line)
        for t in _RE_REMOVE_LISTENER.findall(code):
            removed_types.setdefault(t, i)

    for i, line in enumerate(source.splitlines(), 1):
        code = _strip_line_comment(line)
        for handle in _RE_SET_INTERVAL.findall(code):
            # 句柄可能以 xxx.current / window.xxx 形式登记，释放时写法一致即可
            if handle in cleared:
                continue
            # 也接受"按变量名尾部匹配"（timerId vs this.timerId）
            tail = handle.split('.')[-1]
            if any(k.split('.')[-1] == tail for k in cleared):
                continue
            res.append({'kind': 'timer_not_cleared', 'line': i,
                        'filename': filename,
                        'detail': '`' + handle + ' = setInterval(...)` 本文件内没有对应的 '
                                 'clearInterval(' + handle + ') '
                                 '⇒ 组件卸载后定时器继续跑（重复轮询 / 卸载后 setState）'})
    for ln, etype, call_src, recv_is_signal, persistent in _listener_hits(source):
        # 自释放写法：{ signal } 选项 / { once } 一次即摘 / 接收者本身是 AbortSignal
        if 'signal' in call_src or recv_is_signal or re.search(r"\bonce\b", call_src):
            continue
        # 接收者是本作用域 new 出来、随 dispose 一起消失的对象 ⇒ 不是泄漏（SceneCanvas 的 tc 即此类）
        if not persistent:
            continue
        # 精确比对事件名（曾用 endswith 宽松匹配 ⇒ beforeunload 会被当成 unload 的释放而漏报）
        if etype in removed_types:
            continue
        res.append({'kind': 'listener_not_removed', 'line': ln,
                    'filename': filename,
                    'detail': '监听 `' + etype + '` 但本文件内没有 removeEventListener('
                              + etype + ') ⇒ 每次挂载都新增一个监听，回调叠加、实例无法回收'})
    return sorted(res, key=lambda r: (r['line'], r['kind']))


def scan_tree(root):
    out = []
    for path in _files(root):
        try:
            with open(path, 'r', encoding='utf-8') as fh:
                src = fh.read()
        except (OSError, UnicodeDecodeError):
            continue
        for hit in scan(src, os.path.relpath(path, root).replace('\\', '/')):
            out.append(hit)
    return sorted(out, key=lambda h: (h['filename'], h['line']))


def _call_text(source: str, start: int) -> str:
    """从 `addEventListener(` 起始处取到与之配平的右括号（含跨行参数）。
    只认成对括号与引号，够用来判断 `{ signal }` 这类多行选项；解析不确定时宁可返回长串（少报）。"""
    i = source.find('(', start)
    if i < 0:
        return ''
    depth, out, quote = 0, [], ''
    while i < len(source):
        c = source[i]
        if quote:
            out.append(c)
            if c == '\\':
                i += 2
                continue
            if c == quote:
                quote = ''
        elif c in ('"', "'", '`'):
            quote = c
            out.append(c)
        elif c == '(':
            depth += 1
            out.append(c)
        elif c == ')':
            depth -= 1
            out.append(c)
            if depth == 0:
                break
        else:
            out.append(c)
        i += 1
    return ''.join(out)


def _listener_hits(source: str):
    """逐处 addEventListener：返回 (行号, 事件名, 该次调用文本)。"""
    for m in _RE_ADD_LISTENER.finditer(source):
        pre = source[max(0, m.start() - 80):m.start()]
        yield (source.count('\n', 0, m.start()) + 1, m.group(1),
               _call_text(source, m.start()), pre.rstrip().endswith('signal.'),
               _is_persistent_target(_receiver_of(pre), source))


def _owned_names(source: str):
    """本文件里**自建**的对象名（`const x = new X(` / `document.createElement` / `new Audio(`…）。
    挂在这些对象上的监听随对象一起回收，不构成泄漏 ⇒ 只有常驻目标（window/document/ref.current/外部元素）才值得报。"""
    owned = set()
    for m in re.finditer(
            r"(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:new\s+[A-Za-z_$][\w$]*|document\.createElement\()",
            source):
        owned.add(m.group(1))
    return owned


def _receiver_of(pre: str) -> str:
    """从右往左取 `.addEventListener` 左边的接收者表达式（标识符/点/括号段）。"""
    tail = pre.rstrip()
    j = len(tail)
    while j > 0 and (tail[j - 1].isalnum() or tail[j - 1] in '_$.()'):
        j -= 1
    return tail[j:].rstrip('.')


def _is_persistent_target(recv: str, source: str) -> bool:
    """接收者是否是活过本次挂载的目标（值得报警）。"""
    if not recv:
        return True
    base = recv.split('.')[0]
    if re.search(r"\bwindow$|\bdocument$|\bglobalThis$", recv):
        return True
    if recv.endswith('.signal'):
        return False                     # AbortSignal 上的监听由 abort()/once 负责收场
    if recv.endswith('Ref.current') or recv.endswith('.current'):
        return True                      # React ref 上的节点在 effect 重跑时是同一个
    if base in _owned_names(source):
        return False                     # 本作用域 new 出来的对象，dispose 后监听自然消失
    # 未知来源：看它是否由 ref.current / 查询得到（保守当作常驻）
    return True


_FIXTURE = '''
export function A() {
  const timer = setInterval(() => {}, 1000);      // ← 报：timer 从未释放
  return timer;
}
export function B() {
  const t = setInterval(() => {}, 1000);
  return () => clearInterval(t);                  // 配对：不报
}
export function C() {
  ref.current = setInterval(() => {}, 1000);
  useEffect(() => () => clearInterval(ref.current), []);   // 配对：不报
}
window.addEventListener('resize', onResize);      // ← 报：没有 removeEventListener('resize')
window.addEventListener('keydown', onKey);
window.removeEventListener('keydown', onKey);     // 配对：不报
el.addEventListener('visibilitychange', onHide, { signal: ac.signal });  // AbortController 释放：不报
el.addEventListener('progress', h2, { once: true });                     // once 一次即摘：不报
signal.addEventListener('abort', h3);                                    // 接收者是 AbortSignal：不报
const tc = new TransformControls(camera, canvas);
tc.addEventListener('mouseDown', h4);                                    // 本作用域自建对象 + dispose 回收：不报
const el2 = canvasRef.current;
el2.addEventListener('pointerdown', h5);                                  // ← 报：ref 上的节点跨 effect 常驻
// const commented = setInterval(() => {}, 1000); 注释行：不报
'''


def _selfcheck():
    hits = scan(_FIXTURE, 'fixture.ts')
    listeners = sorted(h['detail'].split('监听 `')[1].split('`')[0]
                       for h in hits if h['kind'] == 'listener_not_removed')
    timers = [h for h in hits if h['kind'] == 'timer_not_cleared']
    assert listeners == ['pointerdown', 'resize'], f'监听命中集合不符（应只报常驻目标）：{listeners}'
    assert len(timers) == 1, f'定时器应命中 1 条：{timers}'
    print('[自检] 通过：报 window 监听 + ref 节点监听 + 未释放 setInterval；'
          '配对句柄 / { signal } / { once } / AbortSignal 接收者 / '
          '本作用域 new 出来的对象 / 注释行 全部放过')


def main():
    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    except Exception:
        pass
    ap = argparse.ArgumentParser()
    default_root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'src', 'web-frontend', 'src')
    ap.add_argument('--root', default=default_root)
    ap.add_argument('--only', choices=['timer', 'listener'])
    ap.add_argument('--selftest', action='store_true')
    ap.add_argument('--top', type=int, default=0)
    args = ap.parse_args()
    if args.selftest:
        _selfcheck()
        return 0
    hits = scan_tree(os.path.abspath(args.root))
    if args.only == 'timer':
        hits = [h for h in hits if h['kind'] == 'timer_not_cleared']
    elif args.only == 'listener':
        hits = [h for h in hits if h['kind'] == 'listener_not_removed']
    if args.top:
        by = {}
        for h in hits:
            by[h['filename']] = by.get(h['filename'], 0) + 1
        for f, n in sorted(by.items(), key=lambda kv: -kv[1])[:args.top]:
            print(f'{n:3d}  {f}')
    else:
        for h in hits:
            print(f"{h['filename']}:{h['line']}: [{h['kind']}] {h['detail']}")
    print(f"[timer/listener] 命中 {len(hits)} 处（root={os.path.abspath(args.root)}）")
    return 1 if hits else 0


if __name__ == '__main__':
    sys.exit(main())
