/**
 * 运行期旋钮（knobs）单测
 * ---------------------------------------------------------------------------
 * 这些参数决定"可视范围"的局部控制点（流式并发/预取、剔除外扩、Governor 阈值…）。
 * 它们一旦算错，用户看到的是"调了没反应"或"调了直接黑屏"，所以必须锁死：
 *   ① 优先级 URL > 后台 config > 默认
 *   ② 越界必须夹紧（后台手滑填 1e9 不能把页面搞死）
 *   ③ 非法键/非数一律忽略（不能静默写坏）
 */
import { describe, expect, it } from 'vitest';
import { KNOB_DEFAULTS, KNOB_DOCS, applyKnobPatch, boundsStrideFor, parseKnobs } from '../knobs';

describe('knobs · 解析优先级', () => {
  it('无参 ⇒ 全部默认值', () => {
    expect(parseKnobs('')).toEqual(KNOB_DEFAULTS);
    expect(parseKnobs('?foo=1&bar=2')).toEqual(KNOB_DEFAULTS);
  });

  it('驻留预算 smb（MB）与防抖 lodh/lodd 可解析并夹紧', () => {
    expect(parseKnobs('?smb=8').streamMaxResidentMB).toBe(8);
    expect(parseKnobs('?smb=-5').streamMaxResidentMB).toBe(KNOB_DOCS.streamMaxResidentMB.min);
    expect(parseKnobs('?smb=99999').streamMaxResidentMB).toBe(KNOB_DOCS.streamMaxResidentMB.max);
    expect(parseKnobs('?lodh=0.2').lodHysteresis).toBeCloseTo(0.2, 6);
    expect(parseKnobs('?lodh=9').lodHysteresis).toBe(KNOB_DOCS.lodHysteresis.max);
    expect(parseKnobs('?lodd=0').lodDwellMs).toBe(0);
  });

  it('渐进首屏档位 fpr 可解析并夹紧（5–100）', () => {
    expect(parseKnobs('?fpr=25').firstPaintRatio).toBe(25);
    expect(parseKnobs('?fpr=1').firstPaintRatio).toBe(KNOB_DOCS.firstPaintRatio.min);
    expect(parseKnobs('?fpr=500').firstPaintRatio).toBe(KNOB_DOCS.firstPaintRatio.max);
    expect(parseKnobs('').firstPaintRatio).toBe(KNOB_DEFAULTS.firstPaintRatio);
  });

  it('新增预算/面积旋钮可解析并夹紧（smr/sma）', () => {
    const k = parseKnobs('?smr=32&sma=0.001');
    expect(k.streamMaxResident).toBe(32);
    expect(k.streamMinArea).toBe(0.001);
    const big = parseKnobs('?smr=99999&sma=5');
    expect(big.streamMaxResident).toBe(KNOB_DOCS.streamMaxResident.max);
    expect(big.streamMinArea).toBe(KNOB_DOCS.streamMinArea.max);
  });

  it('URL 短键生效（si/sc/sp/spp/cpr）', () => {
    const k = parseKnobs('?si=4&sc=3&sp=500&spp=1.3&cpr=0.05');
    expect(k.streamInit).toBe(4);
    expect(k.streamConcurrency).toBe(3);
    expect(k.streamPumpMs).toBe(500);
    expect(k.streamPreloadPad).toBe(1.3);
    expect(k.cullPadRatio).toBe(0.05);
  });

  it('后台 config(snake_case) 生效，且 URL 覆盖后台', () => {
    const server = { stream_init: 6, stream_concurrency: 4, gov_target_ms: 33.3 };
    const onlyServer = parseKnobs('', server);
    expect(onlyServer.streamInit).toBe(6);
    expect(onlyServer.streamConcurrency).toBe(4);
    expect(onlyServer.govTargetMs).toBe(33.3);

    const both = parseKnobs('?si=2&sc=1', server);
    expect(both.streamInit).toBe(2); // URL 胜
    expect(both.streamConcurrency).toBe(1);
    expect(both.govTargetMs).toBe(33.3); // 未在 URL 里出现 ⇒ 用后台
  });

  it('越界一律夹紧到 [min,max]', () => {
    const k = parseKnobs('?si=9999&sc=0&sp=1&cpr=-5&bsb=999');
    expect(k.streamInit).toBe(KNOB_DOCS.streamInit.max);
    expect(k.streamConcurrency).toBe(KNOB_DOCS.streamConcurrency.min);
    expect(k.streamPumpMs).toBe(KNOB_DOCS.streamPumpMs.min);
    expect(k.cullPadRatio).toBe(KNOB_DOCS.cullPadRatio.min);
    expect(k.boundsStrideBig).toBe(KNOB_DOCS.boundsStrideBig.max);
  });

  it('非数值/空值被忽略（保持默认）', () => {
    const k = parseKnobs('?si=abc&sc=&sp=null');
    expect(k.streamInit).toBe(KNOB_DEFAULTS.streamInit);
    expect(k.streamConcurrency).toBe(KNOB_DEFAULTS.streamConcurrency);
    expect(k.streamPumpMs).toBe(KNOB_DEFAULTS.streamPumpMs);
  });
});

describe('knobs · 运行期热改', () => {
  it('applyKnobPatch 只改给定键并夹紧', () => {
    const next = applyKnobPatch(KNOB_DEFAULTS, { streamConcurrency: 6, cullPadRatio: 9 });
    expect(next.streamConcurrency).toBe(6);
    expect(next.cullPadRatio).toBe(KNOB_DOCS.cullPadRatio.max);
    expect(next.streamInit).toBe(KNOB_DEFAULTS.streamInit); // 未改
  });

  it('未知键 / 非数被忽略（不能写坏）', () => {
    const patch = { unknownKey: 5, streamInit: Number.NaN } as unknown as Record<string, number>;
    const next = applyKnobPatch(KNOB_DEFAULTS, patch as never);
    expect(next.streamInit).toBe(KNOB_DEFAULTS.streamInit);
    expect('unknownKey' in next).toBe(false);
  });

  it('不修改入参（纯函数）', () => {
    const before = { ...KNOB_DEFAULTS };
    applyKnobPatch(KNOB_DEFAULTS, { hudMs: 100 });
    expect(KNOB_DEFAULTS).toEqual(before);
  });
});

describe('knobs · 包围盒采样步长', () => {
  it('按点数阈值选步长', () => {
    const k = { ...KNOB_DEFAULTS, boundsBigN: 1000, boundsStrideBig: 8, boundsMidN: 100, boundsStrideMid: 4 };
    expect(boundsStrideFor(5000, k)).toBe(8);
    expect(boundsStrideFor(500, k)).toBe(4);
    expect(boundsStrideFor(50, k)).toBe(1);
  });

  it('阈值改了立刻生效（同一函数，无缓存）', () => {
    const k1 = { ...KNOB_DEFAULTS, boundsBigN: 1_000_000 };
    const k2 = { ...KNOB_DEFAULTS, boundsBigN: 10 };
    expect(boundsStrideFor(500_000, k1)).not.toBe(boundsStrideFor(500_000, k2));
  });
});



