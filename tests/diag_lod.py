#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
LOD 转换一键体检脚本（替代逐条日志分析）。

功能：
  1. 后端在线探活（401/200 均视为在线，冷启动重试）
  2. 自动取最近一条 sog-lod 任务，打印状态/进度/消息
  3. 抓取 splat-transform 子进程命令行，识别 GPU 模式（-g 0 / -g 1 硬件 vs -g cpu 即 WARP 陷阱）
  4. 对产品目录做 60s 前后两次快照，判断是否真在写产物（识别静默卡死）
  5. 综合判定 + 建议动作

用法：
  python tests/diag_lod.py            # 自动选最近一条 sog-lod 任务
  python tests/diag_lod.py <task_id>  # 指定任务
  python tests/diag_lod.py --no-grow  # 不等待 60s 增长快照（快速）
依赖：仅标准库。
"""
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request

BASE = "http://127.0.0.1:8000"
PROJ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
AUTH = {"email": "admin@web3d.com", "password": "Admin123456"}


def req(method, path, token=None, body=None):
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(BASE + path, data=data, method=method)
    r.add_header("Content-Type", "application/json")
    if token:
        r.add_header("Authorization", "Bearer " + token)
    try:
        with urllib.request.urlopen(r, timeout=10) as resp:
            return resp.status, json.loads(resp.read().decode())
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read().decode())
        except Exception:
            return e.code, {}
    except Exception as e:
        return 0, {"_err": str(e)}


def login():
    code, data = req("POST", "/api/v1/auth/login", body=AUTH)
    if code == 200:
        return data.get("data", {}).get("access_token", "")
    print("  [登录失败] HTTP=%s -> %s" % (code, str(data)[:80]))
    return ""


def gpu_mode_from_cmdline(cmd):
    """从 splat-transform 命令行解析 -g 参数，返回 'cpu' / '0' / '1' / None"""
    if not cmd:
        return None
    toks = cmd.split()
    for i, t in enumerate(toks):
        if t == "-g" and i + 1 < len(toks):
            return toks[i + 1]
    return None


def find_splat_procs():
    try:
        r = subprocess.run(
            ["wmic", "process", "where", "name='node.exe'", "get",
             "ProcessId,CommandLine", "/format:list"],
            capture_output=True, text=True, timeout=25,
        )
    except Exception as e:
        return [], "wmic 失败: %s" % str(e)[:80]
    procs = []
    for blk in r.stdout.split("\r\n\r\n"):
        if "cli.mjs" in blk or "splat-transform" in blk:
            pid, cmd = None, ""
            for line in blk.strip().splitlines():
                if line.startswith("ProcessId="):
                    pid = line.split("=", 1)[1].strip()
                if line.startswith("CommandLine="):
                    cmd = line.split("=", 1)[1].strip()
            if pid:
                procs.append((pid, cmd))
    return procs, ""


def snap_dir(tid):
    base = os.path.join(PROJ, "models", "converted", tid)
    if not os.path.exists(base):
        return {}
    out = {}
    for d, _, fs in os.walk(base):
        sz = sum(os.path.getsize(os.path.join(d, f)) for f in fs)
        out[d] = (len(fs), sz)
    return out


def short(d, tid):
    return d.replace(os.path.join(PROJ, "models", "converted", str(tid)), ".")


def check_env_files():
    root_env = os.path.join(PROJ, ".env")
    be_env = os.path.join(PROJ, "backend", ".env")
    root_val = None
    be_val = None
    for path, store in ((root_env, "root"), (be_env, "backend")):
        if os.path.exists(path):
            with open(path, encoding="utf-8") as f:
                for line in f:
                    if line.strip().startswith("SPLAT_GPU="):
                        v = line.strip().split("=", 1)[1].strip()
                        if store == "root":
                            root_val = v
                        else:
                            be_val = v
    # 后端从启动目录向上找第一个 .env；项目根目录启动则加载 root/.env
    loaded = "root" if os.path.exists(root_env) else ("backend" if os.path.exists(be_env) else "无")
    loaded_val = root_val if loaded == "root" else be_val
    warn = ""
    if loaded_val not in ("0", "1"):
        warn = ("  [!] 实际加载的 %s/.env 未设 SPLAT_GPU=0 → 大概率走 WARP(cpu) 陷阱!" % loaded)
    return loaded, loaded_val, root_val, be_val, warn


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass

    args = sys.argv[1:]
    explicit_tid = None
    wait_grow = True
    for a in args:
        if a == "--no-grow":
            wait_grow = False
        elif not a.startswith("-"):
            explicit_tid = a

    print("=" * 64)
    print("LOD 转换一键体检  %s" % time.strftime("%Y-%m-%d %H:%M:%S"))
    print("=" * 64)

    # 1. 在线
    code = 0
    for _ in range(3):
        code, _ = req("GET", "/api/v1/models?page_size=1")
        if code in (200, 401):
            break
        time.sleep(2)
    print("1) 后端在线: %s" % ("OK (HTTP=%s)" % code if code in (200, 401) else "FAIL (HTTP=%s)" % code))
    if code not in (200, 401):
        print("   后端没起来，先重启后端再跑本脚本。")
        return

    # 2. 选任务
    tok = login()
    if not tok:
        return
    _, hist = req("GET", "/api/v1/settings/model-convert/history?page=1&page_size=5", tok)
    items = hist if isinstance(hist, list) else []
    tid = explicit_tid
    if not tid:
        candidates = [it.get("id") for it in items if it.get("target_format") == "sog-lod"]
        # 列表里的 running 可能是僵尸记录（进程已被杀但列表状态未刷新），
        # 必须向状态端点二次确认后才优先选中
        for c in candidates:
            _, cst = req("GET", "/api/v1/settings/model-convert/status/%s" % c)
            if cst.get("status") in ("running", "pending", "queued"):
                tid = c
                break
        if not tid and candidates:
            tid = candidates[0]
    print("2) 最近 sog-lod 任务:")
    for it in items[:5]:
        if it.get("target_format") == "sog-lod":
            mark = ">>" if it.get("id") == tid else "  "
            print("   %s %s | %s | %s%% | %s" % (
                mark, it.get("file_name"), it.get("status"),
                it.get("progress"), str(it.get("message"))[:40]))
    if not tid:
        print("   未发现 sog-lod 任务。")
        return

    _, st = req("GET", "/api/v1/settings/model-convert/status/%s" % tid)
    print("   选中: %s" % tid)
    print("   状态: %s | 进度: %s%%" % (st.get("status"), st.get("progress")))
    print("   消息: %s" % str(st.get("message"))[:120])

    # 3. 子进程 GPU 模式
    procs, err = find_splat_procs()
    print("3) splat-transform 子进程: %d 个" % len(procs))
    for pid, cmd in procs:
        g = gpu_mode_from_cmdline(cmd)
        flag = "   <- WARP 陷阱(CPU)! 注定超时" if g == "cpu" else ("   <- 硬件 GPU 编码 OK" if g in ("0", "1") else "")
        print("   pid %s  -g=%s%s" % (pid, g, flag))
        if len(cmd) > 200:
            cmd = cmd[:200] + "..."
        print("      %s" % cmd)
    if err:
        print("   %s" % err)

    # 4. 产物增长
    print("4) 产品目录增长:")
    a = snap_dir(tid)
    if not a:
        print("   [目录不存在] models/converted/%s 尚未创建（任务刚提交）" % tid)
    else:
        if wait_grow:
            print("   等待 60s 后比对...")
            time.sleep(60)
        b = snap_dir(tid)
        grew = False
        for d in sorted(set(a) | set(b)):
            n1, s1 = a.get(d, (0, 0))
            n2, s2 = b.get(d, (0, 0))
            if (n2, s2) > (n1, s1):
                grew = True
            mark = "++" if (n2, s2) > (n1, s1) else ("==" if (n1, s1) == (n2, s2) else "--")
            print("   %s %s  文件 %d->%d  体积 %.1f->%.1fMB" % (
                mark, short(d, tid), n1, n2, s1 / 1e6, s2 / 1e6))
        if wait_grow and st.get("status") == "running" and not grew:
            print("   [!] running 但产物 60s 无增长 → 静默卡死/假死")

    # 5. env 文件
    print("5) env 文件检查:")
    loaded, loaded_val, root_val, be_val, warn = check_env_files()
    print("   加载源: %s/.env  SPLAT_GPU=%s" % (loaded, loaded_val))
    print("   root/.env SPLAT_GPU=%s | backend/.env SPLAT_GPU=%s" % (root_val, be_val))
    if warn:
        print(warn)

    # 6. 综合判定
    print("=" * 64)
    print("综合判定:")
    s = st.get("status")
    gpus = [gpu_mode_from_cmdline(c) for _, c in procs]
    if s == "completed":
        print("  [OK] 转换完成。可在 showcase 用该模型验证 octree 渲染。")
    elif s == "failed":
        print("  [FAIL] 任务失败：%s" % str(st.get("message"))[:120])
        if "splat-transform" in str(st.get("message")) and "cpu" in str(st.get("message")).lower():
            print("        → 子进程走了 WARP。检查上面 env 文件 SPLAT_GPU 是否到位。")
    elif s == "running":
        if "cpu" in gpus:
            print("  [WARP 陷阱] 子进程 -g cpu！会撞 1800s 超时。")
            print("       动作：杀掉该 pid，确认 root/.env 含 SPLAT_GPU=0，重启后端后重提。")
        elif any(g in ("0", "1") for g in gpus):
            print("  [GPU 编码中] 子进程 -g %s，硬件加速。监控 60s 增长是否正常。" % (
                [g for g in gpus if g in ("0", "1")][0]))
            if wait_grow and not grew:
                print("  [!] 但产物无增长 → 仍可能卡在 D3D 初始化，留意。")
        else:
            print("  [运行中] 未见活跃子进程（可能刚提交/排队/或被串行锁占用）。")
    else:
        print("  [状态] %s" % s)
    print("=" * 64)


if __name__ == "__main__":
    main()
