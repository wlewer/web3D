"""通过 window/localStorage 看真实 response/console"""
import asyncio
from playwright.async_api import async_playwright

OUT = r"D:\HBuilderProjects\web3D\outputs\ai-chat-proof-v0.2.18\diag.log"

async def main():
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True)
        ctx = await browser.new_context(viewport={"width": 1440, "height": 900})
        page = await ctx.new_page()

        msgs = []
        page.on("console", lambda m: msgs.append(f"[{m.type}] {m.text}"))
        page.on("pageerror", lambda e: msgs.append(f"[pageerror] {e}"))

        await page.goto("http://localhost:5173/admin/login", wait_until="networkidle")
        await page.locator("input#username, input[placeholder*='用户'], input[placeholder*='账号'], input[placeholder*='username'], input[type='text']").first.fill("admin", timeout=8000)
        await page.locator("input[type='password']").first.fill("Admin123456")
        await page.locator("button[type='submit']").first.click()
        await page.wait_for_timeout(2500)

        await page.goto("http://localhost:5173/admin/ai/assistant", wait_until="networkidle")
        await page.wait_for_timeout(4000)

        # 拦截 fetch 和 XHR，剥开看 data 是什么样子
        await page.evaluate("""
            window.__captured = [];
            const orig = window.fetch;
            window.fetch = async (...args) => {
                const r = await orig(...args);
                try {
                    const cloned = r.clone();
                    const body = await cloned.text();
                    window.__captured.push({url: args[0], status: r.status, body: body.slice(0,800)});
                } catch(e) {}
                return r;
            };
        """)

        # 触发刷新：硬性重新载入页面以让 loadModels 重新跑——简单办法：开抽屉
        await page.locator(".anticon-setting").last.click(force=True)
        await page.wait_for_timeout(800)
        await page.locator(".ant-dropdown-menu-item:has-text('设置')").first.click()
        await page.wait_for_timeout(2000)

        captured = await page.evaluate("window.__captured")
        for c in (captured or []):
            url = c.get('url') or ''
            if "/llm/models" in url and "chat" not in url:
                msgs.append(f"[FETCH BODY] {url} status={c.get('status')} body={c.get('body')}")
            else:
                msgs.append(f"[FETCH] {url} body={(c.get('body') or '')[:200]}")

        # 关键：序列化 DOM 来读实际 state（也用 React DevTools 不行，用 React 17+ 的 hook 不容易）
        # 至少读 selector .ant-tag in drawer:
        n_key_tag = await page.locator(".ant-drawer .ant-tag:has-text('已配 Key')").count()
        n_use_tag = await page.locator(".ant-drawer .ant-tag:has-text('使用中')").count()
        has_empty = await page.locator(".ant-drawer:has-text('添加你的第一个 AI 模型')").count()
        msgs.append(f"[DOM] 已配 Key={n_key_tag}, 使用中={n_use_tag}, 空状态DOM={has_empty}")

        # 读 window 上的 debug
        load_db = await page.evaluate("window.__loadModelsDebug")
        models_state = await page.evaluate("window.__modelsState")
        msgs.append(f"[__loadModelsDebug] {load_db}")
        msgs.append(f"[__modelsState type] {type(models_state).__name__}, len={len(models_state) if hasattr(models_state, '__len__') else 'n/a'}, val={str(models_state)[:300]}")

        with open(OUT, "w", encoding="utf-8") as f:
            f.write("\n".join(msgs))
        print(f"==== diag saved ({len(msgs)} lines) ====")
        for line in msgs[-30:]:
            print(line)
        await browser.close()

asyncio.run(main())
