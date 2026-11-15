/**
 * 巡航轨道几何体检测试（2026-09-17）
 *
 * 背景：用户报「自动巡航没按轨道线走，还是以模型为中心环绕，把外面噪点弄出来了」。
 * 实测其场景数据后定性：轨道本身没错，是**12 个航点只围出 1.1×1.2 米、高差 15 厘米的小圈**
 * ——几何上说得通，观感上就是"绕着商品原地打转"，且站位贴近物体时 3DGS 近景糊成高斯团。
 *
 * 本测试把三条判据钉死，防止后续改动让这类轨道"静默通过"：
 *   ① 水平跨度 < 2m（原地打转）
 *   ② 相邻航点 < 0.3m（镜头几乎不动）
 *   ③ 高差 < 0.3m（无起伏 / 易近景糊）
 *
 * ★ 用真实场景数据（scene 6c8868de…，12 航点）做用例，非虚构。
 */
import { describe, expect, it } from 'vitest';
import { checkCruiseTrackHealth, type SceneDocument } from './types';

type Wp = { id: string; position: [number, number, number]; target: [number, number, number]; fov: number };

/** 只喂 checkCruiseTrackHealth 真正读到的字段（cruise），其余用断言绕过 */
function docOf(cruise: Partial<SceneDocument['cruise']>): SceneDocument {
  return {
    cruise: { enabled: true, intervalMs: 4000, loop: true, mode: 'path', waypoints: [], ...cruise },
  } as unknown as SceneDocument;
}

const wp = (i: number, pos: [number, number, number]): Wp => ({
  id: `wp-${i}`,
  position: pos,
  target: [0, 0, 0],
  fov: 50,
});

/** 真实数据：用户场景「画板 5」的 12 个航点（从库里读出的原值） */
const REAL_TIGHT_LOOP: Wp[] = [
  wp(0, [0.185, 0.308, 0.353]),
  wp(1, [-0.137, 0.338, 0.397]),
  wp(2, [-0.371, 0.306, 0.134]),
  wp(3, [-0.532, 0.27, -0.041]),
  wp(4, [-0.632, 0.27, -0.185]),
  wp(5, [-0.733, 0.192, -0.42]),
  wp(6, [-0.501, 0.215, -0.638]),
  wp(7, [-0.332, 0.208, -0.807]),
  wp(8, [-0.173, 0.236, -0.525]),
  wp(9, [-0.052, 0.24, -0.39]),
  wp(10, [0.118, 0.284, -0.209]),
  wp(11, [0.41, 0.262, 0.098]),
];

/** 一条正常"逛空间"的动线：跨度 > 6m、有起伏、间距均匀 */
const HEALTHY_PATH: Wp[] = [
  wp(0, [-3, 1.3, -3]),
  wp(1, [0, 1.55, -3.4]),
  wp(2, [3, 1.4, -2.6]),
  wp(3, [3.4, 1.8, 0]),
  wp(4, [2.8, 1.35, 3]),
  wp(5, [0, 1.6, 3.3]),
  wp(6, [-3, 1.45, 2.7]),
  wp(7, [-3.3, 1.75, 0]),
];

describe('checkCruiseTrackHealth', () => {
  it('★ 真实用户场景（12 航点绕 1.1×1.2m 小圈）→ 三条判据全部命中', () => {
    const out = checkCruiseTrackHealth(docOf({ waypoints: REAL_TIGHT_LOOP }));
    expect(out).toHaveLength(3);
    expect(out.every((i) => i.level === 'warn')).toBe(true);
    const text = out.map((i) => i.message).join('\n');
    expect(text).toContain('1.1×1.2');
    expect(text).toContain('原地打转');
    // 最小段 0.175m（第 5→6 个航点之间）
    expect(text).toMatch(/0\.1[78] 米/);
    expect(text).toContain('15 厘米');
  });

  it('正常动线（跨度 6m+ / 有起伏 / 间距均匀）→ 零提示', () => {
    expect(checkCruiseTrackHealth(docOf({ waypoints: HEALTHY_PATH }))).toHaveLength(0);
  });

  it('orbit 模式不做轨道体检（轨道几何无意义）', () => {
    expect(
      checkCruiseTrackHealth(docOf({ mode: 'orbit', waypoints: REAL_TIGHT_LOOP })),
    ).toHaveLength(0);
  });

  it('航点不足 2 个 → 零提示（未成线，交由 UI 拦截）', () => {
    expect(checkCruiseTrackHealth(docOf({ waypoints: [wp(0, [0, 1, 0])] }))).toHaveLength(0);
    expect(checkCruiseTrackHealth(docOf({ waypoints: [] }))).toHaveLength(0);
  });

  it('只触发"跨度不足"一条：大跨度但同高度、间距够', () => {
    // 跨度 1.6m，段距 0.4m，高差 0.1m —— 只该报跨度 + 高差（两个独立判据）
    const pts: Wp[] = [
      wp(0, [0, 1.0, 0]),
      wp(1, [0.8, 1.05, 0]),
      wp(2, [1.6, 1.1, 0]),
      wp(3, [0.8, 1.0, 0.4]),
    ];
    const out = checkCruiseTrackHealth(docOf({ waypoints: pts, loop: false }));
    const text = out.map((i) => i.message).join('\n');
    expect(text).toContain('原地打转');
    expect(text).toContain('同一水平面');
    expect(text).not.toContain('仅相距'); // 段距 0.4m > 0.3m 阈值
  });
});
