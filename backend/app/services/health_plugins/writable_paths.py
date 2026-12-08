# -*- coding: utf-8 -*-
"""插件：关键目录可写（infra）。

★ 这是一份"第三方可照抄"的真实示例：只依赖 `register_check/Ctx/ROOT`，
  放进本目录即自动生效，无需改任何核心代码或后台页面。
真实用途：models/ 不可写 ⇒ 上传/转换产物落盘失败；backend/logs 不可写 ⇒ 日志/诊断丢失。
只读探测（写临时文件后立刻删除），不碰任何业务数据。

★ 2026-11-23 假红修复（用户实锤：全绿后突然又冒 1 条高危「models 不可写」）：
  旧实现所有进程/所有次探测都写**同一个** `.health_write_probe`：
  巡检调度器 + 面板轮询 + 手动运行并发时，A 写完 B 也写、A 先 unlink ⇒ B 的 unlink
  抛 FileNotFoundError(WinError 2)，被当成"目录不可写"报 high（假红、逼人重启）。
  现改为「探针名带 pid+毫秒」+ 写失败重试 3 次；清理失败一律忽略（杀软短暂占用很常见），
  只有连续写失败才判定不可写。
"""
import os
import time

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
        except Exception as e:  # noqa: BLE001
            out.append({"kind": "path_not_writable", "severity": "high", "subject": rel,
                        "detail": f"{rel} 目录不可用（{type(e).__name__}: {e}）⇒ 上传 / 转换产物 / 日志会失败"})
            continue
        probe = d / f".health_write_probe_{os.getpid()}_{int(time.time() * 1000)}"
        last_err = None
        wrote = False
        for _ in range(3):
            try:
                probe.write_bytes(b"x")
                wrote = True
                break
            except Exception as e:  # noqa: BLE001 —— 短暂占用/杀软扫描可重试
                last_err = e
                time.sleep(0.15)
        try:
            probe.unlink(missing_ok=True)
        except Exception:  # noqa: BLE001 —— 清理失败不代表不可写（Windows 上杀软短暂持有文件很常见）
            pass
        if not wrote:
            out.append({"kind": "path_not_writable", "severity": "high", "subject": rel,
                        "detail": f"{rel} 不可写（连续 3 次失败：{type(last_err).__name__}: {last_err}）"
                                  f"⇒ 上传 / 转换产物 / 日志会失败"})
    return out
