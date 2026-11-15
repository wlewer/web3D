import asyncio
from playwright.async_api import async_playwright

OUT = __import__('pathlib').Path(r'D:\HBuilderProjects\web3D\outputs\login-autofill-check')
OUT.mkdir(parents=True, exist_ok=True)

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(headless=True)
        ctx = await b.new_context()
        pg = await ctx.new_page()
        logs = []
        await pg.goto("http://localhost:5173/admin/login", wait_until="networkidle")
        await pg.wait_for_timeout(1500)
        # 取两个 input 的值
        inputs = pg.locator('input')
        n = await inputs.count()
        vals = []
        for i in range(n):
            v = await inputs.nth(i).input_value()
            vals.append(v)
        logs.append(f"INPUT VALUES: {vals}")
        await pg.screenshot(path=str(OUT / "login-autofill.png"))
        print("\n".join(logs))
        await b.close()

asyncio.run(main())
