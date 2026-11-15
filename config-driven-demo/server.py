"""零依赖配置驱动站点后端。

与 Flask 路由 1:1 对应，可直接平移进现有 Flask 项目：
  GET  /api/layout          -> 返回当前 layout schema
  POST /api/layout          -> 保存 layout schema，并 SSE 推送给在线前端
  GET  /api/layout/stream   -> SSE 流，schema 变更时实时推送
  /, /assets/*              -> 托管前端构建产物 (dist/)
"""
import json
import os
import queue
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

ROOT = os.path.dirname(os.path.abspath(__file__))
DIST = os.path.join(ROOT, "dist")
LAYOUT_FILE = os.path.join(ROOT, "layout.json")

subscribers = set()
lock = threading.Lock()

DEFAULT_LAYOUT = {
    "pageId": "home",
    "theme": {"primary": "#185FA5"},
    "blocks": [
        {
            "type": "hero",
            "props": {
                "title": "欢迎使用可配置站点",
                "subtitle": "布局由后台 schema 驱动，改配置即变。",
                "btn": "立即体验",
            },
        },
        {
            "type": "grid",
            "props": {"columns": {"desktop": 3, "tablet": 2, "mobile": 1}},
            "children": [
                {"type": "card", "props": {"title": "模块 A", "desc": "可后台配置内容"}},
                {"type": "card", "props": {"title": "模块 B", "desc": "响应式自动折行"}},
                {"type": "card", "props": {"title": "模块 C", "desc": "手机端变单列"}},
            ],
        },
    ],
}


def load_layout():
    if os.path.exists(LAYOUT_FILE):
        try:
            with open(LAYOUT_FILE, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass
    return DEFAULT_LAYOUT


def save_layout(data):
    with open(LAYOUT_FILE, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    with lock:
        dead = []
        for sub in subscribers:
            try:
                sub["queue"].put(json.dumps(data, ensure_ascii=False))
            except Exception:
                dead.append(sub)
        for sub in dead:
            subscribers.discard(sub)


class Handler(BaseHTTPRequestHandler):
    def _send(self, code, body, ctype="application/json; charset=utf-8"):
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        u = urlparse(self.path)
        if u.path == "/api/layout":
            self._send(200, json.dumps(load_layout(), ensure_ascii=False))
        elif u.path == "/api/layout/stream":
            self._sse()
        elif u.path in ("/", "/index.html"):
            self._static("index.html")
        elif u.path.startswith("/assets/") or "." in os.path.basename(u.path):
            self._static(u.path.lstrip("/"))
        else:
            self._send(404, '{"error":"not found"}')

    def _sse(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Connection", "keep-alive")
        self.end_headers()
        sub = {"queue": queue.Queue()}
        with lock:
            subscribers.add(sub)
        try:
            while True:
                try:
                    data = sub["queue"].get(timeout=25)
                    self.wfile.write(f"data: {data}\n\n".encode("utf-8"))
                    self.wfile.flush()
                except queue.Empty:
                    self.wfile.write(b": ping\n\n")
                    self.wfile.flush()
        except Exception:
            with lock:
                subscribers.discard(sub)

    def _static(self, rel):
        path = os.path.normpath(os.path.join(DIST, rel))
        if not path.startswith(DIST) or not os.path.isfile(path):
            self._send(404, "not found")
            return
        ext = path.rsplit(".", 1)[-1]
        ctype = {
            "html": "text/html",
            "js": "text/javascript",
            "css": "text/css",
            "json": "application/json",
            "svg": "image/svg+xml",
            "png": "image/png",
            "ico": "image/x-icon",
        }.get(ext, "application/octet-stream")
        with open(path, "rb") as f:
            body = f.read()
        self._send(200, body, ctype)

    def do_POST(self):
        u = urlparse(self.path)
        if u.path == "/api/layout":
            length = int(self.headers.get("Content-Length", 0))
            raw = self.rfile.read(length)
            try:
                data = json.loads(raw.decode("utf-8"))
            except Exception:
                self._send(400, '{"error":"bad json"}')
                return
            save_layout(data)
            self._send(200, json.dumps({"ok": True}))
        else:
            self._send(404, '{"error":"not found"}')

    def log_message(self, *a):
        pass


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 8000))
    print(f"Serving on http://localhost:{port}")
    ThreadingHTTPServer(("0.0.0.0", port), Handler).serve_forever()
