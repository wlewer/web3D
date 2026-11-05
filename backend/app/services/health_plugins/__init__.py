# -*- coding: utf-8 -*-
"""健康巡检插件包 —— 组件化 / 插件化 / 可迁移 / 第三方可随时接入。

★ 规则（与 platform_health.register_check 的契约校验配套）：
  1. 本目录下**每个 .py 文件 = 一个插件模块**；模块 import 时调用
     `register_check(...)` 注册自己的检查项。文件名即模块名，建议与检查项 name 呼应；
  2. 以 `_` 开头的文件（如 `_helpers.py`、`__init__.py`）是内部工具，**不会**被当作插件自动加载；
  3. 每个检查项必须满足契约：name 小写+下划线；声明 description 与 boundary（安全边界）；
     fixable=True 时必须给 fixer；不得重名（由 plugin_contract 自检项在巡检中校验并可见）；
  4. 单个插件导入失败**不影响**其它插件/服务启动，失败会进 LOAD_ERRORS，
     由 plugin_contract 自检项如实报告（坏插件可见，不崩溃）。

★ 第三方接入方式（任选其一）：
  A. 把 `.py` 丢进本目录即可（启动时自动发现加载，无需改核心或后台页面）；
  B. 迁移到你自己的 Python 包，在服务启动时 `from app.services.platform_health import register_check`
     并注册即可（逻辑同源）。
  模板见同目录 `TEMPLATE.py.tpl`（复制改名即用）。
"""
import importlib
import pkgutil

# 导入失败的插件（模块名, 异常），供 plugin_contract 自检项如实上报
_LOAD_ERRORS: list = []


def load_errors() -> list:
    return list(_LOAD_ERRORS)


def load_all() -> list:
    """扫描并导入本包下所有插件模块（跳过 `_` 前缀内部文件）。返回已加载模块名。"""
    loaded = []
    for m in pkgutil.iter_modules(__path__):
        if m.name.startswith("_"):
            continue
        try:
            importlib.import_module(f"{__name__}.{m.name}")
            loaded.append(m.name)
        except Exception as e:  # noqa: BLE001 —— 坏插件不拖垮整体；记录后由自检项报告
            _LOAD_ERRORS.append((m.name, e))
    # ★ 2026-11-05：留一行"到底加载了哪些插件"的启动日志 —— 新增/缺失插件时，
    #   不必再靠"猜它有没有被 pkgutil 发现"（本轮加 cover_format 时就没法自证）。
    try:
        from loguru import logger as _lg
        _lg.info(f"[health] 已加载巡检插件 {len(loaded)} 个: {', '.join(loaded)}")
        if _LOAD_ERRORS:
            _lg.warning(f"[health] 插件加载失败 {len(_LOAD_ERRORS)} 个: "
                        + ", ".join(f"{n}({type(e).__name__})" for n, e in _LOAD_ERRORS))
    except Exception:  # noqa: BLE001 —— 日志失败不得影响加载
        pass
    return loaded


# 导入本包即自动发现并加载所有插件（platform_health 末尾 import 本包时触发）
load_all()
