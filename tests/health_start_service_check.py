"""#98 回归：_start_service 两处真实性加固。

A) 端口已在监听 ⇒ 直接返回"无需拉起"，且**不产生任何新进程**；
B) 拉起后子进程提前退出 ⇒ 立刻返回失败并带 exit code + 日志尾部（不再白等满时长）。

用法（仓库根目录）：py -3.12 tests/health_start_service_check.py
注意：A 只读端口，不动服务；B 全程用假 Popen，不启动任何真实进程。
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from app.services import platform_health as ph  # noqa: E402


def count_uvicorn() -> int:
    import subprocess
    try:
        out = subprocess.run(
            ["wmic", "process", "where", "name='python.exe'", "get", "CommandLine"],
            capture_output=True, text=True, timeout=20).stdout
        return sum(1 for ln in out.splitlines() if "uvicorn" in ln.lower())
    except Exception:  # noqa: BLE001
        return -1


def case_a():
    port = ph._PORT_BY_NAME["backend"]
    if not ph._port_ok(port):
        print(f"A) 跳过：后端端口 {port} 未监听（本用例需服务在跑）")
        return None
    before = count_uvicorn()
    ok, act = ph._start_service("backend")
    after = count_uvicorn()
    good = ok and ("无需拉起" in act) and (before == after)
    print(f"A) ok={ok} | {act}")
    print(f"   uvicorn 进程数 {before} -> {after}  {'未新增进程 ✅' if before == after else '**多起了进程 ❌**'}")
    return good


def case_b():
    real_port_ok, real_popen = ph._port_ok, ph.subprocess.Popen

    class FakeProc:
        pid = 424242

        def __init__(self):
            self.calls = 0

        def poll(self):
            self.calls += 1
            return 7 if self.calls >= 1 else None

    ph._port_ok = lambda p, timeout=1.5: False          # 让前置探测也不短路
    ph.subprocess.Popen = lambda *a, **k: FakeProc()    # 不真的启动
    try:
        ok, act = ph._start_service("backend", verify_sec=3)
    finally:
        ph._port_ok, ph.subprocess.Popen = real_port_ok, real_popen
    good = (ok is False) and ("进程已退出" in act) and ("exit=7" in act) and ("日志尾部" in act)
    print(f"B) ok={ok} | {act[:180]}")
    return good


if __name__ == "__main__":
    a = case_a()
    b = case_b()
    print("\n总体:", "PASS" if (a is not False and b) else "FAIL")
