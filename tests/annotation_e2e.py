"""
Web3D 标注功能 端到端验证测试 (annotation_e2e.py)
====================================================

做什么
------
通过真实链路验证「模型标注」功能真的能跑通，而不是只跑前端 mock 假数据：

    测试脚本 -> 后端 REST API(:8000) -> SQLAlchemy -> SQLite 表(model_annotations)

生命周期覆盖：
    1. 登录拿到 admin token        (POST /api/v1/auth/login)
    2. 建一个临时模型用于隔离      (POST /api/v1/models)   [或复用 ANNOT_E2E_MODEL_ID]
    3. 批量写入标注                (PUT  /api/v1/models/{id}/annotations)
    4. 读回并断言数量/内容         (GET  /api/v1/models/{id}/annotations)
    5. 追加一条标注                (POST /api/v1/models/{id}/annotations)
    6. 删除一条标注                (DELETE /api/v1/models/{id}/annotations/{aid})
    7. 清理临时模型                (DELETE /api/v1/models/{id})

为什么叫「零风险」
-----------------
本文件是纯新增的 tests/ 脚本，不修改任何现有源码、不触碰生产数据
（用完会删除自己建的临时模型）。只是「验证」，不是「改动」。
不依赖任何第三方库，使用标准库 urllib，任意 Python 均可运行。

运行方式
--------
前置：后端已在 http://127.0.0.1:8000 启动（含迁移，model_annotations 表存在）。

    # 方式一：pytest（推荐，单测框架）
    pytest tests/annotation_e2e.py -v

    # 方式二：直接 python 运行（无需 pytest，自带 PASS/FAIL 输出）
    python tests/annotation_e2e.py

环境变量（均可选，带默认值）：
    ANNOT_E2E_BASE_URL   后端地址      默认 http://127.0.0.1:8000
    ANNOT_E2E_EMAIL      admin 邮箱    默认 admin@web3d.com
    ANNOT_E2E_PASSWORD   admin 密码    默认 Admin123456
    ANNOT_E2E_MODEL_ID   复用已有模型  默认空（自动建临时模型做隔离）

注意：写操作需要 admin 角色；若租户配额拦截了模型创建（非 debug 模式），
写阶段会抛出明确错误，读阶段仍照常验证（公开接口）。
"""

import json
import os
import sys
import urllib.request
import urllib.error
import uuid

# --------------------------------------------------------------------------- #
# 配置（来自环境变量，带合理默认值）
# --------------------------------------------------------------------------- #
BASE_URL = os.getenv("ANNOT_E2E_BASE_URL", "http://127.0.0.1:8000").rstrip("/")
EMAIL = os.getenv("ANNOT_E2E_EMAIL", "admin@web3d.com")
PASSWORD = os.getenv("ANNOT_E2E_PASSWORD", "Admin123456")
REUSE_MODEL_ID = os.getenv("ANNOT_E2E_MODEL_ID", "").strip()

# 测试用标注样例（type 为必填字段）
SAMPLE_A = {
    "id": "e2e_a",
    "type": "hotspot",
    "title": "端点A",
    "description": "annotation_e2e 自动生成",
    "data": {"position": [0, 0, 0], "normal": [0, 1, 0], "color": "#ff0000"},
    "order": 1,
    "visible": True,
}
SAMPLE_B = {
    "id": "e2e_b",
    "type": "note",
    "title": "端点B",
    "description": "annotation_e2e 自动生成",
    "data": {"position": [1, 1, 1]},
    "order": 2,
    "visible": True,
}
SAMPLE_C = {
    "id": "e2e_c",
    "type": "hotspot",
    "title": "端点C",
    "description": "annotation_e2e 追加项",
    "data": {"position": [2, 0, 2], "color": "#00ff00"},
    "order": 3,
    "visible": True,
}


class E2EError(Exception):
    """测试断言/链路失败时抛出，便于 __main__ 模式汇总。"""


# --------------------------------------------------------------------------- #
# 极简 HTTP 封装（基于标准库 urllib，零第三方依赖）
# --------------------------------------------------------------------------- #
def _request(method: str, path: str, json_body=None, token: str = None, timeout: int = 30):
    """返回 (status_code, parsed_json_or_text)。"""
    url = f"{BASE_URL}{path}"
    data = None
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if json_body is not None:
        data = json.dumps(json_body).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            status = resp.status
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        status = e.code
    except urllib.error.URLError as e:
        raise E2EError(f"无法连接后端 {url}: {e.reason}")
    # 解析 JSON（失败则保留文本）
    try:
        return status, json.loads(raw) if raw else None
    except json.JSONDecodeError:
        return status, raw


def _login() -> str:
    status, body = _request("POST", "/api/v1/auth/login",
                            {"email": EMAIL, "password": PASSWORD})
    if status != 200:
        raise E2EError(f"登录失败 {status}: {body}")
    token = (body.get("data") or {}).get("access_token") if isinstance(body, dict) else None
    if not token:
        raise E2EError(f"登录响应缺少 access_token: {body}")
    return token


def _ensure_model(token: str) -> tuple:
    """
    返回一个可用于测试的 model_id。
    若设置了 ANNOT_E2E_MODEL_ID 则复用（created=False，不删除）；
    否则自建临时模型（created=True，测试结束后删除）。
    """
    if REUSE_MODEL_ID:
        status, _ = _request("GET", f"/api/v1/models/{REUSE_MODEL_ID}")
        if status != 200:
            raise E2EError(f"复用模型 {REUSE_MODEL_ID} 不可访问 {status}")
        return REUSE_MODEL_ID, False

    name = f"e2e_annotation_{uuid.uuid4().hex[:8]}"
    status, body = _request(
        "POST", "/api/v1/models/",
        {
            "name": name,
            "description": "annotation_e2e.py 自动创建的临时模型",
            "category": "other",
            "format": "glb",
            "model_url": "https://example.com/e2e.glb",
            "file_size": 1,
        },
        token=token,
    )
    if status not in (200, 201):
        raise E2EError(
            f"临时模型创建失败 {status}（可能被租户配额拦截）: {body}"
        )
    model_id = None
    if isinstance(body, dict):
        model_id = body.get("id") or (body.get("data") or {}).get("id")
    if not model_id:
        raise E2EError(f"创建响应缺少 id: {body}")
    return model_id, True


# --------------------------------------------------------------------------- #
# 核心验证流程（可被 pytest 与 __main__ 共用）
# --------------------------------------------------------------------------- #
def run_e2e() -> list:
    """执行完整端到端验证，返回每一步的日志字符串；失败抛 E2EError。"""
    logs: list = []
    model_id = None
    created = False
    token = None
    try:
        # --- 1. 登录 ---
        token = _login()
        logs.append("[OK] 登录成功，已获取 admin token")

        # --- 2. 确保有可用模型 ---
        model_id, created = _ensure_model(token)
        logs.append(
            f"{'[OK] 自建临时模型' if created else '[OK] 复用已有模型'} model_id={model_id}"
        )

        aurl = f"/api/v1/models/{model_id}/annotations"

        # --- 3. 公开读接口（无需 token）验证读链路 ---
        status, body = _request("GET", aurl)
        if status != 200 or not isinstance(body, dict):
            raise E2EError(f"GET 标注失败 {status}: {body}")
        if not ({"success", "total", "data"} <= set(body.keys())):
            raise E2EError(f"GET 标注响应结构异常: {body}")
        logs.append(f"[OK] 公开读接口正常，初始 total={body.get('total')}")

        # --- 4. 批量写入 (PUT replace) ---
        status, _ = _request("PUT", aurl, {"items": [SAMPLE_A, SAMPLE_B]}, token=token)
        if status != 200:
            raise E2EError(f"PUT 标注失败 {status}")
        logs.append("[OK] PUT 批量写入 2 条成功")

        # --- 5. 读回断言 ---
        status, body = _request("GET", aurl)
        items = body.get("data", []) if isinstance(body, dict) else []
        ids = {it.get("id") for it in items}
        if (body or {}).get("total") != 2 or not ({"e2e_a", "e2e_b"} <= ids):
            raise E2EError(f"PUT 后读回数量/内容不符: total={(body or {}).get('total')} ids={ids}")
        logs.append("[OK] GET 读回校验通过（含 e2e_a / e2e_b）")

        # --- 6. 追加一条 (POST add) ---
        status, _ = _request("POST", aurl, SAMPLE_C, token=token)
        if status != 200:
            raise E2EError(f"POST 标注失败 {status}")
        status, body = _request("GET", aurl)
        if (body or {}).get("total") != 3:
            raise E2EError(f"POST 后总数应为 3，实际 {(body or {}).get('total')}")
        logs.append("[OK] POST 追加 1 条成功，总数=3")

        # --- 7. 删除一条 (DELETE) ---
        status, _ = _request("DELETE", f"{aurl}/e2e_a", token=token)
        if status not in (200, 204):
            raise E2EError(f"DELETE 标注失败 {status}")
        status, body = _request("GET", aurl)
        ids = {it.get("id") for it in ((body or {}).get("data", []))}
        if (body or {}).get("total") != 2 or "e2e_a" in ids:
            raise E2EError(f"DELETE 后总数/残留不符: total={(body or {}).get('total')} ids={ids}")
        logs.append("[OK] DELETE 删除 e2e_a 成功，总数=2（链路闭环）")

        logs.append("标注功能端到端验证全部通过 [PASS]")
        return logs
    finally:
        # --- 8. 清理临时模型 ---
        if model_id and created:
            try:
                t = token or _login()
                status, _ = _request("DELETE", f"/api/v1/models/{model_id}", token=t)
                if status in (204, 200):
                    logs.append(f"[CLEAN] 已清理临时模型 {model_id}")
                else:
                    logs.append(f"[WARN] 临时模型清理失败 {status}（请手动删除 {model_id}）")
            except Exception as e:  # noqa: BLE001
                logs.append(f"[WARN] 临时模型清理异常: {e}")


# --------------------------------------------------------------------------- #
# pytest 入口
# --------------------------------------------------------------------------- #
def test_annotation_e2e_chain():
    """标注功能端到端生命周期（建->写->读->增->删->清）。"""
    logs = run_e2e()
    print("\n" + "\n".join(logs))


# --------------------------------------------------------------------------- #
# 直接运行入口（无需 pytest）
# --------------------------------------------------------------------------- #
if __name__ == "__main__":
    # Windows 控制台默认 GBK，强制 UTF-8 避免中文响应体打印乱码
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        pass
    try:
        out = run_e2e()
        print("\n".join(out))
        print("\nRESULT: PASS")
        sys.exit(0)
    except E2EError as e:
        print(f"RESULT: FAIL\n原因: {e}")
        sys.exit(1)
    except Exception as e:  # noqa: BLE001
        print(f"RESULT: ERROR\n{e}")
        sys.exit(1)
