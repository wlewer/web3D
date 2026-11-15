"""
一次性验证：LOD 转换状态闭环（2026-10-18 convert_tasks.model_id 改造）

链路：上传自动/行内/批量三条 LOD 建造路径 → ConvertTask(model_id) →
      模型列表 API 聚合 lod_task → 前端「流式渲染」列展示「转换中/失败」。

本脚本单次运行验证：
  1. admin 登录 → GET /api/v1/models：每条记录必须带 lod_task 字段（schema 已接线）
  2. 直写一条 running 测试任务（model_id=首个模型）→ 列表必须回该模型 lod_task=running/42%
  3. 删除测试任务 → 列表必须回 lod_task=null（聚合无残留）
用法：python tests/verify_lod_status.py
"""

import json
import sqlite3
import sys
import uuid
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.error import URLError, HTTPError

BASE = "http://127.0.0.1:8000"
DB = Path(__file__).resolve().parents[1] / "backend" / "web3d.db"
TEST_TASK_ID = f"verify-lod-status-{uuid.uuid4().hex[:8]}"


def _post(path, body, token=None):
    req = Request(
        BASE + path,
        data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json", **({"Authorization": f"Bearer {token}"} if token else {})},
        method="POST",
    )
    with urlopen(req, timeout=15) as r:
        return json.loads(r.read().decode())


def _get(path, token):
    req = Request(BASE + path, headers={"Authorization": f"Bearer {token}"})
    with urlopen(req, timeout=15) as r:
        return json.loads(r.read().decode())


def _find_token(obj):
    if isinstance(obj, dict):
        for k, v in obj.items():
            if k in ("access_token", "token") and isinstance(v, str):
                return v
            if k in ("data", "result") and isinstance(v, (dict, list)):
                t = _find_token(v)
                if t:
                    return t
    elif isinstance(obj, list):
        for it in obj:
            t = _find_token(it)
            if t:
                return t
    return None


def main():
    fails = []

    # 1. 登录
    try:
        login = _post("/api/v1/auth/login", {"username": "admin", "password": "Admin123456"})
        token = _find_token(login)
        if not token:
            print(f"[FAIL] 登录响应无 token: {json.dumps(login, ensure_ascii=False)[:200]}")
            return 1
        print("[1] admin 登录 OK")
    except (URLError, HTTPError) as e:
        print(f"[FAIL] 登录失败（后端未起?）: {e}")
        return 1

    # 2. 列表字段接线
    try:
        lst = _get("/api/v1/models?page=1&page_size=10", token)
        items = lst.get("data") or lst.get("items") or []
        if not items:
            print("[FAIL] 模型列表为空，无法验证")
            return 1
        missing = [it.get("id") for it in items if "lod_task" not in it]
        if missing:
            fails.append(f"lod_task 字段缺失: {missing[:3]}")
        else:
            print(f"[2] 列表 {len(items)} 条全部带 lod_task 字段 OK（当前值: "
                  f"{[('有' if it.get('lod_task') else '无') for it in items[:5]]}）")
        target = items[0]
        mid = target["id"]
        print(f"    验证目标模型: {target.get('name')} ({mid[:8]}…) format={target.get('format')} "
              f"hasStreaming={target.get('hasStreaming')} hasLod={target.get('hasLod')}")
    except (URLError, HTTPError) as e:
        print(f"[FAIL] 列表请求失败: {e}")
        return 1

    # 3. 注入 running 测试任务
    conn = sqlite3.connect(str(DB))
    cur = conn.cursor()
    try:
        cur.execute(
            "INSERT INTO convert_tasks (id, task_id, file_name, source_format, target_format, "
            "status, progress, message, model_id) VALUES (?,?,?,?,?,?,?,?,?)",
            (TEST_TASK_ID, TEST_TASK_ID, "verify_status_test.sog", "sog", "lod-sog",
             "running", 42, "验证用测试任务（running 42%）", mid),
        )
        conn.commit()
        print(f"[3] 已注入测试任务 {TEST_TASK_ID}（model_id={mid[:8]}…, running/42%）")
    except sqlite3.Error as e:
        print(f"[FAIL] 测试任务注入失败: {e}")
        conn.close()
        return 1
    finally:
        conn.close()

    try:
        lst2 = _get("/api/v1/models?page=1&page_size=10", token)
        it2 = next((x for x in (lst2.get("data") or []) if x.get("id") == mid), None)
        lt = (it2 or {}).get("lod_task")
        if lt and lt.get("status") == "running" and lt.get("progress") == 42:
            print(f"[4] 聚合生效：lod_task = {json.dumps(lt, ensure_ascii=False)} OK")
        else:
            fails.append(f"聚合未生效，期望 running/42，实得: {json.dumps(lt, ensure_ascii=False)}")
    except (URLError, HTTPError) as e:
        fails.append(f"注入后列表请求失败: {e}")

    # 5. 清理 + 复验
    conn = sqlite3.connect(str(DB))
    conn.execute("DELETE FROM convert_tasks WHERE task_id = ?", (TEST_TASK_ID,))
    conn.commit()
    conn.close()
    print("[5] 测试任务已删除")
    try:
        lst3 = _get("/api/v1/models?page=1&page_size=10", token)
        it3 = next((x for x in (lst3.get("data") or []) if x.get("id") == mid), None)
        if (it3 or {}).get("lod_task"):
            fails.append(f"清理后 lod_task 未回落 null: {it3.get('lod_task')}")
        else:
            print("[6] 清理后 lod_task=null OK（无残留）")
    except (URLError, HTTPError) as e:
        fails.append(f"清理后列表请求失败: {e}")

    # 6. ★ P0-3 回归：失败后重转成功 ⇒ 最新完成态必须胜出，lod_task 应为 null
    #    （旧实现预过滤 completed，「最新」落在旧 failed 行上 ⇒ 永久显示「转换失败」）
    import time
    fail_task = f"{TEST_TASK_ID}-oldfail"
    done_task = f"{TEST_TASK_ID}-newdone"
    conn = sqlite3.connect(str(DB))
    conn.execute(
        "INSERT INTO convert_tasks (id, task_id, file_name, source_format, target_format, "
        "status, progress, message, model_id) VALUES (?,?,?,?,?,?,?,?,?)",
        (fail_task, fail_task, "old_attempt.sog", "sog", "lod-sog",
         "failed", 0, "旧尝试失败（应被新完成态覆盖）", mid),
    )
    conn.commit()
    conn.close()
    time.sleep(1.3)  # updated_at 秒级精度：错开一秒，保证新记录严格更新
    conn = sqlite3.connect(str(DB))
    conn.execute(
        "INSERT INTO convert_tasks (id, task_id, file_name, source_format, target_format, "
        "status, progress, message, model_id) VALUES (?,?,?,?,?,?,?,?,?)",
        (done_task, done_task, "retry_ok.sog", "sog", "lod-sog",
         "completed", 100, "重转成功", mid),
    )
    conn.commit()
    conn.close()
    try:
        lst4 = _get("/api/v1/models?page=1&page_size=10", token)
        it4 = next((x for x in (lst4.get("data") or []) if x.get("id") == mid), None)
        if (it4 or {}).get("lod_task"):
            fails.append(f"P0-3 回归失败：失败后重转成功仍显示旧态 {it4.get('lod_task')}（应为 null）")
        else:
            print("[7] P0-3 回归 OK：失败后重转成功 -> lod_task=null（最新完成态胜出）")
    except (URLError, HTTPError) as e:
        fails.append(f"P0-3 回归请求失败: {e}")
    finally:
        conn = sqlite3.connect(str(DB))
        conn.execute("DELETE FROM convert_tasks WHERE task_id IN (?, ?)", (fail_task, done_task))
        conn.commit()
        conn.close()
        print("    回归测试记录已清理")

    # 7. ★ 僵尸判定回归：陈旧 running（updated_at 拨到 2 小时前）+ 不在存活表 ⇒ 不显示转换中
    zombie_task = f"{TEST_TASK_ID}-zombie"
    conn = sqlite3.connect(str(DB))
    conn.execute(
        "INSERT INTO convert_tasks (id, task_id, file_name, source_format, target_format, "
        "status, progress, message, model_id, created_at, updated_at) "
        "VALUES (?,?,?,?,?,?,?,?,?, datetime('now', '-2 hours'), datetime('now', '-2 hours'))",
        (zombie_task, zombie_task, "zombie.sog", "sog", "lod-sog",
         "running", 30, "崩溃残留的僵尸 running", mid),
    )
    conn.commit()
    conn.close()
    try:
        lst5 = _get("/api/v1/models?page=1&page_size=10", token)
        it5 = next((x for x in (lst5.get("data") or []) if x.get("id") == mid), None)
        if (it5 or {}).get("lod_task"):
            fails.append(f"僵尸判定失败：陈旧 running 仍显示 {it5.get('lod_task')}（应不显示）")
        else:
            print("[8] 僵尸判定 OK：陈旧 running（2h 前）不显示「转换中」")
    except (URLError, HTTPError) as e:
        fails.append(f"僵尸判定请求失败: {e}")
    finally:
        conn = sqlite3.connect(str(DB))
        conn.execute("DELETE FROM convert_tasks WHERE task_id = ?", (zombie_task,))
        conn.commit()
        conn.close()
        print("    僵尸测试记录已清理")

    print()
    if fails:
        print("==== VERDICT: FAIL ====")
        for f in fails:
            print(" -", f)
        return 1
    print("==== VERDICT: PASS（LOD 转换状态闭环：字段接线/聚合/清理 全通）====")
    return 0


if __name__ == "__main__":
    sys.exit(main())
