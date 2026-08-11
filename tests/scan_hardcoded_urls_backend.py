import os, re

root = "d:/HBuilderProjects/web3D/backend"
pat = re.compile(r'https?://[^\"\'\x60)\s]+')
skip = {"__pycache__", ".git", "node_modules", "venv", ".venv312"}
hits = []
for dp, ds, fs in os.walk(root):
    if any(s in dp for s in skip):
        continue
    for f in fs:
        if not f.endswith(".py"):
            continue
        p = os.path.join(dp, f)
        try:
            t = open(p, encoding="utf-8", errors="ignore").read()
        except Exception:
            continue
        for i, line in enumerate(t.splitlines(), 1):
            if pat.search(line) and "your-domain" not in line:
                hits.append(f"{p}:{i}: {line.strip()[:120]}")

print("\n".join(hits[:120]))
print("---TOTAL---", len(hits))
