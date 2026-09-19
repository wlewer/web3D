/**
 * 面板模板库单测（P1）
 * ============================================================================
 * 锁死的是**契约**而非具体模板内容：
 *   ① 模板清单自洽：id 唯一 / 组件在白名单 / 尺寸在归一合法区间 / 高度与渲染设计比例一致；
 *   ② 拷贝实例化：模板与生成的面板互不影响（防「改模板 → 历史场景漂移」，本设计最重要的一条）；
 *   ③ 套用（对已有面板）必须保留锚点/朝向/数据源/字段，只换组件·尺寸·标题。
 *
 * @date 2026-09-19
 */
import { describe, expect, it } from 'vitest';
import {
  PANEL_TEMPLATES,
  applyTemplateToPanel,
  panelFromTemplate,
  panelTemplateOf,
  templateFieldDrafts,
  type PanelTemplate,
} from './panelTemplates';
import { sanitizePanels, type ScenePanel } from './types';
import { panelDesignAspect } from '@/showroom/panelSurfaceRenderer';

const WHITELIST = ['kpi', 'line', 'table', 'status', 'image'] as const;

describe('模板清单 —— 自洽性契约', () => {
  it('id 唯一、名称非空、组件在白名单内', () => {
    const ids = PANEL_TEMPLATES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const t of PANEL_TEMPLATES) {
      expect(t.name.trim().length).toBeGreaterThan(0);
      expect(WHITELIST).toContain(t.component);
      expect(t.note.trim().length).toBeGreaterThan(0);
    }
  });

  it('尺寸落在 sanitizePanels 合法区间（w 0.2–6 / h 0.15–4）', () => {
    for (const t of PANEL_TEMPLATES) {
      expect(t.size.w).toBeGreaterThanOrEqual(0.2);
      expect(t.size.w).toBeLessThanOrEqual(6);
      expect(t.size.h).toBeGreaterThanOrEqual(0.15);
      expect(t.size.h).toBeLessThanOrEqual(4);
    }
  });

  it('高度与渲染层设计比例一致（±0.01）——否则「文档里的高 ≠ 渲染出来的高」', () => {
    for (const t of PANEL_TEMPLATES) {
      const expectH = t.size.w * panelDesignAspect(t.component);
      expect(Math.abs(t.size.h - expectH)).toBeLessThan(0.01);
    }
  });

  it('建议字段：≤6 条、显示名非空；媒体模板不需要数据源且无字段', () => {
    for (const t of PANEL_TEMPLATES) {
      expect(t.fields.length).toBeLessThanOrEqual(6);
      for (const f of t.fields) expect(f.label.trim().length).toBeGreaterThan(0);
      if (!t.needsDatasource) expect(t.fields).toHaveLength(0);
    }
  });

  it('模板建议字段**不携带 path**（契约②：字段路径必须由用户按数据源确认）', () => {
    for (const t of PANEL_TEMPLATES) {
      for (const f of t.fields) expect('path' in f).toBe(false);
    }
  });
});

describe('panelFromTemplate —— 拷贝实例化（模板与面板解耦）', () => {
  const tpl = panelTemplateOf('env-kpi')!;

  it('产出合法面板：组件/标题/尺寸/朝向来自模板，字段不落库', () => {
    const p = panelFromTemplate(tpl, { anchor: [1, 2, 3], datasourceId: 'ds-1' });
    expect(p.component).toBe('kpi');
    expect(p.title).toBe(tpl.title);
    expect(p.size).toEqual(tpl.size);
    expect(p.anchor).toEqual([1, 2, 3]);
    expect(p.binding.datasourceId).toBe('ds-1');
    expect(p.binding.fields).toEqual([]);   // 空 path 字段不落库（否则会被归一剔除）
    expect(p.id.startsWith('pnl-')).toBe(true);
  });

  it('★ 拷贝语义：改模板不改已生成面板；改传入的 anchor 数组也不影响面板', () => {
    const anchor: [number, number, number] = [0, 1, 0];
    const p = panelFromTemplate(tpl, { anchor });
    const snapshot = JSON.parse(JSON.stringify(p));
    anchor[0] = 99;
    (tpl.size as { w: number }).w = 9.9;                 // 临时污染模板
    expect(p.anchor).toEqual(snapshot.anchor);
    expect(p.size.w).toBe(snapshot.size.w);
    (tpl.size as { w: number }).w = snapshot.size.w;     // 还原
  });

  it('朝向：传入即归一 [0,360)；不传则用模板预设（缺省 undefined = +Z）', () => {
    const a = panelFromTemplate(tpl, { anchor: [0, 0, 0], rotationY: 450 });
    expect(a.rotationY).toBe(90);
    const b = panelFromTemplate(tpl, { anchor: [0, 0, 0] });
    expect(b.rotationY).toBe(tpl.rotationY);
  });

  it('可注入 id（便于测试与批量生成）', () => {
    const p = panelFromTemplate(tpl, { id: 'fixed-1', anchor: [0, 0, 0] });
    expect(p.id).toBe('fixed-1');
  });

  it('生成的面板能直接通过 sanitizePanels（模板产出即合法）', () => {
    const out = sanitizePanels(PANEL_TEMPLATES.map((t, i) => panelFromTemplate(t, { id: `p${i}`, anchor: [0, 1, 0] })));
    expect(out).toHaveLength(PANEL_TEMPLATES.length);
  });
});

describe('applyTemplateToPanel —— 换版式不丢工作成果', () => {
  const base: ScenePanel = {
    id: 'p1',
    title: '旧标题',
    instanceId: 'inst-9',
    anchor: [1.5, 2, -0.5],
    size: { w: 0.3, h: 0.2 },
    rotationY: 270,
    component: 'table',
    binding: {
      datasourceId: 'ds-9',
      fields: [{ label: '温度', path: 'env.temp', unit: '℃' }],
      refreshMs: 3000,
    },
  };

  it('覆盖组件/尺寸/标题；**保留**锚点、朝向、数据源、字段、刷新率', () => {
    const tpl: PanelTemplate = panelTemplateOf('equipment-status')!;
    const next = applyTemplateToPanel(base, tpl);
    expect(next.component).toBe(tpl.component);
    expect(next.size).toEqual(tpl.size);
    expect(next.title).toBe(tpl.title);
    // 保留项 —— 套模板不该把用户已绑的数据打回
    expect(next.anchor).toEqual(base.anchor);
    expect(next.rotationY).toBe(270);
    expect(next.instanceId).toBe('inst-9');
    expect(next.binding.datasourceId).toBe('ds-9');
    expect(next.binding.fields).toEqual(base.binding.fields);
    expect(next.binding.refreshMs).toBe(3000);
    expect(next.id).toBe('p1');
  });

  it('不改动入参（纯函数）', () => {
    const before = JSON.parse(JSON.stringify(base));
    applyTemplateToPanel(base, PANEL_TEMPLATES[0]);
    expect(base).toEqual(before);
  });
});

describe('templateFieldDrafts', () => {
  it('只回 label/unit（path 由用户填）', () => {
    const drafts = templateFieldDrafts(panelTemplateOf('env-kpi')!);
    expect(drafts).toEqual([
      { label: '温度', unit: '℃' },
      { label: '湿度', unit: '%' },
      { label: '风速', unit: 'm/s' },
    ]);
  });

  it('panelTemplateOf 未知 id → undefined（调用方需判空）', () => {
    expect(panelTemplateOf('nope')).toBeUndefined();
  });

  it('不改动模板本身（纯函数；返回的是新数组）', () => {
    const tpl = panelTemplateOf('material-table')!;
    const before = JSON.parse(JSON.stringify(tpl.fields)) as unknown;
    const drafts = templateFieldDrafts(tpl);
    expect(tpl.fields).toEqual(before);
    drafts[0].label = '改名了';
    expect(tpl.fields[0].label).toBe('砂石');   // 与新数组互不影响
  });
});
