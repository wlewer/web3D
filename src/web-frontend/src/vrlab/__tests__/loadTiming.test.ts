/**
 * VRLab · 加载耗时打点单测
 * ---------------------------------------------------------------------------
 * 为什么必须锁：加载数据一旦算错（分位、null 处理、吞吐），
 * 上线后就只能看着"1.2s"这种没有分段信息的数字猜瓶颈。
 */
import { describe, expect, it } from 'vitest';
import { formatLoad, formatLoadLine, summarizeLoads, type LoadEvent } from '../loadTiming';

const ev = (o: Partial<LoadEvent>): LoadEvent => ({
  model: 'a.spz',
  at: 1000,
  downloadMs: 100,
  decodeMs: 200,
  transformMs: 1,
  boundsMs: 0,
  firstFrameMs: 30,
  totalMs: 331,
  splats: 1234,
  tiles: 0,
  kind: 'model',
  ...o,
});

describe('loadTiming · 汇总', () => {
  it('空输入不报错，分位为 0', () => {
    const s = summarizeLoads([]);
    expect(s.count).toBe(0);
    expect(s.last).toBeNull();
    expect(s.total).toEqual({ p50: 0, p90: 0, min: 0, max: 0 });
    expect(s.throughputKBps).toBe(0);
  });

  it('分位与极值按毫秒保留 1 位小数', () => {
    const s = summarizeLoads([
      ev({ totalMs: 100.04 }),
      ev({ totalMs: 200.06 }),
      ev({ totalMs: 300.09 }),
      ev({ totalMs: 400.01 }),
    ]);
    expect(s.count).toBe(4);
    expect(s.total.min).toBe(100);
    expect(s.total.max).toBe(400);
    expect(Number.isFinite(s.total.p50)).toBe(true);
    // 1 位小数（用 toFixed 往返判断，避免浮点取模误差）
    expect(Number(s.total.p50.toFixed(1))).toBe(s.total.p50);
  });

  it('download/decode/firstFrame 为 null 的样本不参与分位（不得拉低均值）', () => {
    const s = summarizeLoads([
      ev({ downloadMs: null, decodeMs: 500, firstFrameMs: null }),
      ev({ downloadMs: 100, decodeMs: 100, firstFrameMs: 20 }),
    ]);
    expect(s.download.p50).toBe(100); // 只有一条有效
    expect(s.decode.p90).toBeGreaterThanOrEqual(100);
    expect(s.firstFrame.p50).toBe(20);
  });

  it('吞吐按最后一次 bytes/total 估算（KB/s）', () => {
    const s = summarizeLoads([ev({ bytes: 2 * 1024 * 1024, totalMs: 1000 })]);
    expect(s.throughputKBps).toBe(2048);
  });

  it('last 指向最后一条事件', () => {
    const a = ev({ model: 'x' });
    const b = ev({ model: 'y' });
    expect(summarizeLoads([a, b]).last?.model).toBe('y');
  });
});

describe('loadTiming · 文案', () => {
  it('formatLoad 输出总耗时 + 分段 + 高斯数', () => {
    const t = formatLoad(ev({ totalMs: 1283.4, downloadMs: 420.2, decodeMs: 610.5, transformMs: 2.1, firstFrameMs: 190.0 }));
    expect(t).toContain('1283.4ms');
    expect(t).toContain('下载 420.2');
    expect(t).toContain('解码 610.5');
    expect(t).toContain('首帧 190');
    expect(t).toContain('1,234 高斯');
  });

  it('formatLoad 空值给 —', () => {
    expect(formatLoad(null)).toBe('—');
    expect(formatLoad(undefined)).toBe('—');
  });

  it('formatLoad 瓦片事件标出块数', () => {
    expect(formatLoad(ev({ tiles: 1, kind: 'tiles' }))).toContain('1 瓦片');
  });

  it('formatLoadLine 是单行（不含换行），且含四段耗时', () => {
    const line = formatLoadLine(ev({}));
    expect(line).not.toContain('\n');
    expect(line).toMatch(/dl 100.*dec 200.*tf 1.*ff 30/);
  });
});

