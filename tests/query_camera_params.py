"""查 models_3d 中可疑模型的 camera_params（d 距离）——萎缩一团取证用（SQLite 直查）。"""
import json
import os
import sqlite3

DB = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'backend', 'web3d.db')
KWS = ['壁炉', '火星', '建造', '四合院', '石头绿植']

con = sqlite3.connect(DB)
cols = [r[1] for r in con.execute('PRAGMA table_info(models_3d)').fetchall()]
cam_col = 'camera_params' if 'camera_params' in cols else next(
    (c for c in cols if 'camera' in c.lower()), None)
print('camera 列 =', cam_col)
for kw in KWS:
    for r in con.execute(
            f"SELECT id, name, {cam_col} FROM models_3d WHERE name LIKE ?",
            (f'%{kw}%',)).fetchall():
        cp = r[2]
        d = None
        if cp:
            try:
                d = json.loads(cp).get('d')
            except Exception:
                d = 'parse-fail'
        print(f'id={r[0]} name={r[1]} d={d} raw={(cp or "")[:160]}')
con.close()
