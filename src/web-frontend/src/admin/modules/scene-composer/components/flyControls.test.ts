/**
 * Fly 模式纯函数单测（P2-3）——位移/看向/基向量/初始角，与相机对象解耦可单测。
 */
import { describe, expect, it } from 'vitest';
import { Euler, Quaternion, Vector3 } from 'three';
import {
  FLY_BOOST,
  FLY_SLOW,
  FLY_SPEED,
  FLY_SPEED_K,
  FLY_SPEED_MAX,
  FLY_SPEED_MIN,
  FLY_WHEEL_K,
  LOOK_SPEED,
  flyBasisOf,
  flyInitAngles,
  flyLook,
  flyMoveVector,
  flySpeedOf,
  flyWheelDolly,
  type FlyKeyState,
} from './flyControls';

const none: FlyKeyState = { forward: false, back: false, left: false, right: false, up: false, down: false, boost: false, slow: false };
const basis = { forward: [0, 0, -1] as [number, number, number], right: [1, 0, 0] as [number, number, number], up: [0, 1, 0] as [number, number, number] };

describe('flyMoveVector —— 位移', () => {
  it('仅 forward → 沿 forward 基 × speed × dt', () => {
    const m = flyMoveVector(basis, { ...none, forward: true }, 4, 0.5);
    expect(m).toEqual([0, 0, -2]); // forward=[0,0,-1] * 4 * 0.5
  });

  it('back 与 forward 抵消', () => {
    const m = flyMoveVector(basis, { ...none, forward: true, back: true }, 4, 0.5);
    expect(m).toEqual([0, 0, 0]);
  });

  it('right → 沿 +X；left → 沿 −X', () => {
    expect(flyMoveVector(basis, { ...none, right: true }, 4, 1)).toEqual([4, 0, 0]);
    expect(flyMoveVector(basis, { ...none, left: true }, 4, 1)).toEqual([-4, 0, 0]);
  });

  it('up 沿世界 +Y，down 沿 −Y', () => {
    expect(flyMoveVector(basis, { ...none, up: true }, 4, 1)).toEqual([0, 4, 0]);
    expect(flyMoveVector(basis, { ...none, down: true }, 4, 1)).toEqual([0, -4, 0]);
  });

  it('boost 使位移 ×FLY_BOOST（官方 Shift ×10）', () => {
    expect(FLY_BOOST).toBe(10);
    const m = flyMoveVector(basis, { ...none, forward: true, boost: true }, 4, 0.5);
    expect(m).toEqual([0, 0, -2 * FLY_BOOST]);
  });

  it('slow 使位移 ×FLY_SLOW（官方 Alt ×0.1），且优先级低于 boost', () => {
    expect(FLY_SLOW).toBe(0.1);
    expect(flyMoveVector(basis, { ...none, forward: true, slow: true }, 4, 0.5)).toEqual([0, 0, -2 * FLY_SLOW]);
    expect(flyMoveVector(basis, { ...none, forward: true, slow: true, boost: true }, 4, 0.5)).toEqual([0, 0, -2 * FLY_BOOST]);
  });

  it('无按键 → 零位移', () => {
    expect(flyMoveVector(basis, none, 4, 1)).toEqual([0, 0, 0]);
  });

  it('对角移动幅值正确（W+D 合成）', () => {
    const m = flyMoveVector(basis, { ...none, forward: true, right: true }, 2, 1);
    expect(m[0]).toBeCloseTo(2);
    expect(m[2]).toBeCloseTo(-2);
  });
});

describe('flyLook —— 看向', () => {
  it('右拖(+dx) 减少 yaw（向右看）', () => {
    const r = flyLook(0, 0, 10, 0, 0.0025);
    expect(r.yaw).toBeCloseTo(-0.025);
  });

  it('下拖(+dy) 减少 pitch（向下看）', () => {
    const r = flyLook(0, 0, 0, 10, 0.0025);
    expect(r.pitch).toBeCloseTo(-0.025);
  });

  it('pitch 钳制在 ±(90°−ε)，不会翻越万向锁', () => {
    const lim = Math.PI / 2 - 0.001;
    const up = flyLook(0, lim, 0, -10000, 0.0025);
    expect(up.pitch).toBeLessThanOrEqual(lim);
    expect(up.pitch).toBeCloseTo(lim);
    const down = flyLook(0, -lim, 0, 10000, 0.0025);
    expect(down.pitch).toBeGreaterThanOrEqual(-lim);
    expect(down.pitch).toBeCloseTo(-lim);
  });

  it('不修改入参（纯函数）', () => {
    const y = 0.3, p = 0.1;
    flyLook(y, p, 5, 5, 0.0025);
    expect(y).toBe(0.3);
    expect(p).toBe(0.1);
  });

  it('默认灵敏度 = 官方 orbitSensitivity 0.3°/px', () => {
    expect(LOOK_SPEED).toBeCloseTo((0.3 * Math.PI) / 180);
    expect(flyLook(0, 0, 1, 0, LOOK_SPEED).yaw).toBeCloseTo(-LOOK_SPEED);
  });
});

describe('flyInitAngles —— 由相机四元数反解', () => {
  it('朝向 −Z（默认相机） → yaw≈0, pitch≈0', () => {
    const q = new Quaternion().setFromEuler(new Euler(0, 0, 0, 'YXZ'));
    const { yaw, pitch } = flyInitAngles({ x: q.x, y: q.y, z: q.z, w: q.w });
    expect(yaw).toBeCloseTo(0);
    expect(pitch).toBeCloseTo(0);
  });

  it('俯仰 30° → pitch≈0.5236', () => {
    const q = new Quaternion().setFromEuler(new Euler(30 * Math.PI / 180, 0, 0, 'YXZ'));
    const { pitch } = flyInitAngles({ x: q.x, y: q.y, z: q.z, w: q.w });
    expect(pitch).toBeCloseTo(30 * Math.PI / 180);
  });

  it('偏航 45° → yaw≈0.7854', () => {
    const q = new Quaternion().setFromEuler(new Euler(0, 45 * Math.PI / 180, 0, 'YXZ'));
    const { yaw } = flyInitAngles({ x: q.x, y: q.y, z: q.z, w: q.w });
    expect(yaw).toBeCloseTo(45 * Math.PI / 180);
  });
});

describe('flyBasisOf —— 基向量构造', () => {
  it('朝向 −Z 时 forward=[0,0,-1], right=[1,0,0], up=[0,1,0]', () => {
    const b = flyBasisOf(new Vector3(0, 0, -1));
    expect(b.forward).toEqual([0, 0, -1]);
    // 注：cross 在 y 分量产生 -0（JS -1*0===-0），用 toBeCloseTo 容差比对，不区分 ±0
    expect(b.right[0]).toBeCloseTo(1);
    expect(b.right[1]).toBeCloseTo(0);
    expect(b.right[2]).toBeCloseTo(0);
    expect(b.up).toEqual([0, 1, 0]);
  });

  it('★ 官方口径：俯仰视线被压平 —— 低头 45° 按 W 仍沿水平面前进，不往地里钻', () => {
    const t = -Math.PI / 4; // pitch −45°，朝 −Z 且向下
    const b = flyBasisOf(new Vector3(0, Math.sin(t), -Math.cos(Math.PI / 4)));
    expect(b.forward[1]).toBeCloseTo(0);              // y 分量被抹平
    expect(Math.hypot(b.forward[0], b.forward[2])).toBeCloseTo(1); // 归一化 ⇒ 速度不随俯仰衰减
    const m = flyMoveVector(b, { ...none, forward: true }, 10, 1);
    expect(m[1]).toBeCloseTo(0);
  });

  it('朝向 +X（右）时 forward=[1,0,0], right=[0,0,1]', () => {
    const b = flyBasisOf(new Vector3(1, 0, 0));
    expect(b.forward[0]).toBeCloseTo(1);
    expect(b.right[2]).toBeCloseTo(1);
  });
});

describe('flySpeedOf —— 速度随场景尺度自适应', () => {
  it('微缩场景(±0.5m) → 速度≈对角×K，显著小于固定值（不再一秒冲出房间）', () => {
    const s = flySpeedOf({ min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] });
    expect(s).toBeCloseTo(Math.sqrt(3) * FLY_SPEED_K); // ≈1.04
    expect(s).toBeLessThan(FLY_SPEED);                  // < 4
  });

  it('巨石阵尺度(828m) → 速度钳到上限（不再寸步难行），且远大于固定值', () => {
    const s = flySpeedOf({ min: [-414, -414, -414], max: [414, 414, 414] });
    expect(s).toBeCloseTo(FLY_SPEED_MAX);
    expect(s).toBeGreaterThan(FLY_SPEED);
  });

  it('中等场景(边长10m) → 速度=对角×K，落在上下限之间', () => {
    const s = flySpeedOf({ min: [-5, -5, -5], max: [5, 5, 5] });
    expect(s).toBeCloseTo(10 * Math.sqrt(3) * FLY_SPEED_K); // ≈10.39
    expect(s).toBeGreaterThan(FLY_SPEED_MIN);
    expect(s).toBeLessThan(FLY_SPEED_MAX);
  });

  it('bounds 为 null（退化） → 退回默认 FLY_SPEED', () => {
    expect(flySpeedOf(null)).toBe(FLY_SPEED);
  });

  it('零尺寸盒 → 退回默认 FLY_SPEED', () => {
    expect(flySpeedOf({ min: [0, 0, 0], max: [0, 0, 0] })).toBe(FLY_SPEED);
  });

  it('极端小盒 → 不低于下限 FLY_SPEED_MIN', () => {
    const s = flySpeedOf({ min: [0, 0, 0], max: [0.01, 0.01, 0.01] });
    expect(s).toBe(FLY_SPEED_MIN);
  });
});

describe('flyWheelDolly —— 滚轮沿视线推进（官方语义，非调速）', () => {
  it('向上滚(deltaY<0) → 正距离 = 前进', () => {
    expect(flyWheelDolly(-100, 10)).toBeCloseTo(100 * 10 * FLY_WHEEL_K);
    expect(flyWheelDolly(-100, 10)).toBeGreaterThan(0);
  });

  it('向下滚(deltaY>0) → 负距离 = 后退', () => {
    expect(flyWheelDolly(100, 10)).toBeCloseTo(-10);
  });

  it('deltaY=0 → 不位移', () => {
    expect(flyWheelDolly(0, 10)).toBeCloseTo(0); // 注意是 -0（取负），数值上仍是零位移
  });

  it('Shift ×10 / Alt ×0.1（大场景快进、贴脸精修）', () => {
    expect(flyWheelDolly(-100, 10, true)).toBeCloseTo(100);
    expect(flyWheelDolly(-100, 10, false, true)).toBeCloseTo(1);
    expect(flyWheelDolly(-100, 10, true, true)).toBeCloseTo(100); // boost 优先
  });
});
