/**
 * 轻量卡片归一（sanitizeCards / normalizeSceneData / cardWorldAnchor）单测
 * ============================================================================
 * 钉的是 2026-11-07「数字孪生屏幕空间悬浮层」M0 的数据契约。三件事必须锁死：
 *
 *  ① **放行规则不能只认数据源**。文字/提醒/警示/SOP 这类卡本就不取数，
 *     若沿用面板的"必须有 datasourceId"，它们会在 hydrate 时被**整批静默删除**——
 *     这正是 sanitizePanels 当年"刚放置的面板凭空消失"的同一个坑（见 types.panels.test.ts）。
 *
 *  ② **前端上限/域必须与后端 build_cards 同值**。两端不一致时的症状是
 *     "编辑器配了 12 页、清单里只剩 4 页"，且全链路零报错。
 *     数值真源：backend/app/services/scene_manifest.py 的 MAX_CARDS / MAX_CARD_* 一组常量。
 *
 *  ③ **剔除阈值的顶层投影与 data 真源必须单向对齐**。panelCullM 案（编辑器有值、
 *     清单永远 None、前台恒 30m）的成因就是两个位置各写各的。
 *
 * @date 2026-11-07
 */
import { describe, expect, it } from 'vitest';
import {
  MAX_CARD_COLUMNS,
  MAX_CARD_ROWS,
  MAX_CARD_STEPS,
  MAX_CARD_TABS,
  MAX_CARDS_PER_INSTANCE,
  MAX_SCENE_CARDS,
  MIN_PANEL_REFRESH_MS,
  cardsOf,
  createCardId,
  cardWorldAnchor,
  normalizeSceneData,
  panelWorldAnchor,
  sanitizeCards,
  sanitizeFences,
  fencesOf,
  withPanelCullM,
  type SceneCard,
  type SceneDocument,
  type SceneInstance,
} from './types';

/** 最小合法卡（text 卡：不取数，靠正文放行） */
const textCard = (over: Record<string, unknown> = {}) =>
  ({ id: 'crd-a', kind: 'text', instanceId: null, anchor: [0, 1, 0], text: '注意高温', ...over }) as unknown as SceneCard;

describe('sanitizeCards —— 放行规则（最容易静默丢数据的一环）', () => {
  it('★ 只有正文、没有数据源的卡必须保留（文字/提醒/警示卡本就不取数）', () => {
    const out = sanitizeCards([textCard()]);
    expect(out).toHaveLength(1);
    expect(out[0].text).toBe('注意高温');
    // 空数据源归一后仍不落 resource 键，但卡不能因此消失
    expect(out[0].binding.datasourceId).toBe('');
  });

  it('★ 只有静态内容（表格行 / SOP 步骤）的卡必须保留', () => {
    const out = sanitizeCards([
      { id: 'crd-t', kind: 'table', content: { rows: [{ cells: ['1', 'R2辊道', '正常'] }] } },
      { id: 'crd-s', kind: 'sop', content: { steps: [{ title: 'STEP 1', text: '低压挤压' }] } },
    ]);
    expect(out.map((c) => c.id).sort()).toEqual(['crd-s', 'crd-t']);
  });

  it('★ 草稿空卡必须保留（新建即空，丢了用户会以为"添加按钮坏了"）', () => {
    // 与面板同口径：编辑器留空壳，发布侧（后端 build_cards）才剔除空卡。
    // 2026-11-07 实测：这里原本剔除空卡，导致点「添加卡片」后左栏仍 0 条。
    const out = sanitizeCards([{ id: 'crd-x', kind: 'gauge', instanceId: null }]);
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe('crd-x');
  });

  it('缺 id / kind 不在白名单 → 剔除（白名单与后端 _CARD_KINDS 同源）', () => {
    const out = sanitizeCards([
      { kind: 'text', text: '无 id' },
      { id: 'crd-bad', kind: 'pie-chart', text: '非法 kind' },
      textCard({ id: 'crd-ok' }),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe('crd-ok');
  });
});

describe('sanitizeCards —— 域与上限（与后端 build_cards 同值）', () => {
  it('数量上限 MAX_SCENE_CARDS', () => {
    const many = Array.from({ length: MAX_SCENE_CARDS + 50 }, (_, i) => textCard({ id: `crd-${i}` }));
    expect(sanitizeCards(many)).toHaveLength(MAX_SCENE_CARDS);
  });

  it('单实例挂卡上限 MAX_CARDS_PER_INSTANCE（场景级卡不受该闸口影响）', () => {
    const same = Array.from({ length: MAX_CARDS_PER_INSTANCE + 6 }, (_, i) =>
      textCard({ id: `crd-${i}`, instanceId: 'inst-1' }),
    );
    expect(sanitizeCards(same)).toHaveLength(MAX_CARDS_PER_INSTANCE);
  });

  it('像素尺寸限幅 [24,1200]，缺省 220×120；★ 单位是像素，不是面板那套米', () => {
    const out = sanitizeCards([textCard({ sizePx: { w: 1, h: 99999 } }), textCard({ id: 'crd-d' })]);
    expect(out[0].sizePx).toEqual({ w: 24, h: 1200 });
    expect(out[1].sizePx).toEqual({ w: 220, h: 120 });
  });

  it('priority 限幅 [0,100] 缺省 50；paddingPx 限幅 [0,200] 缺省不落键', () => {
    const out = sanitizeCards([textCard({ priority: 500, paddingPx: 9999 })]);
    expect(out[0].priority).toBe(100);
    expect(out[0].paddingPx).toBe(200);
    expect(sanitizeCards([textCard()])[0].paddingPx).toBeUndefined();
  });

  it('placement / occlusion 白名单归一：非法值分别落 world / dim', () => {
    const out = sanitizeCards([textCard({ placement: 'css3d', occlusion: 'blur' })]);
    expect(out[0].placement).toBe('world');
    expect(out[0].occlusion).toBe('dim');
  });

  it('distanceDisplay 区间：far ≤ near 时放开到 5000（照 Cesium DistanceDisplayCondition 语义）', () => {
    const out = sanitizeCards([textCard({ distanceDisplay: [10, 4] })]);
    expect(out[0].distanceDisplay).toEqual([10, 5000]);
  });

  it('阈值带乱序自动升序（gauge 的 [异常, 注意] 写反不能变成死卡）', () => {
    const out = sanitizeCards([textCard({ kind: 'gauge', content: { thresholds: [40, 35] } })]);
    expect(out[0].content?.thresholds).toEqual([35, 40]);
  });

  it('内容规模逐项截断：行/页签/步骤/列各守上限', () => {
    const out = sanitizeCards([{
      id: 'crd-big',
      kind: 'table',
      content: {
        columns: Array.from({ length: 30 }, (_, i) => ({ key: `k${i}`, label: `c${i}` })),
        rows: Array.from({ length: 400 }, (_, i) => ({ cells: [`r${i}`] })),
        tabs: Array.from({ length: 9 }, (_, i) => ({ id: `t${i}`, label: `T${i}` })),
        steps: Array.from({ length: 40 }, (_, i) => ({ title: `S${i}` })),
      },
    }]);
    const c = out[0].content!;
    expect(c.columns).toHaveLength(MAX_CARD_COLUMNS);
    expect(c.rows).toHaveLength(MAX_CARD_ROWS);
    expect(c.tabs).toHaveLength(MAX_CARD_TABS);
    expect(c.steps).toHaveLength(MAX_CARD_STEPS);
  });

  it('行状态只认四色白名单（脏值不落键，前台不会渲染出未知色胶囊）', () => {
    const out = sanitizeCards([{ id: 'crd-st', kind: 'table', content: { rows: [{ cells: ['a'], state: 'ok' }, { cells: ['b'], state: 'fault' }] } }]);
    expect(out[0].content?.rows?.[0].state).toBeUndefined();
    expect(out[0].content?.rows?.[1].state).toBe('fault');
  });

  it('refreshMs 与面板同一下限（共用 sanitizePanelBinding，一把尺子）', () => {
    const out = sanitizeCards([textCard({ binding: { datasourceId: 'ds1', fields: [], refreshMs: 100 } })]);
    expect(out[0].binding.refreshMs).toBe(MIN_PANEL_REFRESH_MS);
  });
});

describe('normalizeSceneData —— 剔除阈值单向对齐', () => {
  it('★ 真源（data.panel.cullM）优先于顶层投影', () => {
    const d = normalizeSceneData({ panel: { cullM: 12 } }, 99);
    expect(d.panel?.cullM).toBe(12);
  });

  it('★ 只有顶层历史值（离线草稿）时回读进真源，不再"有值但落不了库"', () => {
    const d = normalizeSceneData(null, 45);
    expect(d.panel?.cullM).toBe(45);
  });

  it('两者都缺 → 30（与后端缺省、前端消费端兜底同值）', () => {
    expect(normalizeSceneData(undefined, undefined).panel?.cullM).toBe(30);
  });

  it('cards 在归一时清洗；非法键（overlay 非对象）不落键', () => {
    const d = normalizeSceneData({ cards: [textCard(), { id: 'x', kind: 'nope' }], overlay: 'yes' }, 30);
    expect(d.cards).toHaveLength(1);
    expect(d.overlay).toBeUndefined();
  });

  it('withPanelCullM 必须**换新引用**（原地改键不会被 JSON 列脏标记捕获）', () => {
    const base = { panel: { cullM: 10 }, overlay: { panelMode: 'overlay' as const } };
    const next = withPanelCullM(base, 20);
    expect(next).not.toBe(base);
    expect(next.panel?.cullM).toBe(20);
    expect(next.overlay).toEqual({ panelMode: 'overlay' });
    expect(base.panel?.cullM).toBe(10);   // 原对象未被原地改写
  });

  it('cardsOf 与直接读 doc.data.cards 同结果，但脏项已清洗', () => {
    expect(cardsOf({ cards: [textCard(), { kind: 'text' }] })).toHaveLength(1);
    expect(cardsOf(null)).toEqual([]);
  });
});

describe('cardWorldAnchor —— 与面板共用同一条坐标链', () => {
  const inst = {
    instanceId: 'inst-1',
    transform: { position: [10, 0, 0], rotation: [0, 90, 0], scale: 2 },
    model: { modelTransform: null },
    fit: { pivot: [0, 0, 0] },
  } as unknown as SceneInstance;

  it('场景级卡（instanceId=null）→ anchor 即世界坐标', () => {
    expect(cardWorldAnchor(textCard(), [inst])).toEqual([0, 1, 0]);
  });

  it('挂实例的卡与同锚点面板的世界坐标**完全一致**（不允许各算一份）', () => {
    const anchor = [1, 2, 3] as [number, number, number];
    const doc = [inst] as SceneDocument['instances'];
    const card = cardWorldAnchor(textCard({ instanceId: 'inst-1', anchor }) as SceneCard, doc);
    const panel = panelWorldAnchor({ id: 'pnl-1', instanceId: 'inst-1', anchor, component: 'kpi' } as never, doc);
    expect(card).toEqual(panel);
  });
});

describe('sanitizeFences —— 围栏归一（与后端 build_fences 同域）', () => {
  it('★ 少于 3 个不重复顶点必须丢弃（2 点"围栏"永远触发不了，留着只会让作者以为配好了）', () => {
    expect(sanitizeFences([{ id: 'f1', ring: [[0, 0], [1, 1]] }])).toEqual([]);
    // 三点但有两个重复 → 实际只有 2 个顶点
    expect(sanitizeFences([{ id: 'f2', ring: [[0, 0], [1, 1], [1, 1]] }])).toEqual([]);
  });

  it('合法三角保留，且 yRange 自动升序、hysteresis 限幅', () => {
    const out = sanitizeFences([{
      id: 'ok', name: ' 煤气区域 ', ring: [[0, 0], [4, 0], [4, 4]],
      yRange: [6, 0.5], hysteresisM: 99,
    }]);
    expect(out).toHaveLength(1);
    expect(out[0].name).toBe('煤气区域');
    expect(out[0].yRange).toEqual([0.5, 6]);
    expect(out[0].hysteresisM).toBe(10);
  });

  it('缺 id / 非数组 / NaN 顶点 → 不产生脏数据也不抛错', () => {
    expect(sanitizeFences([{ ring: [[0, 0], [1, 0], [1, 1]] }])).toEqual([]);
    expect(sanitizeFences({} as never)).toEqual([]);
    const out = sanitizeFences([{ id: 'n', ring: [[0, 0], [Number.NaN, 0], [1, 1], [2, 2]] }]);
    expect(out[0].ring).toEqual([[0, 0], [1, 1], [2, 2]]);
  });

  it('fencesOf 从 doc.data 读取并清洗', () => {
    expect(fencesOf({ fences: [{ id: 'a', ring: [[0, 0], [1, 0], [1, 1]] }] })).toHaveLength(1);
    expect(fencesOf(null)).toEqual([]);
  });
});

describe('createCardId', () => {
  it('会话内不撞号（同毫秒批量建卡是常态，纯时间戳会重复）', () => {
    const ids = new Set(Array.from({ length: 500 }, () => createCardId()));
    expect(ids.size).toBe(500);
    expect([...ids][0].startsWith('crd-')).toBe(true);
  });
});
