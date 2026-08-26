#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
构建生产环境「初始化数据集」：
  从开发态挑选 30+ 个 <=50MB 的模型(跨 ply/spz/glb/splat/sog/gltf/streaming 格式)
  + 对应海报(<=50MB)，复制进 release-offline/backend/models 与 static/covers，
  并生成过滤后的种子 DB(release-offline/backend/seed/web3d.db)，仅保留已选模型，保证无断链。

设计(零风险)：
  - 只读开发态 web3d.db / web3D/models / backend/static/covers
  - 只写 release-offline/backend/{models,static/covers,seed/web3d.db}
  - 运行前清空 models/* 与 static/covers/* 旧杂项，重建为规整精选集
  - 不触碰开发态任何文件

用法：
  python scripts/build_seed_dataset.py --dry-run   # 仅打印方案
  python scripts/build_seed_dataset.py             # 执行
"""
import os, sys, shutil, sqlite3, argparse, urllib.parse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # web3D/
DEV_DB = os.path.join(ROOT, "backend", "web3d.db")
DEV_MODELS = os.path.join(ROOT, "models")
DEV_COVERS = os.path.join(ROOT, "backend", "static", "covers")

REL = os.path.join(ROOT, "release-offline", "backend")
OUT_MODELS = os.path.join(REL, "models")
OUT_COVERS = os.path.join(REL, "static", "covers")
SEED_DB = os.path.join(REL, "seed", "web3d.db")

LIM = 50 * 1024 * 1024  # 50MB
TARGET = 34

# 每格式软上限(优先带海报)
QUOTA = {"ply": 5, "spz": 7, "glb": 13, "sog": 3, "splat": 1, "gltf": 1, "streaming": 3, "stl": 1}


def model_src(rel):
    return os.path.join(DEV_MODELS, rel)


def poster_src(url):
    if not url:
        return None
    path = urllib.parse.urlparse(url).path
    fn = os.path.basename(path)
    return os.path.join(DEV_COVERS, fn) if fn else None


def gather_candidates():
    c = sqlite3.connect(DEV_DB)
    rows = c.execute(
        "SELECT id, name, format, model_url, thumbnail_url FROM models_3d").fetchall()
    c.close()
    cands = []
    for mid, name, fmt, murl, turl in rows:
        if not murl or not murl.startswith("/static-models/"):
            continue
        rel = urllib.parse.unquote(urllib.parse.urlparse(murl).path.replace("/static-models/", "", 1))
        src = model_src(rel)
        if not os.path.exists(src):
            continue
        msize = os.path.getsize(src)
        if msize > LIM:
            continue
        # 流式(streaming)需整目录(含 webp)，检查目录总大小
        is_stream = (fmt == "streaming") or (os.path.splitext(src)[1].lower() == ".json"
                                             and os.path.exists(os.path.splitext(src)[0] + ".webp"))
        if is_stream:
            d = os.path.dirname(src)
            dsize = sum(os.path.getsize(os.path.join(dp, f))
                        for dp, _, fs in os.walk(d) for f in fs)
            if dsize > LIM:
                continue
        # 海报
        has_poster = False
        psize = 0
        if turl:
            ps = poster_src(turl)
            if ps and os.path.exists(ps):
                psize = os.path.getsize(ps)
                if psize <= LIM:
                    has_poster = True
        cands.append({
            "id": mid, "name": name, "fmt": fmt, "rel": rel, "src": src,
            "msize": msize, "turl": turl, "has_poster": has_poster, "psize": psize,
            "is_stream": is_stream,
        })
    return cands


def select(cands):
    by_fmt = {}
    for x in cands:
        by_fmt.setdefault(x["fmt"], []).append(x)
    for f in by_fmt:
        by_fmt[f].sort(key=lambda x: (not x["has_poster"], x["msize"]))
    picked = []
    # 第一轮：按配额取(优先带海报)
    for f, q in QUOTA.items():
        if f in by_fmt:
            picked.extend(by_fmt[f][:q])
            by_fmt[f] = by_fmt[f][q:]
    # 第二轮：补足到 TARGET
    if len(picked) < TARGET:
        rest = []
        for f in by_fmt:
            rest.extend(by_fmt[f])
        rest.sort(key=lambda x: (not x["has_poster"], x["msize"]))
        for x in rest:
            if len(picked) >= TARGET:
                break
            picked.append(x)
    return picked


def copy_model(x, stats):
    dst = os.path.join(OUT_MODELS, x["rel"])
    if x["is_stream"]:
        d = os.path.dirname(x["src"])
        dd = os.path.dirname(dst)
        if os.path.exists(dd):
            shutil.rmtree(dd)
        shutil.copytree(d, dd)
        stats["dirs"] += 1
    else:
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copy2(x["src"], dst)
        stats["files"] += 1


def build_seed_db(picked_ids):
    shutil.copy2(DEV_DB, SEED_DB)
    c = sqlite3.connect(SEED_DB)
    ph = ",".join("?" * len(picked_ids))
    # 先删依赖行，避免 FK 冲突
    for tbl in ("model_annotations", "opensplat_tasks", "convert_tasks"):
        try:
            c.execute(f"DELETE FROM {tbl} WHERE model_id NOT IN ({ph})", picked_ids)
        except sqlite3.OperationalError:
            pass
    c.execute(f"DELETE FROM models_3d WHERE id NOT IN ({ph})", picked_ids)
    c.commit()
    n = c.execute("SELECT COUNT(*) FROM models_3d").fetchone()[0]
    c.close()
    return n


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    cands = gather_candidates()
    picked = select(cands)

    print(f"候选(模型<=50MB且文件存在): {len(cands)}  | 精选: {len(picked)}")
    print("\n=== 精选方案(按格式) ===")
    fmt_count = {}
    tot_mb = 0.0
    for x in picked:
        fmt_count[x["fmt"]] = fmt_count.get(x["fmt"], 0) + 1
        tot_mb += x["msize"] / 1024 / 1024
        poster = "有海报" if x["has_poster"] else "无海报"
        print(f"  [{x['fmt']:9}] {x['name'][:24]:24} | {x['msize']/1024/1024:6.2f}MB | {poster} | {x['rel'][:50]}")
    print(f"\n格式分布: {fmt_count}")
    print(f"模型总体积(估): {tot_mb:.1f}MB")
    post_n = sum(1 for x in picked if x["has_poster"])
    print(f"带海报: {post_n}/{len(picked)}")

    if args.dry_run:
        print("\n[DRY-RUN] 未做任何写入。")
        return

    # 清空旧的杂项，重建规整精选集
    for d in (OUT_MODELS, OUT_COVERS):
        if os.path.exists(d):
            shutil.rmtree(d)
        os.makedirs(d)
    os.makedirs(os.path.dirname(SEED_DB), exist_ok=True)

    stats = {"files": 0, "dirs": 0}
    for x in picked:
        copy_model(x, stats)
        if x["has_poster"]:
            ps = poster_src(x["turl"])
            if ps:
                shutil.copy2(ps, os.path.join(OUT_COVERS, os.path.basename(ps)))
    n_seed = build_seed_db([x["id"] for x in picked])

    print(f"\n=== 完成 ===")
    print(f"复制模型文件: {stats['files']} 个, 流式目录: {stats['dirs']} 个")
    print(f"复制海报: {post_n} 张 -> {OUT_COVERS}")
    print(f"种子 DB 模型数: {n_seed} -> {SEED_DB}")


if __name__ == "__main__":
    main()
