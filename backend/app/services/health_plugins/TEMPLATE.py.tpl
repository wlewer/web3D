# -*- coding: utf-8 -*-
# ============================================================================
# 第三方巡检插件模板 —— 复制本文件为 `你的模块名.py`（去掉 .tpl 后缀）放进本目录即生效。
# 规则（plugin_contract 自检项会校验，违规会在巡检里可见）：
#   · name: 小写+下划线，^[a-z][a-z0-9_]{2,40}$；
#   · 必须提供 description（查什么/为什么）与 boundary（安全边界：不做什么）；
#   · fixable=True 时必须给 fixer（修复器名，进审计便于追溯）；
#   · 不得与已有检查项重名。
# 返回：list[dict]，每项 {kind, severity(high|medium|low), subject?, detail, action?}
#   只读检查请放在这里；要"自修"的检查在 fn 里根据 ctx.fix 决定是否动作，
#   并设置 it["fix_verified"]=bool 表示"复核是否真的生效"。
# ============================================================================
from app.services.platform_health import register_check, Ctx


@register_check(
    "your_check_name",           # 唯一名（小写下划线）
    scope="backend",             # 归属域：infra/pipeline/frontend/backend/media/core（可自定义）
    order=500,                   # 排序（越小越前）
    title="你的检查项标题",
    default_severity="medium",   # high|medium|low
    module="功能模块名",           # 更细的功能模块归属
    route="/admin/xxx",          # 对应后台页面路径（可空）
    entry="ComponentKey",        # 注册入口/组件名（可空）
    fixable=False,               # 是否支持安全自修
    fixer="",                    # fixable=True 时填写修复器名
    description="一句话说明它在查什么、为什么重要。",
    boundary="安全边界：只读 / 不删文件 / 不改模型源 等等（这是安全设计，不是缺功能）。",
)
def check_your_thing(ctx: Ctx) -> list:
    issues = []
    # TODO: 你的检测逻辑（可用 ctx.deep / ctx.fix / ctx.rows / ctx.procs / ctx.ports）
    # if 发现问题:
    #     issues.append({"kind": "your_kind", "severity": "high",
    #                    "subject": "对象", "detail": "具体问题与影响"})
    return issues
