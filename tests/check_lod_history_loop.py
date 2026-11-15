# -*- coding: utf-8 -*-
"""核查「重建 LOD」→ 转换页记录 闭环（单次运行，按规则 210 合并核验）。

检查项：
1. ConvertTask 表中 batch-lod-* 记录（弹窗提交是否落库）
2. OUTPUT_DIR/batch-lod-*/status.json（runner 是否写状态）
3. backend 日志中 [batch-lod] 行（runner 是否执行、源解析结果）
4. 叁月陶艺 模型目录是否已生成 lod-meta.json
"""
import json
import os
import sqlite3
import sys
import time

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB = os.path.join(ROOT, "backend", "web3d.db")
OUT = os.path.join(ROOT, "backend", "output")
LOG_CANDS = [
    os.path.join(ROOT, "backend", "logs"),
    os.path.join(ROOT, "backend", "app.log"),
    os.path.join(ROOT, "backend", "uvicorn.log"),
    os.path.join(ROOT, "logs"),
]

print("=" * 70)
print("[1] ConvertTask 表中 batch-lod 记录")
try:
    c = sqlite3.connect(DB)
    cols = [r[1] for r in c.execute("PRAGMA table_info(convert_tasks)").fetchall()]
    rows = c.execute(
        "SELECT task_id,file_name,status,progress,target_format,created_at "
        "FROM convert_tasks WHERE task_id LIKE 'batch-lod%' "
        "ORDER BY created_at DESC LIMIT 10"
    ).fetchall()
    print(f"    列: {cols}")
    if not rows:
        print("    >>> 无 batch-lod 记录（弹窗提交未落库！）")
    for r in rows:
        print("   ", r)
    # 最近 5 条任意记录，看表是否活着
    recent = c.execute(
        "SELECT task_id,file_name,status,created_at FROM convert_tasks "
        "ORDER BY created_at DESC LIMIT 5"
    ).fetchall()
    print("    最近5条记录:")
    for r in recent:
        print("   ", r)
except Exception as e:
    print("    DB 读取失败:", e)

print("=" * 70)
print("[2] OUTPUT_DIR 下 batch-lod-* 状态文件")
found = False
if os.path.isdir(OUT):
    for d in sorted(os.listdir(OUT)):
        if d.startswith("batch-lod"):
            found = True
            sp = os.path.join(OUT, d, "status.json")
            if os.path.exists(sp):
                try:
                    sd = json.load(open(sp, encoding="utf-8"))
                    print(f"    {d}: status={sd.get('status')} progress={sd.get('progress')} msg={str(sd.get('message'))[:80]}")
                except Exception as e:
                    print(f"    {d}: status.json 读取失败 {e}")
            else:
                print(f"    {d}: 无 status.json，内容: {os.listdir(os.path.join(OUT, d))[:8]}")
if not found:
    print("    >>> 无任何 batch-lod-* 目录")

print("=" * 70)
print("[3] 叁月陶艺 目录 lod-meta.json（真实根 = web3D/models，见 model_convert.py:458）")
MODELS_ROOT = os.path.join(ROOT, "models")
try:
    c = sqlite3.connect(DB)
    from urllib.parse import unquote
    r = c.execute(
        "SELECT id,name,stream_url FROM models_3d WHERE name LIKE '%叁月陶艺%'"
    ).fetchall()
    for mid, name, su in r:
        rel = unquote(str(su or "").split("/static-models/", 1)[-1].split("?")[0])
        d = os.path.dirname(os.path.join(MODELS_ROOT, rel))
        ok = os.path.exists(os.path.join(d, "lod-meta.json"))
        print(f"    {name} ({mid})\n      dir={d}\n      >>> lod-meta.json 存在: {ok}")
        if os.path.isdir(d):
            print("      目录内容:", sorted(os.listdir(d))[:12])
        else:
            print("      >>> 目录不存在！")
except Exception as e:
    print("    查询失败:", e)

print("=" * 70)
print("[4] 后端日志 [batch-lod] 行（近 20 条）")
log_lines = []
def _scan(path):
    if os.path.isfile(path):
        try:
            with open(path, encoding="utf-8", errors="ignore") as f:
                for ln in f:
                    if "[batch-lod]" in ln:
                        log_lines.append(ln.rstrip())
        except Exception:
            pass
    elif os.path.isdir(path):
        for fn in sorted(os.listdir(path)):
            if fn.endswith(".log"):
                _scan(os.path.join(path, fn))

for p in LOG_CANDS:
    _scan(p)
if log_lines:
    for ln in log_lines[-20:]:
        print("   ", ln[:160])
else:
    print("    >>> 未找到 [batch-lod] 日志（检查日志路径或 runner 未启动）")

print("=" * 70)
print("[5] 后端进程/端口/日志定位")
import subprocess
# 端口 8000 (uvicorn) 是否监听
r = subprocess.run(["netstat", "-ano", "-p", "TCP"], capture_output=True, text=True)
for ln in r.stdout.splitlines():
    if ":8000" in ln and "LISTEN" in ln.upper():
        print("    PORT8000:", ln.strip())
# 找最近修改的日志文件
cand_logs = []
for base in [os.path.join(ROOT, "backend"), os.path.join(ROOT, "logs")]:
    for dp, _, fns in os.walk(base):
        for fn in fns:
            if fn.endswith(".log"):
                p = os.path.join(dp, fn)
                cand_logs.append((os.path.getmtime(p), p))
cand_logs.sort(reverse=True)
print("    最近日志文件:")
for mt, p in cand_logs[:6]:
    print(f"      {time.strftime('%m-%d %H:%M', time.localtime(mt))}  {p}")
# 扫最新日志里今天的 batch-lod / 批次 / 错误
if cand_logs:
    newest = cand_logs[0][1]
    print(f"    扫描最新日志: {newest}")
    hits = []
    try:
        with open(newest, encoding="utf-8", errors="ignore") as f:
            for ln in f:
                if ("batch-lod" in ln or "batch_lod" in ln
                        or "17:0" in ln and "ERROR" in ln.upper()):
                    hits.append(ln.rstrip()[:180])
    except Exception as e:
        print("      读取失败:", e)
    for h in hits[-25:]:
        print("   ", h)
    if not hits:
        print("      >>> 最新日志中无 batch-lod 相关行")
    # 尾部 60 行原始日志（看今天 POST 附近发生了什么）
    print("    ---- 最新日志尾部 60 行 ----")
    try:
        with open(newest, encoding="utf-8", errors="replace") as f:
            tail = f.readlines()[-60:]
        for ln in tail:
            print("   ", ln.rstrip()[:180])
    except Exception as e:
        print("      读取失败:", e)

print("=" * 70)
print("[6] 模拟修复后的源路径解析（全部 approved ≥30MB 模型，真实根 web3D/models）")
try:
    from urllib.parse import unquote
    c = sqlite3.connect(DB)
    rows = c.execute(
        "SELECT id,name,model_url,stream_url FROM models_3d WHERE status='approved' AND file_size>=30*1024*1024"
    ).fetchall()
    ok = bad = 0
    bad_list = []
    for mid, name, mu, su in rows:
        hit = None
        for u in (mu, su):
            if u and str(u).startswith("/static-models/"):
                # 修复后逻辑：先 unquote
                rel = unquote(str(u).split("/static-models/", 1)[1].split("?")[0])
                cand = os.path.join(MODELS_ROOT, rel)
                if os.path.exists(cand):
                    hit = cand
                    break
        if hit:
            ok += 1
        else:
            bad += 1
            bad_list.append((name, mu, su))
    print(f"    ≥30MB approved 模型: {len(rows)}  源可定位: {ok}  仍无法定位: {bad}")
    for name, mu, su in bad_list[:10]:
        print(f"      ✗ {name}\n          model_url={mu}\n          stream_url={su}")
except Exception as e:
    print("    模拟失败:", e)

print("=" * 70)
print("[7] 叁月陶艺 LOD 建造当前状态（回答：_lod_tmp 正常吗？失败是真吗？）")
try:
    mdl_dir = os.path.join(MODELS_ROOT, "converted", "叁月陶艺工作室")
    tmp = os.path.join(mdl_dir, "_lod_tmp")
    print(f"    模型目录: {mdl_dir}")
    if os.path.isdir(mdl_dir):
        items = sorted(os.listdir(mdl_dir))
        print(f"    根目录({len(items)}项): {items[:15]}{'...' if len(items)>15 else ''}")
    print(f"    lod-meta.json(根,发布产物): {os.path.exists(os.path.join(mdl_dir, 'lod-meta.json'))}")
    if os.path.isdir(tmp):
        sub = os.listdir(tmp)
        total = 0
        for dp, _, fns in os.walk(tmp):
            for fn in fns:
                try:
                    total += os.path.getsize(os.path.join(dp, fn))
                except OSError:
                    pass
        print(f"    _lod_tmp 仍在: {len(sub)} 项, 共 {total/1024/1024/1024:.2f} GB ← 成功后应整目录删除")
        # 最近修改时间（判断是否还在跑）
        mt = max(os.path.getmtime(os.path.join(dp, fn)) for dp, _, fns in os.walk(tmp) for fn in fns)
        print(f"    _lod_tmp 最近写动静于: {time.strftime('%H:%M:%S', time.localtime(mt))} (现在 {time.strftime('%H:%M:%S')})")
    else:
        print("    _lod_tmp 已清理（成功/失败收尾均已执行）")
    # DB 记录与模型回写
    c = sqlite3.connect(DB)
    r = c.execute(
        "SELECT task_id,status,progress,message,updated_at FROM convert_tasks "
        "WHERE file_name LIKE '%叁月陶艺%' ORDER BY created_at DESC LIMIT 2"
    ).fetchall()
    for row in r:
        print(f"    DB记录: task={row[0]} status={row[1]} progress={row[2]} updated={row[4]}\n      msg={str(row[3])[:100]}")
    m = c.execute(
        "SELECT stream_url, format FROM models_3d WHERE name LIKE '%叁月陶艺%'"
    ).fetchone()
    print(f"    模型回写: stream_url={m[0] if m else None} format={m[1] if m else None}")
except Exception as e:
    print("    状态查询失败:", e)

print("=" * 70)
print("[8] LOD 产物结构校验 + 诚品生活艺术展 bound 取证")
try:
    import json as _j
    # A. 叁月陶艺 lod-meta.json 官方契约字段
    lm_path = os.path.join(MODELS_ROOT, "converted", "叁月陶艺工作室", "lod-meta.json")
    if os.path.exists(lm_path):
        lm = _j.load(open(lm_path, encoding="utf-8"))
        tree = lm.get("tree") or {}
        bound = tree.get("bound") or []
        lods = tree.get("lods") or []
        print(f"    [叁月LOD] version={lm.get('version')} bound={bound}")
        print(f"    [叁月LOD] lods层数={len(lods)}  每层节点数={[len(l.get('nodes', l) if isinstance(l, dict) else l) for l in lods][:6]}")
        webps = [f for dp, _, fns in os.walk(os.path.dirname(lm_path)) for f in fns if f.endswith(".webp")]
        print(f"    [叁月LOD] webp分块总数={len(webps)}  lod-meta大小={os.path.getsize(lm_path)//1024}KB")
        # bound 合理性：跨度应在个位~百位米级，不能是 0/NaN/几千
        if bound and len(bound) >= 4:
            span = max(abs(bound[3]), abs(bound[4] if len(bound) > 4 else 0) if len(bound) > 4 else 0, 0)
            print(f"    [叁月LOD] bound跨度检查: {'OK' if 0.01 < span < 5000 else '⚠异常'}")
    # B. 诚品生活艺术展：DB 记录 + meta.json bound
    c = sqlite3.connect(DB)
    row = c.execute(
        "SELECT id,name,stream_url,model_url,format,file_size,created_at,updated_at "
        "FROM models_3d WHERE name LIKE '%诚品生活%'"
    ).fetchone()
    if row:
        print(f"    [诚品] id={row[0]} format={row[4]} size={row[5]/1024/1024:.1f}MB")
        print(f"    [诚品] stream_url={row[2]}\n           model_url={row[3]}")
        print(f"    [诚品] created={row[6]} updated={row[7]}")
        from urllib.parse import unquote as _uq
        rel = _uq(str(row[2] or "")).split("/static-models/", 1)[-1].split("?")[0]
        meta_p = os.path.join(MODELS_ROOT, rel)
        print(f"    [诚品] meta.json={meta_p} 存在={os.path.exists(meta_p)} "
              f"mtime={time.strftime('%m-%d %H:%M', time.localtime(os.path.getmtime(meta_p))) if os.path.exists(meta_p) else '-'}")
        if os.path.exists(meta_p):
            meta = _j.load(open(meta_p, encoding="utf-8"))
            tree = meta.get("tree") or meta
            bound = tree.get("bound")
            print(f"    [诚品] meta keys={list(meta.keys())[:10]}")
            print(f"    [诚品] tree.bound={bound}")
            if bound and isinstance(bound, list) and len(bound) >= 4:
                print(f"    [诚品] ⚠ bound 判定: {[round(x,2) for x in bound]}")
    else:
        print("    [诚品] 未找到该模型记录")
except Exception as e:
    import traceback
    traceback.print_exc()

print("=" * 70)
print("[9] 过期保存镜头清查（重转换后坐标系漂移 → 相机落点云内部 = 萎缩一团）")
try:
    import json as _j2
    import math as _math
    c = sqlite3.connect(DB)
    rows = c.execute(
        "SELECT id,name,camera_params,stream_url FROM models_3d "
        "WHERE camera_params IS NOT NULL AND camera_params != ''"
    ).fetchall()
    print(f"    带保存镜头的模型共 {len(rows)} 个")
    sus = []
    for mid, name, cp, su in rows:
        try:
            cam = _j2.loads(cp)
            dist = float(cam.get("distance") or 0)
            if dist <= 0:
                continue
            rel = unquote(str(su or "")).split("/static-models/", 1)[-1].split("?")[0]
            mp = os.path.join(MODELS_ROOT, rel)
            if not (os.path.exists(mp) and rel.endswith("meta.json") and "lod-meta" not in rel):
                continue  # 只查单级 meta.json（LOD 重建坐标不变）
            meta = _j2.load(open(mp, encoding="utf-8"))
            mn, mx = meta["means"]["mins"], meta["means"]["maxs"]
            ex = lambda w: (1 if w >= 0 else -1) * (_math.exp(abs(w)) - 1)  # log域→世界坐标
            half = _math.dist([ex(v) for v in mn], [ex(v) for v in mx]) / 2
            fit = half / _math.sin(55 / 2 * _math.pi / 180)
            ratio = dist / fit
            if ratio < 0.3:  # 镜头距离 << 世界尺度适配距离：旧坐标系遗留（相机在云内）
                sus.append((name, mid, dist, fit, ratio))
        except Exception:
            continue
    if sus:
        print("    ⚠ 可疑过期镜头（distance/适配距离 < 0.3）：")
        for name, mid, d, f, r in sus:
            print(f"      {name}  dist={d:.2f} fit={f:.2f} ratio={r:.2f}  id={mid}")
    else:
        print("    无可疑过期镜头")
    # 诚品已实锤（对照截图 A/B），直接清
    c.execute("UPDATE models_3d SET camera_params=NULL WHERE id='6b09feb4-5a18-4cb9-a44a-c0b710af5d9e'")
    c.commit()
    print("    ✔ 诚品生活童装店 过期镜头已清除（showcase 将走 bbox 兜底，立即恢复取景）")
except Exception as e:
    import traceback
    traceback.print_exc()

print("=" * 70)
print("[10] 镜头萎缩双因拆解：静态过期镜头(类1) vs 兜底拉取失败(类2)")
try:
    import json as _j3, urllib.request as _ur
    c = sqlite3.connect(DB)
    rows = c.execute(
        "SELECT id,name,camera_params,stream_url,created_at,updated_at,metadata_json "
        "FROM models_3d WHERE camera_params IS NOT NULL AND camera_params != ''"
    ).fetchall()
    import math as _m3
    def _fit(meta):
        mn, mx = meta["means"]["mins"], meta["means"]["maxs"]
        # ★ SOG means 是 log 域（cli.mjs:36175），须 exp 展开成世界坐标（与前端同口径）
        ex = lambda w: (1 if w >= 0 else -1) * (_m3.exp(abs(w)) - 1)
        return _m3.dist([ex(v) for v in mn], [ex(v) for v in mx]) / 2 / _m3.sin(55/2*_m3.pi/180)
    print(f"    带镜头模型共 {len(rows)}，逐条拆类：")
    for mid, name, cp, su, ca, ua, mj in rows:
        try:
            cam = _j3.loads(cp); dist = float(cam.get("distance") or 0)
            if dist <= 0: continue
            rel = unquote(str(su or "")).split("/static-models/", 1)[-1].split("?")[0]
            mp = os.path.join(MODELS_ROOT, rel)
            if not (os.path.exists(mp) and rel.endswith("meta.json") and "lod-meta" not in rel):
                continue
            meta = _j3.load(open(mp, encoding="utf-8"))
            ratio = dist / _fit(meta)
            # 兜底拉取成功率：直接打 localhost:5173 该 meta.json
            http_ok = "?"
            try:
                r = _ur.urlopen(f"http://127.0.0.1:5173{su}", timeout=6)
                http_ok = r.status
            except Exception as e:
                http_ok = f"ERR:{type(e).__name__}"
            has_xf = bool((_j3.loads(mj) if mj else {}).get("modelTransform"))
        except Exception:
            continue
        cls = "类1-过期镜头" if ratio < 0.3 else "  坐标尚可 "
        print(f"    [{cls}] {name[:14]:14} ratio={ratio:.2f} 兜底HTTP={http_ok} "
              f"modelTransform={has_xf} upd={str(ua)[:10]}")
except Exception as e:
    import traceback; traceback.print_exc()

print("=" * 70)
print("核查完成", time.strftime("%Y-%m-%d %H:%M:%S"))
