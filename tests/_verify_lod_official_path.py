"""临时验证脚本：以 UI 完全相同的入口触发官方 LOD 转换，验证真实有效性。

模拟后台点击「🏗️ 建造过程」→ 后端
  convert_from_library() → _run_background_lod_build() → _build_lod_official() (官方 CLI)

用法（cwd=backend）：
  python ../../tests/_verify_lod_official_path.py <model_dir> <task_id> <file_name>
"""
import asyncio
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT))

from app.api.v1.model_convert import _run_background_lod_build  # noqa: E402


async def main():
    model_dir = sys.argv[1]
    task_id = sys.argv[2]
    file_name = sys.argv[3]
    t0 = time.time()
    print(f"[verify] start task={task_id} model_dir={model_dir}", flush=True)
    await _run_background_lod_build(task_id, model_dir, file_name, model_id="")
    print(f"[verify] done cost={time.time() - t0:.1f}s", flush=True)


if __name__ == "__main__":
    asyncio.run(main())
