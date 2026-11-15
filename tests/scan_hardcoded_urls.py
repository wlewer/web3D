import os, re, sys

root = sys.argv[1] if len(sys.argv) > 1 else "d:/HBuilderProjects/web3D/src/web-frontend/src"
pat = re.compile(r'https?://[^\"\'\x60)\s]+')
skip_dirs = {"node_modules", ".git", "dist", "oldfile"}
hits = []
for dp, ds, fs in os.walk(root):
    if any(s in dp for s in skip_dirs):
        continue
    for f in fs:
        if not f.endswith((".ts", ".tsx", ".vue", ".js")):
            continue
        p = os.path.join(dp, f)
        try:
            t = open(p, encoding="utf-8", errors="ignore").read()
        except Exception:
            continue
        for i, line in enumerate(t.splitlines(), 1):
            if pat.search(line) and "import.meta.env" not in line and "your-domain" not in line:
                hits.append(f"{p}:{i}: {line.strip()[:130]}")

print("\n".join(hits[:200]))
print("---TOTAL---", len(hits))
