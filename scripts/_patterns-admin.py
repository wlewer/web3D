# -*- coding: utf-8 -*-
"""图案库后台操作的命令行侧车（验证脚本用；直接走服务层，避免需要 admin token）

用法：
  python scripts/_patterns-admin.py snapshot                 # 打印当前启停/排序/参数 JSON
  python scripts/_patterns-admin.py set '<json>{"key":...,"sort":1,"default_params":{...}}'
  python scripts/_patterns-admin.py restore '<json>'         # 还原 snapshot 的输出
  python scripts/_patterns-admin.py preset-create '<json>'
  python scripts/_patterns-admin.py preset-delete <key>
"""
import asyncio
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'backend'))

from app.services import effects_profile  # noqa: E402


async def main() -> int:
    cmd = sys.argv[1] if len(sys.argv) > 1 else ''
    arg = sys.argv[2] if len(sys.argv) > 2 else ''
    if cmd == 'snapshot':
        items = await effects_profile.list_patterns()
        keep = {i['key']: {'enabled': i['enabled'], 'sort': i['sort'], 'default_params': i['default_params']}
                for i in items if not i.get('base')}
        print(json.dumps(keep, ensure_ascii=False))
        return 0
    if cmd == 'set':
        o = json.loads(arg)
        r = await effects_profile.update_pattern(o['key'], enabled=o.get('enabled'),
                                                 sort=o.get('sort'), default_params=o.get('default_params'),
                                                 actor_id='verify', actor_name='verify')
        print(json.dumps(r, ensure_ascii=False))
        return 0
    if cmd == 'restore':
        o = json.loads(arg)
        for key, v in o.items():
            await effects_profile.update_pattern(key, enabled=v.get('enabled'), sort=v.get('sort'),
                                                 default_params=v.get('default_params') or {},
                                                 actor_id='verify', actor_name='verify',
                                                 clear_sort=(v.get('sort') is None))
        print(json.dumps({'ok': True, 'restored': len(o)}))
        return 0
    if cmd == 'preset-create':
        o = json.loads(arg)
        r = await effects_profile.create_preset(o['key'], o.get('label', ''), o['base'],
                                                default_params=o.get('default_params') or {},
                                                enabled=o.get('enabled', True), sort=o.get('sort'),
                                                actor_id='verify', actor_name='verify')
        print(json.dumps(r, ensure_ascii=False))
        return 0
    if cmd == 'preset-delete':
        r = await effects_profile.delete_preset(arg, actor_id='verify', actor_name='verify')
        print(json.dumps(r, ensure_ascii=False))
        return 0
    print('unknown command', cmd, file=sys.stderr)
    return 2


sys.exit(asyncio.run(main()))
