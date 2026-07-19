from playwright.sync_api import sync_playwright
import time

url = 'http://localhost:8000/app/supersplat-viewer26/index.html?content=/static-models/converted/2819d9bb-5f5c-40e8-9d3b-87082216030d/meta.json&ministats=true'

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    page = browser.new_page(viewport={'width': 1200, 'height': 800})
    page.on('console', lambda msg: print('CONSOLE:', msg.text))
    page.on('pageerror', lambda err: print('PAGEERROR:', err))
    page.goto(url, wait_until='networkidle', timeout=60000)
    time.sleep(8)
    page.screenshot(path='models/test-viewer-26.png', full_page=True)
    print('screenshot saved')
    browser.close()
