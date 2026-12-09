"""5 包一键入队（wsl 放行后执行）：心脏包修正配方 + E8-A×3 + E8-B。

用法：python scripts/enqueue_5packs.py
前置：安全中心已移除 wsl.exe 黑名单（训练通道放行）。
队列串行单飞，直接依次 POST 即可。
"""
import json, time, urllib.request, uuid

BASE = 'http://127.0.0.1:8000'
PACKS = [
    # (import_uid, iters, res, densify, max_frames, val_image, 说明)
    ('orbit_0d9a38ea', 1000, 960, 800, 113, '',           '心脏_修正配方d800i1000（heart公式9032MB）'),
    ('orbit_dff56e8c', 1500, 960, 1200, 0,  'cam_04.png', 'E8-A1 单视角方差'),
    ('orbit_dff56e8c', 1500, 960, 1200, 0,  'cam_12.png', 'E8-A2 单视角方差'),
    ('orbit_dff56e8c', 1500, 960, 1200, 0,  'cam_20.png', 'E8-A3 单视角方差'),
    ('orbit_13e70e7b', 1500, 960, 1200, 0,  'cam_12.png', 'E8-B 48cam同视角对照'),
]


def login():
    req = urllib.request.Request(BASE + '/api/v1/auth/login',
        data=json.dumps({'username': 'admin', 'password': 'Admin123456'}).encode(),
        headers={'Content-Type': 'application/json'})
    return json.loads(urllib.request.urlopen(req, timeout=30).read())['data']['access_token']


def enqueue(token, imp, iters, res, dens, mf, val):
    b = uuid.uuid4().hex
    parts = ''.join(
        f'--{b}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'
        for k, v in [('import_uids', imp), ('iters', str(iters)), ('res', str(res)),
                     ('densify_until', str(dens)), ('seed', 'auto'),
                     ('max_frames', str(mf)), ('val_image', val)])
    req = urllib.request.Request(BASE + '/api/v1/generation/opensplat/cpu-native/queue',
        data=(''.join(parts) + f'--{b}--\r\n').encode(),
        headers={'Authorization': 'Bearer ' + token, 'Content-Type': f'multipart/form-data; boundary={b}'})
    return json.loads(urllib.request.urlopen(req, timeout=60).read())


def main():
    token = login()
    for i, (imp, it, res, dn, mf, val, note) in enumerate(PACKS, 1):
        r = enqueue(token, imp, it, res, dn, mf, val)
        item = (r.get('items') or [{}])[0]
        print(f"[{i}/5] {note}: uid={item.get('uid')} state={item.get('state')}")
    print('\n全部入队完成。串行执行约 21 分钟/包，共 ~1h45m。')
    print('判断成败：models/opensplat/{uid}.meta.json 的 holdout_eval.psnr + telemetry.resources.rss_peak_mb')


if __name__ == '__main__':
    main()
