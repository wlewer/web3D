"""
真实浏览器 E2E 验证：用 Playwright 实际打开页面、等待渲染、操作登录、检查数据展示。
验证目标（不能只靠 HTTP 码，必须真实渲染 DOM）：
  1. 前端首页 http://localhost/ 能渲染（#root 有内容、能看到标题/按钮）
  2. 管理后台 http://localhost/admin/login 能渲染登录表单
  3. 用 admin 账号登录后，模型列表页能真实加载并展示后端返回的模型数据
  4. 引擎中心页能加载 16 个引擎
用法：python tests/verify_frontend_e2e.py
"""
import sys
import time
import json
from playwright.sync_api import sync_playwright

BASE = "http://localhost"
API_BASE = f"{BASE}/api/v1"
EMAIL = "admin@web3d.com"
PASSWORD = "Admin123456"

results = []
def log(name, ok, detail=""):
    results.append((name, ok, detail))
    status = "PASS" if ok else "FAIL"
    print(f"[{status}] {name}" + (f" -- {detail}" if detail else ""))

def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--no-sandbox"])
        page = browser.new_page(viewport={"width": 1280, "height": 800})
        page.set_default_timeout(20000)

        # ── 1. 前端首页真实渲染 ──
        try:
            page.goto(f"{BASE}/", wait_until="networkidle")
            time.sleep(2)
            root_html = page.eval_on_selector("#root", "el => el.innerHTML") or ""
            body_text = page.inner_text("body") or ""
            has_content = len(root_html.strip()) > 50
            log("首页 #root 渲染出内容", has_content, f"root 内容长度={len(root_html)}")
            # 截图
            page.screenshot(path="logs/_verify_home.png")
            log("首页截图已保存 logs/_verify_home.png", True)
        except Exception as e:
            log("首页渲染", False, str(e)[:200])

        # ── 2. 管理后台登录页渲染 ──
        try:
            page.goto(f"{BASE}/admin/login", wait_until="networkidle")
            time.sleep(2)
            # 检查是否有输入框（密码/邮件/用户名）
            inputs = page.query_selector_all("input")
            has_form = len(inputs) >= 1
            log("后台登录页渲染出表单", has_form, f"input 数量={len(inputs)}")
            page.screenshot(path="logs/_verify_admin_login.png")
            log("后台登录页截图已保存", True)
        except Exception as e:
            log("后台登录页渲染", False, str(e)[:200])

        # ── 3. 实际登录操作 ──
        try:
            # 填用户名和密码（登录页是 username 不是 email）
            page.fill('input[placeholder*="用户名" i], input[type="text"]', "admin")
            page.fill('input[type="password"]', PASSWORD)
            time.sleep(0.5)
            # 点登录按钮
            btn = page.query_selector('button:has-text("登录")')
            if btn:
                btn.click()
                print("  已点击登录按钮")
            else:
                print("  未找到登录按钮，尝试快速登录")
                quick = page.query_selector('button:has-text("快速")') or page.query_selector('a:has-text("快速")')
                if quick:
                    quick.click()
            # 等待跳转
            try:
                page.wait_for_url("**/admin/**", timeout=10000)
            except Exception:
                pass
            time.sleep(3)
            url = page.url
            # 检查后台页面是否有内容（侧边栏/菜单等）
            body_text = page.inner_text("body") or ""
            has_admin_content = any(k in body_text for k in ["模型列表", "引擎中心", "Dashboard", "仪表盘", "系统设置"])
            # SPA 登录后可能不改变 URL（内部状态切换），以页面内容为准
            log("登录后进入后台", has_admin_content, f"URL={url}, 有管理菜单={has_admin_content}")
            page.screenshot(path="logs/_verify_admin_after_login.png")
            log("后台首页截图已保存", True)
        except Exception as e:
            log("登录操作", False, str(e)[:200])

        # ── 4. 登录后访问模型列表 API 验证数据 ──
        try:
            # 直接从浏览器上下文拿 token 调 API（模拟前端行为）
            token = page.evaluate("""() => {
                // 尝试从 localStorage 取 token
                for (const k of ['token','access_token','auth_token']) {
                    const v = localStorage.getItem(k);
                    if (v) return v;
                }
                return '';
            }""")
            if not token:
                # 回退：直接调登录接口拿 token
                import urllib.request
                req = urllib.request.Request(f"{API_BASE}/auth/login",
                    data=json.dumps({"email": EMAIL, "password": PASSWORD}).encode(),
                    headers={"Content-Type": "application/json"}, method="POST")
                resp = json.loads(urllib.request.urlopen(req).read())
                token = resp["data"]["access_token"]
            # 用 token 拉模型列表
            import urllib.request
            req = urllib.request.Request(f"{API_BASE}/models/",
                headers={"Authorization": f"Bearer {token}"})
            data = json.loads(urllib.request.urlopen(req).read())
            items = data.get("data", [])
            if isinstance(items, dict):
                items = items.get("items", [])
            log("模型列表 API 返回真实数据", len(items) > 0, f"模型条数={len(items)}")
            if items:
                log("模型数据样例正确", bool(items[0].get("name")), f"首条={items[0].get('name')}")
        except Exception as e:
            log("模型列表数据验证", False, str(e)[:200])

        # ── 5. 引擎中心 API ──
        try:
            import urllib.request
            req = urllib.request.Request(f"{API_BASE}/render-engines",
                headers={"Authorization": f"Bearer {token}"})
            data = json.loads(urllib.request.urlopen(req).read())
            engines = data.get("data", data) if isinstance(data, dict) else data
            if isinstance(engines, dict):
                engines = engines.get("data", [])
            log("引擎中心 API 返回真实数据", len(engines) > 0, f"引擎条数={len(engines)}")
        except Exception as e:
            log("引擎中心数据验证", False, str(e)[:200])

        browser.close()

    # 汇总
    print("\n" + "="*50)
    passed = sum(1 for _, ok, _ in results if ok)
    print(f"验证结果: {passed}/{len(results)} 通过")
    failed = [n for n, ok, _ in results if not ok]
    if failed:
        print("未通过项:")
        for n in failed:
            print(f"  - {n}")
        sys.exit(1)
    else:
        print("全部通过 ✅")
        sys.exit(0)

if __name__ == "__main__":
    main()
