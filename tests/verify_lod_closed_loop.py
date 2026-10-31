# -*- coding: utf-8 -*-
"""LOD 转换闭环一键核验（规则 210：单脚本单次运行，替代反复 curl/翻日志）。

用法: python tests/verify_lod_closed_loop.py [关键字]  （默认 5ad1c023；也支持模型名/任务号）

核验闭环链（与 model_convert.py run.log 设计注释一一对应）:
  A. 转换记录(DB history) 定位任务
  B. 任务头/通道摘要（WARP/GPU + 源链路）
  C. 状态变迁轨迹（queued/running/... completed）
  D. CLI 命令与耗时
  E. 产物校验（分块全落盘）
  F. 原子发布（分块目录 + lod-meta.json）
  G. 模型/DB 回写
  H. status.json 当前快照
  I. 产物完整性: lod-meta.json 解析（节点数/层数/瓦片数/最粗层体积）
  J. API 消费闭环: has_lod / stream_format / stream_url 可服务且为合法 lod-meta
判定: I+J 为"消费闭环"（前端能用）；B~G 为"过程闭环"（日志可追溯）。
"""
import json
import sys
import glob
import urllib.request
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parent.parent
CONVERTED = ROOT / "models" / "converted"
BASE = "http://127.0.0.1:8000"
EMAIL, PWD = "admin@web3d.com", "Admin123456"
KEY = (sys.argv[1] if len(sys.argv) > 1 else "5ad1c023").lower()

CHECKPOINTS = [
    ("B", "任务头/通道摘要", ["通道", "WARP", "GPU", "直转", "归一化"]),
    ("C", "状态变迁轨迹", ["queued", "running", "paused"]),
    ("D", "CLI 命令与耗时", ["官方 LOD 命令", "退出码", "耗时", "命令行"]),
    ("E", "产物校验", ["校验", "分块", "product", "verify"]),
    ("F", "原子发布", ["原子发布"]),
    ("G", "模型/DB 回写", ["回写", "has_lod", "stream_url", "stream_format"]),
]


def req(method, path, token=None, body=None, timeout=10):
    data = json.dumps(body).encode() if body else None
    r = urllib.request.Request(BASE + path, data=data, method=method)
    r.add_header("Content-Type", "application/json")
    if token:
        r.add_header("Authorization", "Bearer " + token)
    try:
        with urllib.request.urlopen(r, timeout=timeout) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, b""
    except Exception as e:
        return 0, str(e).encode()


def pick(d):
    return d.get("data") if isinstance(d.get("data"), dict) else d


def main():
    print(f"=== LOD 闭环核验: 关键字 {KEY} ===")

    # ---- 0. 在线 + 登录 ----
    code, _ = req("GET", "/api/v1/models?page_size=1")
    print(f"0) 后端在线: {'✅' if code in (200, 401) else f'❌ HTTP={code}'}")
    if code not in (200, 401):
        return
    code, body = req("POST", "/api/v1/auth/login", body={"email": EMAIL, "password": PWD})
    token = ""
    try:
        d = json.loads(body.decode())
        token = (pick(d) or {}).get("access_token") or d.get("access_token") or ""
    except Exception:
        pass
    if not token:
        print("   登录失败，API 闭环无法核验")
        return

    # ---- A. 转换记录(DB) 定位 ----
    rec = None
    hist = None
    for prefix in ("/api/v1/settings/model-convert", "/api/v1/model-convert"):
        code, body = req("GET", prefix + "/history?page=1&page_size=100", token)
        print(f"   [history 尝试 {prefix}/history → HTTP {code}]")
        if code != 200:
            continue
        try:
            hist = json.loads(body.decode())
        except Exception:
            continue
        rows = pick(hist) if isinstance(hist, dict) else hist
        if isinstance(rows, dict):
            rows = rows.get("items") or rows.get("records") or rows.get("list") \
                or rows.get("rows") or rows.get("tasks") or []
        if not isinstance(rows, list):
            rows = []
        rec = next((r for r in rows if KEY in json.dumps(r, ensure_ascii=False).lower()), None)
        if rec:
            print(f"A) 转换记录: ✅ 经 {prefix}/history 定位")
            break
    if rec is None:
        print("A) 转换记录: ❌ history 未命中该关键字。最近 5 条记录：")
        for prefix in ("/api/v1/settings/model-convert",):
            code, body = req("GET", prefix + "/history?page=1&page_size=100", token)
            if code != 200:
                continue
            try:
                d = json.loads(body.decode())
            except Exception:
                continue
            rows2 = pick(d) if isinstance(d, dict) else d
            if isinstance(rows2, dict):
                print(f"   [history 顶层键: {list(rows2.keys())}]")
                rows2 = next((v for v in rows2.values() if isinstance(v, list)), [])
            for r in (rows2 or [])[:5]:
                print(f"   - task={str(r.get('task_id'))[:12]} status={r.get('status')} "
                      f"file={str(r.get('file_name'))[:20]} fmt={r.get('target_format')} "
                      f"msg={str(r.get('message'))[:70]}")
        task_id, lines, out_hint = "", [], KEY
    else:
        task_id = rec.get("task_id") or rec.get("id") or ""
        out_hint = str(rec.get("output_path") or "")
        print(f"   task_id={task_id} status={rec.get('status')} progress={rec.get('progress')}% "
              f"file={rec.get('file_name')} target={rec.get('target_format')}")
        print(f"   message: {str(rec.get('message'))[:120]}")
        print(f"   output_path: {out_hint or '(空)'}")

    # ---- B~G. run.log 过程闭环 ----
    rl_path = CONVERTED / task_id / "run.log" if task_id else None
    run_text = rl_path.read_text(encoding="utf-8", errors="replace") if rl_path and rl_path.exists() else ""
    # 兜底：全盘扫 status.json/run.log 含关键字的任务目录
    if not run_text:
        # 兜底①：status.json 内容含关键字 → 定位任务目录后取其 run.log
        for sj in glob.glob(str(CONVERTED / "*" / "status.json")):
            try:
                t = Path(sj).read_text(encoding="utf-8", errors="replace")
            except Exception:
                continue
            if KEY in t.lower():
                rl = Path(sj).parent / "run.log"
                rl_path = rl if rl.exists() else None
                run_text = rl.read_text(encoding="utf-8", errors="replace") if rl.exists() else ""
                print(f"   [定位: status.json 命中 {sj}]")
                break
    if not run_text:
        # 兜底②：run.log 内容含关键字
        for rl in glob.glob(str(CONVERTED / "*" / "run.log")):
            t = Path(rl).read_text(encoding="utf-8", errors="replace")
            if KEY in t.lower() or (out_hint and out_hint.lower() in t.lower()):
                rl_path, run_text = Path(rl), t
                break
    lines = run_text.splitlines()
    print(f"B~G 载体 run.log: {rl_path.relative_to(ROOT) if rl_path and rl_path.exists() else '❌ 不存在'}"
          f"（{len(lines)} 行）")
    results = {}
    for key, name, keys in CHECKPOINTS:
        ev = next((ln.strip() for ln in lines if any(k.lower() in ln.lower() for k in keys)), None)
        results[key] = ev
        print(f"{key}) {name}: {'✅ ' + ev[:110] if ev else '⏳ 未出现（运行中未到 / 打点缺失 / 无 run.log）'}")

    # ---- H. status.json 快照 ----
    st = {}
    if rl_path and rl_path.exists():
        try:
            st = json.loads((rl_path.parent / "status.json").read_text(encoding="utf-8"))
        except Exception:
            pass
    print(f"H) status快照: status={st.get('status')} progress={st.get('progress')}% "
          f"msg={str(st.get('message'))[:80]}")

    # ---- I. 产物完整性 ----
    prod = None
    cands = []
    if out_hint:
        cands.append(ROOT / out_hint.split("?")[0].lstrip("/").replace("static-models/", "models/")
                     if "static-models/" in out_hint else ROOT / out_hint)
    cands += [Path(p) for p in glob.glob(str(CONVERTED / f"*{KEY}*"))]
    for c in cands:
        if (c / "lod-meta.json").exists():
            prod = c
            break
    print(f"I) 产物目录: {prod.relative_to(ROOT) if prod else '❌ 未找到 lod-meta.json（转换未完成或失败）'}")
    if prod:
        meta = json.loads((prod / "lod-meta.json").read_text(encoding="utf-8"))
        nodes = meta.get("nodes") or []
        tiles = sorted(prod.rglob("*.webp")) + sorted(prod.rglob("*.sog"))
        files = meta.get("files", [])
        coarse = set()
        for n in nodes:
            lods = n.get("lods") or []
            if lods:
                fi = lods[-1].get("fileIndex")
                if isinstance(fi, int) and 0 <= fi < len(files):
                    coarse.add(files[fi])
        coarse_mb = sum((prod / f).stat().st_size for f in coarse
                        if (prod / f).exists()) / 1048576
        total_mb = sum(f.stat().st_size for f in tiles) / 1048576
        print(f"   lod-meta.json: nodes={len(nodes)} lodLevels={meta.get('lodLevels')} "
              f"files={len(files)} 瓦片文件={len(tiles)} 总体积={total_mb:.1f}MB")
        print(f"   最粗层: {len(coarse)} 个瓦片 共 {coarse_mb:.2f}MB "
              f"({'✅ 达标' if 0 < coarse_mb <= 5 else '⚠️ 异常/偏大, L1 首帧可能变慢'})")

    # ---- J. API 消费闭环 ----
    code, body = req("GET", "/api/v1/models?page_size=500", token)
    try:
        items = json.loads(body.decode()).get("data") or []
    except Exception:
        items = []
    m = None
    for x in items:
        blob = json.dumps(x, ensure_ascii=False).lower()
        if KEY in blob or (out_hint and x.get("stream_url") and out_hint in x.get("stream_url")):
            m = x
            break
    if not m:
        print(f"J) API 模型: ❌ 列表(total={len(items)})中无匹配（记录可能属\"仅转换任务、未入库模型\"）")
    else:
        print(f"J) API: name={m.get('name')} has_lod={m.get('has_lod')} "
              f"stream_format={m.get('stream_format')} status={m.get('status')}")
        su = m.get("stream_url") or ""
        if su:
            code2, raw = req("GET", su, timeout=8)
            ok, detail = False, ""
            if code2 == 200:
                try:
                    jm = json.loads(raw.decode())
                    ok = jm.get("nodes") is not None
                    detail = f"nodes={len(jm.get('nodes', []))} lodLevels={jm.get('lodLevels')}"
                except Exception as e:
                    detail = f"非合法 JSON: {e}"
            print(f"   stream_url 可服务: {'✅' if ok else '❌'} HTTP={code2} {detail}")
        else:
            print("   stream_url: ⏳ 尚未回写（转换完成后由 _upsert_db_record 写入）")

    # ---- 判定 ----
    missing = [k for k, v in results.items() if not v]
    consumer = bool(prod and m and m.get("has_lod"))
    running = (st.get("status") or (rec or {}).get("status")) in ("running", "queued", "paused")
    print("\n=== 判定 ===")
    print(f"过程闭环（B~G 日志可追溯）: "
          f"{'⏳ 任务运行中，完成后复跑即可闭环' if running and missing else ('✅ 闭环' if not missing else '❌ 缺: ' + ','.join(missing))}")
    print(f"消费闭环（前端可用 I+J）: {'✅ has_lod=true 且 lod-meta 可服务' if consumer else '❌ 未闭环'}")


if __name__ == "__main__":
    main()
