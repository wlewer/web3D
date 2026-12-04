# -*- coding: utf-8 -*-
"""特效档案（effect_profiles）命令行侧车（验收用；直接走服务层，免 admin token）

用法：
  python scripts/_profile-admin.py get                  # 打印 default 档案 {payload...}
  python scripts/_profile-admin.py save '<json>'        # 保存（json = payload）
"""
import asyncio
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'backend'))

from app.services import effects_profile  # noqa: E402


async def main() -> int:
    cmd = sys.argv[1] if len(sys.argv) > 1 else ''
    if cmd == 'get':
        row = await effects_profile.get_profile('default')
        print(json.dumps(row or {}, ensure_ascii=False))
        return 0
    if cmd == 'save':
        payload = json.loads(sys.argv[2])
        r = await effects_profile.save_profile('default', payload, name=payload.get('name') or '',
                                               status='published', actor_id='verify', actor_name='verify')
        print(json.dumps({k: r.get(k) for k in ('key', 'version', 'status')}, ensure_ascii=False))
        return 0
    print('unknown command', cmd, file=sys.stderr)
    return 2


sys.exit(asyncio.run(main()))
