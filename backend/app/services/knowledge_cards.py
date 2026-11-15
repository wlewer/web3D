# -*- coding: utf-8 -*-
"""领域知识卡（3D/4D 专业事实，唯一真源）

为什么需要：模型对"本机安全阈值/坐标约定/朝向优先级"这类**项目私有结论**一无所知，
凭记忆回答必然编。这里把它们做成**结构化知识卡**（结论明确、可引用），
供智能体通过 `kb.search` 工具检索；回答必须带 `source`。

检索策略：小体量（<100 卡）用**关键词打分**即可，不引向量库（见 ADR-002）。
"""
import re
from typing import Optional

# 每张卡：id / title / tags / keywords / summary / facts（键值结论）/ source
CARDS = [
    {
        "id": "lod-chunk-cost",
        "title": "LOD 分块成本模型",
        "tags": ["lod", "分块", "性能", "内存", "tdr"],
        "keywords": ["lod", "分块", "chunk", "点数", "内存", "显存", "tdr", "崩溃", "调大", "缩小"],
        "summary": "分块越大内存峰值越高、越慢：复杂度约 t∝K^2.43；官方默认与本机安全值不同，必须按本机实测取值。",
        "facts": [
            {"k": "官方默认", "v": "512K 点/16m（官方资料口径）"},
            {"k": "本机 TDR 安全值", "v": "64K（再大易触发显卡驱动超时崩溃）"},
            {"k": "耗时关系", "v": "t ∝ K^2.43（K=分块点数，调大后更慢且更吃内存）"},
            {"k": "块数估算", "v": "块数 ≈ 1.9 × 总点数 ÷ K"},
            {"k": "体积构成", "v": "约 54% 体积来自每块 SH 调色板"},
        ],
        "source": "项目记忆：LOD 分块成本模型与档位（2026-11）",
    },
    {
        "id": "collision-voxel",
        "title": "碰撞体素化约束（GPU-only + 地面连续性）",
        "tags": ["碰撞", "体素", "行走", "地面", "gpu"],
        "keywords": ["碰撞", "碰撞体", "voxel", "体素", "行走", "地面", "能站", "走不动", "cpu", "生成失败"],
        "summary": "碰撞体素化只支持 GPU；地面是否连续决定'能站'与'在室内地面'是否一致。",
        "facts": [
            {"k": "执行环境", "v": "GPU-only；-g cpu 不兼容且无兜底"},
            {"k": "核显风险", "v": "约 800 万体素即可能卡死（有 ×1.5 自愈，但别赌）"},
            {"k": "地面连续性门", "v": "主平面占比 < 50% 判为'能站但不在连续地面'，需重建或手填地面 Y"},
            {"k": "高度判定", "v": "按可走层封顶 ≤10m（防把屋顶当地面）"},
        ],
        "source": "项目记忆：碰撞体素化是 GPU-only / 合成房间与混合碰撞（2026-11）",
    },
    {
        "id": "3dgs-orientation",
        "title": "3DGS 朝向与机位优先级",
        "tags": ["3dgs", "朝向", "机位", "transform", "倒立"],
        "keywords": ["朝向", "倒立", "翻转", "旋转", "机位", "相机", "transform", "海报正", "进来倒"],
        "summary": "朝向按'库内 transform > 场景覆写 > 生产 Zπ 兜底'取值；用 identity 兜底会出现'海报正、进来倒立'。",
        "facts": [
            {"k": "优先级", "v": "DB modelTransform > 场景覆写 > 生产 Zπ 兜底"},
            {"k": "常见故障", "v": "identity 兜底 ⇒ 封面端正、进入场景倒立"},
            {"k": "机位还原", "v": "按 camera_params 还原（angles 单位为度）"},
        ],
        "source": "项目记忆：3DGS 朝向与机位按模型库（2026-11）",
    },
    {
        "id": "units-and-bounds",
        "title": "尺寸单位与行走门槛",
        "tags": ["单位", "坐标", "尺寸", "门槛", "米制"],
        "keywords": ["米", "尺寸", "跨度", "净空", "门槛", "坐标", "单位", "多大", "多高"],
        "summary": "全链路使用米制；可行走水平跨度门槛 ≥5m，室内高度按可走层封顶。",
        "facts": [
            {"k": "单位", "v": "米制（m）；角度用度（°）"},
            {"k": "行走门槛", "v": "水平跨度双轴 ≥5m 才具备基本可行走条件"},
            {"k": "高度上限", "v": "室内可走层封顶 ≤10m"},
        ],
        "source": "项目记忆：碰撞覆盖与复审门槛 / 环绕范围（2026-11）",
    },
    {
        "id": "health-checks",
        "title": "平台巡检项与真实性口径",
        "tags": ["巡检", "监测", "检查项", "全量扫描"],
        "keywords": ["巡检", "监测", "检查", "全量", "扫描", "体检", "健康", "告警"],
        "summary": "默认只跑轻量 18 项；源码全量扫描（路由/契约/漏 await/tsc）需显式开'全量扫描'。",
        "facts": [
            {"k": "默认范围", "v": "轻量 18 项（不含源码全量扫描）"},
            {"k": "全量扫描", "v": "需显式开启；源码未变时按内容签名复用（~0.34s）"},
            {"k": "真实性口径", "v": "数据源不可达/巡检停摆会如实报高危，不允许'测不了却显绿'"},
        ],
        "source": "项目：平台健康巡检（health checks）实现",
    },
    # ───────────────────────── 系统地图（让智能体"认识这套系统"） ─────────────────────────
    # 用途：回答"这个功能在哪/对应哪张表/调哪个接口"，让用户不必自己翻菜单。
    # 口径：路由来自 nav_menus 实际数据；表名来自 backend/app/models/*.py 的 __tablename__。
    {
        "id": "sys-map-models",
        "title": "系统地图 · 模型资产",
        "tags": ["模型", "资产", "上传", "审核", "模型列表"],
        "keywords": ["模型列表", "模型管理", "模型审核", "模型库", "上传模型", "资产", "在哪", "入口"],
        "summary": "3D 资产的增删改查、审核与格式转换都在「模型管理」组；主数据表是 models_3d。",
        "facts": [
            {"k": "页面", "v": "/admin/models（模型列表）、/admin/models/review（模型审核）"},
            {"k": "数据表", "v": "models_3d（主表）、model_categories、model_assets、convert_tasks"},
            {"k": "接口前缀", "v": "/api/v1/models（列表/详情/导入/优化）"},
            {"k": "要点", "v": "模型元数据里含 stream_url / 缩略图 / 可见性开关；改模型属性会直接影响前台展示"},
        ],
        "source": "代码：backend/app/api/v1/models.py、app/models/model.py；菜单：/admin/models",
    },
    {
        "id": "sys-map-generation",
        "title": "系统地图 · 3D 生成（混元/本地高斯）",
        "tags": ["生成", "3d生成", "高斯", "hunyuan", "opensplat"],
        "keywords": ["3d生成", "生成模型", "高斯生成", "混元", "hunyuan", "opensplat", "图片转3d", "生成任务"],
        "summary": "AI 生成分三条线：3D生成（实验）、3D官方模型、本地高斯生成；生成结果是异步任务，按 uid 查状态与下载。",
        "facts": [
            {"k": "页面", "v": "/admin/experimental/generation（3D生成）、/admin/professional/generation（3D官方模型）、/admin/opensplat/generation（本地高斯）"},
            {"k": "数据表", "v": "opensplat_tasks、supersplat_tasks、convert_tasks"},
            {"k": "接口", "v": "/api/v1/generation/upload、/generation/status/{uid}、/generation/download/{uid}"},
            {"k": "易错点", "v": "接口返回的是 uid，不是 task_id；状态/下载都必须用这个 uid"},
        ],
        "source": "代码：backend/app/api/v1/generation.py；项目记忆：生成接口真实契约",
    },
    {
        "id": "sys-map-scene",
        "title": "系统地图 · 展厅场景与标注",
        "tags": ["场景", "展厅", "标注", "编排", "实例"],
        "keywords": ["场景", "展厅", "标注", "编排", "3d空间", "实例", "scene", "annotation"],
        "summary": "展厅场景编排 / 3D 空间编辑 / 标注编辑器三套页面共用场景数据模型。",
        "facts": [
            {"k": "页面", "v": "/admin/scene-composer（展厅场景编排）、/admin/spatial-composer（3D空间编辑）、/admin/annotation-editor（标注编辑器）"},
            {"k": "数据表", "v": "scenes、scene_instances、scene_annotations、scene_templates"},
            {"k": "接口前缀", "v": "/api/v1/scenes"},
        ],
        "source": "代码：backend/app/api/v1/scenes.py、app/models/scene.py",
    },
    {
        "id": "sys-map-health",
        "title": "系统地图 · 平台健康与运行时异常",
        "tags": ["巡检", "健康", "异常", "报错", "静默", "诊断"],
        "keywords": ["平台健康", "巡检页面", "运行时异常", "报错页面", "静默", "诊断卡", "问题台账"],
        "summary": "巡检、问题台账、静默、诊断卡、前端运行时异常集中在「平台健康」页；默认只跑轻量项。",
        "facts": [
            {"k": "页面", "v": "/admin/settings/platform-health（页签：本次问题/问题台账/运行时异常/运行历史/检查项清单）"},
            {"k": "数据表", "v": "health_runs、health_issue_states、health_silences、health_diagnoses、frontend_errors"},
            {"k": "接口", "v": "/api/v1/system/health/{registry,checks,history,issues/states,silences,diagnoses,runtime}、/api/v1/system/errors"},
            {"k": "口径", "v": "默认轻量 18 项；源码全量扫描必须显式开开关"},
        ],
        "source": "代码：backend/app/api/v1/platform_health.py、frontend_errors.py",
    },
    {
        "id": "sys-map-ai",
        "title": "系统地图 · AI 管理与智能体",
        "tags": ["ai", "助手", "模型配置", "工具", "日志", "智能体"],
        "keywords": ["ai助手", "智能体", "模型配置", "api模型", "执行日志", "ai工具", "工具清单", "dock"],
        "summary": "AI 助手、模型配置、执行日志、工具清单都在「AI管理」组；Key 只存服务端，工具调用走命令总线。",
        "facts": [
            {"k": "页面", "v": "/admin/ai/assistant（助手）、/admin/ai/models（API模型）、/admin/ai/logs（执行日志）、/admin/ai/tools（AI工具）"},
            {"k": "数据表", "v": "llm_model_configs（自建模型，Key 加密）、audit_logs（工具调用审计）"},
            {"k": "接口", "v": "/api/v1/llm/*（模型/对话代理）、/api/v1/system/agent/*（知识卡、审计）"},
            {"k": "安全", "v": "前端永不接触 Key；destructive 工具必须人点确认；每次工具调用落审计"},
        ],
        "source": "代码：backend/app/api/v1/llm_models.py、agent_kb.py；前端 src/agent/",
    },
    {
        "id": "sys-map-engine",
        "title": "系统地图 · 引擎中心 / 模板 / 导航",
        "tags": ["引擎", "模板", "导航", "菜单", "看板"],
        "keywords": ["引擎中心", "引擎管理", "场景模板", "导航菜单", "菜单配置", "gallery"],
        "summary": "渲染引擎、场景模板、后台导航菜单与看板模板统一在「引擎管理」与「系统设置」下维护。",
        "facts": [
            {"k": "页面", "v": "/admin/templates（引擎中心）、/admin/templates/nav-menus（导航菜单）、/admin/templates/official（模型属性）、/admin/dashboard-templates（模板库）"},
            {"k": "数据表", "v": "render_engines、render_strategy、scene_templates、nav_menus、dashboard_layouts"},
            {"k": "接口前缀", "v": "/api/v1/templates、/api/v1/nav-menus、/api/v1/render-engines"},
        ],
        "source": "代码：backend/app/api/v1/templates.py、website.py；菜单实际数据",
    },
    {
        "id": "sys-map-mobile",
        "title": "系统地图 · 手机端管理",
        "tags": ["手机端", "移动端", "show_in_mobile", "同步"],
        "keywords": ["手机端", "移动端", "手机模型", "手机菜单", "同步概览", "show_in_mobile"],
        "summary": "手机端管理由「手机端模型 / 手机端菜单 / 同步概览」三个页签组成，本质是同一套数据的移动端开关与菜单。",
        "facts": [
            {"k": "页面", "v": "/admin/mobile（页签：手机端模型 / 手机端菜单 / 同步概览）"},
            {"k": "数据表", "v": "models_3d.show_in_mobile（模型是否上手机端）、nav_menus(scope='mobile')"},
            {"k": "接口", "v": "/api/v1/models?show_in_mobile=true、/api/v1/models/public?show_in_mobile=true"},
            {"k": "联动", "v": "模型列表页的「手机端」开关与本页双向联动（都改 models_3d.show_in_mobile）"},
        ],
        "source": "代码：src/admin/modules/mobile/MobileManagementPage.tsx、backend/app/models/model.py",
    },
    {
        "id": "sys-map-admin",
        "title": "系统地图 · 系统管理与权限",
        "tags": ["系统管理", "用户", "菜单", "设置", "审计"],
        "keywords": ["系统管理", "用户管理", "角色", "菜单配置", "系统设置", "审计日志", "api密钥"],
        "summary": "用户、导航菜单、系统设置与审计都在「系统管理」下；后台侧栏本身就是 nav_menus 数据驱动的。",
        "facts": [
            {"k": "页面", "v": "/admin/system/sys-manager（用户/菜单/系统设置）、/admin/settings/api-keys（API 密钥）"},
            {"k": "数据表", "v": "users、user_settings、nav_menus、audit_logs、api_key_configs"},
            {"k": "接口", "v": "/api/v1/users、/api/v1/settings、/api/v1/nav-menus、/api/v1/audit-logs"},
            {"k": "要点", "v": "菜单改完会触发 navmenu:updated 事件，侧栏即时刷新，不需要重启"},
        ],
        "source": "代码：backend/app/api/v1/users.py、website.py(nav-menus)、settings.py；菜单实际数据",
    },
    {
        "id": "sys-map-dashboard",
        "title": "系统地图 · 数字孪生看板与数据源",
        "tags": ["看板", "大屏", "数据源", "模板", "指标"],
        "keywords": ["看板", "大屏", "数据源", "看板模板", "指标", "dashboard", "datasource"],
        "summary": "看板模板库在 /admin/dashboard-templates（可在 /admin/dashboard-templates/edit/:id 里可视化改造），数据来自数据源与统一数据帧接口。",
        "facts": [
            {"k": "页面", "v": "/admin/dashboard-templates（模板库）、/admin/dashboard-templates/edit/:id（可视化编辑器）"},
            {"k": "数据表", "v": "dashboard_layouts、twin_datasources、metric_series"},
            {"k": "接口", "v": "/api/v1/dashboard/frames（统一数据帧）、/api/v1/datasources（脱敏列表）、/api/v1/dashboard-layouts"},
            {"k": "要点", "v": "数据源凭证后端脱敏返回，前端拿不到明文"},
        ],
        "source": "代码：backend/app/api/v1/dashboard.py、datasources.py、dashboard_layouts.py",
    },
]


def _score(card: dict, terms: list) -> int:
    hay_title = card["title"].lower()
    hay_tags = " ".join(card["tags"]).lower()
    hay_kw = " ".join(card["keywords"]).lower()
    body = (card["summary"] + " " + " ".join(f"{f['k']}{f['v']}" for f in card["facts"])).lower()
    s = 0
    for t in terms:
        if t in hay_kw:
            s += 5
        if t in hay_tags:
            s += 4
        if t in hay_title:
            s += 3
        if t in body:
            s += 1
    return s


def search(q: str, limit: int = 3) -> list:
    """关键词检索（中文按 2-gram + 英文/数字按空格切分）。"""
    q = (q or "").strip().lower()
    if not q:
        return []
    terms = [t for t in re.split(r"[\s,，。;；/]+", q) if len(t) >= 2]
    # 中文长句补 2-gram，提升召回
    for token in re.findall(r"[\u4e00-\u9fa5]{2,}", q):
        for i in range(len(token) - 1):
            terms.append(token[i:i + 2])
    terms = list(dict.fromkeys(terms))[:24]
    scored = [(max(_score(c, terms), 0), c) for c in CARDS]
    scored = [(s, c) for s, c in scored if s > 0]
    scored.sort(key=lambda x: -x[0])
    out = []
    for s, c in scored[: max(1, min(int(limit or 3), 10))]:
        out.append({**c, "score": s})
    return out


def list_cards() -> list:
    return [{k: c[k] for k in ("id", "title", "tags", "summary", "source")} for c in CARDS]


def get_card(card_id: str) -> Optional[dict]:
    for c in CARDS:
        if c["id"] == card_id:
            return c
    return None
