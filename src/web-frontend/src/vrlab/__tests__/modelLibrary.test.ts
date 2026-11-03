/**
 * VRLab 模型库单测（纯函数，Node 环境）
 * ---------------------------------------------------------------------------
 * 为什么必须锁：模型库里混着 **Spark 读不了的格式**（Streamed SOG 的 lod-meta.json 是
 * PlayCanvas 空间树，Spark 不认）。若判定写错，用户点了就是"黑屏/无反应"——3DGS 的经典静默失败。
 */
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_MODELS,
  classifyUrl,
  filterModels,
  formatBytes,
  sortForLab,
  toModelItem,
  type VrModelItem,
} from '../modelLibrary';

describe('modelLibrary · 格式可加载性判定', () => {
  it('Spark 2.2 实测可加载的格式', () => {
    for (const u of [
      '/static-models/a.ply',
      '/static-models/a.spz',
      '/static-models/a.splat',
      '/static-models/a.ksplat',
      '/static-models/a.rad',
      '/static-models/a.sog',
      '/static-models/ztx/10-29/包厢.sog',
    ]) {
      const c = classifyUrl(u);
      expect(c.loadable, `${u} 应可加载`).toBe(true);
    }
  });

  it('PcSogs 解包目录（meta.json）判不可加载：Spark 2.2 解码器不认', () => {
    const c = classifyUrl('/static-models/x/converted/meta.json');
    expect(c.loadable).toBe(false);
    expect(c.format).toBe('pcsogs');
    expect(c.reason).toContain('Spark 2.2');
  });

  it('Streamed SOG 空间树（lod-meta.json）必须判为不可加载并给原因', () => {
    const c = classifyUrl('/static-models/x/lod-meta.json');
    expect(c.loadable).toBe(false);
    expect(c.format).toBe('lod-meta');
    expect(c.reason).toContain('Spark 不读');
  });

  it('未知扩展名判不可加载（不允许"点了没反应"）', () => {
    expect(classifyUrl('/static-models/a.glb').loadable).toBe(false);
    expect(classifyUrl('').loadable).toBe(false);
  });

  it('查询串不影响判定', () => {
    expect(classifyUrl('/a/b.spz?t=123').format).toBe('spz');
  });
});

describe('modelLibrary · 记录归一与排序', () => {
  it('优先选 model_url；不可用时回退 stream_url', () => {
    const a = toModelItem({ id: 'x1', name: '模型A', model_url: '/m/a.spz', stream_url: '/m/a/lod-meta.json' });
    expect(a.url).toBe('/m/a.spz');
    expect(a.loadable).toBe(true);

    // ★ 真实场景：官网记录 model_url 是 meta.json（Spark 2.2 不认）→ 必须回退到 .sog 打包版
    const b = toModelItem({
      id: 'x2',
      name: '模型B',
      model_url: '/m/b/converted/meta.json',
      model_url_fallback: '/m/b/包厢.sog',
    });
    expect(b.url).toBe('/m/b/包厢.sog');
    expect(b.format).toBe('pcsogszip');
    expect(b.loadable).toBe(true);

    const c = toModelItem({ id: 'x3', name: '模型C', model_url: '/m/c/lod-meta.json' });
    expect(c.loadable).toBe(false);
    expect(c.reason).toBeTruthy();
  });

  it('名称兜底：display_name → name → id 前 8 位', () => {
    expect(toModelItem({ id: 'abcdefgh123', display_name: '显示名', name: '内部名' }).label).toBe('显示名');
    expect(toModelItem({ id: 'abcdefgh123', name: '内部名' }).label).toBe('内部名');
    expect(toModelItem({ id: 'abcdefgh123' }).label).toBe('abcdefgh');
  });

  it('排序：可加载优先 → 有缩略图优先 → 体积小优先', () => {
    const mk = (o: Partial<VrModelItem>): VrModelItem => ({
      key: 'k', label: 'l', url: '/x.spz', format: 'spz', source: 'library', loadable: true, ...o,
    });
    const items = [
      mk({ key: 'bad', loadable: false }),
      mk({ key: 'bigWithThumb', bytes: 9_000_000, thumb: '/t.jpg' }),
      mk({ key: 'smallNoThumb', bytes: 1000 }),
      mk({ key: 'smallWithThumb', bytes: 2000, thumb: '/t.jpg' }),
    ];
    const sorted = sortForLab(items).map((m) => m.key);
    expect(sorted[0]).toBe('smallWithThumb');
    expect(sorted[1]).toBe('bigWithThumb');
    expect(sorted[2]).toBe('smallNoThumb');
    expect(sorted[3]).toBe('bad');
  });

  it('搜索：名称与格式都能命中，空串返回全部', () => {
    const items: VrModelItem[] = [
      { key: '1', label: '包厢A', url: '/a/meta.json', format: 'sog', source: 'library', loadable: true },
      { key: '2', label: 'Robot', url: '/b.spz', format: 'spz', source: 'library', loadable: true },
    ];
    expect(filterModels(items, '包厢')).toHaveLength(1);
    expect(filterModels(items, 'SPZ')).toHaveLength(1);
    expect(filterModels(items, '')).toHaveLength(2);
  });

  it('内置模型必须都是可加载的（否则首次打开就点不动）', () => {
    expect(BUILTIN_MODELS.length).toBeGreaterThan(0);
    for (const m of BUILTIN_MODELS) {
      expect(classifyUrl(m.url).loadable, `${m.label} 不可加载`).toBe(true);
      expect(m.loadable).toBe(true);
    }
  });

  it('formatBytes：三档单位 + 空值', () => {
    expect(formatBytes(undefined)).toBe('—');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.0 MB');
  });
});
