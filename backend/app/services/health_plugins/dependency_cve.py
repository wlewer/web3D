# -*- coding: utf-8 -*-
"""插件：依赖已知漏洞（OSV / GHSA / CVE）——只读、聚合、不自动升级。

背景（2026-11-23）：平台健康 37 项里唯独缺「依赖漏洞」这一块——它才是"漏洞巡检"的本体。
本机 registry 是 npmmirror，**不支持** /-/npm/v1/security/advisories/bulk（实测 404
NOT_IMPLEMENTED）⇒ `npm audit` 在这里根本跑不了；pip-audit 也未安装。
因此改走 **OSV API**（不依赖 registry 审核接口，Dependabot/osv-scanner 同源数据）：
  · 扫描范围=可行动的**直接依赖**：package.json 的 dependencies/devDependencies（版本取自
    package-lock.json v3）+ backend/requirements.txt 里 **== 固定** 的条目；
    不扫 950 个传递依赖（那样只会把人淹了，且真正能改的还是直接依赖）。
  · 聚合：每个生态只出一条问题（不按包×公告刷屏），列出"有几个依赖/几条公告/前几个包"。
  · 严重度按**有界抽样**（最多 12 条公告详情，优先公告最多的包）判定：
    CRITICAL→high / HIGH→medium / 其余→low；抽样之外的数量在详情里如实写明"未逐条核定"。
  · 只读：不升级、不改锁文件、不联网写任何东西。修法人工决定（升级或加白）。
  · 离线/超时：只报 low「本轮未核对」，绝不当成高危，也绝不假绿。

边界：联网（api.osv.dev）；单轮 ≤ ~10s；cache_ttl=3600 由注册项控制。
"""
import json
import re
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

from loguru import logger

from app.services.platform_health import register_check, Ctx, ROOT

OSV_BATCH = "https://api.osv.dev/v1/querybatch"
OSV_VULN = "https://api.osv.dev/v1/vulns/"
SAMPLE_DETAIL = 12          # 最多拉几条公告详情来定级
SEV_RANK = {"UNKNOWN": 0, "LOW": 1, "MODERATE": 2, "MEDIUM": 2, "HIGH": 3, "CRITICAL": 4}


def _post_json(url: str, payload: dict, timeout: float = 25.0) -> dict:
    req = urllib.request.Request(
        url, data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


def _get_json(url: str, timeout: float = 12.0) -> dict:
    with urllib.request.urlopen(urllib.request.Request(url), timeout=timeout) as r:
        return json.loads(r.read())


def _npm_direct() -> list:
    """[(name, version)]：package.json 直接依赖 → package-lock v3 里解析到的版本"""
    pkg_p, lock_p = ROOT / "package.json", ROOT / "package-lock.json"
    if not pkg_p.is_file() or not lock_p.is_file():
        return []
    pkg = json.loads(pkg_p.read_text(encoding="utf-8"))
    direct = set((pkg.get("dependencies") or {}).keys()) | set((pkg.get("devDependencies") or {}).keys())
    lock = json.loads(lock_p.read_text(encoding="utf-8"))
    out = {}
    for key, ent in (lock.get("packages") or {}).items():
        if not key:
            continue
        name = key.split("node_modules/")[-1]
        ver = (ent or {}).get("version")
        if name in direct and ver:
            out[name] = ver
    return sorted(out.items())


def _py_pinned() -> list:
    """[(name, version)]：requirements.txt 里 '包==版本' 的条目（未固定的无法核对）"""
    req = ROOT / "backend" / "requirements.txt"
    if not req.is_file():
        return []
    out = {}
    for line in req.read_text(encoding="utf-8", errors="replace").splitlines():
        m = re.match(r"^([A-Za-z0-9_.\-]+)\s*==\s*([0-9][^\s;#]*)", line.strip())
        if m:
            out[m.group(1).lower()] = m.group(2)
    return sorted(out.items())


def _severity(vuln_id: str) -> str:
    try:
        d = _get_json(OSV_VULN + vuln_id)
        raw = ((d.get("database_specific") or {}).get("severity") or "").upper()
        if raw in SEV_RANK:
            return raw
        for s in d.get("severity") or []:          # 回退：CVSS 向量文字里的分数
            m = re.search(r"(\d+(?:\.\d+)?)", str(s.get("score") or ""))
            if m:
                v = float(m.group(1))
                return "CRITICAL" if v >= 9 else "HIGH" if v >= 7 else "MODERATE" if v >= 4 else "LOW"
    except Exception:  # noqa: BLE001
        pass
    return "UNKNOWN"


def _scan_eco(label: str, eco: str, pkgs: list) -> list:
    """一个生态：批量查 → 聚合 → 抽样定级 → 一条 issue"""
    if not pkgs:
        return []
    res = _post_json(OSV_BATCH, {"queries": [
        {"package": {"name": n, "ecosystem": eco}, "version": v} for n, v in pkgs]}).get("results") or []
    per_pkg = []
    for (n, v), r in zip(pkgs, res):
        ids = [x.get("id") for x in (r.get("vulns") or []) if x.get("id")]
        if ids:
            per_pkg.append((n, v, ids))
    per_pkg.sort(key=lambda x: -len(x[2]))
    total_ids = sum(len(ids) for _, _, ids in per_pkg)
    if not per_pkg:
        return []
    sample = [i for _, _, ids in per_pkg for i in ids][:SAMPLE_DETAIL]
    with ThreadPoolExecutor(max_workers=6) as ex:
        sevs = list(ex.map(_severity, sample))
    worst = max((SEV_RANK.get(s, 0) for s in sevs), default=0)
    severity = "high" if worst >= SEV_RANK["CRITICAL"] else "medium" if worst >= SEV_RANK["HIGH"] else "low"
    top = "、".join(f"{n}@{v}({len(ids)}条)" for n, v, ids in per_pkg[:5])
    sev_brief = "、".join(sorted({s for s in sevs if s != "UNKNOWN"})) or "未判定"
    return [{
        "kind": "dependency_vuln", "severity": severity, "subject": label,
        "detail": f"{len(per_pkg)}/{len(pkgs)} 个直接依赖命中 {total_ids} 条 OSV 公告；"
                  f"前几个：{top}。抽样 {len(sample)} 条定级：{sev_brief}"
                  + (f"（共 {total_ids - len(sample)} 条未逐条核定，详见 osv.dev）" if total_ids > len(sample) else "")
                  + "。只读扫描、不自动升级；修复=评估后升级依赖或加白（npx osv-scanner --lockfile=package-lock.json 可复现）",
    }]


@register_check("dependency_cve", scope="core", order=21, cache_ttl=3600, timeout_s=90,
                title="依赖已知漏洞（OSV/GHSA/CVE）", default_severity="medium",
                module="工程规范 / 供应链", route="/admin/settings/platform-health",
                entry="PlatformHealth",
                description="扫直接依赖（package.json 解析版本 + requirements.txt 固定版本）在 OSV 的已知漏洞；"
                            "聚合为每生态一条，抽样定级（CRITICAL→高、HIGH→中、其余→低）。",
                boundary="只读：不升级依赖、不改锁文件；需联网（api.osv.dev），离线只报『本轮未核对(低)』，不假红也不假绿。")
def check_dependency_cve(ctx: Ctx) -> list:
    npm = _npm_direct()
    py = _py_pinned()
    if not npm and not py:
        return [{"kind": "cve_no_manifest", "severity": "low", "subject": "dependencies",
                 "detail": "未找到 package.json/requirements.txt ⇒ 本项无法核对依赖漏洞"}]
    out = []
    try:
        out += _scan_eco("npm（直接依赖）", "npm", npm)
        out += _scan_eco("PyPI（requirements 固定版本）", "PyPI", py)
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        return [{"kind": "cve_unverified", "severity": "low", "subject": "dependencies",
                 "detail": f"无法连接 OSV（{type(e).__name__}: {e}）⇒ 本轮未核对依赖漏洞；"
                           f"不影响其它检查，联网后自动恢复"}]
    except Exception as e:  # noqa: BLE001 —— 解析/结构异常如实报，绝不假装绿
        logger.warning(f"[dependency_cve] 扫描异常: {e}")
        return [{"kind": "cve_unverified", "severity": "low", "subject": "dependencies",
                 "detail": f"依赖漏洞扫描异常（{type(e).__name__}: {e}）⇒ 本轮未核对"}]
    return out
