/**
 * splitPanelsByMode 单测 —— 面板渲染模式的分流（M3 不变量）
 * ============================================================================
 * 钉的是"同一块内容只画一遍"：
 *   · panelMode 缺省 = surface（已发布旧场景没有这个键，改默认值就是全量视觉变更）；
 *   · overlay 模式下，交互型（table/kpi/status/line）走浮层，
 *     **媒体型（image/video/sign）仍走 3D 贴片** —— 它们要能被几何遮挡、要进截图；
 *   · 两个产物必须**互斥且完备**（surface ∪ overlay = 全部，且交集为空）。
 *     少一条就会出现"画两遍（叠影）"或"哪一层都没画（凭空少一块内容）"。
 *
 * @date 2026-11-07
 */
import { describe, expect, it } from 'vitest';
import { splitPanelsByMode } from './SceneOverlayLayer';
import type { ManifestPanel, SceneManifest } from './manifestClient';

const panel = (id: string, component: ManifestPanel['component']): ManifestPanel => ({
  id,
  component,
  instanceId: null,
  anchor: [0, 1, 0],
  worldAnchor: [0, 1, 0],
  size: { w: 0.6, h: 0.4 },
  binding: { datasourceId: 'ds', fields: [], refreshMs: 5000 },
});

const manifest = (panelMode: 'surface' | 'overlay' | 'auto' | undefined): SceneManifest => ({
  manifestVersion: 3,
  sceneId: 's',
  name: 't',
  generatedAt: null,
  coordinateSystem: {},
  room: null,
  products: [],
  stats: { productCount: 0, hotspotCount: 0, noteCount: 0 },
  cruise: { enabled: false, intervalMs: 4000 },
  panels: [panel('kpi1', 'kpi'), panel('tbl1', 'table'), panel('img1', 'image'), panel('vid1', 'video'), panel('sign1', 'sign')],
  ...(panelMode ? { overlay: { panelMode } } : {}),
} as SceneManifest);

describe('splitPanelsByMode', () => {
  it('★ 缺省（旧场景没有 overlay 键）= 全部走 3D 贴片，浮层一个都不接', () => {
    const r = splitPanelsByMode(manifest(undefined));
    expect(r.overlay).toHaveLength(0);
    expect(r.surface).toHaveLength(5);
  });

  it('overlay 模式：交互型 + 展签进浮层；**媒体型仍留在贴片层**（要能被遮挡/能进截图）', () => {
    const r = splitPanelsByMode(manifest('overlay'));
    // ★ 展签在**显式 overlay** 下也浮起来（作者明确"全浮"就全浮）；
    //   而在 auto 下它留在 3D —— 展签是空间标牌，贴墙才有意义。
    expect(r.overlay.map((p) => p.id).sort()).toEqual(['kpi1', 'sign1', 'tbl1']);
    expect(r.surface.map((p) => p.id).sort()).toEqual(['img1', 'vid1']);
  });

  it('auto 模式：只有 AUTO_OVERLAY 里的交互型进浮层', () => {
    const r = splitPanelsByMode(manifest('auto'));
    expect(r.overlay.map((p) => p.id).sort()).toEqual(['kpi1', 'tbl1']);
  });

  it('★ 互斥且完备：并集等于全部面板、交集为空（少一条就是叠影或凭空少内容）', () => {
    for (const mode of [undefined, 'surface', 'overlay', 'auto'] as const) {
      const m = manifest(mode);
      const r = splitPanelsByMode(m);
      const all = new Set((m.panels ?? []).map((p) => p.id));
      const union = new Set([...r.surface, ...r.overlay].map((p) => p.id));
      expect(union.size).toBe(all.size);
      expect([...union].every((id) => all.has(id))).toBe(true);
      const inter = r.surface.filter((s) => r.overlay.some((o) => o.id === s.id));
      expect(inter).toHaveLength(0);
    }
  });
});
