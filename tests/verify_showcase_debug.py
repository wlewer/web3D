"""
调试 showcase 首页为什么卡在"正在加载"。
监听所有网络请求，看 API 调用是否成功、返回什么。
"""
import sys, time, json
from playwright.sync_api import sync_playwright

BASE = "http://localhost"

def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--no-sandbox"])
        page = browser.new_page(viewport={"width": 1366, "height": 900})
        page.set_default_timeout(20000)

        # 收集所有请求/响应
        api_calls = []
        
        def on_response(resp):
            url = resp.url
            if "/api/" in url or "/models" in url or "/engine" in url:
                try:
                    body = resp.text()[:500]
                except Exception:
                    body = "(无法读取)"
                api_calls.append({
                    "url": url,
                    "status": resp.status,
                    "body_preview": body
                })

        page.on("response", on_response)
        
        page.goto(f"{BASE}/", wait_until="networkidle")
        time.sleep(5)  # 多等一会让 API 请求完成

        print("=== 所有 API 调用 ===")
        for c in api_calls:
            print(f"\n--- {c['url']} ---")
            print(f"  HTTP {c['status']}")
            print(f"  Body: {c['body_preview'][:300]}")

        # 检查 console 错误
        errors = []
        def on_console(msg):
            if msg.type in ("error", "warning"):
                errors.append(f"[{msg.type}] {msg.text}")
        page.on("console", on_console)
        
        print("\n=== Console 错误/警告 ===")
        for e in errors:
            print(e)

if __name__ == "__main__":
    main()
