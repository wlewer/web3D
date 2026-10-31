"""幂等注册 debug-panel 组件到 registered_components（2026-10-25）

用途：把「真机调试面板」插件注册进后台组件列表（/admin/templates 组件页），
后台激活后手机端（Android/鸿蒙 H5 的 debug-panel.js）拉取 /api/v1/components 自动启用 🐞 面板。

用法：
    cd backend && python scripts/seed_debug_component.py
"""
import asyncio
import json
import os
import sys
import uuid

# Windows 控制台 GBK 编码兜底（避免中文/emoji 打印失败）
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from sqlalchemy import text

from app.database import engine, async_session_maker

SQL = text("""
    INSERT INTO registered_components
        (id, component_type, display_name, description, icon, category, prop_schema, is_builtin, is_active)
    VALUES
        (:id, :component_type, :display_name, :description, :icon, :category, :prop_schema, 1, 1)
""")

PARAMS = {
    "id": str(uuid.uuid4()),
    "component_type": "debug-panel",
    "display_name": "真机调试面板",
    "description": ("手机端全局日志收集与屏上调试面板（🐞）：捕获 JS 错误/Promise 异常/console.error，"
                    "支持取数链路探测；后台激活后手机端自动启用"),
    "icon": "🐞",
    "category": "debug",
    "prop_schema": json.dumps({"props": [
        {"key": "autoShow", "type": "boolean", "label": "激活后自动弹出面板", "default": False},
    ]}, ensure_ascii=False),
}


async def main() -> None:
    async with async_session_maker() as session:
        existing = await session.execute(text(
            "SELECT id, is_active FROM registered_components WHERE component_type = 'debug-panel'"
        ))
        row = existing.first()
        if row:
            print(f"debug-panel 已存在（id={row[0]}, is_active={row[1]}），跳过")
            return
        await session.execute(SQL, PARAMS)
        await session.commit()
        print("debug-panel 组件已注册到 registered_components ✅")
    await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
