/**
 * twinEventBus 单元测试（S3-1）
 *
 * 覆盖：载荷透传、取消订阅、事件隔离、重复订阅去重、单 handler 异常不扩散、事件名契约稳定。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TWIN_EVENTS,
  clearTwinEventBus,
  emitEntitySelect,
  emitMetricAlert,
  emitPanelFocus,
  onEntitySelect,
  onMetricAlert,
  onPanelFocus,
} from './twinEventBus';

beforeEach(() => {
  clearTwinEventBus();
});

describe('twinEventBus', () => {
  it('订阅后能收到实体选中事件（载荷原样透传）', () => {
    const fn = vi.fn();
    const off = onEntitySelect(fn);

    emitEntitySelect({ annotationId: 'a1', entityId: 'e1', label: '水泵' });

    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith({ annotationId: 'a1', entityId: 'e1', label: '水泵' });
    off();
  });

  it('取消订阅后不再收到事件', () => {
    const fn = vi.fn();
    const off = onEntitySelect(fn);
    off();

    emitEntitySelect({ annotationId: 'a1' });

    expect(fn).not.toHaveBeenCalled();
  });

  it('三类事件互不串扰', () => {
    const sel = vi.fn();
    const focus = vi.fn();
    const alert = vi.fn();
    onEntitySelect(sel);
    onPanelFocus(focus);
    onMetricAlert(alert);

    emitEntitySelect({ annotationId: 'a1' });
    expect(sel).toHaveBeenCalledTimes(1);
    expect(focus).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();

    emitPanelFocus({ entityId: 'e1' });
    expect(focus).toHaveBeenCalledTimes(1);
    expect(sel).toHaveBeenCalledTimes(1);

    emitMetricAlert({ metric: 'env.temperature', value: 55, threshold: 50 });
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith({ metric: 'env.temperature', value: 55, threshold: 50 });
  });

  it('同一 handler 重复订阅只触发一次（Set 去重）', () => {
    const fn = vi.fn();
    onEntitySelect(fn);
    onEntitySelect(fn);

    emitEntitySelect({ annotationId: 'a1' });

    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('单个 handler 抛错不影响其他订阅者，且异常被捕获并告警', () => {
    const bad = vi.fn(() => {
      throw new Error('boom');
    });
    const good = vi.fn();
    onEntitySelect(bad);
    onEntitySelect(good);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(() => emitEntitySelect({ annotationId: 'a1' })).not.toThrow();

    expect(good).toHaveBeenCalledTimes(1);
    // ★ 断言「异常被捕获并记录」这一核心行为（原测试只断言 good 被调用，未验证捕获语义）
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('twinEventBus');
    warn.mockRestore();
  });

  it('事件名常量稳定（防契约漂移）', () => {
    expect(TWIN_EVENTS.ENTITY_SELECT).toBe('twin:entity-select');
    expect(TWIN_EVENTS.PANEL_FOCUS).toBe('twin:panel-focus');
    expect(TWIN_EVENTS.METRIC_ALERT).toBe('twin:metric-alert');
  });
});
