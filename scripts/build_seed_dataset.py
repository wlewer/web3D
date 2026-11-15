#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
构建生产环境「初始化数据集」：
  从开发态挑选 30+ 个 <=50MB 的模型(跨 ply/spz/glb/splat/sog/gltf/streaming 格式)
  + 对应海报(<=50MB)，复制进 release-offline/backend/models 与 static/covers，
  并生成过滤后的种子 DB，仅保留 34 精选模型，且按白名单清理开发态专属/含密钥的表
  （users / api_key_configs / llm_model_configs 等），保证客户库干净、不泄漏开发数据。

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
# 开发侧种子库：build-offline.bat 读取此文件打包给客户，是「唯一可信源」
DEV_SEED_DB = os.path.join(ROOT, "backend", "seed", "web3d.db")

LIM = 50 * 1024 * 1024  # 50MB
TARGET = 34

# 每格式软上限(优先带海报)
QUOTA = {"ply": 5, "spz": 7, "glb": 13, "sog": 3, "splat": 1, "gltf": 1, "streaming": 3, "stl": 1}

# ---------------------------------------------------------------------------
# 种子库白名单：决定哪些表/行随 34 精选模型一起交付给客户
# 设计原则（安全优先，绝不泄漏开发数据）：
#   KEEP        : 整表保留（与模型无关的基础/渲染/导航配置，客户应继承）
#   FILTER      : 仅保留引用 34 精选模型的行（models_3d 及其依赖表）
#   CLEAR       : 清空（开发态专属 / 含密钥 / 应由后端首次启动自建）
#   未列入白名单的表 → 默认 CLEAR（宁可丢失无害的开发配置，绝不泄漏开发数据）
# 说明：表结构由后端 SQLAlchemy/Alembic 迁移自动建（完整），此处只管控「数据」。
# ---------------------------------------------------------------------------
KEEP_TABLES = {
    "alembic_version",                      # 迁移版本标记
    "render_engines", "render_strategy", "render_config_snapshots",  # 渲染配置（关键）
    "official_repos", "schema_dict",        # 官方仓库 / 表结构字典（无害）
    "registered_components", "template_slots", "template_versions",  # 组件/模板注册
    "scene_templates",                      # 场景模板
    "nav_menus", "nav_menu_settings", "nav_menu_versions",           # 导航配置
    "website_templates", "pages", "page_versions",                   # 站点示例内容
    "tenants", "tenant_configs", "tenant_engine_policy",             # 多租户配置
}
FILTER_TABLES = {
    "models_3d",                            # 仅留 34 精选
    "model_annotations", "model_assets", "model_likes",  # 按 model_id 跟随 34 精选
}
CLEAR_TABLES = {
    "users", "user_settings", "user_quotas",                # 开发账号/用户配置（后端自建 admin）
    "api_key_configs", "llm_model_configs",                 # ★ 含密钥/Key，必须清空 ★
    "audit_logs", "convert_tasks", "supersplat_tasks", "opensplat_tasks",  # 开发态任务/日志
    "homepage_settings", "gallery_layout_settings",         # 清空避免悬空模型推荐位
    "sqlite_sequence",                                      # 重置自增计数器
}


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


def _table_exists(c, name):
    return c.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name=?", (name,)
    ).fetchone() is not None


def _has_column(c, tbl, col):
    rows = c.execute(f"PRAGMA table_info({tbl})").fetchall()
    return any(r[1] == col for r in rows)


def build_seed_db(picked_ids):
    # 先写开发侧单一可信源
    os.makedirs(os.path.dirname(DEV_SEED_DB), exist_ok=True)
    shutil.copy2(DEV_DB, DEV_SEED_DB)
    c = sqlite3.connect(DEV_SEED_DB)
    c.execute("PRAGMA foreign_keys=OFF")
    ph = ",".join("?" * len(picked_ids))

    # 1) FILTER 档：保留 34 精选相关行
    for tbl in FILTER_TABLES:
        if not _table_exists(c, tbl):
            continue
        if tbl == "models_3d":
            c.execute(f"DELETE FROM models_3d WHERE id NOT IN ({ph})", picked_ids)
        elif _has_column(c, tbl, "model_id"):
            c.execute(f"DELETE FROM {tbl} WHERE model_id NOT IN ({ph})", picked_ids)
        else:
            # 依赖表无 model_id 列则整表清空，避免悬空引用
            c.execute(f"DELETE FROM {tbl}")

    # 2) 其余所有表：KEEP 保留 / CLEAR 清空 / 未列出 默认清空（防泄漏）
    all_tables = [r[0] for r in c.execute(
        "SELECT name FROM sqlite_master WHERE type='table'").fetchall()]
    cleared_unknown = []
    for tbl in all_tables:
        if tbl in FILTER_TABLES:
            continue
        if tbl in KEEP_TABLES:
            continue  # 整表保留
        # CLEAR 或未列入白名单 → 清空
        c.execute(f"DELETE FROM {tbl}")
        if tbl not in CLEAR_TABLES:
            cleared_unknown.append(tbl)

    c.commit()
    n = c.execute("SELECT COUNT(*) FROM models_3d").fetchone()[0]
    c.close()
    if cleared_unknown:
        print(f"  [WARN] 未列入白名单已清空: {', '.join(sorted(cleared_unknown))}")
    # 同步到交付侧（本地测试 web3d 套件直接读此文件，避免两侧分叉）
    shutil.copy2(DEV_SEED_DB, SEED_DB)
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
    print(f"种子 DB 模型数: {n_seed} -> {DEV_SEED_DB}")
    print(f"已同步交付侧: {SEED_DB}")


if __name__ == "__main__":
    main()
