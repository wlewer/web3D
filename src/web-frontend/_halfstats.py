from PIL import Image
for name in ["ab-same.png", "ab-tiers.png"]:
    im = Image.open(f"test-artifacts/{name}").convert("L")
    w, h = im.size
    l = im.crop((0,0,w//2,h)); r = im.crop((w//2,0,w,h))
    def st(img):
        px = list(img.getdata()); return round(sum(px)/len(px),1), max(px)
    print(name, "size", (w,h), "left", st(l), "right", st(r))
