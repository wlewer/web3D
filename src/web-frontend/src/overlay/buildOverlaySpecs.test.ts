/**
 * buildOverlaySpecs 单测 —— 「两个宿主吃同一份规格」这件事必须可证，不靠肉眼
 * ============================================================================
 * 钉住的是计划 §3.2 与 M1 里**纯函数就能验**的四条：
 *   ① 世界锚点只走既有真源（composer=cardWorldAnchor / manifest=worldAnchor），这里不重算链；
 *   ② surface(米)→overlay(像素) 在已知距离下的换算（所见即所得的支点）；
 *   ③ 渲染模式判定：缺省必须 surface（旧场景零变化）、auto 规则、媒体永不下沉 DOM；
 *   ④ active 与 distanceDisplay：同一面板两条路永不同时激活、看板族才吃 cullM。
 * @date 2026-11-07
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildOverlaySpecs, resolvePanelRenderMode } from './buildOverlaySpecs';
import { CARD_KINDS, renderOverlayCard } from './cardRegistry';
import type { OverlaySpec } from './types';
import type {
  SceneCard,
  SceneInstance,
  ScenePanel,
} from '@/admin/modules/scene-composer/types';

const binding = { datasourceId: 'ds-1', fields: [{ label: '温度', path: '$.temp', unit: '°C' }], refreshMs: 2000 };

const panel = (over: Partial<ScenePanel> = {}): ScenePanel => ({
  id: 'p1',
  instanceId: null,
  anchor: [0, 0, -5],
  size: { w: 0.5, h: 0.3 },
  component: 'kpi',
  binding,
  ...over,
} as ScenePanel);

const card = (over: Partial<SceneCard> = {}): SceneCard => ({
  id: 'c1',
  kind: 'gauge',
  instanceId: null,
  anchor: [1, 2, 3],
  sizePx: { w: 88, h: 88 },
  priority: 30,
  placement: 'billboard',
  occlusion: 'dim',
  content: { thresholds: [38, 40] },
  binding,
  ...over,
} as SceneCard);

/** 只用到摆放链上的字段：其余（模型/fit）在锚点解析里恒等 */
const instance = (over: Partial<SceneInstance> = {}): SceneInstance => ({
  instanceId: 'i1',
  transform: { position: [1, 0, 0], rotation: [0, 0, 0], scale: 1 },
  model: {},
  fit: {},
  ...over,
} as unknown as SceneInstance);

const manifestPanel = (over: Record<string, unknown> = {}) => ({
  id: 'mp1',
  component: 'kpi',
  instanceId: null,
  anchor: [0, 0, 0],
  worldAnchor: [7, 8, 9],
  size: { w: 0.5, h: 0.3 },
  binding,
  ...over,
});

const manifestCard = (over: Record<string, unknown> = {}) => ({
  id: 'mc1',
  kind: 'gauge',
  instanceId: null,
  anchor: [0, 0, 0],
  worldAnchor: [4, 5, 6],
  sizePx: { w: 88, h: 88 },
  priority: 30,
  placement: 'world',
  occlusion: 'dim',
  binding,
  ...over,
});

const byId = (specs: OverlaySpec[], id: string) => specs.find((s) => s.id === id);

describe('buildOverlaySpecs —— 世界锚点解析', () => {
  it('场景级卡片（instanceId=null）锚点即世界坐标，原样透传', () => {
    const s = byId(buildOverlaySpecs({ cards: [card()] }), 'c1')!;
    expect(s.anchor).toEqual([1, 2, 3]);
  });

  it('挂实例的卡片走 cardWorldAnchor 全链（摆放 ∘ 基准 ∘ 枢轴），这里不重算矩阵', () => {
    const specs = buildOverlaySpecs({
      cards: [card({ instanceId: 'i1', anchor: [0.5, 0, 0] })],
      instances: [instance()],
    });
    // position[1,0,0] + scale1 × anchor[0.5,0,0]
    expect(byId(specs, 'c1')!.anchor).toEqual([1.5, 0, 0]);
  });

  it('manifest 卡片用服务端已派生的 worldAnchor，绝不用局部 anchor', () => {
    const s = byId(buildOverlaySpecs({ manifestCards: [manifestCard()] as never }), 'mc1')!;
    expect(s.anchor).toEqual([4, 5, 6]);
  });

  it('manifest 面板同理用 worldAnchor', () => {
    const specs = buildOverlaySpecs({
      manifestPanels: [manifestPanel()] as never,
      overlaySettings: { panelMode: 'overlay' },
    });
    expect(byId(specs, 'mp1')!.anchor).toEqual([7, 8, 9]);
  });

  it('展签（notes）只接受已解析锚点，并且落成 text 卡', () => {
    const specs = buildOverlaySpecs({ notes: [{ id: 'n1', worldAnchor: [0, 1, 2], title: '部位', text: '说明' }] });
    const s = byId(specs, 'n1')!;
    expect(s.kind).toBe('text');
    expect(s.anchor).toEqual([0, 1, 2]);
    expect((s.state as { text?: string }).text).toBe('说明');
  });

  it('★ offsetWorld 两个宿主都要透传（编辑器 doc 与已发布 manifest 同口径）', () => {
    const ow: [number, number, number] = [0.6, 0.3, -0.6];
    const a = byId(buildOverlaySpecs({ cards: [card({ offsetWorld: ow })] }), 'c1')!;
    expect(a.offsetWorld).toEqual(ow);
    const b = byId(buildOverlaySpecs({ manifestCards: [manifestCard({ offsetWorld: ow })] } as never), 'mc1')!;
    expect(b.offsetWorld).toEqual(ow);
    // 没有该字段时保持 null（老数据零变化）
    const c = byId(buildOverlaySpecs({ cards: [card()] }), 'c1')!;
    expect(c.offsetWorld).toBeNull();
  });
});

describe('buildOverlaySpecs —— surface 米 → overlay 像素', () => {
  it('★ 已知距离下的换算：fov50 / 视口高 720 / 距离 5m / 宽 0.5m ⇒ 77px（与贴片同尺寸）', () => {
    const specs = buildOverlaySpecs({
      panels: [panel()],
      overlaySettings: { panelMode: 'overlay' },
      view: { fovDeg: 50, viewportHPx: 720, camPos: [0, 0, 0] },
    });
    const s = byId(specs, 'p1')!;
    // pxPerMeter = 720 / (2·5·tan(25°)) ≈ 154.403 ⇒ 0.5m ≈ 77.2px；高按设计比例 320/528
    expect(s.sizePx.w).toBeCloseTo(77, 0);
    expect(s.sizePx.h).toBeCloseTo(Math.round(77.20165 * (320 / 528)), 0);
  });

  it('没有 view 时回退贴片设计分辨率（尺寸仍确定，不产生 NaN 盒）', () => {
    const s = byId(buildOverlaySpecs({ panels: [panel()] }), 'p1')!;
    expect(s.sizePx).toEqual({ w: 528, h: 320 });
  });
});

describe('buildOverlaySpecs —— 渲染模式与 active', () => {
  it('★ panelMode 缺省 = surface：已发布旧场景必须逐像素不变', () => {
    const s = byId(buildOverlaySpecs({ panels: [panel()] }), 'p1')!;
    expect(s.active).toBe(false);
  });

  it('auto：活数据/可交互族走 overlay，静态展签走 surface', () => {
    const specs = buildOverlaySpecs({
      panels: [
        panel({ id: 'k', component: 'kpi' }),
        panel({ id: 't', component: 'table' }),
        panel({ id: 's', component: 'status' }),
        panel({ id: 'sg', component: 'sign', text: '正文' }),
      ],
      overlaySettings: { panelMode: 'auto' },
    });
    expect(byId(specs, 'k')!.active).toBe(true);
    expect(byId(specs, 't')!.active).toBe(true);
    expect(byId(specs, 's')!.active).toBe(true);
    expect(byId(specs, 'sg')!.active).toBe(false);
  });

  it('★ 海报/视频恒 surface（DOM 侧没有媒体卡）：显式 overlay 也不下沉，否则画面空一块', () => {
    expect(resolvePanelRenderMode('video', 'overlay')).toBe('surface');
    expect(resolvePanelRenderMode('image', 'overlay')).toBe('surface');
    expect(resolvePanelRenderMode('kpi', 'overlay')).toBe('overlay');
    expect(resolvePanelRenderMode('table', 'surface')).toBe('surface');
  });

  it('同一面板两条路永不同时激活：overlay 时 active=true，surface 时 active=false', () => {
    const on = byId(buildOverlaySpecs({ panels: [panel()], overlaySettings: { panelMode: 'overlay' } }), 'p1')!;
    const off = byId(buildOverlaySpecs({ panels: [panel()], overlaySettings: { panelMode: 'surface' } }), 'p1')!;
    expect([on.active, off.active]).toEqual([true, false]);
  });

  it('★ manifest 面板的逐面板 renderMode 必须透传（sign=屏幕浮层 发布后不消失）', () => {
    // 全局 panelMode=surface（默认），但该展签逐面板 renderMode=overlay ⇒ 应走浮层 active=true
    const s = byId(buildOverlaySpecs({
      manifestPanels: [manifestPanel({ component: 'sign', renderMode: 'overlay' })] as never,
      overlaySettings: { panelMode: 'surface' },
    }), 'mp1')!;
    expect(s.active).toBe(true);
    // 对照：renderMode=surface 的展签在 surface 全局下应 inactive（贴片层 owns）
    const off = byId(buildOverlaySpecs({
      manifestPanels: [manifestPanel({ component: 'sign', renderMode: 'surface' })] as never,
      overlaySettings: { panelMode: 'surface' },
    }), 'mp1')!;
    expect(off.active).toBe(false);
  });

  it('卡片只有 overlay 一条路 ⇒ 恒 active，且 kind/尺寸/避让参数从卡片与注册表落成', () => {
    const s = byId(buildOverlaySpecs({ cards: [card({ paddingPx: 12, allowOverlap: true })] }), 'c1')!;
    expect(s.tier).toBe('card');
    expect(s.active).toBe(true);
    expect(s.sizePx).toEqual({ w: 88, h: 88 });
    expect(s.paddingPx).toBe(12);
    expect(s.allowOverlap).toBe(true);
    // 圆牌不允许折叠成标题条（折叠即看不清读数）——注册表给 0，避让时走 faded
    expect(s.collapsedHPx).toBe(0);
  });

  it('未知 kind（后端先加 / 脏快照）被丢掉而不是渲染成白盒', () => {
    const specs = buildOverlaySpecs({ manifestCards: [manifestCard({ kind: 'histogram' })] as never });
    expect(specs).toHaveLength(0);
  });
});

describe('buildOverlaySpecs —— 距离剔除与载荷', () => {
  it('cullM 只作用于看板族；海报/视频/展签不受剔除（与贴片同规则）', () => {
    const specs = buildOverlaySpecs({
      panels: [panel({ id: 'k', component: 'kpi' }), panel({ id: 'v', component: 'video' })],
      cullM: 12,
    });
    expect(byId(specs, 'k')!.distanceDisplay).toEqual([0, 12]);
    expect(byId(specs, 'v')!.distanceDisplay).toEqual([0, 5000]);
  });

  it('cullM=0 = 不剔除 ⇒ 远端上限兜底', () => {
    const s = byId(buildOverlaySpecs({ panels: [panel()], cullM: 0 }), 'p1')!;
    expect(s.distanceDisplay).toEqual([0, 5000]);
  });

  it('卡片自带 distanceDisplay 优先，没配则不因看板阈值被剔（几十个圆牌要常在场）', () => {
    const specs = buildOverlaySpecs({
      cards: [card({ id: 'own', distanceDisplay: [2, 40] }), card({ id: 'bare' })],
      cullM: 12,
    });
    expect(byId(specs, 'own')!.distanceDisplay).toEqual([2, 40]);
    expect(byId(specs, 'bare')!.distanceDisplay).toEqual([0, 5000]);
  });

  it('state 载荷：显示槽位取 binding.fields 的 label（值由宿主注入 frame），编辑器胶囊随 stateBadge', () => {
    const s = byId(buildOverlaySpecs({ cards: [card()], stateBadge: '编辑态' }), 'c1')!;
    const state = s.state as { fields: Array<{ label: string; unit?: string }>; badge?: string; content?: { thresholds?: [number, number] } };
    expect(state.fields).toEqual([{ label: '温度', unit: '°C' }]);
    expect(state.badge).toBe('编辑态');
    expect(state.content?.thresholds).toEqual([38, 40]);
    expect(s.frame).toBeNull();
  });

  it('modeFilter 由宿主裁剪（作业空间 showCards 之类），裁掉的规格根本不产出', () => {
    const specs = buildOverlaySpecs({
      cards: [card({ id: 'a' }), card({ id: 'b' })],
      modeFilter: (s) => s.id !== 'b',
    });
    expect(specs.map((s) => s.id)).toEqual(['a']);
  });
});

describe('buildOverlaySpecs → cardRegistry —— 每种 kind 都能落成 DOM', () => {
  it('★ 三方契约的最后一环：规格里的每个 kind 都被注册表接住并渲染出卡（编辑器无帧 ⇒ 占位「—」）', () => {
    const specs = buildOverlaySpecs({
      cards: CARD_KINDS.map((kind, i) => card({
        id: `k-${kind}`,
        kind,
        title: `卡 ${i}`,
        text: '正文',
        content: {
          thresholds: [38, 40],
          columns: [{ key: 'name', label: '点检部位' }],
          rows: [{ cells: ['R2 辊道'], state: 'fault' }],
          tabs: [{ id: 'all', label: '全部项次' }, { id: 'quant', label: '定量项次' }],
          steps: [{ title: '断电', text: '先挂牌上锁' }],
        },
      })),
    });
    expect(specs).toHaveLength(CARD_KINDS.length);
    for (const s of specs) {
      const html = renderToStaticMarkup(renderOverlayCard(s));
      expect(html).toContain('ov-card');
      expect(html).toContain('tabindex="0"');
      expect(html).toContain('aria-label=');
    }
  });
});
