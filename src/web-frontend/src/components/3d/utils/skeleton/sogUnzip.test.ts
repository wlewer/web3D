/**
 * S2-2：unzipSogZip（SOG ZIP 解包调度）单测。
 *
 * 覆盖：① 解包产物与 fflate `unzipSync` 逐字节一致（兜底路径 = 旧实现等价性）；
 *       ② signal 已中止 → AbortError（与管线其它中止点同语义）；
 *       ③ 非法 ZIP 数据 → 拒绝。
 *
 * 说明：node 测试环境无浏览器 Worker（构造即抛）⇒ 本文件天然走**主线程兜底路径**；
 * worker 路径与兜底调用的是**同一个 fflate unzipSync**，协议/transfer 层留给真机回归
 * （加载真实 .sog 包观察「ZIP 解包完成」阶段日志与主线程可交互性）。
 */
import { describe, expect, it } from 'vitest';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { unzipSogZip } from './sogUnzip';

describe('unzipSogZip（S2-2：SOG ZIP 解包调度）', () => {
  it('解包产物与 fflate unzipSync 逐字节一致（meta.json + 多数据文件）', async () => {
    const metaJson = JSON.stringify({ count: 3, version: 2, means: { files: ['means_l.webp'] } });
    const meansBytes = new Uint8Array([1, 2, 3, 4, 250, 0, 88]);
    const sh0Bytes = new Uint8Array([9, 8, 7, 6]);
    const zipped = zipSync({
      'meta.json': strToU8(metaJson),
      'means_l.webp': meansBytes,
      'sh0.webp': sh0Bytes,
    });

    const out = await unzipSogZip(zipped);
    const expectOut = unzipSync(zipped);

    expect(Object.keys(out).sort()).toEqual(['means_l.webp', 'meta.json', 'sh0.webp']);
    expect(new TextDecoder().decode(out['meta.json'])).toBe(metaJson);
    expect([...out['means_l.webp']]).toEqual([...expectOut['means_l.webp']]);
    expect([...out['sh0.webp']]).toEqual([...expectOut['sh0.webp']]);
  });

  it('带子路径的包内文件按原始路径原样返回（basename 归一属调用方职责）', async () => {
    const zipped = zipSync({
      'meta.json': strToU8('{}'),
      'textures/means_l.webp': new Uint8Array([1, 2]),
    });
    const out = await unzipSogZip(zipped);
    expect(Object.keys(out).sort()).toEqual(['meta.json', 'textures/means_l.webp']);
  });

  it('signal 已中止 → 抛 AbortError（不解包）', async () => {
    const zipped = zipSync({ 'meta.json': strToU8('{}') });
    const ac = new AbortController();
    ac.abort();
    await expect(unzipSogZip(zipped, ac.signal)).rejects.toThrow(/中止/);
  });

  it('非法 ZIP 数据 → 拒绝（错误来自解包器，不静默吞掉）', async () => {
    await expect(unzipSogZip(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).rejects.toThrow();
  });
});
