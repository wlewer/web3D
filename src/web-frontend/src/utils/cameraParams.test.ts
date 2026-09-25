// @vitest-environment node
/**
 * 模型镜头参数解析 —— 单测
 *
 * ★ 为什么值得钉（2026-09-14 用户实测）：
 *   `models_3d.camera_params` 同一列混着 **4 种**生产者写入的形状，旧实现只认 2 种
 *   且强制要求 `zoom` 为 number → 33 个模型解析失败 → 回退引擎自动取景 →
 *   画面糊成一团（选郴州别墅时中栏一片混沌）。下面用**真实落库样本**钉死四种形状。
 *
 * @date 2026-09-14
 */
import { describe, expect, it } from 'vitest';
import { parseCameraConfig } from './cameraParams';

/** 距离（用于校验 target 与 position 的间距 == distance） */
const dist = (a: readonly number[], b: readonly number[]) =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe('parseCameraConfig —— 四种落库形状', () => {
  it('① {position, target, zoom}（44 个，前端 CameraConfig）透传', () => {
    const raw = '{"position":[-0.028642173365024653,2.1009077580675464,6.465865781595945],"target":[0,0,0],"zoom":1}';
    const c = parseCameraConfig(raw);
    expect(c).not.toBeNull();
    expect(c!.position[1]).toBeCloseTo(2.1009, 3);
    expect(c!.target).toEqual([0, 0, 0]);
    expect(c!.zoom).toBe(1);
  });

  it('④ {position, target} 无 zoom（7 个，早期版本）→ zoom 兜底为 1', () => {
    // Woobles 真实样本
    const raw = '{"position":[-1.0460017488553652,3.228050635422222,2.2931034307235154],"target":[0,0,0]}';
    const c = parseCameraConfig(raw);
    expect(c).not.toBeNull();
    expect(c!.zoom).toBe(1);
    expect(c!.target).toEqual([0, 0, 0]);
  });

  it('② {p, a, d, f, ap, at, cm}（28 个，引擎快照）→ 由欧拉角反算注视点', () => {
    // 竹木林 真实样本；注意 at:0 / ap:false 是标志位，绝不能当成 target
    const raw =
      '{"p":[8.030506650919543,5.474511346442891,-37.47703951438362],"a":[-12.653049839901641,206.49909666258782,0],"d":7.061185215643237,"f":75,"ap":false,"at":0,"cm":"fly"}';
    const c = parseCameraConfig(raw);
    expect(c).not.toBeNull();
    expect(c!.position[0]).toBeCloseTo(8.0305, 3);
    // 注视点必须落在距离 = d 的球面上
    expect(dist(c!.position, c!.target)).toBeCloseTo(7.061185215643237, 6);
  });

  it('③ {position, angles, distance, fov, mode}（26 个）→ 由欧拉角反算注视点', () => {
    // 郴州别墅 真实样本（旧实现解析失败 → 画面糊成一团的就是它）
    const raw =
      '{"position":[-0.5352554718253839,0.26432903831699617,0.5813932689412316],"angles":[-17.056956279071166,-25.47868129595186,0],"distance":0.6727286345479243,"fov":75,"mode":"orbit"}';
    const c = parseCameraConfig(raw);
    expect(c).not.toBeNull();
    expect(c!.position[2]).toBeCloseTo(0.58139, 4);
    expect(dist(c!.position, c!.target)).toBeCloseTo(0.6727286345479243, 9);
    expect(c!.zoom).toBe(1);
  });
});

describe('parseCameraConfig —— 前向约定（-Z 为前方，欧拉角单位=度）', () => {
  it('角度全 0 → 注视点在正 -Z 方向', () => {
    const c = parseCameraConfig('{"position":[0,0,0],"angles":[0,0,0],"distance":5}');
    expect(c!.target[0]).toBeCloseTo(0, 9);
    expect(c!.target[1]).toBeCloseTo(0, 9);
    expect(c!.target[2]).toBeCloseTo(-5, 9);
  });

  it('yaw=90° → 注视点转向 -X', () => {
    const c = parseCameraConfig('{"position":[0,0,0],"angles":[0,90,0],"distance":5}');
    expect(c!.target[0]).toBeCloseTo(-5, 9);
    expect(c!.target[2]).toBeCloseTo(0, 9);
  });

  it('pitch 为正 → 注视点抬高', () => {
    const c = parseCameraConfig('{"position":[0,0,0],"angles":[30,0,0],"distance":10}');
    expect(c!.target[1]).toBeCloseTo(5, 9); // sin(30°)*10
  });
});

describe('parseCameraConfig —— 非法输入一律返回 null（调用方回退自动取景）', () => {
  it.each([
    ['空串', ''],
    ['undefined', undefined],
    ['null', null],
    ['非法 JSON', '{position:'],
    ['JSON 数组', '[1,2,3]'],
    ['缺位置', '{"angles":[0,0,0],"distance":5}'],
    ['位置含非数', '{"position":["a",0,0],"target":[0,0,0]}'],
    ['只有位置没有朝向/距离', '{"position":[0,0,0]}'],
    ['距离为 0', '{"position":[0,0,0],"angles":[0,0,0],"distance":0}'],
    ['距离为负', '{"position":[0,0,0],"angles":[0,0,0],"distance":-3}'],
    ['距离非数', '{"position":[0,0,0],"angles":[0,0,0],"distance":"5"}'],
  ])('%s → null', (_label, raw) => {
    expect(parseCameraConfig(raw as any)).toBeNull();
  });
});


describe('targetFromOrbit —— 前向公式 = Rx(pitch)·Ry(yaw)·(-Z)（对齐 PlayCanvas/three.js 引擎序）', () => {
  it('组合角 pitch=30/yaw=90 → 注视点在 -X 轴上（旧公式会得到 (-8.66, 5, 0)，引擎序为 (-10, 0, 0)）', () => {
    const c = parseCameraConfig('{"position":[0,0,0],"angles":[30,90,0],"distance":10}');
    expect(c!.target[0]).toBeCloseTo(-10, 9);
    expect(c!.target[1]).toBeCloseTo(0, 9);
    expect(c!.target[2]).toBeCloseTo(0, 9);
  });

  it('②③ 形状携带 fov → 透传（viewer26 拍摄机位还原 fov）', () => {
    const c = parseCameraConfig('{"position":[0,0,5],"angles":[0,0,0],"distance":5,"fov":75}');
    expect((c as any)!.fov).toBe(75);
  });
});
