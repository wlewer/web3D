#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
生成安卓启动图标（用公司 logo）
---------------------------------------------------------------------------
源：docs/mage-UI/企业公众号与个人二维码/logo.png（红结徽标，白底）
产物（写入 android/app/src/main/res）：
  mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/ic_launcher.png          (方图，白底)
  mipmap-*/ic_launcher_round.png                                   (圆图，白底)
  mipmap-*/ic_launcher_foreground.png                              (自适应前景，透明底、占 ~62%)
同时保留 values/ic_launcher_background.xml = #FFFFFF
"""
import os
import sys
from PIL import Image, ImageDraw

ROOT = r"D:\HBuilderProjects\web3D"
SRC = os.path.join(ROOT, "docs", "mage-UI", "企业公众号与个人二维码", "logo.png")
RES = os.path.join(ROOT, "mobile-apps", "capacitor-app", "android", "app", "src", "main", "res")

DENSITIES = {
    "mdpi": 48,
    "hdpi": 72,
    "xhdpi": 96,
    "xxhdpi": 144,
    "xxxhdpi": 192,
}
FOREGROUND_DP = 108  # 自适应图标画布 108dp


def load_logo():
    """载入 logo 并把白底转为透明（保留红色徽标）"""
    im = Image.open(SRC).convert("RGBA")
    px = im.load()
    w, h = im.size
    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            # 近白 → 透明；其余保持（红/深色）
            if r > 236 and g > 236 and b > 236:
                px[x, y] = (r, g, b, 0)
    # 裁掉透明边
    bbox = im.getbbox()
    if bbox:
        im = im.crop(bbox)
    return im


def fit(logo, size, pad_ratio=0.10):
    """把 logo 等比缩放到 size × size 画布中央，四周留 pad_ratio 边距"""
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    inner = int(size * (1 - 2 * pad_ratio))
    w, h = logo.size
    scale = min(inner / w, inner / h)
    nw, nh = max(1, int(w * scale)), max(1, int(h * scale))
    resized = logo.resize((nw, nh), Image.LANCZOS)
    canvas.paste(resized, ((size - nw) // 2, (size - nh) // 2), resized)
    return canvas


def with_bg(icon, bg=(255, 255, 255, 255)):
    """透明前景 → 白底方图"""
    canvas = Image.new("RGBA", icon.size, bg)
    canvas.paste(icon, (0, 0), icon)
    return canvas


def round_mask(img):
    """圆角遮罩（圆形）"""
    size = img.size[0]
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, size - 1, size - 1), fill=255)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(img, (0, 0), mask)
    return out


def main():
    if not os.path.exists(SRC):
        print("✗ 找不到源 logo:", SRC)
        return 1
    logo = load_logo()
    print("源 logo:", SRC, "→ 去白底后尺寸", logo.size)

    total = 0
    for dens, px in DENSITIES.items():
        d = os.path.join(RES, f"mipmap-{dens}")
        os.makedirs(d, exist_ok=True)

        # ① 方图标（白底，留 8% 边距）
        sq = with_bg(fit(logo, px, 0.08))
        sq.convert("RGB").save(os.path.join(d, "ic_launcher.png"))
        total += 1

        # ② 圆图标
        rd = round_mask(with_bg(fit(logo, px, 0.14)))
        rd.save(os.path.join(d, "ic_launcher_round.png"))
        total += 1

        # ③ 自适应前景（108dp 画布，logo 占 ~62% ⇒ pad 19%）
        fg_px = int(round(FOREGROUND_DP * px / 48))
        fg = fit(logo, fg_px, 0.19)
        fg.save(os.path.join(d, "ic_launcher_foreground.png"))
        total += 1

        print(f"  [ok] mipmap-{dens}: ic_launcher {px}px · round {px}px · foreground {fg_px}px")

    # ④ 保证背景色为白（自适应图标底色）
    val = os.path.join(RES, "values", "ic_launcher_background.xml")
    os.makedirs(os.path.dirname(val), exist_ok=True)
    with open(val, "w", encoding="utf-8") as f:
        f.write('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#FFFFFF</color>\n</resources>\n')
    print("  [ok] values/ic_launcher_background.xml = #FFFFFF")
    print(f"完成：共写出 {total} 个图标文件")
    return 0


if __name__ == "__main__":
    sys.exit(main())
