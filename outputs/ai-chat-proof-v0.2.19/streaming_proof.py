"""流式增长铁证：100ms 精细采样，长 prompt。"""
from pathlib import Path
import time
from playwright.sync_api import sync_playwright

OUT = Path(r"D:\HBuilderProjects\web3D\outputs\ai-chat-proof-v0.2.19")
OUT.mkdir(parents=True, exist_ok=True)

def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--no-sandbox"])
        page = browser.new_page(viewport={"width": 1440, "height": 900})

        # 登录 + 进入 AI 助手 + 选模型（跳过 auth 跳页面直接进去）
        page.goto("http://localhost:5173/admin/login", wait_until="networkidle", timeout=30000)
        # dev 自动预填 admin/Admin123456
        page.get_by_role("button", name="登录").click()
        page.wait_for_timeout(2500)
        try:
            page.locator("text=AI管理").first.click(timeout=5000)
            page.wait_for_timeout(500)
            page.locator("text=AI智能助手").first.click(timeout=5000)
            page.wait_for_timeout(2000)
        except Exception:
            pass
        # 选 deepseek 模型
        try:
            page.locator(".ant-tag").filter(has_text="系统默认").first.click(timeout=5000)
            page.wait_for_timeout(500)
            page.locator(".ant-dropdown-menu-item").filter(has_text="deepseek-v4-flash").first.click(timeout=5000)
            page.wait_for_timeout(1000)
        except Exception:
            pass

        # 输入长 prompt
        page.locator("textarea").first.fill("请用 markdown 详细写一篇 300 字短文介绍 DeepSeek 模型家族（V3 / V4 Flash / V4 Pro）的差异，并给出一段展示三者差异的 JSON 代码。")
        # 找发送按钮
        send_btn = page.locator('button.ant-btn-circle').filter(has=page.locator('.anticon-send')).first
        send_btn.click()

        # 100ms 精细采样 25 次
        sizes = []
        for i in range(25):
            page.wait_for_timeout(100)
            try:
                # 找助手气泡文本（.md-body）
                bubbles = page.locator(".md-body, .ant-message, [class*='bubble']")
                txt = bubbles.first.inner_text() if bubbles.count() > 0 else ""
            except Exception:
                txt = ""
            sizes.append(len(txt))
            if i in (0, 2, 4, 6, 9, 14, 19, 24):
                page.screenshot(path=str(OUT / f"stream-frame-{i:02d}.png"))

        # 统计
        growths = [sizes[i+1]-sizes[i] for i in range(len(sizes)-1)]
        nonzero_growths = [g for g in growths if g > 0]
        print(f"DONE sizes={sizes}")
        print(f"growth steps: total={len(growths)} non-zero={len(nonzero_growths)} max_growth={max(nonzero_growths) if nonzero_growths else 0}")
        browser.close()

if __name__ == "__main__":
    main()
