"""
Playwright 真实前端 UI 实测 v0.2.19 商业级体验：
流式输出 + Markdown 渲染 + 复制/重试/停止按钮 + 模型切换。
"""
from pathlib import Path
from playwright.sync_api import sync_playwright

OUT = Path(r"D:\HBuilderProjects\web3D\outputs\ai-chat-proof-v0.2.19")
OUT.mkdir(parents=True, exist_ok=True)

def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--no-sandbox"])
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        logs = []
        page.on("console", lambda m: logs.append(f"[console.{m.type}] {m.text}") if m.type in ("error", "warning") else None)
        page.on("requestfailed", lambda r: logs.append(f"[reqfail] {r.method} {r.url} -> {r.failure}"))
        page.on("response", lambda r: logs.append(f"[resp] {r.status} {r.url}") if ("/llm" in r.url or "/api/" in r.url) else None)

        # 1. 登录（dev 自动预填 admin/Admin123456，直接点登录）
        page.goto("http://localhost:5173/admin/login", wait_until="networkidle", timeout=30000)
        page.screenshot(path=str(OUT / "01-login.png"))
        # 校验自动预填
        try:
            vals = page.locator("input").evaluate_all("els => els.map(e => e.value)")
            logs.append(f"[autofill] input values: {vals}")
        except Exception:
            pass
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

        # 3. 选 deepseek-v4-flash 模型
        try:
            page.locator(".ant-tag").filter(has_text="系统默认").first.click(timeout=5000)
            page.wait_for_timeout(800)
            page.locator(".ant-dropdown-menu-item").filter(has_text="deepseek-v4-flash").first.click(timeout=5000)
            page.wait_for_timeout(1500)
        except Exception as e:
            logs.append(f"select model err: {e}")
        page.screenshot(path=str(OUT / "04-model-selected.png"))

        # 4. 输入并发送（要求 Markdown + 代码块）
        try:
            page.locator("textarea").first.fill("用 markdown 格式回答：用一句话介绍你自己，并给出一段 JSON 示例代码。")
            page.wait_for_timeout(500)
            send_btn = page.locator('button.ant-btn-circle').filter(has=page.locator('.anticon-send')).first
            if send_btn.count() == 0:
                send_btn = page.locator('button').filter(has=page.locator('.anticon-send')).last
            send_btn.click(timeout=5000)
        except Exception as e:
            logs.append(f"send err: {e}")

        # 5. 等待回复并逐帧截图（验证流式：中途截图文字应逐步变长）
        for i in range(8):
            page.wait_for_timeout(4000)
            page.screenshot(path=str(OUT / f"05-wait-{i+1}.png"))
            # 记录当前聊天文本长度（流式增长铁证）
            try:
                body = page.locator("body").inner_text()
                logs.append(f"[stream checkpoint {i+1}] chat text len={len(body)}")
            except Exception:
                pass

        # 6. 最终验证
        try:
            # 复制按钮
            n_copy = page.get_by_title("复制").count()
            # 重试按钮
            n_retry = page.get_by_title("重试").count()
            # Markdown 代码块（<pre><code>）
            n_code = page.locator("pre code").count()
            # 聊天文本
            body = page.locator("body").inner_text()
            logs.append(f"[final] copyBtns={n_copy} retryBtns={n_retry} preCodeBlocks={n_code}")
            Path(OUT / "final-chat.txt").write_text(body[:4000], encoding="utf-8")
        except Exception as e:
            logs.append(f"final check err: {e}")

        page.screenshot(path=str(OUT / "06-final.png"))
        Path(OUT / "network-logs.txt").write_text("\n".join(logs), encoding="utf-8")
        browser.close()
        print("DONE")
        print("LOG_START")
        print("\n".join(logs))
        print("LOG_END")

if __name__ == "__main__":
    main()
