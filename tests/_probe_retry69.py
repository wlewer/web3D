"""#69 受控复现：排队中被「停止」后点「重试」，同 task_id 带着旧取消标记启动 ⇒ 秒退。

用法：
    py -3.12 tests/_probe_retry69.py            # 复现（不清标记，预期秒退）
    py -3.12 tests/_probe_retry69.py --fixed    # 修复后（先清标记，预期正常跑）

做法：造一个 1MB 的 input.ply 任务目录，模拟"用户点过停止"（把 task_id 放进
_CANCELLED_TASKS），再调真实 retry_partial_task，观察 30s 内状态轨迹。
不碰任何正式模型：只用 OUTPUT_DIR/<probe_id>。
"""
import asyncio
import json
import pathlib
import shutil
import sys
import time

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from app.api.v1 import model_convert as mc  # noqa: E402

PID = "retry69_probe"
SRC = ROOT / "models" / "opensplat" / "opensplat_84755ded.ply"
APPLY_FIX = "--fixed" in sys.argv
BIG = "--big" in sys.argv          # 造 >=30MB 走 LOD 路径（唯一检查取消标记的通道）


def status_of():
    p = mc.OUTPUT_DIR / PID / "status.json"
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return None


async def main():
    d = mc.OUTPUT_DIR / PID
    if d.exists():
        shutil.rmtree(d, ignore_errors=True)
    d.mkdir(parents=True, exist_ok=True)
    shutil.copy2(SRC, d / "input.ply")
    if BIG:
        with open(d / "input.ply", "ab") as f:
            f.truncate(36 * 1024 * 1024)
    print(f"probe dir={d}  input={(d/'input.ply').stat().st_size/1048576:.1f}MB  "
          f"apply_fix={APPLY_FIX} big={BIG}")

    # 模拟：用户对这个任务点过「停止」（排队态 ⇒ 只加标记）
    mc._CANCELLED_TASKS.add(PID)
    print("simulated stop: _CANCELLED_TASKS 含", PID, "=", PID in mc._CANCELLED_TASKS)

    resp = await mc.retry_partial_task(PID, None)
    print("retry 返回:", json.dumps(resp, ensure_ascii=False)[:160])

    t0 = time.time()
    last = None
    while time.time() - t0 < 30:
        await asyncio.sleep(1.0)
        st = status_of()
        sig = (st or {}).get("status"), (st or {}).get("progress"), (st or {}).get("message")
        if sig != last:
            print(f"  +{int(time.time()-t0):>2}s  {sig}")
            last = sig
        if (st or {}).get("status") in ("failed",):
            break
    final = status_of() or {}
    print("\n结论:", json.dumps({k: final.get(k) for k in ("status", "progress", "message")},
                             ensure_ascii=False))
    cancelled = "取消" in str(final.get("message") or "")
    print("判定:", "**复现成功（被旧取消标记秒杀）**" if cancelled else
          ("修复生效（未再被取消标记误杀）" if APPLY_FIX else "未复现"))


asyncio.run(main())
