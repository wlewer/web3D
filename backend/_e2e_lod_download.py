# -*- coding: utf-8 -*-
"""SuperSplat LOD 下载端到端验证：真实 DB + 真实 CDN，与 API 同一代码路径"""
import asyncio
import sys
sys.path.insert(0, r"d:\HBuilderProjects\web3D\backend")

from app.database import async_session_maker
from app.services.supersplat_service import create_task, execute_download, execute_conversion
from app.models.supersplat_task import SuperSplatTask
from sqlalchemy import select, desc


async def main():
    async with async_session_maker() as s:
        # 建任务（真实入库）
        task = await create_task(s, "441734fb", 1, title="LOD双格式e2e验证")
        tid = task.id
        print(f"[1] 任务已创建 id={tid}")

    # 执行下载（execute_download 自建 session）
    await execute_download(None, tid)

    async with async_session_maker() as s:
        t = await s.get(SuperSplatTask, tid)
        print(f"[2] 下载后状态: status={t.status} progress={t.progress}")
        print(f"    message: {t.message}")
        print(f"    files={t.downloaded_files} compressed={t.compressed_size}MB")
        print(f"    output_dir: {t.output_dir}")
        assert t.status in ("downloaded", "completed"), f"下载未成功: {t.message}"

        # 校验落盘结构
        import json
        from pathlib import Path
        d = Path(t.output_dir)
        lod = json.loads((d / "lod-meta.json").read_text("utf-8"))
        tiles = lod["filenames"]
        print(f"[3] lod-meta.json 落盘 OK, 瓦片数={len(tiles)}")
        missing = 0
        for tm in tiles:
            if not (d / tm).exists():
                missing += 1
        sample_tile = tiles[0].rsplit("/", 1)[0]
        sample_files = sorted(p.name for p in (d / sample_tile).iterdir())
        print(f"    瓦片缺失meta数={missing}, 瓦片 {sample_tile} 内文件: {sample_files}")
        assert missing == 0

    # 执行 PLY 转换
    result = await execute_conversion(None, tid)
    print(f"[4] 转换结果: {result}")

    async with async_session_maker() as s:
        t = await s.get(SuperSplatTask, tid)
        print(f"[5] 最终状态: status={t.status} | ply={t.ply_size}MB | path={t.ply_path}")
        print(f"    message: {t.message}")
        assert t.status == "completed", f"转换未完成: {t.message}"
        assert t.ply_path and Path(t.ply_path).exists()
        print()
        print("=== LOD 端到端验证全部通过（下载+落盘+PLY转换） ===")


asyncio.run(main())
