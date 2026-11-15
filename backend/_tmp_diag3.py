"""验证诊断日志（把 get_project_root 指向临时目录，绕开本沙箱对 logs/ 的写限制）。"""
import shutil
import sys
import uuid
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, '.')
import app.utils.model_path as mp  # noqa: E402
import app.services.collision_convert as cc  # noqa: E402

R = []


def check(name, ok, detail=''):
    R.append((name, bool(ok)))
    print(f'   {"OK " if ok else "BAD"} {name}{("  ← " + str(detail)) if detail and not ok else ""}')


ROOT = Path('..').resolve() / f'_tmp_diag_{uuid.uuid4().hex[:6]}'
ROOT.mkdir(parents=True, exist_ok=True)
TID = 'auto-col-diagtest3'

with patch.object(mp, 'get_project_root', lambda: ROOT):
    p = cc.diag_path(TID)
    print('日志路径:', p)
    cc._diag(TID, '=== 任务开始 丽水莲都 ===')
    cc._diag(TID, '源文件: meta.json ｜ 类型: 单级索引 ｜ 通道: preprocess')
    cc._diag(TID, '场景类型: outdoor ｜ 模型 bbox: [-4.07,-5.35,-1.35] ~ [4.53,4.4,3.74]')
    cc._diag(TID, '尝试#1 [outdoor/floor-fill2.0] seed=0.234,-3.354,1.197 :: node cli.mjs … --filter-cluster')
    cc._diag(TID, '尝试#1 不合格: 节点密度 0.030% 过低')
    cc._diag(TID, '❌ 失败（尝试 3 次）：密度过低')
    rows = cc.read_diag(TID, 100)

check('路径在 <root>/logs/collision/ 下',
      p.parent.name == 'collision' and p.parent.parent.name == 'logs', p)
check('文件已创建', p.exists(), p)
check('写入 6 行', len(rows) == 6, len(rows))
check('含提交/场景/尝试/失败四类信息',
      any('任务开始' in r for r in rows) and any('场景类型' in r for r in rows)
      and any('尝试#1' in r for r in rows) and any('❌ 失败' in r for r in rows), rows[:2])
print('\n   日志样例:')
for r in rows[:6]:
    print('   ', r)

print('\n② 尾部截取 + 不存在任务')
with patch.object(mp, 'get_project_root', lambda: ROOT):
    print('   tail(2):', cc.read_diag(TID, 2))
    check('tail 2 行', len(cc.read_diag(TID, 2)) == 2)
    check('不存在 → 空', cc.read_diag('auto-col-nope', 5) == [])

shutil.rmtree(ROOT, ignore_errors=True)
print('\n' + '=' * 56)
bad = [n for n, o in R if not o]
print(f'共 {len(R)} 项，通过 {len(R) - len(bad)}，失败 {len(bad)}')
for n in bad:
    print('  FAILED:', n)
