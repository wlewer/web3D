"""
_verify_197_198.py —— #197 auto_lod 忽略 / #198 批量上传 LOD 转换串行 的行为验证

背景（用户实锤）：
  #197 批量上传时前端传 auto_lod=False，但曾一度被整个函数体忽略 ⇒ 每个 ≥30MB 模型
       各自触发分钟级 LOD ⇒ 内存打满 ⇒ admin/models 列表 500。
  #198 批量上传多个 ≥20MB 文件会在调度层同时派发多个 PLY→SOG 转换 ⇒ 抢内存/互相拖慢。

验证策略（不真的跑分钟级转换，只验证【调度决策】与【闸门串行】）：
  ① #197：monkeypatch 尺寸判定 + _spawn，捕获被派发的协程名（_lod_task/_convert_task/
     _unpack_task），断言 auto_lod=False 时**绝不**派发重通道 _lod_task。
  ② #198：把 splat_client.convert_ply_to_sog 换成慢协程探针，并发跑 5 个 _convert_task，
     断言「同时在转换的并发峰值 == 1」（即闸门真的把它们串成一个一个来）。

用法（必须在 backend 目录、用 .venv312 跑）：
    cd backend && D:/HBuilderProjects/web3D/.venv312/Scripts/python.exe ../tests/_verify_197_198.py
"""
import asyncio
import os
import sys
import tempfile

sys.path.insert(0, os.path.abspath('.'))  # backend
import app.services.auto_convert as ac  # noqa: E402

results = []


def check(name, cond, detail=''):
    results.append((name, bool(cond)))
    print(('  ✅ ' if cond else '  ❌ ') + name + (('  — ' + detail) if detail else ''))


def task_name(coro):
    """取出被派发协程的函数名（_lod_task / _convert_task / _unpack_task）"""
    try:
        return coro.cr_code.co_name
    except Exception:
        return '?'


def which_task(auto_lod, ext='.ply', unpack_sog=False, build_lod=True, auto_conv=True):
    """调用 schedule_auto_convert，返回被派发的任务名列表（不真正执行，成功后立即 close）"""
    spawned = []
    orig_spawn = ac._spawn
    orig_build, orig_unpack, orig_conv = ac.should_build_lod, ac.should_unpack_sog, ac.should_auto_convert
    ac._spawn = lambda coro: spawned.append(coro)
    ac.should_build_lod = lambda p: build_lod
    ac.should_unpack_sog = lambda p: unpack_sog
    ac.should_auto_convert = lambda p: auto_conv
    try:
        with tempfile.NamedTemporaryFile(suffix=ext, delete=False) as f:
            f.write(b'0' * 1024)
            path = f.name
        ac.schedule_auto_convert('verify-id', path, auto_lod=auto_lod)
    finally:
        ac._spawn = orig_spawn
        ac.should_build_lod, ac.should_unpack_sog, ac.should_auto_convert = orig_build, orig_unpack, orig_conv
    names = [task_name(c) for c in spawned]
    for c in spawned:          # 防止 "coroutine never awaited" 告警
        try:
            c.close()
        except Exception:
            pass
    return names


async def test_gate_serialization():
    """并发 5 个 _convert_task，测量同时在跑的转换数峰值"""
    probe = {'cur': 0, 'max': 0, 'calls': 0}

    async def fake_convert(src, dst):
        probe['calls'] += 1
        probe['cur'] += 1
        probe['max'] = max(probe['max'], probe['cur'])
        await asyncio.sleep(0.06)          # 模拟耗时转换
        probe['cur'] -= 1
        return {'ok': True}

    async def health_ok():
        return True

    orig_health, orig_convert = ac.splat_client.check_health, ac.splat_client.convert_ply_to_sog
    ac.splat_client.check_health = health_ok
    ac.splat_client.convert_ply_to_sog = fake_convert
    paths = []
    try:
        tasks = []
        for i in range(5):
            with tempfile.NamedTemporaryFile(suffix='.ply', delete=False) as f:
                f.write(b'x' * 512)
                paths.append(f.name)
            tasks.append(asyncio.create_task(ac._convert_task(f'gate-id-{i}', paths[i])))
        await asyncio.gather(*tasks)
    finally:
        ac.splat_client.check_health = orig_health
        ac.splat_client.convert_ply_to_sog = orig_convert
        for p in paths:
            try:
                os.unlink(p)
            except Exception:
                pass
    return probe


def main():
    print('=' * 68)
    print('#197 —— auto_lod 是否被忽略（批量 False 应避开分钟级 LOD 重通道）')
    print('=' * 68)

    # 分支 1：≥30MB 高斯源（.ply）
    n = which_task(auto_lod=True, ext='.ply', unpack_sog=False, build_lod=True)
    check('单传 auto_lod=True / ≥30MB .ply ⇒ 派发 LOD 任务', n == ['_lod_task'], str(n))

    n = which_task(auto_lod=False, ext='.ply', unpack_sog=False, build_lod=True)
    check('批量 auto_lod=False / ≥30MB .ply ⇒ **不**派发 LOD（走廉价 SOG 转换）',
          '_lod_task' not in n and n == ['_convert_task'], str(n))

    # 分支 2：源 SOG 需解包
    n = which_task(auto_lod=True, ext='.sog', unpack_sog=True, build_lod=True)
    check('单传 auto_lod=True / ≥30MB .sog ⇒ 派发 LOD 任务', n == ['_lod_task'], str(n))

    n = which_task(auto_lod=False, ext='.sog', unpack_sog=True, build_lod=True)
    check('批量 auto_lod=False / ≥30MB .sog ⇒ 降级廉价解包（不建 LOD）',
          '_lod_task' not in n and n == ['_unpack_task'], str(n))

    # 分支 3：<30MB 小文件不应触发 LOD（无论开关）
    n = which_task(auto_lod=True, ext='.ply', unpack_sog=False, build_lod=False)
    check('<30MB .ply ⇒ 不建 LOD（走 SOG 转换）', '_lod_task' not in n, str(n))

    print()
    print('=' * 68)
    print('#198 —— 批量上传的 PLY→SOG 是否被 _CONVERT_GATE 串成一个一个来')
    print('=' * 68)
    probe = asyncio.run(test_gate_serialization())
    nogate = '--nogate' in sys.argv
    if nogate:
        # ★ 阴性对照：把闸门换成空锁后重跑。若断言【不成立】（并发仍为 1），
        #   说明串行其实来自别处（可能关联 asyncio/IO 假象），#198 判据就是假绿。
        class _NoGate:
            async def __aenter__(self):
                return None

            async def __aexit__(self, *a):
                return False

        print('  ★ 阴性对照模式：临时把 _CONVERT_GATE 换成空锁')
        probe1 = probe
        ac._CONVERT_GATE = _NoGate()
        probe2 = asyncio.run(test_gate_serialization())
        check('移除闸门后并发峰值应 >1（否则 #198 判据是假绿）', probe2['max'] > 1,
              f'有闸门={probe1["max"]} / 无闸门={probe2["max"]}')
        return

    check(f'并发 5 个转换 ⇒ 同时转换峰值 == 1（实测 {probe["max"]}）', probe['max'] == 1,
          f'转换调用次数={probe["calls"]}')
    check(f'5 个任务全部执行到了转换环节（实测 {probe["calls"]}）', probe['calls'] == 5)

    print()
    ok = sum(1 for _, c in results if c)
    print(f'==== 结果：{ok}/{len(results)} 通过 ====')
    if ok != len(results):
        print('❌ 存在未通过项')
        sys.exit(1)
    print('✅ #197 / #198 全部通过')


if __name__ == '__main__':
    main()
