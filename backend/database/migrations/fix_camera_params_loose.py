"""
迁移：归一 models_3d.camera_params 中的非标 JSON（2026-10-18）

背景：DB 存量存在**无引号键的 JS 对象字面量**脏数据（诚品生活艺术展实证：
`{position:[...],angles:[...],mode:orbit}`）——历史上引擎回传未加引号的串、前端
JSON.parse 失败后原样存库。后果：严格 parse 抛错 ⇒ isCameraParamsUsable/savedCam
判 false ⇒ 保存的镜头**永不还原**（用户实锤「坐标镜头没有准确获取到保存镜头坐标」）。

本迁移：仅扫描 **严格 JSON.parse 失败**的行，用同一套「补引号」归一（裸标识符键 +
裸字符串值；true/false/null 不补）成功后 UPDATE 回写。合法 JSON 一律不动（不重排）。
幂等可重复执行。

用法：python backend/database/migrations/fix_camera_params_loose.py
"""

import json
import re
import sqlite3
import sys
from pathlib import Path

DB_PATH = Path(__file__).resolve().parents[2] / "web3d.db"

_KEY_FIX = re.compile(r"([{,]\s*)([A-Za-z_$][A-Za-z0-9_$]*)\s*:")
_VAL_FIX = re.compile(r":\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*([,}\]])")


def normalize_invalid(raw: str):
    """对严格 parse 失败的串补引号重 parse；成功返回对象，失败返回 None。"""
    fixed = _KEY_FIX.sub(r'\1"\2":', raw)
    fixed = _VAL_FIX.sub(
        lambda m: m.group(0) if m.group(1) in ("true", "false", "null") else f':"{m.group(1)}"{m.group(2)}',
        fixed,
    )
    try:
        return json.loads(fixed)
    except Exception:
        return None


def _safe(s: str) -> str:
    """控制台安全输出（Windows GBK 吃不下的字符替换为 ?）"""
    return s.encode("ascii", "replace").decode("ascii")


def migrate():
    if not DB_PATH.exists():
        print(f"[migrate] database not found: {DB_PATH} (skip)")
        return
    conn = sqlite3.connect(str(DB_PATH))
    cur = conn.cursor()
    fixed_n = skipped_n = scanned_n = 0
    try:
        rows = cur.execute(
            "SELECT id, name, camera_params FROM models_3d "
            "WHERE camera_params IS NOT NULL AND camera_params != ''"
        ).fetchall()
        for mid, name, cp in rows:
            scanned_n += 1
            try:
                json.loads(cp)
                continue  # 合法 JSON 一律不动（不重排、不重写）
            except Exception:
                pass
            obj = normalize_invalid(cp)
            if obj is None:
                print(f"[migrate] WARN unparseable (manual check): {_safe(name or '')} -> {_safe(cp[:60])}")
                skipped_n += 1
                continue
            canon = json.dumps(obj, ensure_ascii=False)
            cur.execute(
                "UPDATE models_3d SET camera_params = ? WHERE id = ?", (canon, mid)
            )
            fixed_n += 1
            print(f"[migrate] normalized: {_safe(name or '')}")
        conn.commit()
        print(f"[migrate] done: scanned={scanned_n} fixed={fixed_n} skipped={skipped_n}")
    finally:
        conn.close()


if __name__ == "__main__":
    migrate()
    sys.exit(0)
