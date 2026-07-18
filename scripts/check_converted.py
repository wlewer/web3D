import os, json, sys
sys.stdout.reconfigure(encoding='utf-8')

p = r'D:\HBuilderProjects\web3D\models\converted'
dirs = os.listdir(p)

done = []
failed = []
for d in dirs:
    dp = os.path.join(p, d)
    if not os.path.isdir(dp):
        continue
    has_meta = os.path.isfile(os.path.join(dp, 'meta.json'))
    has_status = os.path.isfile(os.path.join(dp, 'status.json'))
    webp_count = len([f for f in os.listdir(dp) if f.endswith('.webp')])
    if has_meta:
        sz = os.path.getsize(os.path.join(dp, 'meta.json')) / 1024
        done.append((d, sz, webp_count))
    elif has_status:
        with open(os.path.join(dp, 'status.json'), 'r', encoding='utf-8') as f:
            s = json.load(f)
        msg = s.get('message', '')[:120]
        status = s.get('status', '')
        failed.append((d, status, msg))

print(f"Success: {len(done)}, Failed: {len(failed)}, Total dirs: {len(dirs)}")
if done:
    print("=== SUCCESS ===")
    for d, sz, wc in done:
        print(f"  {d[:8]}... meta={sz:.0f}KB webp={wc}")
if failed:
    print("=== FAILED ===")
    for d, status, msg in failed:
        clean_msg = msg.replace('\n', ' ').replace('\r', '')
        print(f"  {d[:8]}... [{status}] {clean_msg[:80]}")
