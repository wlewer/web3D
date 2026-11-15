"""批量修复「萎缩一团」模型（2026-10-13）。

根因（探针+PLY 百分位实锤）：
  四个报障模型的训练输出都是「大坐标 + 细 splat」——colmap 未归一化尺度：
    · 壁炉的客厅  d7c90b1b  内容half≈16   splat中位0.0044  ratio 2.8e-4  floaters→±244
    · 竹木林      23ebe85c  内容half≈45   splat中位0.0084  ratio 1.9e-4  floaters→±94
    · NASA火星车  8d5c3046   内容half≈44   splat中位0.0023  ratio 5.3e-5  floaters→±289
    · 建造设计    96fe38b6   内容half≈245  splat中位0.015   ratio 6.2e-5  floaters→±2166
  健康模型（四合院 ratio 2.9e-4 且 bbox 紧凑）渲染清晰。
  floaters 撑爆 bbox ⇒ auto-fit 太远 ⇒ 内容萎缩成团；splat 过细 ⇒ intrinsically 柔。
修复（双管齐下）：
  A. 引擎侧（已落地 m10-renderer.js）：CPU centers 百分位重算紧凑 sceneBound。
  B. 数据侧（本脚本）：normalize-ply.py 过滤 floaters + position-only 压缩到
     目标密度比 0.0012（splat 中位/内容 half，参照四合院量级），重转 sog bundle，
     更新 DB stream_url 指向修复产物，并清空历史坏机位 camera_params。

用法：python tests/batch-fix-shrink-models.py [--dry-run]
"""
import os
import subprocess
import sys
import sqlite3

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PY = os.path.join(ROOT, '.venv312', 'Scripts', 'python.exe')
DB = os.path.join(ROOT, 'backend', 'web3d.db')
MODELS = [
    ('6a83e1d6-72ca-4054-98a6-ea6d7a8c22b2', '壁炉的客厅', 'd7c90b1b'),
    ('9a9ffec3-55fd-4b81-a49b-f1b889220d1b', '竹木林', '23ebe85c'),
    ('50ce21d2-00a0-4d64-88a4-48239cd5e63b', 'NASA 的火星车', '8d5c3046'),
    ('d69256fe-4177-4d44-bfb2-2b06892603b0', '建造设计', '96fe38b6'),
]
TARGET_RATIO = '0.0012'
MARGIN = '0.15'


def run(cmd, **kw):
    print('  $', ' '.join(cmd))
    # Windows 下 splat-transform 是 .cmd shim，需 shell=True 才能经 PATH 解析
    return subprocess.run(' '.join(f'"{c}"' if ' ' in c else c for c in cmd),
                          cwd=ROOT, shell=True, **kw)


def main():
    dry = '--dry-run' in sys.argv
    con = sqlite3.connect(DB)
    for mid, name, h in MODELS:
        d = os.path.join(ROOT, 'models', 'supersplat', h)
        ply = os.path.join(d, 'output.ply')
        out_ply = os.path.join(d, 'output-fixed.ply')
        out_sog = os.path.join(d, 'model-fixed.sog')
        print(f'\n=== {name} ({h}) ===')
        if not os.path.exists(ply):
            print('  - 无源 PLY，跳过')
            continue
        if dry:
            print('  [dry-run] 跳过执行')
            continue
        r = run([PY, '-X', 'utf8', 'tests/normalize-ply.py', ply, out_ply,
                 '--target-ratio', TARGET_RATIO, '--margin', MARGIN])
        if r.returncode != 0:
            print('  ✗ 归一失败')
            continue
        r = run(['splat-transform', '-g', '0', '-w', out_ply, out_sog])
        if r.returncode != 0 or not os.path.exists(out_sog):
            print('  ✗ 转换失败')
            continue
        size = os.path.getsize(out_sog) / 1024 / 1024
        cur = con.execute(
            'UPDATE models_3d SET stream_url=?, camera_params=NULL WHERE id=?',
            (f'/static-models/supersplat/{h}/model-fixed.sog', mid))
        con.commit()
        print(f'  OK {out_sog} ({size:.1f}MB) DB rows={cur.rowcount}')
    con.close()
    print('\n完成。重启后端/前端后到 showcase 验证四模型。')


if __name__ == '__main__':
    main()
