"""验证 SelectiveGZipMiddleware：文本型静态资源被 gzip，二进制/206/无 Accept-Encoding 不压。

★ 必须用【裸 ASGI 调用】而不是 TestClient：httpx 会自动解压并剥掉 Content-Encoding，
  拿它做判据＝永远测不到真实报文（假绿）。

阴性对照（改回旧写法必红）：
  N1 不发 Accept-Encoding: gzip  -> 无 content-encoding
  N2 .ply 等二进制           -> 无 content-encoding
  N3 206 Partial Content     -> 无 content-encoding，且 Content-Range 保留
  N4 小于 minimum_size       -> 无 content-encoding
"""
import os
import sys
import gzip
import asyncio
import tempfile
import shutil

BACKEND = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "backend"))
sys.path.insert(0, BACKEND)

from fastapi import FastAPI  # noqa: E402
from fastapi.staticfiles import StaticFiles  # noqa: E402
from starlette.responses import Response as StarletteResponse  # noqa: E402

from app.main import SelectiveGZipMiddleware  # noqa: E402


async def asgi_get(app, path, headers=None):
    """裸 ASGI 调用，返回 (status, headers_dict_lower, body_bytes) —— 真实线上报文。"""
    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.1"},
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": path,
        "raw_path": path.encode(),
        "query_string": b"",
        "root_path": "",
        "headers": [(k.lower().encode(), v.encode()) for k, v in (headers or {}).items()],
        "client": ("127.0.0.1", 1234),
        "server": ("testserver", 80),
    }
    messages = []

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(m):
        messages.append(m)

    await app(scope, receive, send)

    status, hdrs, body = 0, {}, b""
    for m in messages:
        if m["type"] == "http.response.start":
            status = m["status"]
            hdrs = {k.decode().lower(): v.decode() for k, v in m.get("headers") or []}
        elif m["type"] == "http.response.body":
            body += m.get("body") or b""
    return status, hdrs, body


def main():
    tmp = tempfile.mkdtemp(prefix="wb-gzip-")
    results = []

    def check(name, cond, detail=""):
        results.append((name, bool(cond), detail))

    try:
        big_js = ("// wb gzip probe\n" + "function a(){return 1;}\n") * 800
        big_ply = b"ply\nformat binary_little_endian 1.0\n" + (b"\x00" * 20000)
        # ★ Windows 文本模式会把 \n 译成 \r\n ⇒ 必须二进制写，否则比对恒不等（假红）
        with open(os.path.join(tmp, "big.js"), "wb") as f:
            f.write(big_js.encode())
        with open(os.path.join(tmp, "small.js"), "wb") as f:
            f.write(b"x=1")
        with open(os.path.join(tmp, "model.ply"), "wb") as f:
            f.write(big_ply)

        app = FastAPI()
        app.add_middleware(SelectiveGZipMiddleware, minimum_size=1024, compresslevel=6)
        app.mount("/app", StaticFiles(directory=tmp, html=True), name="static")
        GZIP = {"Accept-Encoding": "gzip"}
        IDENT = {"Accept-Encoding": "identity"}

        # ---- P1：大 js 必须真被压，且能解回原文 ----
        st, h, b = asgi_get_async(app, "/app/big.js", GZIP)
        check("P1 大 js 带 Content-Encoding: gzip", h.get("content-encoding") == "gzip",
              f"ce={h.get('content-encoding')!r}")
        check("P1 报文体真能解压回原文", _try_decompress(b) == big_js.encode())
        check("P1 Content-Length 与实体一致", int(h.get("content-length", -1)) == len(b),
              f"{h.get('content-length')} vs {len(b)}")
        check("P1 Vary 含 Accept-Encoding", "accept-encoding" in (h.get("vary") or "").lower())
        check("P1 体积确实变小", len(b) < len(big_js.encode()), f"{len(b)} < {len(big_js.encode())}")
        check("P1 状态码 200", st == 200, f"status={st}")

        # ---- N1：客户端不声明 gzip ⇒ 不压 ----
        st, h, b = asgi_get_async(app, "/app/big.js", IDENT)
        check("N1 无 Accept-Encoding:gzip 不压", h.get("content-encoding") is None,
              f"ce={h.get('content-encoding')!r}")
        check("N1 内容仍完整", b == big_js.encode())

        # ---- N2：二进制不压 ----
        st, h, b = asgi_get_async(app, "/app/model.ply", GZIP)
        check("N2 二进制 .ply 不压", h.get("content-encoding") is None,
              f"ce={h.get('content-encoding')!r}")
        check("N2 二进制内容完整", b == big_ply)

        # ---- N4：小文件不压 ----
        st, h, b = asgi_get_async(app, "/app/small.js", GZIP)
        check("N4 小于阈值不压", h.get("content-encoding") is None,
              f"ce={h.get('content-encoding')!r}")
        check("N4 小文件内容完整", b == b"x=1")

        # ---- N3：206 不压（Range 分支不能被破坏）----
        app2 = FastAPI()
        app2.add_middleware(SelectiveGZipMiddleware, minimum_size=10, compresslevel=6)

        @app2.get("/app/range.bin")
        async def _r():
            return StarletteResponse(
                b"a" * 5000, status_code=206, headers={"Content-Range": "bytes 0-4999/9999"}
            )

        st, h, b = asgi_get_async(app2, "/app/range.bin", GZIP)
        check("N3 206 不压", h.get("content-encoding") is None, f"ce={h.get('content-encoding')!r}")
        check("N3 Content-Range 保留", h.get("content-range") == "bytes 0-4999/9999",
              f"cr={h.get('content-range')!r}")
        check("N3 206 内容完整", b == b"a" * 5000)

    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    ok = 0
    for name, cond, detail in results:
        print(("  PASS  " if cond else "  FAIL  ") + name + (f"   [{detail}]" if detail else ""))
        ok += 1 if cond else 0
    print(f"\n{ok}/{len(results)} passed")
    return 0 if ok == len(results) else 1


def asgi_get_async(app, path, headers=None):
    return asyncio.run(asgi_get(app, path, headers))


def _try_decompress(b):
    try:
        return gzip.decompress(b)
    except Exception:  # noqa: BLE001
        return b


if __name__ == "__main__":
    sys.exit(main())
