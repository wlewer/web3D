"""V0.2.18 bug-fix 实测：保存模型后再次打开抽屉是否显示？"""
import asyncio, sys
from pathlib import Path
from playwright.async_api import async_playwright

OUT = Path(r"D:\HBuilderProjects\web3D\outputs\ai-chat-proof-v0.2.18")
OUT.mkdir(parents=True, exist_ok=True)

async def main():
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True)
        ctx = await browser.new_context(viewport={"width": 1440, "height": 900})
        page = await ctx.new_page()

        logs = []
        def on_console(msg):
            text = msg.text
            if "[API Success]" in text or "[Axios Request]" in text or "Models" in text or "fetch" in text.lower():
                logs.append(f"[{msg.type}] {text}")
        page.on("console", on_console)

        page.on("response", lambda r: logs.append(f"[resp] {r.status} {r.url}") if "/llm/models" in r.url else None)

        # 1. 登录
        await page.goto("http://localhost:5173/admin/login", wait_until="networkidle")
        await page.screenshot(path=str(OUT / "v2-01-login.png"))
        # 填表
        await page.locator("input#username, input[placeholder*='用户'], input[placeholder*='账号']").first.fill("admin")
        await page.locator("input[type='password']").first.fill("Admin123456")
        await page.locator("button[type='submit'], button:has-text('登录'), button:has-text('Login')").first.click()
        # 登录后跳到 admin index，但 SPA 路径可能仍是 /admin —— 直接访问 /admin/ai
        await page.wait_for_timeout(2500)
        cur_url = page.url
        print(f"login url after submit: {cur_url}")
        # 进入 AI 助手 SPA 路由
        await page.goto("http://localhost:5173/admin/ai/assistant", wait_until="networkidle")
        await page.wait_for_timeout(2000)
        await page.screenshot(path=str(OUT / "v2-02-ai-page.png"))

        # 2. 直接打开抽屉（设按钮在 Sidebar 左下角，左下角的齿轮 SettingOutlined Dropdown）
        await page.locator("[aria-label*='setting'], button[aria-label*='setting'],.anticon-setting").first.click(force=True)
        await page.wait_for_timeout(800)
        # 弹出 dropdown，选「设置」
        try:
            await page.locator(".ant-dropdown-menu-item:has-text('设置')").first.click(timeout=3000)
            await page.wait_for_timeout(1500)
        except Exception as e:
            logs.append(f"dropdown err: {e}")
            # 兜底找 SettingOutlined 直接触发
            await page.locator(".anticon-setting").last.click(force=True)
            await page.wait_for_timeout(800)
            try:
                await page.locator(".ant-dropdown-menu-item:has-text('设置')").first.click(timeout=3000)
                await page.wait_for_timeout(1500)
            except Exception:
                pass
        await page.screenshot(path=str(OUT / "v2-03-drawer-open.png"))

        # 3. 数已配置的模型
        # 通过查询 DOM 中出现 "已配 Key" Tag 数判断
        n = await page.locator(".ant-tag:has-text('已配 Key')").count()
        m0 = await page.locator(".ant-tag:has-text('使用中')").count()
        empty = await page.locator("text=添加你的第一个 AI 模型").count()
        print(f"已配 Key: {n} 条")
        print(f"使用中: {m0} 条")
        print(f"空状态出现: {empty}")

        # 看每条已配置模型的 name
        names = await page.locator("span:has-text('deepseek')").all_text_contents()
        print(f"deepseek 名称出现: {names}")

        # 4. 关抽屉，再打开，再看
        await page.keyboard.press("Escape")
        await page.wait_for_timeout(1000)
        # 再开
        if await page.locator("button:has-text('设置')").count() > 0:
            await page.locator("button:has-text('设置')").first.click()
            await page.wait_for_timeout(1500)
        await page.screenshot(path=str(OUT / "v2-04-drawer-reopen.png"))
        n2 = await page.locator(".ant-tag:has-text('已配 Key')").count()
        names2 = await page.locator("span:has-text('deepseek')").all_text_contents()
        print(f"\n再次打开后：已配 Key={n2}, deepseek={names2}")

        # 输出网络日志
        (OUT / "v2-network.log").write_text("\n".join(logs), encoding="utf-8")
        await browser.close()

asyncio.run(main())
