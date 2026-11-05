"""前后端接口契约只读审计（CLI）：前端字面量 /api/v1 路径 vs 后端真实路由表。

判据与实现见 app/services/api_contract.py（与巡检插件共用同一份逻辑，避免两套口径漂移）。

用法：
  py -3.12 scripts/ops_audit_api_contract.py             # 表格
  py -3.12 scripts/ops_audit_api_contract.py --json      # 机器可读
  py -3.12 scripts/ops_audit_api_contract.py --fe-root <dir>

退出码：发现真实缺失返回 1（可接 CI），否则 0。安全：只读源码与路由表，不请求接口、不写文件。
"""
import argparse
import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from app.services.api_contract import audit, default_fe_root  # noqa: E402


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--fe-root", default=str(default_fe_root()))
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args()

    r = audit(pathlib.Path(a.fe_root))
    if a.json:
        print(json.dumps(r, ensure_ascii=False, indent=2))
    else:
        print(f"前端字面量路径 {r['frontend_paths']} 条 | 后端路由 {r['backend_routes']} 条")
        print(f"真实缺失（后端无对应路由）：{len(r['missing'])}")
        for u in r["missing"]:
            print(f"  ✗ {u}")
        print(f"模板拼接可疑（去尾 X 后可匹配，属漏报）：{len(r['template_suspects'])}")
        for u in r["template_suspects"]:
            print(f"  ~ {u}")
    return 1 if r["missing"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
