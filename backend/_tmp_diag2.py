"""复验：诊断日志优先落 logs/（子目录或平铺），读写/截断正常。"""
import sys
from pathlib import Path

sys.path.insert(0, '.')
import app.services.collision_convert as cc  # noqa: E402

R = []


def check(name, ok, detail=''):
    R.append((name, bool(ok)))
    print(f'   {"OK " if ok else "BAD"} {name}{("  ← " + str(detail)) if detail and not ok else ""}')


TID = 'auto-col-diagtest2'
p = cc.diag_path(TID)
print('日志路径:', p)
check('落在项目 logs/ 下（不是临时目录）',
      '/logs/' in str(p).replace('\\', '/'), p)

cc._diag(TID, '=== 任务开始 ===')
cc._diag(TID, '尝试#1 [indoor/ext-fill2.5] seed=0.234,-3.354,1.197')
cc._diag(TID, '❌ 失败（尝试 2 次）：seed 落在实体/网格外')
rows = cc.read_diag(TID, 10)
check('读取 3 行', len(rows) == 3, len(rows))
check('文件存在', p.exists(), p)
p.unlink(missing_ok=True)

print('\n' + '=' * 50)
bad = [n for n, o in R if not o]
print(f'共 {len(R)} 项，通过 {len(R) - len(bad)}，失败 {len(bad)}')
for n in bad:
    print('  FAILED:', n)
