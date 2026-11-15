"""碰撞产物「行走可用性」审计（只读）：把盘上每个 scene.voxel.json 用**现行行走门**重判一遍，
并与库里 metadata.collision 的结论对账，列出不一致项。

为什么要它：
  · 生成侧/复审侧/引擎侧的判据会随版本演进。老产物（如 2026-10 的 supersplat 批次）盘上还在、
    viewer 依旧会把它当碰撞体去启用行走，但库里可能**根本没有 collision 块**（探测缓存早于产物），
    于是前端拿不到 walk_ok=false、巡检也看不见 ⇒ 监控盲区。
  · 本脚本不做任何写操作：只跑 walk_verdict（与生成定稿同一口径）并打印对账表，作为
    "要不要重建 / 要不要标 walk_disabled" 的证据。

口径：
  · walk_verdict = check_walk_quality + check_walk_geometry（生成定稿与事后复审共用）。
  · DB 期望值：has_collision / walk_ok（布尔或空）/ walk_disabled（人工决策）。
  · 判定列：
      MATCH        盘上 ok 与库里 walk_ok 一致（或库里无结论但严格无要求由你判断）
      META_MISSING 盘上有产物，但库里没有 collision 块（这是真正的盲区）
      OK_MISMATCH  盘上 ok=False 而库里 walk_ok=True（会误导前端开行走）
      DECIDED      库里标了 walk_disabled（已决策不开放行走，属正常）

用法：
  py -3.12 scripts/ops_audit_walk_products.py              # 全量
  py -3.12 scripts/ops_audit_walk_products.py --name 欧式   # 名字包含匹配
  py -3.12 scripts/ops_audit_walk_products.py --json        # 机器可读

安全：只读 DB 与产物文件；不写库、不改文件、不重启服务。
"""
import argparse
import json
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DB = ROOT / "backend" / "web3d.db"
sys.path.insert(0, str(ROOT / "backend"))

from app.services.collision_convert import (  # noqa: E402
    MIN_WALK_HORIZONTAL,
    _voxel_horizontal,
    _voxel_paths,
    walk_verdict,
)
from app.utils.model_path import get_models_root, resolve_collision_dir  # noqa: E402


def _cam_of(raw) -> list | None:
    """camera_params → 海报机位 position（可能为空）。"""
    if not raw:
        return None
    try:
        cp = json.loads(raw) if isinstance(raw, str) else raw
    except Exception:
        return None
    if isinstance(cp, dict):
        for k in ("position", "cam", "eye"):
            v = cp.get(k)
            if isinstance(v, (list, tuple)) and len(v) == 3:
                return [float(x) for x in v]
    return None


def classify(disk_ok: bool | None, col: dict) -> str:
    if col.get("walk_disabled"):
        return "DECIDED"
    if not col:
        return "META_MISSING"
    wk = col.get("walk_ok")
    if disk_ok is None:
        return "SKIPPED"
    if wk is True and disk_ok is False:
        return "OK_MISMATCH"
    if wk is False and disk_ok is True:
        return "OK_MISMATCH"
    if wk is None:
        return "META_MISSING"
    return "MATCH"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--name", help="只审计名字包含该串的模型")
    ap.add_argument("--json", action="store_true", help="输出 JSON")
    a = ap.parse_args()

    c = sqlite3.connect(str(DB))
    c.row_factory = sqlite3.Row
    root = get_models_root()
    rows = []
    for r in c.execute("select id,name,model_url,camera_params,metadata_json from models_3d"):
        if a.name and a.name not in (r["name"] or ""):
            continue
        d = resolve_collision_dir(r["id"], r["model_url"] or "")
        if not d:
            continue
        md = root / d
        if not (md / "scene.voxel.json").exists():
            continue
        meta = {}
        try:
            meta = json.loads(r["metadata_json"] or "{}")
        except Exception:
            pass
        col = meta.get("collision") if isinstance(meta.get("collision"), dict) else {}
        size = col.get("size") if isinstance(col.get("size"), list) else None
        try:
            v = walk_verdict(md, _cam_of(r["camera_params"]), size)
            ok, issues = bool(v.get("ok")), list(v.get("issues") or [])
            # ★ 2026-11-06：这台审计器此前会把"库无机位 + 场景 3m 宽"的产物报成 ok=True
            #   （实测 钢丝雕塑 FantasyWire）。两个原因叠加：
            #   ① walk_verdict 的几何门需要机位，camera_params 为空时整道门被跳过；
            #   ② 引擎自身还有一道硬门：场景水平 X/Z 均 ≥ MIN_WALK_HORIZONTAL 才放开行走。
            #   这里把同一把尺子补上，并把"几何门没跑"显式标出来，避免再出假绿。
            try:
                hz = _voxel_horizontal(_voxel_paths(md)[0])
            except Exception:
                hz = None
            if hz and min(hz) < MIN_WALK_HORIZONTAL:
                ok = False
                issues.append(
                    f"水平跨度 {hz[0]}×{hz[1]}m < 引擎门 {MIN_WALK_HORIZONTAL}m ⇒ 引擎不会放开行走")
            if _cam_of(r["camera_params"]) is None and ok:
                issues.append("库无机位 ⇒ 几何门未执行（只跑了质量自检），ok 仅供参考")
        except Exception as e:  # 产物损坏/格式不识别 ⇒ 单列，不当成"通过"
            ok, issues = None, [f"{type(e).__name__}: {str(e)[:160]}"]
        rows.append({
            "name": r["name"],
            "dir": d,
            "disk_ok": ok,
            "issues": issues,
            "db_has_collision": col.get("has_collision"),
            "db_walk_ok": col.get("walk_ok"),
            "db_probed_at": col.get("probed_at"),
            "verdict": classify(ok, col),
        })

    if a.json:
        print(json.dumps(rows, ensure_ascii=False, indent=2))
        return 0

    print(f"盘上有碰撞产物的模型：{len(rows)}")
    print(f"{'结论':<15}{'盘上ok':<8}{'库里walk_ok':<13}模型")
    for x in rows:
        print(f"{x['verdict']:<15}{str(x['disk_ok']):<8}{str(x['db_walk_ok']):<13}{x['name']}")
        for it in x["issues"]:
            print(f"    · {it[:150]}")
    bad = [x for x in rows if x["verdict"] in ("META_MISSING", "OK_MISMATCH")]
    print()
    print(f"需要处置：{len(bad)} 个（META_MISSING=库无结论 / OK_MISMATCH=库与实测相反）")
    for x in bad:
        print(f"  - {x['name']}（{x['verdict']}，盘上 ok={x['disk_ok']}，目录 {x['dir']}）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
