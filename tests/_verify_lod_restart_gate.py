"""_verify_lod_restart_gate.py —— 重启服务会不会「自己又开转」（#203 后半）

背景（用户诉求）：把「入库自动转换 LOD」切成手动后，重启后端服务不能又把残留的
auto-lod-*/batch-lod-* 任务自动重排、闷头烧几小时。

验证策略（不真的跑转换）：
  ① 在临时目录造一个 queued 的 auto-lod-* 任务目录（=服务被杀前的现场），
     开关=手动 ⇒ `_cleanup_orphan_tasks` 必须**不派发**建造；
  ② 开关=自动 ⇒ 仍照旧派发 `_lod_task`（证明自动通道没被弄死）。
  `_lod_task` / `_batch_lod_runner` 全部换成记录器，TASK_LOG_DIR/OUTPUT_DIR 指向临时目录。

用法（在 backend 目录、用 .venv312 跑）：
    cd backend && D:/HBuilderProjects/web3D/.venv312/Scripts/python.exe ../tests/_verify_lod_restart_gate.py
"""
import asyncio
import json
import os
import shutil
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, os.path.abspath('.'))
import app.services.auto_convert as ac  # noqa: E402
import app.api.v1.model_convert as mc  # noqa: E402


def make_status_dir(root: Path, tid: str) -> None:
    d = root / tid
    d.mkdir(parents=True, exist_ok=True)
    (d / 'status.json').write_text(
        json.dumps({"status": "queued", "progress": 0, "message": "重启前排队中"}),
        encoding='utf-8',
    )


async def run_case(policy_auto: bool, mid: str):
    """执行一次孤儿清理，返回被派发的任务名列表"""
    spawned = []
    tmp = Path(tempfile.mkdtemp(prefix='wbgate_'))
    logs, out = tmp / 'logs', tmp / 'out'
    logs.mkdir(); out.mkdir()
    tid = f"auto-lod-{mid[:8]}"
    make_status_dir(logs, tid)

    orig = (mc.TASK_LOG_DIR, mc.OUTPUT_DIR, ac.auto_lod_on_upload, ac._lod_task, mc._batch_lod_runner)

    async def fake_policy():
        return policy_auto

    async def rec_lod(*a, **k):
        spawned.append('_lod_task')

    async def rec_batch(*a, **k):
        spawned.append('_batch_lod_runner')

    mc.TASK_LOG_DIR, mc.OUTPUT_DIR = logs, out
    ac.auto_lod_on_upload = fake_policy
    ac._lod_task = rec_lod
    mc._batch_lod_runner = rec_batch
    try:
        await mc._cleanup_orphan_tasks()
        await asyncio.sleep(0.2)   # 给 create_task 调度机会
    finally:
        (mc.TASK_LOG_DIR, mc.OUTPUT_DIR, ac.auto_lod_on_upload, ac._lod_task,
         mc._batch_lod_runner) = orig
        shutil.rmtree(tmp, ignore_errors=True)
    return spawned


async def main():
    from sqlalchemy import select, delete
    from app.database import async_session_maker
    from app.models.model import Model3D
    from app.models.convert_task import ConvertTask

    # 选一个源文件真实存在、且当前没有残留 auto-lod 任务的模型（只借用 id）
    async with async_session_maker() as db:
        rows = (await db.execute(
            select(Model3D.id, Model3D.model_url).where(Model3D.model_url.isnot(None)).limit(80)
        )).all()
        taken = set((await db.execute(
            select(ConvertTask.task_id).where(ConvertTask.task_id.like('auto-lod-%'))
        )).scalars().all())
    cand = None
    for r in rows:
        url = str(r.model_url or '')
        if not url.startswith('/static-models/') or url.split('?')[0].endswith('lod-meta.json'):
            continue
        if f"auto-lod-{str(r.id)[:8]}" in taken:
            continue
        if ac.model_url_to_abs(url) and os.path.exists(ac.model_url_to_abs(url)):
            cand = r
            break
    if cand is None:
        print('  ⚠ 找不到可用模型（源不存在/均有残留任务），用例跳过')
        return

    mid = str(cand.id)
    tid = f"auto-lod-{mid[:8]}"
    results = []
    created_row = False
    try:
        # ① 手动：不派发
        n = await run_case(False, mid)
        results.append(('开关=手动 + 残留 queued 任务 ⇒ 不派发任何建造', n == [], str(n)))

        # ② 自动：照旧重排（需要一条 ConvertTask 行把 tid 关联到该模型）
        async with async_session_maker() as db:
            existed = (await db.execute(select(ConvertTask).where(ConvertTask.task_id == tid))).scalar_one_or_none()
            if existed is None:
                db.add(ConvertTask(task_id=tid, status='queued', progress=0, message='验证用临时行',
                                   model_id=mid, file_name='verify',
                                   source_format='ply', target_format='lod-sog'))
                created_row = True
            else:
                existed.model_id = mid
                existed.status = 'queued'
                db.add(existed)
            await db.commit()
        n = await run_case(True, mid)
        results.append(('开关=自动 + 残留 queued 任务 ⇒ 照旧派发 _lod_task', n == ['_lod_task'], str(n)))
    finally:
        # 还原现场：删掉验证过程中产生的 ConvertTask 行（含 ① 的清理写出的那条）
        async with async_session_maker() as db:
            await db.execute(delete(ConvertTask).where(ConvertTask.task_id == tid))
            await db.commit()
        print(f'  [cleanup] 已清理验证任务行 {tid} (created={created_row})')

    ok = True
    for name, cond, detail in results:
        print(('  ✅ ' if cond else '  ❌ ') + name + '  — ' + detail)
        ok = ok and cond
    print('RESULT=' + ('PASS' if ok else 'FAIL'))
    sys.exit(0 if ok else 1)


asyncio.run(main())
