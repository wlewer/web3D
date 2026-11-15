/**
 * 抽帧帧数公式与时长/终点解析的单测（真调函数体，不是源码文本断言）
 *
 * 期望值来源：tests/data/_probe_fps_formula.json —— 本机 OpenCV 真抽帧实测
 * （同一批视频，8 组参数组合，cv2_seek_frames 为实际落盘帧数）。
 *
 * ★ 阴性对照：每组用例同时断言「旧写法必须与实测不符」，否则这条测试锁不住回归。
 */
import { describe, it, expect } from 'vitest';
import {
  estimateSampleCount,
  safeStartSec,
  resolveVideoDurationSec,
  resolveSampleEndSec,
  parseTimeToSec,
} from './extractUtils';

/** 实测基准：cv2Dur = 后端 OpenCV 认定的时长，srcDur = 造样本时设定的时长 */
const MEASURED = [
  { srcDur: 30.0, cv2Dur: 30.0, fps: 4, actual: 120 },
  { srcDur: 28.55, cv2Dur: 28.5667, fps: 4, actual: 115 },  // 用户截图那条
  { srcDur: 10.0, cv2Dur: 10.0, fps: 4, actual: 40 },
  { srcDur: 6.0, cv2Dur: 6.0, fps: 4, actual: 24 },
  { srcDur: 6.0, cv2Dur: 6.0, fps: 2.5, actual: 15 },
  { srcDur: 10.0, cv2Dur: 10.0, fps: 3, actual: 30 },
  { srcDur: 28.55, cv2Dur: 28.5667, fps: 5, actual: 143 },
  { srcDur: 12.0, cv2Dur: 12.0, fps: 7, actual: 84 },
];

describe('estimateSampleCount 与实抽帧数逐帧相等', () => {
  it.each(MEASURED)('cv2 时长 $cv2Dur s @ $fps fps → $actual 帧', ({ cv2Dur, fps, actual }) => {
    expect(estimateSampleCount(0, cv2Dur, 1 / fps)).toBe(actual);
  });

  it.each(MEASURED)('浏览器时长（源设定 $srcDur s @ $fps fps）同样得 $actual 帧', ({ srcDur, fps, actual }) => {
    // 前端拿到的 durationSec 是源设定值，后端是解码值；两者都要能算对
    expect(estimateSampleCount(0, srcDur, 1 / fps)).toBe(actual);
  });

  it('整数倍时长不多算（30s @ 4fps 必须是 120，不是 121）', () => {
    expect(estimateSampleCount(0, 30, 0.25)).toBe(120);
    expect(estimateSampleCount(0, 10, 0.25)).toBe(40);
    expect(estimateSampleCount(0, 12, 1 / 7)).toBe(84);
  });

  it('非整数倍时长不少算（28.5667s @ 4fps = 115）', () => {
    expect(estimateSampleCount(0, 28.5667, 0.25)).toBe(115);
  });

  it('时间区间 [5s, 15s) @ 4fps = 40 帧', () => {
    expect(estimateSampleCount(5, 15, 0.25)).toBe(40);
  });

  it('极短区间至少 1 帧（不允许返回 0，否则进度条分母为 0）', () => {
    expect(estimateSampleCount(10, 10, 0.25)).toBe(1);
    expect(estimateSampleCount(10, 9, 0.25)).toBe(1);
  });
});

describe('阴性对照：旧写法必须与实测不符', () => {
  it('floor(duration × fps) 至少在一组上少算 1 帧', () => {
    const wrong = MEASURED.filter((c) => Math.floor(c.cv2Dur * c.fps) !== c.actual);
    expect(wrong.length).toBeGreaterThan(0);
    // 具体钉死一组：28.5667 × 4 = 114.27 → 114，实际 115
    expect(Math.floor(28.5667 * 4)).not.toBe(115);
  });

  it('floor(range/interval) + 1 至少在一组上多算 1 帧', () => {
    const wrong = MEASURED.filter((c) => Math.floor(c.cv2Dur * c.fps) + 1 !== c.actual);
    expect(wrong.length).toBeGreaterThan(0);
    // 30s × 4fps = 120，floor+1 = 121
    expect(Math.floor(30 * 4) + 1).not.toBe(120);
  });

  it('旧后端公式 int(range/interval) 至少在一组上少算 1 帧', () => {
    const wrong = MEASURED.filter((c) => Math.trunc(c.cv2Dur / (1 / c.fps)) !== c.actual);
    expect(wrong.length).toBeGreaterThan(0);
  });

  it('让 -1 哨兵参与运算会多算（修复前 4fps 得 119/118，不是 115）', () => {
    // 旧前端：parseTimeToSec('') = -1 ⇒ range = 28.5667 - (-1) = 29.5667
    const buggy = Math.ceil(29.5667 * 4);
    expect(buggy).toBe(119);
    expect(estimateSampleCount(-1, 28.5667, 0.25)).toBe(115); // 归一化后
  });
});

describe('safeStartSec', () => {
  it('把 -1 / NaN / Infinity 一律归一化为 0', () => {
    expect(safeStartSec(-1)).toBe(0);
    expect(safeStartSec(NaN)).toBe(0);
    expect(safeStartSec(Infinity)).toBe(0);
    expect(safeStartSec(3.5)).toBe(3.5);
  });
});

describe('resolveVideoDurationSec：优先浮点原值', () => {
  it('durationSec > 0 时用它（不受 "00:28.56" 两位小数向下取整影响）', () => {
    expect(resolveVideoDurationSec({ duration: '00:28.56', durationSec: 28.5667 })).toBe(28.5667);
  });

  it('durationSec 为 0 时退回解析文本', () => {
    expect(resolveVideoDurationSec({ duration: '00:28.56', durationSec: 0 })).toBeCloseTo(28.56, 6);
  });

  it('无元数据时兜底 55.98', () => {
    expect(resolveVideoDurationSec(null)).toBe(55.98);
    expect(resolveVideoDurationSec(undefined)).toBe(55.98);
    expect(resolveVideoDurationSec({ duration: '', durationSec: 0 })).toBe(55.98);
  });

  it('阴性对照：旧写法 parseTimeToSec(x) || 55.98 在空串时返回 -1（-1 是 truthy，兜底失效）', () => {
    expect(parseTimeToSec('') || 55.98).toBe(-1);
  });
});

describe('resolveSampleEndSec：与后端 end_sec 同语义', () => {
  const info = { duration: '00:28.56', durationSec: 28.5667 };

  it('终点有效且 > 起点 ⇒ 用终点', () => {
    expect(resolveSampleEndSec(info, '00:20.00', 0)).toBeCloseTo(20, 6);
    expect(resolveSampleEndSec(info, '00:20.00', 5)).toBeCloseTo(20, 6);
  });

  it('终点为空 ⇒ 整段视频时长（不是 0，也不是 60）', () => {
    expect(resolveSampleEndSec(info, '', 0)).toBe(28.5667);
  });

  it('终点 <= 起点 ⇒ 回退整段时长（后端 end_sec 也是这么兜底的，不能只抽 1 帧）', () => {
    expect(resolveSampleEndSec(info, '00:02.00', 5)).toBe(28.5667);
    expect(resolveSampleEndSec(info, '00:05.00', 5)).toBe(28.5667);
  });

  it('无视频元数据时用传入兜底（hook 传 60）', () => {
    expect(resolveSampleEndSec(null, '', 0, 60)).toBe(60);
  });
});

describe('端到端一致性（预估 === 后端 n_total 的复算）', () => {
  it('用户截图场景：28.5667s / 4fps / 起点 0 / 终点 00:28.56 → 115', () => {
    const info = { duration: '00:28.56', durationSec: 28.5667 };
    const start = safeStartSec(parseTimeToSec('0:00.00'));
    const end = resolveSampleEndSec(info, '00:28.56', start);
    expect(estimateSampleCount(start, end, 1 / 4)).toBe(115);
  });

  it('角度模式 15°/帧、旋转周期 8s、28.5667s → 与后端 (15/360)*8 同值', () => {
    const info = { duration: '00:28.56', durationSec: 28.5667 };
    const start = 0;
    const end = resolveSampleEndSec(info, '', start);
    const iv = (15 / 360) * 8;
    // 28.5667 / 0.3333... = 85.7 → 86
    expect(estimateSampleCount(start, end, iv)).toBe(Math.ceil(28.5667 / iv - 1e-9));
  });
});
