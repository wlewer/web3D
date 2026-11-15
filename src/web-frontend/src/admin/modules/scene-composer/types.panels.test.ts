/**
 * 数据面板归一（sanitizePanels / createPanelId）单测
 * ============================================================================
 * 重点回归保护（S2 修复）：**空数据源面板必须保留**。
 * 原实现「缺数据源即剔除」→ 编辑器里刚放置、尚未绑定数据源的草稿面板，
 * 一旦重新打开文档就被静默删除（用户视角=面板凭空消失，最伤信任的一类 bug）。
 *
 * 其余断言锁死归一契约（与后端 build_panels 同口径的本地防线）：
 * 数量上限、字段上限/路径非空、尺寸限幅、刷新下限、组件/锚点兜底。
 *
 * @date 2026-09-19
 */
import { describe, expect, it } from 'vitest';
import {
  MAX_SCENE_PANELS,
  MIN_PANEL_REFRESH_MS,
  createPanelId,
  isSafeEntityId,
  normalizePanelYaw,
  panelNormalOfYaw,
  panelPlacementFromHit,
  panelWorldAnchor,
  panelYawOfNormal,
  sanitizePanels,
  type SceneInstance,
  type ScenePanel,
} from './types';

/** 合法面板草稿（各用例按需覆盖字段） */
const validPanel = (over: Record<string, unknown> = {}) => ({
  id: 'p1',
  binding: { datasourceId: 'ds-1', fields: [{ label: '温度', path: 'env.temp' }], refreshMs: 3000 },
  ...over,
});

describe('sanitizePanels —— 面板归一', () => {
  it('★ 回归保护：空数据源的草稿面板**保留**（勿退回「缺数据源即剔除」）', () => {
    const out = sanitizePanels([validPanel({ binding: { datasourceId: '', fields: [], refreshMs: 3000 } })]);
    expect(out).toHaveLength(1);
    expect(out[0].binding.datasourceId).toBe('');
  });

  it('缺 id 的项、非对象项一律剔除；非数组输入返回空数组', () => {
    expect(sanitizePanels([{ binding: { datasourceId: 'ds-1' } }, null, 5, 'x'])).toHaveLength(0);
    expect(sanitizePanels(null)).toEqual([]);
    expect(sanitizePanels(undefined)).toEqual([]);
  });

  it('字段：path 空的行剔除、上限 6 条、label 缺省「指标」、空 unit 归一为 undefined', () => {
    const out = sanitizePanels([
      validPanel({
        binding: {
          datasourceId: 'ds-1',
          refreshMs: 3000,
          fields: [
            { label: '', path: 'a' },
            { label: '人', path: '  b  ', unit: '  ' },
            { label: '丢', path: '   ' },
            ...Array.from({ length: 8 }, (_, i) => ({ label: `f${i}`, path: `p${i}`, unit: 'kW' })),
          ],
        },
      }),
    ]);
    const fields = out[0].binding.fields;
    expect(fields).toHaveLength(5);                                   // 先取前 6 条，其中 1 条空路径被剔除
    expect(fields[0]).toEqual({ label: '指标', path: 'a' });
    expect(fields[1]).toEqual({ label: '人', path: 'b' });            // 空 unit 不落库
    expect(fields.some((f) => f.path === '')).toBe(false);

    // 上限独立断言：8 条**有效**字段 → 截断为 6
    const [cap] = sanitizePanels([
      validPanel({
        binding: {
          datasourceId: 'ds-1',
          refreshMs: 3000,
          fields: Array.from({ length: 8 }, (_, i) => ({ label: `f${i}`, path: `p${i}` })),
        },
      }),
    ]);
    expect(cap.binding.fields).toHaveLength(6);
  });

  it('尺寸限幅：w∈[0.05,1000] / h∈[0.02,600]，缺省 0.6×0.4（上限防手滑不设业务限制——大外景需要大屏；下限放宽支持微缩场景）', () => {
    const [a] = sanitizePanels([validPanel({ size: { w: 9999, h: 0.01 } })]);
    expect(a.size).toEqual({ w: 1000, h: 0.02 });
    const [big] = sanitizePanels([validPanel({ size: { w: 120, h: 68 } })]);
    expect(big.size).toEqual({ w: 120, h: 68 });        // ★ 大外景巨幕不再被钳回 6m
    const [mini] = sanitizePanels([validPanel({ size: { w: 0.18, h: 0.109 } })]);
    expect(mini.size).toEqual({ w: 0.18, h: 0.109 });   // ★ 微缩场景合法尺寸不再被判非法
    const [b] = sanitizePanels([validPanel()]);
    expect(b.size).toEqual({ w: 0.6, h: 0.4 });
  });

  it('刷新下限钳到 2000ms；缺省 5000ms', () => {
    const [a] = sanitizePanels([validPanel({ binding: { datasourceId: 'ds-1', fields: [], refreshMs: 1000 } })]);
    expect(a.binding.refreshMs).toBe(MIN_PANEL_REFRESH_MS);
    const [b] = sanitizePanels([validPanel({ binding: { datasourceId: 'ds-1', fields: [] } })]);
    expect(b.binding.refreshMs).toBe(5000);
  });

  it('组件白名单（kpi/line/table/status/image 同名单）：合法保留、未识别降级 kpi', () => {
    for (const c of ['kpi', 'line', 'table', 'status', 'image'] as const) {
      const [p] = sanitizePanels([validPanel({ component: c })]);
      // ★ 回归保护：table/status 曾被旧白名单**静默降级为 kpi**（编辑器选了表格、展厅出指标卡）
      expect(p.component).toBe(c);
    }
    const [bad] = sanitizePanels([validPanel({ component: 'weird' })]);
    expect(bad.component).toBe('kpi');
  });

  it('媒体地址（binding.resource）：trim 落库；空白/缺省 → undefined（图片面板不落空串）', () => {
    const [a] = sanitizePanels([
      validPanel({
        component: 'image',
        binding: { datasourceId: '', fields: [], refreshMs: 3000, resource: '  /uploads/a.png  ' },
      }),
    ]);
    expect(a.binding.resource).toBe('/uploads/a.png');
    const [b] = sanitizePanels([
      validPanel({ binding: { datasourceId: 'ds-1', fields: [], refreshMs: 3000, resource: '   ' } }),
    ]);
    expect(b.binding.resource).toBeUndefined();
    const [c] = sanitizePanels([validPanel()]);
    expect(c.binding.resource).toBeUndefined();
  });

  it('锚点兜底：非法/缺失 → [0,1,0]；instanceId 非字符串 → null；字符串数字锚点可解析', () => {
    const [a] = sanitizePanels([validPanel({ anchor: 'bad', instanceId: 7 })]);
    expect(a.anchor).toEqual([0, 1, 0]);
    expect(a.instanceId).toBeNull();
    const [b] = sanitizePanels([validPanel({ anchor: ['1.5', 2, -3.25] })]);
    expect(b.anchor).toEqual([1.5, 2, -3.25]);                        // 字符串数字可解析
  });

  it(`数量上限 ${MAX_SCENE_PANELS} 块：超出的直接截断`, () => {
    const many = Array.from({ length: MAX_SCENE_PANELS + 5 }, (_, i) => validPanel({ id: `p${i}` }));
    expect(sanitizePanels(many)).toHaveLength(MAX_SCENE_PANELS);
  });

  it('标题：空白串归一为 undefined（不落空标题）', () => {
    const [a] = sanitizePanels([validPanel({ title: '   ' })]);
    expect(a.title).toBeUndefined();
    const [b] = sanitizePanels([validPanel({ title: '  配电实时  ' })]);
    expect(b.title).toBe('配电实时');
  });
});

describe('panelWorldAnchor —— 锚点 → 世界坐标（Gizmo/渲染/发布三方共用真源）', () => {
  const inst = {
    instanceId: 'inst-1',
    transform: { position: [1, 1.5, 0], rotation: [0, 0, 0], scale: 2 },
    model: { modelTransform: null },
    fit: { pivot: null },
  } as unknown as SceneInstance;

  it('场景级（instanceId=null）：anchor 即世界坐标，原样返回', () => {
    const p = { ...validPanel(), instanceId: null, anchor: [1, 2, 3] } as unknown as ScenePanel;
    expect(panelWorldAnchor(p, [])).toEqual([1, 2, 3]);
  });

  it('挂实例：走「摆放 ∘ 资产基准 ∘ 枢轴」全链（缩放 2 + 位移 [1,1.5,0]）', () => {
    const p = { ...validPanel(), instanceId: 'inst-1', anchor: [0.5, 0, 0] } as unknown as ScenePanel;
    expect(panelWorldAnchor(p, [inst])).toEqual([2, 1.5, 0]);
  });

  it('实例缺失（尚未挂载/已被删）：退化为 anchor 原值，不抛错（Gizmo 仍可用）', () => {
    const p = { ...validPanel(), instanceId: 'gone', anchor: [0, 1, 0] } as unknown as ScenePanel;
    expect(panelWorldAnchor(p, [])).toEqual([0, 1, 0]);
  });
});

describe('createPanelId', () => {
  it('固定 pnl- 前缀且短时间连续生成不撞号', () => {
    const ids = new Set(Array.from({ length: 50 }, () => createPanelId()));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id.startsWith('pnl-')).toBe(true);
  });
});

describe('面板朝向（rotationY）—— 归一化与法向派生', () => {
  it('normalizePanelYaw：负角与超 360 都归一 [0,360)（与后端 %360 同语义）', () => {
    expect(normalizePanelYaw(-90)).toBe(270);
    expect(normalizePanelYaw(450)).toBe(90);
    expect(normalizePanelYaw(720)).toBe(0);
  });

  it('panelNormalOfYaw：0/90/180/270 → +Z/+X/-Z/-X（面板竖直，y 恒 0）', () => {
    expect(panelNormalOfYaw(0)).toEqual([0, 0, 1]);
    expect(panelNormalOfYaw(90)).toEqual([1, 0, 0]);
    expect(panelNormalOfYaw(180)).toEqual([0, 0, -1]);
    expect(panelNormalOfYaw(270)).toEqual([-1, 0, 0]);
  });

  it('sanitizePanels：rotationY 归一化落库；缺省/非法 → undefined（渲染层按 +Z，勿落 NaN）', () => {
    const [a] = sanitizePanels([validPanel({ rotationY: 450 })]);
    expect(a.rotationY).toBe(90);
    const [b] = sanitizePanels([validPanel({ rotationY: -0.5 })]);
    expect(b.rotationY).toBe(359.5);
    const [c] = sanitizePanels([validPanel({ rotationY: 'bad' })]);
    expect(c.rotationY).toBeUndefined();
    const [d] = sanitizePanels([validPanel()]);
    expect(d.rotationY).toBeUndefined();
  });
});

describe('panelPlacementFromHit —— 贴面放置（S3.6 融入感）', () => {
  const CAM: [number, number, number] = [0, 1.6, 5];

  it('★ 墙面：法线对齐（+X 墙 → yaw 90）+ 沿法线外移 2cm —— 贴在墙上而非悬浮', () => {
    const p = panelPlacementFromHit({ position: [2, 1.5, 1], normal: [1, 0, 0] }, CAM);
    expect(p.snapped).toBe('wall');
    expect(p.rotationY).toBe(90);
    expect(p.anchor[0]).toBeCloseTo(2.02, 10);
    expect(p.anchor[1]).toBeCloseTo(1.5, 10);
    expect(p.anchor[2]).toBeCloseTo(1, 10);
  });

  it('斜墙：法线含 y 分量仍贴面（外移沿法线全向量，yaw 只取水平分量）', () => {
    const n: [number, number, number] = [0.6, 0.2, 0.6];
    const p = panelPlacementFromHit({ position: [1, 1, 1], normal: n }, CAM);
    expect(p.snapped).toBe('wall');
    expect(p.rotationY).toBeCloseTo(panelYawOfNormal(n), 5);
    expect(p.anchor[0]).toBeCloseTo(1 + 0.6 * 0.02, 10);
    expect(p.anchor[1]).toBeCloseTo(1 + 0.2 * 0.02, 10);
  });

  it('地面/顶面：竖直面向相机 + 抬升/下垂 半高+1cm（不半埋）', () => {
    const floor = panelPlacementFromHit({ position: [0, 0, 0], normal: [0, 1, 0] }, CAM);
    expect(floor.snapped).toBe('floor');
    expect(floor.anchor[1]).toBeCloseTo(0.21, 10);
    expect(floor.rotationY).toBe(0);                        // 相机在 +Z → 面向 +Z

    const ceil = panelPlacementFromHit({ position: [0, 3, 0], normal: [0, -1, 0] }, CAM);
    expect(ceil.snapped).toBe('floor');
    expect(ceil.anchor[1]).toBeCloseTo(3 - 0.21, 10);       // 顶面下垂
  });

  it('★ 无表面信息：维持旧行为（朝向相机、anchor 原位）—— 零回归承诺', () => {
    const p = panelPlacementFromHit({ position: [1, 1, 1], normal: null }, CAM);
    expect(p.snapped).toBe('camera');
    expect(p.anchor).toEqual([1, 1, 1]);
    // 相机 (0,1.6,5) → 目标 (1,1,1)：dx=-1, dz=4 → atan2(-1,4)≈-14.04° → 归一 [0,360)
    expect(p.rotationY).toBeCloseTo(345.96, 1);
  });

  it('panelYawOfNormal 与 panelNormalOfYaw 互逆（整数倍处 -0 已归一，严格往返成立）', () => {
    for (const yaw of [0, 45, 90, 180, 270, 359.5]) {
      expect(panelYawOfNormal(panelNormalOfYaw(yaw))).toBeCloseTo(yaw, 4);
    }
  });
});

describe('实体下钻（S3.5）—— 实体 ID 白名单与 entityScope 归一', () => {
  it('isSafeEntityId：与后端 `is_safe_entity_id` 同规则（1–64 位字母数字与 _ . : -）', () => {
    expect(isSafeEntityId('dev-42')).toBe(true);
    expect(isSafeEntityId('sensor:01.a_b-9')).toBe(true);
    expect(isSafeEntityId('  dev-42  ')).toBe(true);            // 两侧空白 trim 后合法
    expect(isSafeEntityId('dev/evil')).toBe(false);             // 斜杠 = 路径注入面
    expect(isSafeEntityId('a b')).toBe(false);
    expect(isSafeEntityId('')).toBe(false);
    expect(isSafeEntityId(null)).toBe(false);
    expect(isSafeEntityId('x'.repeat(65))).toBe(false);         // 超长拒绝
  });

  it('sanitizePanels：entityScope 只认 selected；脏值/缺省都不落键（与后端 build_panels 同口径）', () => {
    const [a] = sanitizePanels([
      validPanel({ binding: { datasourceId: 'ds-1', fields: [], refreshMs: 3000, entityScope: 'selected' } }),
    ]);
    expect(a.binding.entityScope).toBe('selected');

    const [b] = sanitizePanels([
      validPanel({ binding: { datasourceId: 'ds-1', fields: [], refreshMs: 3000, entityScope: 'hacked' } }),
    ]);
    expect('entityScope' in b.binding).toBe(false);

    const [c] = sanitizePanels([validPanel()]);
    expect('entityScope' in c.binding).toBe(false);
  });
});
