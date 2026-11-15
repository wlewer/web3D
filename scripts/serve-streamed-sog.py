"""
Minimal static server to validate Streamed SOG (viewer26) WITHOUT Docker / FastAPI.
- /app/            -> backend/static/
- /supersplat-models/ -> models/supersplat/
Serves meta.json / lod-meta.json / .webp / .ply with correct MIME.
Usage:  python scripts/serve-streamed-sog.py [port]   (default 8000)
Then open:  http://localhost:8000/app/streamed-sog/
"""
import os
import sys
import mimetypes
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP_DIR = os.path.join(ROOT, "backend", "static")
SPLAT_DIR = os.path.join(ROOT, "models", "supersplat")
WWW_MODELS_DIR = os.path.join(ROOT, "mobile-apps/capacitor-app", "www", "models")
PREVIEWS_DIR = os.path.join(ROOT, "previews")

mimetypes.add_type("application/json", ".json")
mimetypes.add_type("image/webp", ".webp")
mimetypes.add_type("application/octet-stream", ".ply")
mimetypes.add_type("application/octet-stream", ".splat")
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/css", ".css")


class Handler(SimpleHTTPRequestHandler):
    def translate_path(self, path):
        path = path.split("?", 1)[0]  # strip query string (standard handler does this too)
        path = path.split("#", 1)[0]
        # /app/xxx -> backend/static/xxx
        if path.startswith("/app/"):
            rel = path[len("/app/"):]
            target = os.path.normpath(os.path.join(APP_DIR, rel.lstrip("/")))
            return target
        # /supersplat-models/xxx -> models/supersplat/xxx
        if path.startswith("/supersplat-models/"):
            rel = path[len("/supersplat-models/"):]
            return os.path.normpath(os.path.join(SPLAT_DIR, rel.lstrip("/")))
        # /models/xxx -> mobile-apps/capacitor-app/www/models/xxx
        if path.startswith("/models/"):
            rel = path[len("/models/"):]
            return os.path.normpath(os.path.join(WWW_MODELS_DIR, rel.lstrip("/")))
        # /previews/xxx -> previews/xxx
        if path.startswith("/previews/"):
            rel = path[len("/previews/"):]
            return os.path.normpath(os.path.join(PREVIEWS_DIR, rel.lstrip("/")))
        return super().translate_path(path)

    def end_headers(self):
        # Allow the iframe viewer (served from /app/) to fetch /supersplat-models/ freely
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        # Log every request (verbose) to verify viewer loading / chunk fetching
        msg = fmt % args
        sys.stderr.write("[serve] %s\n" % msg)


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    server = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    print("=" * 60)
    print("  Streamed SOG validation server")
    print("  /app                 -> %s" % APP_DIR)
    print("  /supersplat-models   -> %s" % SPLAT_DIR)
    print("  Open:  http://localhost:%d/app/streamed-sog/" % port)
    print("  Press Ctrl+C to stop")
    print("=" * 60)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[stopped]")
