"""
Playwright 实测 web3D 后台 AI 智能助手对话闭环。
优化版：用快速登录 + 侧栏点 AI 智能助手
"""
from pathlib import Path
from playwright.sync_api import sync_playwright

OUT = Path(r"D:\HBuilderProjects\web3D\outputs\ai-chat-proof")
OUT.mkdir(parents=True, exist_ok=True)

def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--no-sandbox"])
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        logs = []
        page.on("console", lambda m: logs.append(f"[console.{m.type}] {m.text}") if m.type in ("error","warning") else None)
        page.on("requestfailed", lambda r: logs.append(f"[reqfail] {r.method} {r.url} -> {r.failure}"))
        page.on("response", lambda r: logs.append(f"[resp] {r.status} {r.url}") if ("/llm" in r.url or "/api/" in r.url) else None)

        # 1. 登录页
        page.goto("http://localhost:5173/admin/login", wait_until="networkidle", timeout=30000)
        page.screenshot(path=str(OUT / "01-login.png"))

        # 用"快速登录（开发者模式）"——更稳
        try:
            page.locator("text=快速登录").first.click(timeout=5000)
            page.wait_for_timeout(3000)
        except Exception as e:
            logs.append(f"fast-login err: {e}")
            # fallback：手填表单
            page.get_by_placeholder("用户名").fill("admin")
            page.get_by_placeholder("密码").fill("Admin123456")
            page.get_by_role("button", name="登录").click()
            page.wait_for_timeout(3000)

        page.screenshot(path=str(OUT / "02-after-login.png"))

        # 2. 进入 AI 智能助手：侧栏点 AI管理 → AI智能助手
        try:
            page.locator("text=AI管理").first.click(timeout=5000)
            page.wait_for_timeout(800)
            page.locator("text=AI智能助手").first.click(timeout=5000)
            page.wait_for_timeout(3000)
        except Exception as e:
            logs.append(f"nav err: {e}")
        page.screenshot(path=str(OUT / "03-ai-page.png"))

        # 3. 选 deepseek-v4-flash（TopNav 紫色 Tag 是当前模型，可能已是它；点 Tag 弹出下拉再选）
        try:
            page.locator(".ant-tag").filter(has_text="deepseek-v4-flash").first.click(timeout=5000)
            page.wait_for_timeout(800)
            page.locator(".ant-dropdown-menu-item").filter(has_text="deepseek-v4-flash").first.click(timeout=5000)
            page.wait_for_timeout(800)
        except Exception as e:
            logs.append(f"select model err: {e}")
        page.screenshot(path=str(OUT / "04-model-selected.png"))

        # 4. 输入并发送
        try:
            ta = page.locator("textarea").first
            ta.fill("你能告诉我现在模型能正常对话吗？只回答 能 或 不能 加一句原因。")
            page.wait_for_timeout(500)
            # 找带 send 图标的圆形按钮
            send_btn = page.locator('button.ant-btn-circle').filter(has=page.locator('.anticon-send')).first
            if send_btn.count() == 0:
                send_btn = page.locator('button').filter(has=page.locator('.anticon-send')).last
            send_btn.click(timeout=5000)
        except Exception as e:
            logs.append(f"send err: {e}")

        # 5. 等待回复（最长 30s）
        for i in range(6):
            page.wait_for_timeout(5000)
            page.screenshot(path=str(OUT / f"05-wait-{i+1}.png"))

        # 6. 抓取最终聊天区
        chat_text = ""
        try:
            chat_text = page.locator("body").inner_text()[:3000]
        except Exception:
            pass
        Path(OUT / "chat-text.txt").write_text(chat_text, encoding="utf-8")
        Path(OUT / "network-logs.txt").write_text("\n".join(logs), encoding="utf-8")
        browser.close()
        print("DONE")
        print("CHAT_TEXT_START")
        print(chat_text)
        print("CHAT_TEXT_END")

if __name__ == "__main__":
    main()
