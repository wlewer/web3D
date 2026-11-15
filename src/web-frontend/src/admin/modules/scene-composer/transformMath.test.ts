// @vitest-environment jsdom
/**
 * transformMath 往返一致性测试
 *
 * 用户诉求原话："每次拖拽箭头，旋转的数值应该保持不变……现在拖拽模型左右上下摇摆导致很不稳"。
 * 根因：拖拽回读时把「挂载对象姿态（含资产基准）」当成实例姿态回写 → 基准二次相乘 → 每次拖拽叠加一次翻转。
 * 本测试用**往返一致性**把修复钉死：apply(实例姿态) → read(挂载对象) 必须回到原值。
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  anchorLocalOfWorld,
  anchorWorldOf,
  applyInstanceTransform,
  compensatePivot,
  contentMatrix,
  instanceMatrix,
  pivotFromMeansBox,
  readInstanceTransform,
  reRootPivot,
  type BasisParams,
  type InstanceTransformValues,
} from './transformMath';

/** 真实场景里的资产基准：倒立修正（绕 X 轴 π） */
const FLIP_X = new THREE.Matrix4().makeRotationX(Math.PI);

describe('transformMath · 实例姿态 ↔ 挂载对象 换算', () => {
  const cases: Array<{ name: string; t: InstanceTransformValues; basis: THREE.Matrix4 | null }> = [
    {
      name: '无基准：普通摆放',
      t: { position: [12.843, -8.092, 5], rotation: [0, 0, 0], scale: 1 },
      basis: null,
    },
    {
      name: '★ 带倒立基准（真实案例：海鲜鱼，rotation Z 11.6°）',
      t: { position: [12.843, -8.092, 5], rotation: [0, 0, 11.6], scale: 1 },
      basis: FLIP_X,
    },
    {
      name: '带基准 + 三轴旋转',
      t: { position: [-15.487, -7.433, -0.951], rotation: [30, -45, 60], scale: 0.467 },
      basis: FLIP_X,
    },
    {
      name: '带位移的基准（模型库校正含 recenter）',
      t: { position: [1, 2, 3], rotation: [0, 90, 0], scale: 1.5 },
      basis: new THREE.Matrix4().makeRotationX(Math.PI).setPosition(0, -0.85, 0),
    },
  ];

  for (const c of cases) {
    it(`往返一致：${c.name}`, () => {
      const obj = new THREE.Object3D();
      applyInstanceTransform(obj, c.t, c.basis);
      const back = readInstanceTransform(obj, c.basis);

      expect(back.position[0]).toBeCloseTo(c.t.position[0], 3);
      expect(back.position[1]).toBeCloseTo(c.t.position[1], 3);
      expect(back.position[2]).toBeCloseTo(c.t.position[2], 3);
      expect(back.rotation[0]).toBeCloseTo(c.t.rotation[0], 1);
      expect(back.rotation[1]).toBeCloseTo(c.t.rotation[1], 1);
      expect(back.rotation[2]).toBeCloseTo(c.t.rotation[2], 1);
      expect(back.scale).toBeCloseTo(c.t.scale, 3);
    });
  }

  it('★★ 回归：平移不改旋转 —— 拖箭头后回读的旋转必须与拖之前一模一样', () => {
    const before: InstanceTransformValues = { position: [12.843, -8.092, 5], rotation: [0, 0, 11.6], scale: 1 };
    const obj = new THREE.Object3D();
    applyInstanceTransform(obj, before, FLIP_X);

    // 模拟 Gizmo 平移：保持旋转/缩放不动，仅改世界位置
    obj.position.x += 2.5;
    obj.position.y += 0.75;

    const after = readInstanceTransform(obj, FLIP_X);
    expect(after.rotation).toEqual(before.rotation); // 旋转纹丝不动
    expect(after.scale).toBe(before.scale);
    expect(after.position[0]).toBeCloseTo(before.position[0] + 2.5, 3);
    expect(after.position[1]).toBeCloseTo(before.position[1] + 0.75, 3);
  });

  it('反例保护：若忘记除基准，旋转会被"翻"过去（说明基准处理是必需的）', () => {
    const t: InstanceTransformValues = { position: [0, 0, 0], rotation: [0, 0, 11.6], scale: 1 };
    const obj = new THREE.Object3D();
    applyInstanceTransform(obj, t, FLIP_X);

    const wrong = readInstanceTransform(obj, null); // 故意不传基准
    expect(Math.abs(wrong.rotation[0])).toBeGreaterThan(170); // 被翻成 ~180°，正是摇摆的由来
  });

  it('instanceMatrix：无基准时退化为纯 TRS', () => {
    const t: InstanceTransformValues = { position: [1, 2, 3], rotation: [0, 90, 0], scale: 2 };
    const m = instanceMatrix(t, null);
    const p = new THREE.Vector3();
    m.decompose(p, new THREE.Quaternion(), new THREE.Vector3());
    expect(p.toArray()).toEqual([1, 2, 3]);
  });
});

/**
 * ★★ 枢轴归一（2026-09-16/17）：内容链矩阵 + 补偿公式
 *
 * 期望值来源：与后端 `scene_manifest.local_to_world`（basis+pivot 版本）的
 * **跨栈数值对拍**（4 用例 0 失配，误差 < 1e-4）。此测试把「三方同构」契约钉死：
 *   世界 = instanceMatrix(摆放) × contentMatrix(基准, 枢轴)
 * 任一侧改公式而不同步，这里立刻红。
 */
describe('transformMath · 枢轴归一链（与后端 local_to_world 契约一致）', () => {
  const CASES: Array<{
    name: string;
    anchor: [number, number, number];
    t: InstanceTransformValues;
    basis: Parameters<typeof contentMatrix>[0];
    pivot: [number, number, number] | null;
    world: [number, number, number];
  }> = [
    {
      name: '无基准无枢轴（退化为纯 TRS 链）',
      anchor: [0.3, 0.5, -0.2],
      t: { position: [1.0, 0.2, 2.5], rotation: [0, 30, 0], scale: 1.4 },
      basis: null,
      pivot: null,
      world: [1.223731, 0.9, 2.047513],
    },
    {
      name: '仅枢轴（模型几何烘焙偏移校正）',
      anchor: [0.3, 0.5, -0.2],
      t: { position: [1.0, 0.2, 2.5], rotation: [10, -45, 5], scale: 2.0 },
      basis: null,
      pivot: [0.12, -0.34, 0.56],
      world: [2.224856, 2.039661, 1.885368],
    },
    {
      name: '★ 基准（倒立 π）+ 枢轴（真实组合）',
      anchor: [-0.7, 0.15, 0.9],
      t: { position: [-2.0, 0.9, 0.4], rotation: [0, 90, 12], scale: 0.6 },
      basis: { position: [0, 0, 0], rotation: [Math.PI, 0, 0], scale: 1 },
      pivot: [0.05, -1.2, 0],
      world: [-2.54, 1.422673, 0.971151],
    },
    {
      name: '基准含平移 + 逐轴缩放 + 枢轴',
      anchor: [1.1, -0.4, 0.25],
      t: { position: [0.5, 1.5, -1.2], rotation: [-20, 15, 0], scale: 1.0 },
      basis: { position: [0.2, 0.1, -0.3], rotation: [0.5, -0.25, 1.0], scale: [1.0, 2.0, 0.5] },
      pivot: [-0.1, 0.3, 0.2],
      world: [1.976711, 1.429548, -1.465407],
    },
  ];

  for (const c of CASES) {
    it(`世界锚点契约：${c.name}`, () => {
      const m = instanceMatrix(c.t, null).multiply(contentMatrix(c.basis, c.pivot));
      const v = new THREE.Vector3(...c.anchor).applyMatrix4(m);
      expect(v.x).toBeCloseTo(c.world[0], 4);
      expect(v.y).toBeCloseTo(c.world[1], 4);
      expect(v.z).toBeCloseTo(c.world[2], 4);
    });
  }

  it('contentMatrix：无基准无枢轴 = 单位矩阵', () => {
    const m = contentMatrix(null, null);
    expect(m.equals(new THREE.Matrix4())).toBe(true);
  });

  it('★ reRootPivot：首次设原点(old=0) 与 compensatePivot 等价', () => {
    const t: InstanceTransformValues = { position: [1.2, 0.4, -0.8], rotation: [0, 35, 0], scale: 1.3 };
    const pivot: [number, number, number] = [0.25, -0.6, 0.15];
    const a = reRootPivot(t, [0, 0, 0], pivot);
    const b = compensatePivot(t, pivot);
    expect(a.position).toEqual(b.position);
    expect(a.rotation).toEqual(b.rotation);
    expect(a.scale).toBe(b.scale);
  });

  it('★ reRootPivot：重设原点后世界锚点不变（视觉一致，old≠0 自由迁移）', () => {
    const t: InstanceTransformValues = { position: [1.2, 0.4, -0.8], rotation: [0, 35, 0], scale: 1.3 };
    const basis: BasisParams = { position: [0.1, -0.2, 0.3], rotation: [0.4, 0, 0], scale: 1.1 };
    const oldPivot: [number, number, number] = [0.25, -0.6, 0.15];
    const newPivot: [number, number, number] = [-0.4, 0.9, 0.05];
    const anchor = new THREE.Vector3(0.5, 0.2, -0.1);

    // 旧链：oldPivot 下，先把 t 布到 oldPivot（reRoot 的输入应是已归一的位置）
    const tOld = compensatePivot(t, oldPivot);
    const worldOld = anchor.clone().applyMatrix4(
      instanceMatrix(tOld, null).multiply(contentMatrix(basis, oldPivot)),
    );

    // 新链：reRoot 把枢轴从 oldPivot 迁到 newPivot，位置自动重补偿
    const tNew = reRootPivot(tOld, oldPivot, newPivot);
    const worldNew = anchor.clone().applyMatrix4(
      instanceMatrix(tNew, null).multiply(contentMatrix(basis, newPivot)),
    );

    expect(worldNew.x).toBeCloseTo(worldOld.x, 3);
    expect(worldNew.y).toBeCloseTo(worldOld.y, 3);
    expect(worldNew.z).toBeCloseTo(worldOld.z, 3);
    // 且枢轴确实迁移到了新点
    expect(tNew.position).not.toEqual(tOld.position);
  });

  it('★ compensatePivot：补偿后视觉不变（归一前后世界锚点一致）', () => {
    const t: InstanceTransformValues = { position: [1.2, 0.4, -0.8], rotation: [0, 35, 0], scale: 1.3 };
    // 显式标注为 BasisParams：字面量数组会被推断成 number[]，与 Vec3 元组不兼容
    const basis: BasisParams = { position: [0.1, -0.2, 0.3], rotation: [0.4, 0, 0], scale: 1.1 };
    const pivot: [number, number, number] = [0.25, -0.6, 0.15];
    const anchor = new THREE.Vector3(0.5, 0.2, -0.1);

    // 老链（归一前）：摆放 ∘ 基准（内容原点 = 模型根节点，含烘焙偏移）
    const legacy = instanceMatrix(t, null).multiply(contentMatrix(basis, null));
    // 新链（归一后）：摆放位置补偿 R·s·pivot ∘ 内容链（基准内再平移 −pivot）
    const t2 = compensatePivot(t, pivot);
    const normalized = instanceMatrix(t2, null).multiply(contentMatrix(basis, pivot));

    const w1 = anchor.clone().applyMatrix4(legacy);
    const w2 = anchor.clone().applyMatrix4(normalized);
    expect(w2.x).toBeCloseTo(w1.x, 3);
    expect(w2.y).toBeCloseTo(w1.y, 3);
    expect(w2.z).toBeCloseTo(w1.z, 3);
  });
});

describe('transformMath · pivotFromMeansBox（S2-6 Gizmo 与模型分离修复核）', () => {
  // 女武士 SSOG 实测域：几何整体悬在 z≈-1.215（不绕原点）
  const WARRIOR_MINS: [number, number, number] = [-0.2662920153608065, -0.6404551669522571, -1.2874402421774058];
  const WARRIOR_MAXS: [number, number, number] = [0.26757278618537933, 0.6011359007923405, -1.1425603428960307];

  it('域偏移模型返回「盒底面中心」pivot（x/z 中心、y 取 min）', () => {
    const p = pivotFromMeansBox(WARRIOR_MINS, WARRIOR_MAXS);
    expect(p).not.toBeNull();
    expect(p![0]).toBeCloseTo((WARRIOR_MINS[0] + WARRIOR_MAXS[0]) / 2, 6);
    expect(p![1]).toBeCloseTo(WARRIOR_MINS[1], 6);
    expect(p![2]).toBeCloseTo((WARRIOR_MINS[2] + WARRIOR_MAXS[2]) / 2, 6);
  });

  it('基准翻转（倒立校正 [π,0,0]）会改变盒朝向 → pivot 随之变换', () => {
    const basis: BasisParams = { rotation: [Math.PI, 0, 0], position: [0, 0, 0], scale: 1 };
    const p = pivotFromMeansBox(WARRIOR_MINS, WARRIOR_MAXS, basis);
    expect(p).not.toBeNull();
    // 翻转后 y 上下颠倒：盒底面中心 y = -原盒顶
    expect(p![1]).toBeCloseTo(-WARRIOR_MAXS[1], 6);
  });

  it('几何贴原点（<1cm 阈值）返回 null —— 不折腾；底部悬空则是真实偏移要归一', () => {
    // 三维都贴原点（x/z 居中 + 底面≈0）⇒ pivot≈0 ⇒ null
    const centered: [number, number, number] = [-0.0005, -0.0005, -0.0005];
    expect(pivotFromMeansBox(centered, [0.0005, 0.0005, 0.0005])).toBeNull();
    // 底部悬在 y=-1（x/z 居中）⇒ lengthSq=1 超阈值 ⇒ 需要归一（把底部拉回原点）
    const floating: [number, number, number] = [-0.0005, -1, -0.0005];
    const p = pivotFromMeansBox(floating, [0.0005, 1, 0.0005]);
    expect(p).not.toBeNull();
    expect(p![1]).toBeCloseTo(-1, 6);
  });

  it('退化/非有限盒返回 null（流式挂载瞬间空壳路径）', () => {
    expect(pivotFromMeansBox([NaN, 0, 0], [1, 1, 1])).toBeNull();
    expect(pivotFromMeansBox([0, 0, 0], [0, 0, 0])).toBeNull();   // 零尺寸盒
    expect(pivotFromMeansBox([1, 1, 1], [0, 0, 0])).toBeNull();   // min>max
  });
});

describe('transformMath · anchorLocalOfWorld（卡片「挂到设备」口径换算）', () => {
  const cases: { name: string; t: InstanceTransformValues; basis: BasisParams | null; pivot: [number, number, number] | null }[] = [
    { name: '纯平移+缩放', t: { position: [3.2, 1.1, -4.5], rotation: [0, 0, 0], scale: 1.7 }, basis: null, pivot: null },
    { name: '带旋转（含资产基准翻转）', t: { position: [-2, 0.4, 5], rotation: [0, 37.5, 0], scale: 0.8 }, basis: { rotation: [Math.PI, 0, 0] }, pivot: [0.12, -0.35, -0.02] },
    { name: '枢轴归一生效', t: { position: [0, 0, 0], rotation: [0, 180, 0], scale: 2.4 }, basis: { position: [0.5, 0, 0] }, pivot: [-0.2663, -1.2874, 0.1] },
  ];

  for (const c of cases) {
    it(`${c.name}：world→local→world 往返误差 < 1e-3`, () => {
      const world: [number, number, number] = [1.234, 2.345, -3.456];
      const local = anchorLocalOfWorld(c.t, world, c.basis, c.pivot);
      const back = anchorWorldOf(c.t, local, c.basis, c.pivot);
      for (let i = 0; i < 3; i += 1) expect(back[i]).toBeCloseTo(world[i], 3);
    });
  }

  it('挂载换口径时世界坐标不变（挂到设备那一刻卡片不飞走）', () => {
    const t: InstanceTransformValues = { position: [5, 0, 0], rotation: [0, 90, 0], scale: 1.5 };
    const beforeWorld = anchorWorldOf(t, [0, 1.2, 0]);           // 原本是场景级：anchor 即世界坐标
    const local = anchorLocalOfWorld(t, beforeWorld);            // 挂到设备后重算局部锚点
    const afterWorld = anchorWorldOf(t, local);                  // 之后由设备变换推出世界坐标
    for (let i = 0; i < 3; i += 1) expect(afterWorld[i]).toBeCloseTo(beforeWorld[i], 3);
  });
});
