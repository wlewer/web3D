"""
img2threejs 真实算法冒烟测试（视觉 LLM 端到端）
================================================
验证：图像 → 视觉大模型 → 程序化 Three.js 代码 整链是否打通。
运行：cd backend && python ../tests/img2threejs_smoke.py
依赖：backend/.env 中已配置 AI_ALIYUN_API_KEY（且 AI_IMG2THREEJS_MODEL 为视觉模型）。
"""
import asyncio
import base64
import struct
import zlib
import sys
from pathlib import Path

# 把 backend 加入路径
BACKEND = Path(__file__).resolve().parent.parent / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv
load_dotenv(BACKEND / ".env")

from app.services import img2threejs_service as svc


def make_png(size=48, rgb=(200, 60, 60)) -> str:
    """用 struct/zlib 造一个最小有效 PNG（纯色），避免依赖 PIL。"""
    w = h = size
    # RGBA 每行：filter byte(0) + w*4 字节
    raw = bytearray()
    for _ in range(h):
        raw.append(0)
        for _ in range(w):
            raw += bytes(rgb) + b"\xff"
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xffffffff)
    sig = b"\x89PNG\r\n\x1a\n"
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw), 9)
    png = sig + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")
    return "data:image/png;base64," + base64.b64encode(png).decode()


async def main():
    b64 = make_png()
    print(f"[test] 图像 data URL 长度: {len(b64)}")
    result = await svc.generate_from_image(b64, "object")
    print("\n================ 结果 ================")
    print("source     :", result["source"])
    print("name       :", result["name"])
    print("subject    :", result["subject"])
    print("parts      :", result["parts"])
    print("accent     :", result["accent_color"])
    print("code 前 800 字符:")
    print(result["code"][:800])
    assert result["code"], "code 为空"
    print("\n[OK] 冒烟通过 (source=%s)" % result["source"])


if __name__ == "__main__":
    asyncio.run(main())
