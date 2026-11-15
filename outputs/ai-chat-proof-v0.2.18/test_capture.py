"""实时抓 GET /api/v1/llm/models 的 response body 看前端拿到的真实数据"""
import asyncio
from playwright.async_api import async_playwright

OUT = r"D:\HBuilderProjects\web3D\outputs\ai-chat-proof-v0.2.18\response-body.txt"

async def main():
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True)
        ctx = await browser.new_context(viewport={"width": 1440, "height": 900})
        page = await ctx.new_page()

        bodies = []
        async def on_response(resp):
            if "/llm/models" in resp.url and "chat" not in resp.url and resp.request.method == "GET":
                try:
                    body = await resp.json()
                    bodies.append((resp.url, body))
                except Exception as e:
                    bodies.append((resp.url, f"PARSE_ERR: {e}"))
        page.on("response", lambda r: asyncio.create_task(on_response(r)))

        # 登录
        await page.goto("http://localhost:5173/admin/login", wait_until="networkidle")
        await page.locator("input#username, input[placeholder*='用户'], input[placeholder*='账号']").first.fill("admin")
        await page.locator("input[type='password']").first.fill("Admin123456")
        await page.locator("button[type='submit']").first.click()
        await page.wait_for_timeout(2000)

        # 进 AI 助手页
        await page.goto("http://localhost:5173/admin/ai/assistant", wait_until="networkidle")
        await page.wait_for_timeout(3000)

        # 打开抽屉
        await page.locator(".anticon-setting").last.click(force=True)
        await page.wait_for_timeout(1000)
        try:
            await page.locator(".ant-dropdown-menu-item:has-text('设置')").first.click(timeout=3000)
            await page.wait_for_timeout(2000)
        except Exception as e:
            print(f"dropdown err: {e}")

        print(f"\n=== Captured {len(bodies)} GET responses for /llm/models ===\n")
        for url, body in bodies:
            print(f"URL: {url}")
            print(f"Body type: {type(body).__name__}")
            if isinstance(body, list):
                print(f"Body length: {len(body)}")
                print(f"Body[0]: {body[0] if body else 'empty'}")
            else:
                print(f"Body: {str(body)[:1000]}")
            print('---')

        with open(OUT, "w", encoding="utf-8") as f:
            for url, body in bodies:
                f.write(f"URL: {url}\n")
                f.write(f"Body: {str(body)}\n\n")
        await browser.close()

asyncio.run(main())
