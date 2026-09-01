#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
安全清理 web3D 模型/上传孤儿文件。
策略：
  A. models/ 下「模型类文件」(.ply/.spz/.splat/.sog/.glb/.gltf/.stl)
     若未被任何后台表引用(models_3d / opensplat_tasks.result_url[completed]
     / supersplat_tasks[completed] / convert_tasks / model_assets) -> 孤儿，可删。
  B. uploads/ 下「所有文件」按 mtime 过期清理（默认保留 30 天），
     覆盖视频抽帧图、用户上传视频/图片、临时生成图。
  C. models/opensplat/_work_*/ 工作区：仅当对应 opensplat_tasks 无活跃任务时列入清理。
日志(audit_logs)只记录文本，不引用文件路径，删除物理文件不影响日志。

默认 --dry-run（只报告不删除）。确认后加 --apply 才真删。
"""
import sqlite3, os, sys, time, argparse, hashlib
from collections import defaultdict

ROOT = r"D:\HBuilderProjects\web3D"
BACKEND = os.path.join(ROOT, "backend")
MODELS = os.path.join(ROOT, "models")   # 注意：模型库在项目根 models/，不在 backend/ 下
UPLOADS = os.path.join(BACKEND, "uploads")
DB = os.path.join(BACKEND, "web3d.db")
MODEL_EXT = {".ply", ".spz", ".splat", ".sog", ".glb", ".gltf", ".stl"}

REPORT = os.path.join(ROOT, "_cleanup_report.txt")


def norm(p):
    if not p:
        return None
    p = p.replace("\\", "/").strip()
    low = p.lower()
    if "models/" in low:
        ret = "models/" + p.split("models/", 1)[1]
    elif "uploads/" in low:
        ret = "uploads/" + p.split("uploads/", 1)[1]
    else:
        if p.startswith("/"):
            p = p[1:]
        if p.startswith("static-models/"):
            ret = "models/" + p[len("static-models/"):]
        elif p.startswith("models/"):
            ret = p
        elif p.startswith("uploads/"):
            ret = p
        else:
            ret = p
    # DB 中中文路径可能是 URL 编码(%E6%9D%91...)，物理文件是明文，必须解码才能匹配
    from urllib.parse import unquote
    return unquote(ret)


def collect_refs():
    refs = set()        # 精确文件/目录（相对）
    active_uids = set() # 活跃 opensplat 任务 uid
    db = sqlite3.connect(DB)
    c = db.cursor()
    # models_3d
    for col in ("model_url", "model_url_fallback", "thumbnail_url", "stream_url"):
        try:
            c.execute(f"SELECT {col} FROM models_3d WHERE {col} IS NOT NULL AND {col}<>''")
            for (v,) in c.fetchall():
                n = norm(v)
                if n: refs.add(n)
        except Exception:
            pass
    # model_assets
    try:
        c.execute("SELECT file_path FROM model_assets WHERE file_path IS NOT NULL AND file_path<>''")
        for (v,) in c.fetchall():
            n = norm(v)
            if n: refs.add(n)
    except Exception:
        pass
    # convert_tasks
    try:
        c.execute("SELECT output_path FROM convert_tasks WHERE output_path IS NOT NULL AND output_path<>''")
        for (v,) in c.fetchall():
            n = norm(v)
            if n: refs.add(n)
    except Exception:
        pass
    # supersplat_tasks (completed -> 整目录 + ply)
    try:
        c.execute("SELECT output_dir, ply_path, status FROM supersplat_tasks")
        for od, pp, st in c.fetchall():
            if od:
                n = norm(od)
                if n: refs.add(n.rstrip("/") + "/")  # 目录级
            if pp:
                n = norm(pp)
                if n: refs.add(n)
    except Exception:
        pass
    # opensplat_tasks
    try:
        c.execute("SELECT uid, result_url, status FROM opensplat_tasks")
        for uid, ru, st in c.fetchall():
            if st not in ("completed", "failed", "error"):
                if uid: active_uids.add(uid)
            if st == "completed" and ru:
                n = norm(ru)
                if n: refs.add(n)
    except Exception:
        pass
    db.close()
    return refs, active_uids


def is_protected(rel, refs):
    if rel in refs:
        return True
    for r in refs:
        if r.endswith("/") and rel.startswith(r):
            return True
    return False


def sha16(path):
    h = hashlib.sha256()
    try:
        with open(path, "rb") as f:
            for chunk in iter(lambda: f.read(1 << 20), b""):
                h.update(chunk)
    except Exception:
        return None
    return h.hexdigest()[:16]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true", help="真正删除（默认只报告）")
    ap.add_argument("--retain-days", type=int, default=30, help="uploads 保留天数")
    ap.add_argument("--no-uploads", action="store_true", help="跳过 uploads 清理")
    args = ap.parse_args()

    refs, active_uids = collect_refs()
    now = time.time()
    L = []
    L.append(f"引用集合大小: {len(refs)}  活跃opensplat任务uid: {sorted(active_uids) or '无'}\n")

    # ---- A. models/ 孤儿 ----
    phys = []
    for dp, dn, fn in os.walk(MODELS):
        for f in fn:
            if os.path.splitext(f)[1].lower() in MODEL_EXT:
                full = os.path.join(dp, f)
                rel = "models/" + os.path.relpath(full, MODELS).replace("\\", "/")
                phys.append((rel, full))
    orphans = [(rel, full) for rel, full in phys if not is_protected(rel, refs)]
    # 同 sha 重复（仅在孤儿内统计，避免误伤被引用文件）
    sha_map = defaultdict(list)
    for rel, full in orphans:
        s = sha16(full)
        if s: sha_map[s].append(rel)
    dup_groups = {s: v for s, v in sha_map.items() if len(v) > 1}

    L.append(f"=== A. models/ 模型文件: 物理 {len(phys)}，孤儿 {len(orphans)} ===")
    by_dir = defaultdict(lambda: [0, 0])
    for rel, full in orphans:
        try:
            sz = os.path.getsize(full)
        except Exception:
            sz = 0
        d = rel.rsplit("/", 1)[0]
        by_dir[d][0] += 1
        by_dir[d][1] += sz
    for d in sorted(by_dir):
        n, s = by_dir[d]
        L.append(f"  {d}: {n} 文件, {s/1024/1024:.1f} MB")
    tot = sum(s for _, s in by_dir.values())
    L.append(f"  >> 孤儿可释放(含重复): {tot/1024/1024:.1f} MB")
    L.append(f"\n  同 sha 重复组(仅孤儿内): {len(dup_groups)} 组")
    for s, items in sorted(dup_groups.items(), key=lambda x: -len(x[1])):
        L.append(f"    sha={s} x{len(items)}: {items[0]} ...")

    # ---- C. opensplat _work 工作区 ----
    L.append(f"\n=== C. models/opensplat/_work_* 工作区 ===")
    work_root = os.path.join(MODELS, "opensplat")
    work_dirs = []
    if os.path.isdir(work_root):
        for name in os.listdir(work_root):
            fp = os.path.join(work_root, name)
            if os.path.isdir(fp) and name.startswith("_work"):
                # 关联 uid
                uid = None
                if "opensplat_" in name:
                    uid = "opensplat_" + name.split("opensplat_", 1)[1]
                protected = uid in active_uids
                sz = 0
                for a, b, c in os.walk(fp):
                    for f in c:
                        try: sz += os.path.getsize(os.path.join(a, f))
                        except: pass
                work_dirs.append((name, fp, sz, protected))
    for name, fp, sz, prot in sorted(work_dirs, key=lambda x: -x[2]):
        L.append(f"  {'[保护-活跃任务]' if prot else '[可清]'} {name}: {sz/1024/1024:.1f} MB")
    wk_tot = sum(s for _, _, s, p in work_dirs if not p)
    L.append(f"  >> _work 可清: {wk_tot/1024/1024:.1f} MB ({sum(1 for *_,p in work_dirs if not p)} 个)")

    # ---- B. uploads 过期 ----
    up_counts = defaultdict(lambda: [0, 0])
    up_list = []
    if not args.no_uploads:
        L.append(f"\n=== B. uploads/ 过期文件(> {args.retain_days} 天) ===")
        for dp, dn, fn in os.walk(UPLOADS):
            for f in fn:
                full = os.path.join(dp, f)
                try:
                    mtime = os.path.getmtime(full)
                    sz = os.path.getsize(full)
                except Exception:
                    continue
                age = (now - mtime) / 86400
                if age > args.retain_days:
                    rel = "uploads/" + os.path.relpath(full, UPLOADS).replace("\\", "/")
                    up_list.append((rel, full, sz, age))
                    d = rel.split("/")[1] if "/" in rel else "."
                    up_counts[d][0] += 1
                    up_counts[d][1] += sz
        for d in sorted(up_counts):
            n, s = up_counts[d]
            L.append(f"  {d}: {n} 文件, {s/1024/1024:.1f} MB")
        upt = sum(s for _, s in up_counts.values())
        L.append(f"  >> uploads 可清: {upt/1024/1024:.1f} MB (共 {len(up_list)} 文件)")

    # ---- 执行 ----
    if args.apply:
        L.append("\n=== 执行删除 ===")
        for rel, full, *_ in orphans:
            try:
                os.remove(full)
                L.append(f"  删模型孤儿: {rel}")
            except Exception as e:
                L.append(f"  失败 {rel}: {e}")
        for name, fp, sz, prot in work_dirs:
            if prot:
                continue
            import shutil
            try:
                shutil.rmtree(fp)
                L.append(f"  删_work: {name}")
            except Exception as e:
                L.append(f"  失败 {name}: {e}")
        if not args.no_uploads:
            for rel, full, sz, age in up_list:
                try:
                    os.remove(full)
                    L.append(f"  删uploads: {rel}")
                except Exception as e:
                    L.append(f"  失败 {rel}: {e}")
        L.append("删除完成。")
    else:
        L.append("\n[DRY-RUN] 未删除任何文件。加 --apply 执行删除。")

    out = "\n".join(L)
    with open(REPORT, "w", encoding="utf-8") as f:
        f.write(out)
    print(out)


if __name__ == "__main__":
    main()
