/**
 * anchorWorldOf 单测（S1.5 提取为「单一真源」后的回归保护）
 * ============================================================================
 * 该函数是 编辑器画布 / 展厅预览 / 服务端 local_to_world **三方同构**的那一份实现，
 * 一旦被改错，面板、热点、标注会集体偏位（且很难从症状反查到根因）——必须锁死行为：
 *   ① 纯摆放：平移 + 统一缩放（实例旋转单位为**度**）；
 *   ② 枢轴归一：资产基准位置先减去枢轴（贴地/居中修正）；
 *   ③ 资产基准：旋转为**弧度**、支持逐轴缩放（倒立修正 π 为例）；
 *   ④ 输出 4 位定点 —— 编辑器同步签名 diff 依赖其稳定性，不允许浮点毛刺。
 *
 * @date 2026-09-19
 */
import { describe, expect, it } from 'vitest';
import { anchorWorldOf, type InstanceTransformValues } from './transformMath';

const T = (over: Partial<InstanceTransformValues> = {}): InstanceTransformValues => ({
  position: [0, 0, 0],
  rotation: [0, 0, 0],
  scale: 1,
  ...over,
});

describe('anchorWorldOf —— 锚点 → 世界坐标（摆放 ∘ 资产基准 ∘ 枢轴）', () => {
  it('纯摆放：先缩放再平移（锚点 [0.5,0,0] × 2 + 位移 [1,1.5,2]）', () => {
    expect(anchorWorldOf(T({ position: [1, 1.5, 2], scale: 2 }), [0.5, 0, 0])).toEqual([2, 1.5, 2]);
  });

  it('实例旋转单位为度（y=45°），且输出 4 位定点', () => {
    expect(anchorWorldOf(T({ rotation: [0, 45, 0] }), [1, 0, 0])).toEqual([0.7071, 0, -0.7071]);
  });

  it('枢轴归一：基准位置先减去枢轴，锚点随之进入「以枢轴为原点」的坐标系', () => {
    expect(anchorWorldOf(T(), [1, 2, 3], null, [1, 0, 0])).toEqual([0, 2, 3]);
  });

  it('资产基准：弧度为单位的旋转（倒立修正 π）与逐轴缩放', () => {
    expect(anchorWorldOf(T(), [0, 1, 0], { rotation: [Math.PI, 0, 0] })).toEqual([0, -1, 0]);
    expect(anchorWorldOf(T(), [1, 0, 0], { scale: [2, 1, 1] })).toEqual([2, 0, 0]);
  });

  it('组合链路：枢轴 + 摆放顺序正确（内容矩阵先作用，再做摆放变换）', () => {
    // content: 锚点 [1,0,0] − 枢轴 [1,0,0] = [0,0,0] → 摆放（缩放2/绕Y 90°/位移0.5）→ [0.5,0,0]
    expect(
      anchorWorldOf(T({ position: [0.5, 0, 0], rotation: [0, 90, 0], scale: 2 }), [1, 0, 0], null, [1, 0, 0]),
    ).toEqual([0.5, 0, 0]);
  });
});
