/**
 * B3 结构化价格/尺寸 —— 解析、格式化与旧数据归一的契约测试
 *
 * 钉死的契约（规格 §13.8 B3）：
 *   1. 旧 string 价格（'¥4,680' / '$1,299' / '¥1.2万' / '面议'）→ 结构化，解析不出落 note 不丢数据
 *   2. 旧 string 尺寸（'2100×950×820mm'）→ 结构化；单数字歧义不猜
 *   3. normalizeSceneDocument 把 specs 里的「价格/尺寸」行搬入结构化字段（消除双真相）
 *   4. 展示格式化对新对象与历史旧 string 双兼容（已发布清单不能崩）
 */
import { describe, expect, it } from 'vitest';
import {
  createEmptyScene,
  createInstance,
  formatDimensionDisplay,
  formatPriceDisplay,
  groundSnapY,
  normalizeSceneDocument,
  parseLegacyDimension,
  parseLegacyPrice,
  type InstanceTransform,
  type ModelRef,
} from './types';

const mkModel = (): ModelRef => ({ modelId: 'm-1', name: '测试模型', url: '/x.sog', format: 'sog' });

describe('parseLegacyPrice —— 旧 string 价格解析', () => {
  it('¥4,680 → { amount: 4680, currency: CNY }', () => {
    expect(parseLegacyPrice('¥4,680')).toEqual({ amount: 4680, currency: 'CNY' });
  });

  it('$1,299 → USD；€200 → EUR', () => {
    expect(parseLegacyPrice('$1,299')).toMatchObject({ amount: 1299, currency: 'USD' });
    expect(parseLegacyPrice('€200')).toMatchObject({ amount: 200, currency: 'EUR' });
  });

  it('¥1.2万 → 12000（万位换算）', () => {
    expect(parseLegacyPrice('¥1.2万')).toMatchObject({ amount: 12000, currency: 'CNY' });
  });

  it('面议/区间等不可数值 → 整体落 note（原文保留），绝不丢数据', () => {
    expect(parseLegacyPrice('面议')).toEqual({ currency: 'CNY', note: '面议' });
    expect(parseLegacyPrice('¥299-899')).toEqual({ currency: 'CNY', note: '¥299-899' });
    expect(parseLegacyPrice('299~899 元')).toEqual({ currency: 'CNY', note: '299~899 元' });
  });

  it('空串 → null', () => {
    expect(parseLegacyPrice('')).toBeNull();
    expect(parseLegacyPrice('   ')).toBeNull();
  });
});

describe('parseLegacyDimension —— 旧 string 尺寸解析', () => {
  it('2100×950×820mm → 长2100/宽950/高820', () => {
    expect(parseLegacyDimension('2100×950×820mm')).toEqual({ w: 2100, d: 950, h: 820, unit: 'mm' });
  });

  it('2.1×0.95×0.82m → 单位 m 透传', () => {
    expect(parseLegacyDimension('2.1×0.95×0.82m')).toEqual({ w: 2.1, d: 0.95, h: 0.82, unit: 'm' });
  });

  it('两数字 → 宽省略（w×h）；单数字歧义 → null 不猜', () => {
    expect(parseLegacyDimension('2100×820cm')).toEqual({ w: 2100, h: 820, unit: 'cm' });
    expect(parseLegacyDimension('2100mm')).toBeNull();
  });
});

describe('formatPriceDisplay / formatDimensionDisplay —— 新旧双兼容', () => {
  it('新对象 → ¥4,680；带备注拼接', () => {
    expect(formatPriceDisplay({ amount: 4680, currency: 'CNY' })).toBe('¥4,680');
    expect(formatPriceDisplay({ amount: 4680, currency: 'CNY', note: '含安装' })).toBe('¥4,680 含安装');
    expect(formatPriceDisplay({ currency: 'CNY', note: '面议' })).toBe('面议');
    expect(formatPriceDisplay({ amount: 99, currency: 'USD' })).toBe('$99');
  });

  it('历史旧 string（已发布清单）→ 兜底格式化不崩', () => {
    expect(formatPriceDisplay('¥4,680')).toBe('¥4,680');
    expect(formatPriceDisplay('面议')).toBe('面议');
    expect(formatPriceDisplay('')).toBe('');
    expect(formatPriceDisplay(null)).toBe('');
  });

  it('尺寸：新对象 → 2100×950×820mm；旧 string 解析失败原样透传', () => {
    expect(formatDimensionDisplay({ w: 2100, d: 950, h: 820, unit: 'mm' })).toBe('2100×950×820mm');
    expect(formatDimensionDisplay('整体宽 1.2 米')).toBe('整体宽 1.2 米');
    expect(formatDimensionDisplay(null)).toBe('');
  });
});

describe('normalizeSceneDocument —— specs 价格/尺寸行上收（消除双真相）', () => {
  it('「价格/尺寸」行搬入结构化字段并从 specs 删除', () => {
    const doc = createEmptyScene();
    const inst = createInstance(mkModel(), '沙发');
    inst.info.specs = [
      ['价格', '¥4,680'],
      ['尺寸', '2100×950×820mm'],
      ['材质', '布艺软包'],
    ];
    doc.instances.push(inst);

    const out = normalizeSceneDocument(doc);
    const info = out.instances[0].info;
    expect(info.price).toMatchObject({ amount: 4680, currency: 'CNY' });
    expect(info.dimension).toEqual({ w: 2100, d: 950, h: 820, unit: 'mm' });
    expect(info.specs).toEqual([['材质', '布艺软包']]);
  });

  it('已有结构化价格时不被旧行覆盖；尺寸解析失败时行保留不丢数据', () => {
    const doc = createEmptyScene();
    const inst = createInstance(mkModel(), '茶几');
    inst.info.price = { amount: 999, currency: 'USD' };
    inst.info.specs = [
      ['价格', '¥4,680'],
      ['尺寸', '造型独特'],
    ];
    doc.instances.push(inst);

    const info = normalizeSceneDocument(doc).instances[0].info;
    expect(info.price).toMatchObject({ amount: 999, currency: 'USD' });
    expect(info.dimension).toBeNull();
    expect(info.specs).toEqual([['尺寸', '造型独特']]);
  });

  it('已是新结构的文档幂等（二次归一不变）', () => {
    const doc = createEmptyScene();
    const inst = createInstance(mkModel(), '边几');
    inst.info.price = { amount: 500, currency: 'CNY', note: '含税' };
    inst.info.dimension = { w: 40, d: 40, h: 55, unit: 'cm' };
    inst.info.specs = [['材质', '岩板']];
    doc.instances.push(inst);

    const once = normalizeSceneDocument(doc);
    expect(once.instances[0].info).toEqual(inst.info);
    expect(normalizeSceneDocument(once).instances[0].info).toEqual(inst.info);
  });
});

describe('商品实体 ID（S3.5 实体下钻）', () => {
  it('非法字符归一为 undefined；合法值 trim 后保留（防「编辑器填了、发布快照没有」的静默不一致）', () => {
    const doc = createEmptyScene('实体测试');
    const inst = createInstance(mkModel(), '展台');
    inst.info.entityId = 'dev/evil';            // 斜杠 = 路径注入面 → 不落文档
    doc.instances.push(inst);
    expect(normalizeSceneDocument(doc).instances[0].info.entityId).toBeUndefined();

    inst.info.entityId = '  dev-42  ';          // 合法：trim 后保留（与后端 is_safe_entity_id 同规则）
    expect(normalizeSceneDocument(doc).instances[0].info.entityId).toBe('dev-42');
  });
});

describe('createInstance —— 新实例默认结构化空值', () => {
  it('price / dimension 默认 null，specs 默认空数组', () => {
    const inst = createInstance(mkModel(), '新商品');
    expect(inst.info.price).toBeNull();
    expect(inst.info.dimension).toBeNull();
    expect(inst.info.specs).toEqual([]);
  });
});

/**
 * ★ 落点交互（2026-09-16「坐标乱跑」根解）：createInstance 携带 fit.groundY，
 * 使模型加载后自动站到「点击处表面高度」而非世界地面 y=0。
 */
describe('createInstance —— 落点 groundY 透传', () => {
  it('传入 { groundY } 落到 inst.fit.groundY（落点贴面真源）', () => {
    const transform: InstanceTransform = { position: [1.2, 0.82, -0.4], rotation: [0, 0, 0], scale: 1 };
    const inst = createInstance(mkModel(), '茶几上的杯', transform, { groundY: 0.82 });
    expect(inst.fit.groundY).toBe(0.82);
    expect(inst.transform.position).toEqual([1.2, 0.82, -0.4]);
  });

  it('不传 fit 时只带 pivotDone（旧流程零破坏，默认站地面）', () => {
    const inst = createInstance(mkModel(), '旧流程商品');
    // ★ 2026-09-17 枢轴归一：新建实例「落点即视觉底面中心」，无需存量补偿 → 直接标记完成。
    //   存量旧数据（无 pivotDone）才走挂载期的一次性位置补偿。
    expect(inst.fit).toEqual({ pivotDone: true });
    expect(inst.fit.groundY).toBeUndefined();
  });
});

/**
 * ★ 接触面吸附公式（单一真源）。三处消费方（handleModelMetrics / SceneCanvas 贴地 /
 * InspectorPanel 贴地）必须走本函数，此测试锁死其语义，防有人再手写公式导致双实现漂移。
 */
describe('groundSnapY —— 接触面吸附公式（单一真源）', () => {
  it('groundY 缺省 → 世界地面：position.y = −bottom×scale', () => {
    expect(groundSnapY(0.5, 2)).toBe(-1);
  });

  it('groundY>0 → 落到桌面等接触面：position.y = groundY − bottom×scale', () => {
    expect(groundSnapY(0.5, 2, 0.82)).toBe(-0.18);
  });

  it('scale=1 且 groundY=0 时即 −bottom（原点在地面的模型不动）', () => {
    expect(groundSnapY(0, 1)).toBe(0);
  });
});
