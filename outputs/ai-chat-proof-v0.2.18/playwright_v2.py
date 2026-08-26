"""
Playwright 真实前端 UI 实测 web3D 后台 AI 智能助手对话闭环（v0.2.18 验证）。
"""
from pathlib import Path
from playwright.sync_api import sync_playwright

OUT = Path(r"D:\HBuilderProjects\web3D\outputs\ai-chat-proof-v0.2.18")
OUT.mkdir(parents=True, exist_ok=True)

def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--no-sandbox"])
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        logs = []
        page.on("console", lambda m: logs.append(f"[console.{m.type}] {m.text}") if m.type in ("error","warning") else None)
        page.on("requestfailed", lambda r: logs.append(f"[reqfail] {r.method} {r.url} -> {r.failure}"))
        page.on("response", lambda r: logs.append(f"[resp] {r.status} {r.url}") if ("/llm" in r.url or "/api/" in r.url) else None)

        # 1. 登录（用 admin/Admin123456 表单）
        page.goto("http://localhost:5173/admin/login", wait_until="networkidle", timeout=30000)
        page.screenshot(path=str(OUT / "01-login.png"))
        page.get_by_placeholder("用户名").fill("admin")
        page.get_by_placeholder("密码").fill("Admin123456")
        page.get_by_role("button", name="登录").click()
        page.wait_for_timeout(3000)
        page.screenshot(path=str(OUT / "02-after-login.png"))

        # 2. 进入 AI 智能助手
        try:
            page.locator("text=AI管理").first.click(timeout=5000)
            page.wait_for_timeout(800)
            page.locator("text=AI智能助手").first.click(timeout=5000)
            page.wait_for_timeout(3000)
        except Exception as e:
            logs.append(f"nav err: {e}")
        page.screenshot(path=str(OUT / "03-ai-page.png"))

        # 3. 选 deepseek-v4-flash 模型（点 Tag 弹下拉 → 选含 deepseek-v4-flash 的项）
        try:
            # Tag 初始显示"系统默认"，先点它打开下拉
            page.locator(".ant-tag").filter(has_text="系统默认").first.click(timeout=5000)
            page.wait_for_timeout(800)
            # 下拉里选 "deepseek-v4-flash（deepseek-v4-flash）"
            page.locator(".ant-dropdown-menu-item").filter(has_text="deepseek-v4-flash").first.click(timeout=5000)
            page.wait_for_timeout(1500)
        except Exception as e:
            logs.append(f"select model err: {e}")
        page.screenshot(path=str(OUT / "04-model-selected.png"))

        # 4. 输入并发送
        try:
            ta = page.locator("textarea").first
            ta.fill("你好！你是哪个模型？请用一句话回答。")
            page.wait_for_timeout(500)
            send_btn = page.locator('button.ant-btn-circle').filter(has=page.locator('.anticon-send')).first
            if send_btn.count() == 0:
                send_btn = page.locator('button').filter(has=page.locator('.anticon-send')).last
            send_btn.click(timeout=5000)
        except Exception as e:
            logs.append(f"send err: {e}")

        # 5. 等待回复（30s）
        for i in range(6):
            page.wait_for_timeout(5000)
            page.screenshot(path=str(OUT / f"05-wait-{i+1}.png"))

        # 6. 最终聊天区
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
