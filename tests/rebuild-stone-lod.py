# -*- coding: utf-8 -*-
"""
rebuild-stone-lod.py — 石头绿植园 LOD 数据根治（floaters 清洗 → 重转 lod-meta → 原子替换）
=========================================================================================
根因（2026-10-13 实测）：lod-meta 的 tree.bound 对角线 2697 米（对照正常模型 2 米）——
原始 PLY 训练数据的 floaters 撑爆包围盒 ⇒ 引擎 auto-fit 拉到极远 ⇒ 模型只占画面 5%，
海报撤了、四层在跑，但用户看到的是"小点 + 巨大模糊斑块"，闭环观赏价值归零。

修复：官方 -F（--filter-floaters）清洗 → 重转 lod-meta（多层级分块）→ 备份旧产物后替换。
不缩放：模型主体本身 ~20-30m（DB 相机参数 distance≈18.7 与之匹配），洗掉 floaters 后
bound 自然收缩到主体尺度，相机参数语义保持不变。

步骤（逐步心跳输出，防执行器空闲超时）：
  1. splat-transform output.ply -F clean.ply          （约 3~8 分钟）
  2. splat-transform clean.ply --info -j              （确认新 bound）
  3. splat-transform clean.ply -d 1500000 coarse.ply  （抽稀粗档）
  4. splat-transform clean.ply --tag-lod 0 coarse.ply --tag-lod 1 lod-meta.new --lod-chunk-count 262144
  5. 备份旧 lod-meta.json → lod-meta.bak.json；瓦片目录 0_x/... → bak/；新产物落位
"""
import subprocess, threading, time, sys, os, json, shutil

CLI = shutil.which('splat-transform')
if not CLI:
    print('❌ 找不到 splat-transform CLI', flush=True); sys.exit(1)
print('CLI =', CLI, flush=True)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'models', 'supersplat', '8c77631c', 'output.ply')
CLEAN = os.path.join(ROOT, 'models', 'supersplat', '8c77631c-clean.ply')
COARSE = os.path.join(ROOT, 'models', 'supersplat', '8c77631c-coarse.ply')
NEWDIR = os.path.join(ROOT, 'models', 'supersplat', '8c77631c-newlod')
BAKDIR = os.path.join(ROOT, 'models', 'supersplat', '8c77631c-lodbak')
DEST = os.path.join(ROOT, 'models', 'supersplat', '8c77631c')


def run(cmd, tag):
    print(f'[{tag}] $ {" ".join(cmd)}', flush=True)
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                         encoding='utf-8', errors='replace', cwd=ROOT)
    def heart():
        n = 0
        while p.poll() is None:
            time.sleep(10); n += 1
            print(f'[{tag}] ...运行中 {n*10}s', flush=True)
    threading.Thread(target=heart, daemon=True).start()
    out = p.communicate()[0]
    tail = '\n'.join(out.strip().splitlines()[-4:])
    print(f'[{tag}] exit={p.returncode}\n{tail}', flush=True)
    if p.returncode != 0:
        print(f'[{tag}] ❌ 失败，终止', flush=True); sys.exit(1)
    return out


def step(msg):
    print(f'\n===== {msg} =====', flush=True)


t0 = time.time()
step('1/5 floaters 清洗（438MB，最耗时）')
run([CLI, SRC, '-F', CLEAN], 'clean')

step('2/5 确认清洗后 bound')
info = run([CLI, CLEAN, '--info', '-j'], 'info')
try:
    j = json.loads(info[info.index('{'):])
    print('bound/统计:', json.dumps(j, ensure_ascii=False)[:400], flush=True)
except Exception as e:
    print('info 解析失败（继续）:', e, flush=True)

step('3/5 抽稀粗档（150 万点）')
run([CLI, CLEAN, '-d', '1500000', COARSE], 'coarse')

step('4/5 组装 lod-meta（多层级分块）')
os.makedirs(NEWDIR, exist_ok=True)
newmeta = os.path.join(NEWDIR, 'lod-meta.json')
run([CLI, CLEAN, '--tag-lod', '0', COARSE, '--tag-lod', '1', newmeta,
     '--lod-chunk-count', '65536'], 'lod')
bm = json.load(open(newmeta, encoding='utf-8'))
bnd = bm['tree']['bound']
diag = sum((bnd['max'][i] - bnd['min'][i]) ** 2 for i in range(3)) ** 0.5
print(f'新 bound 对角线: {diag:.1f} 米（旧 2697.5 米）counts={bm.get("counts")}', flush=True)

step('5/5 备份旧产物 + 原子替换')
os.makedirs(BAKDIR, exist_ok=True)
old_meta = os.path.join(DEST, 'lod-meta.json')
if os.path.exists(old_meta):
    shutil.copy2(old_meta, os.path.join(BAKDIR, 'lod-meta.json'))
for name in os.listdir(DEST):
    p = os.path.join(DEST, name)
    if os.path.isdir(p) and '_' in name:
        shutil.move(p, os.path.join(BAKDIR, name))
shutil.copy2(old_meta, old_meta + '.tmp') if os.path.exists(old_meta) else None
# 替换：新 lod-meta 与其瓦片目录搬入 DEST
for name in os.listdir(NEWDIR):
    src = os.path.join(NEWDIR, name)
    dst = os.path.join(DEST, name)
    if os.path.isdir(dst):
        shutil.rmtree(dst)
    shutil.move(src, dst)
shutil.copy2(newmeta, old_meta)
print(f'✅ 替换完成；旧产物备份在 {BAKDIR}', flush=True)
print(f'总耗时 {time.time()-t0:.0f}s', flush=True)
