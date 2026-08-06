"""临时 Mock API：用真实 backend/web3d_test.db 数据，模拟 /api/v1/models/public，
并挂载真实 previews/ 与 models/，用于验证手机端画廊（真实 API + 海报一致性 + 布局）。
仅用于本地验证，不修改任何数据。"""
import json, os, sqlite3, urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
WWW = os.path.join(os.path.dirname(__file__), "_testwww")
PREVIEWS = os.path.join(ROOT, "previews")
MODELS = os.path.join(ROOT, "models")
DB = os.path.join(ROOT, "backend", "web3d_test.db")
PORT = 5077

# 预加载真实模型列表
def load_models():
    con = sqlite3.connect(DB); con.row_factory = sqlite3.Row
    cur = con.cursor()
    cur.execute("SELECT id,name,display_name,format,category,model_url,thumbnail_url,description,file_size,color_hex,icon,stream_url FROM models_3d WHERE status='approved'")
    rows = [dict(r) for r in cur.fetchall()]
    con.close()
    return rows

MODELS_DATA = load_models()

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def _send(self, code, body, ctype="application/json; charset=utf-8"):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, ensure_ascii=False).encode("utf-8")
        elif isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        q = urllib.parse.parse_qs(parsed.query)
        if path == "/api/v1/models/public":
            page = int(q.get("page", ["1"])[0]); size = int(q.get("page_size", ["100"])[0])
            total = len(MODELS_DATA)
            total_pages = max(1, (total + size - 1) // size)
            start = (page-1)*size; end = start+size
            self._send(200, {"data": MODELS_DATA[start:end], "total": total,
                             "page": page, "page_size": size, "total_pages": total_pages})
            return
        if path.startswith("/static/previews/"):
            f = urllib.parse.unquote(path[len("/static/previews/"):])
            fp = os.path.join(PREVIEWS, f)
            if os.path.isfile(fp):
                with open(fp, "rb") as fh: self._send(200, fh.read(), "image/webp" if f.endswith(".webp") else "image/png")
            else: self._send(404, "no")
            return
        if path.startswith("/static-models/"):
            f = urllib.parse.unquote(path[len("/static-models/"):])
            fp = os.path.join(MODELS, f)
            if os.path.isfile(fp):
                ext = os.path.splitext(fp)[1].lower()
                ctype = {"ply":"application/octet-stream","glb":"model/gltf-binary","gltf":"model/gltf+json",
                         "obj":"text/plain","stl":"application/octet-stream","png":"image/png","webp":"image/webp"}.get(ext,"application/octet-stream")
                with open(fp, "rb") as fh: self._send(200, fh.read(), ctype)
            else: self._send(404, "no model")
            return
        # 静态 www
        rel = path.lstrip("/")
        if rel == "" or rel == "index.html":
            fp = os.path.join(WWW, "index.html")
        else:
            fp = os.path.join(WWW, rel)
        if os.path.isfile(fp):
            ext = os.path.splitext(fp)[1].lower()
            ctype = {".html":"text/html",".js":"application/javascript",".css":"text/css",
                     ".json":"application/json",".webp":"image/webp",".png":"image/png",
                     ".ply":"application/octet-stream",".glb":"model/gltf-binary"}.get(ext,"application/octet-stream")
            with open(fp, "rb") as fh: self._send(200, fh.read(), ctype)
        else:
            self._send(404, "not found")

if __name__ == "__main__":
    print(f"mock API on :{PORT}, {len(MODELS_DATA)} approved models")
    ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
