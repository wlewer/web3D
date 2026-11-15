"""
验证 showcase/官网前端页面真实渲染模型数据（不是卡在"正在加载"）。
"""
import sys, time
from playwright.sync_api import sync_playwright

BASE = "http://localhost"

def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--no-sandbox"])
        page = browser.new_page(viewport={"width": 1366, "height": 900})
        page.set_default_timeout(20000)

        # 打开首页（showcase）
        page.goto(f"{BASE}/", wait_until="networkidle")
        time.sleep(4)  # 等模型列表 API 返回并渲染

        body = page.inner_text("body") or ""
        # 检查是否还有"正在加载"
        still_loading = "正在加载" in body
        # 检查是否渲染了模型名称（取后端已知模型名）
        known = ["Butterfly", "Snow Street", "Forge", "Branzino", "大佛寺", "E2E测试"]
        rendered = [k for k in known if k in body]
        print(f"首页是否仍显示'正在加载': {still_loading}")
        print(f"已渲染的模型名称: {rendered}")
        page.screenshot(path="logs/_verify_showcase.png", full_page=True)
        print("截图已保存 logs/_verify_showcase.png")

        ok = (not still_loading) and len(rendered) > 0
        if ok:
            print("PASS: showcase 真实渲染了模型数据")
            sys.exit(0)
        else:
            print("FAIL: showcase 未正确渲染模型数据")
            sys.exit(1)

if __name__ == "__main__":
    main()
