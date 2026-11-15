"""验证诊断日志：写入 / 读取 / 截断 / 提交与失败留痕。"""
import asyncio
import shutil
import sys
from pathlib import Path

sys.path.insert(0, '.')
import app.services.collision_convert as cc  # noqa: E402

R = []


def check(name, ok, detail=''):
    R.append((name, bool(ok)))
    print(f'   {"OK " if ok else "BAD"} {name}{("  ← " + str(detail)) if detail and not ok else ""}')


TID = 'auto-col-diagtest'
p = cc.diag_path(TID)
p.unlink(missing_ok=True)

print('① 写日志 + 读回来')
cc._diag(TID, '=== 任务开始 测试模型 ===')
cc._diag(TID, '源文件: meta.json ｜ 类型: 单级索引 ｜ 通道: preprocess')
cc._diag(TID, '尝试#1 [outdoor/floor-fill2.0] seed=0.234,-3.354,1.197 :: node cli.mjs …')
cc._diag(TID, '尝试#1 不合格: 节点密度 0.030% 过低')
cc._diag(TID, '❌ 失败（尝试 3 次）：密度过低')
rows = cc.read_diag(TID, 50)
print('   路径:', p)
for r in rows:
    print('   ', r)
check('日志文件落在 logs/collision/ 下', 'logs' in str(p) and 'collision' in str(p).replace('\\', '/'), p)
check('写入 5 行', len(rows) == 5, len(rows))
check('包含尝试命令', any('尝试#1' in r for r in rows))
check('包含失败原因', any('❌ 失败' in r for r in rows))

print('\n② 只取尾部 N 行')
tail = cc.read_diag(TID, 2)
check('返回 2 行', len(tail) == 2, tail)
check('尾部是最新记录', '❌ 失败' in tail[-1], tail[-1])

print('\n③ 大文件自动截断（保留尾部）')
p2 = cc.diag_path('auto-col-bigtest')
p2.unlink(missing_ok=True)
big = ('X' * 200 + '\n') * 20000       # ~4MB
p2.write_text(big, encoding='utf-8')
cc._diag('auto-col-bigtest', '最后一行：截断后仍保留')
size = p2.stat().st_size
check('截断到 2MB 以内', size <= cc.DIAG_MAX_BYTES, size)
check('尾部内容保留', '最后一行：截断后仍保留' in cc.read_diag('auto-col-bigtest', 5)[-1])
p2.unlink(missing_ok=True)

print('\n④ 不存在的任务返回空（不报错）')
check('空列表', cc.read_diag('auto-col-notexist', 10) == [])

print('\n⑤ 接口层可用（模拟 get 日志）')
from app.services.collision_convert import diag_path as dp  # noqa: E402
check('diag_path 可调用', 'auto-col-' in str(dp('auto-col-x')))

p.unlink(missing_ok=True)
print('\n' + '=' * 56)
bad = [n for n, o in R if not o]
print(f'共 {len(R)} 项，通过 {len(R) - len(bad)}，失败 {len(bad)}')
for n in bad:
    print('  FAILED:', n)
