# -*- coding: utf-8 -*-
"""插件：关键目录可写（infra）。

★ 这是一份"第三方可照抄"的真实示例：只依赖 `register_check/Ctx/ROOT`，
  放进本目录即自动生效，无需改任何核心代码或后台页面。
真实用途：models/ 不可写 ⇒ 上传/转换产物落盘失败；backend/logs 不可写 ⇒ 日志/诊断丢失。
只读探测（写临时文件后立刻删除），不碰任何业务数据。
"""
from app.services.platform_health import register_check, Ctx, ROOT


@register_check("file_writable", scope="infra", order=35, title="关键目录可写",
                default_severity="high", module="存储/上传", route="", entry="models/ + backend/logs",
                description="确认 models/ 与 backend/logs/ 可写；不可写则上传、转换产物、日志都会失败。",
                boundary="只读探测：写一个临时探针文件后立即删除，不写业务数据、不删任何既有文件。")
def check_file_writable(ctx: Ctx) -> list:
    out = []
    for rel in ("models", "backend/logs"):
        d = ROOT / rel
        try:
            d.mkdir(parents=True, exist_ok=True)
            probe = d / ".health_write_probe"
            probe.write_bytes(b"x")
            probe.unlink()
        except Exception as e:  # noqa: BLE001
            out.append({"kind": "path_not_writable", "severity": "high", "subject": rel,
                        "detail": f"{rel} 不可写（{type(e).__name__}: {e}）⇒ 上传 / 转换产物 / 日志会失败"})
    return out
