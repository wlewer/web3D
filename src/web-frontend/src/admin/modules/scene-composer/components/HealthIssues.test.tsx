// @vitest-environment jsdom
/**
 * HealthIssues 组件单测 —— 验证「前台内容缺口清单」的呈现与一键直达。
 *
 * 覆盖：
 *   ① 无阻断项时显示「可发布」成功条
 *   ② 内容缺口按商品聚合（同一商品的多条不重复堆叠），且去掉消息里的「别名」前缀
 *   ③ 每条带「去填写」按钮，点击回调 (instanceId, target)，target 由 fixTargetOf 决定
 *   ④ fixTargetOf：含「真实高度」→ 'fit'，其余 → 'info'
 *
 * @date 2026-09-13
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { HealthIssues, fixTargetOf } from './HealthIssues';
import type { HealthIssue } from '../types';

// antd 在 jsdom 下需要 matchMedia 兜底，否则部分组件会报错
beforeAll(() => {
  if (!window.matchMedia) {
    // 测试环境治理：jsdom 缺 matchMedia
    window.matchMedia = (q: string) => ({
      matches: false,
      media: q,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return false;
      },
    });
  }
});

const aliasOf = (id: string) => (id === 'inst-1' ? '毛绒标志' : id === 'inst-2' ? '海鲈鱼' : id);

const sample: HealthIssue[] = [
  { level: 'error', message: '未选择空间底模，中栏无法渲染空间' },
  { level: 'warn', instanceId: 'inst-1', message: '「毛绒标志」未录入实体真实高度，尺度只能靠目测' },
  { level: 'warn', instanceId: 'inst-1', message: '「毛绒标志」缺左栏副标题（简称 · 位置 · 材质）' },
  { level: 'warn', instanceId: 'inst-2', message: '「海鲈鱼」缺商品介绍正文' },
];

describe('HealthIssues', () => {
  it('无阻断项 → 显示可发布成功条', () => {
    render(<HealthIssues issues={[{ level: 'warn', instanceId: 'a', message: '「x」缺副标题' }]} aliasOf={() => 'x'} />);
    expect(screen.getByText('阻断项检查通过，可发布到前台')).toBeTruthy();
  });

  it('阻断项逐条列出', () => {
    render(<HealthIssues issues={sample} aliasOf={aliasOf} />);
    expect(screen.getByText('未选择空间底模，中栏无法渲染空间')).toBeTruthy();
  });

  it('内容缺口按商品聚合 + 去「别名」前缀 + 每条一个「去填写」', () => {
    const onFix = vi.fn();
    render(<HealthIssues issues={sample} aliasOf={aliasOf} onFix={onFix} />);

    // 分组标题
    expect(screen.getByText(/内容完整度/)).toBeTruthy();
    // 两个商品分组头
    expect(screen.getByText('毛绒标志')).toBeTruthy();
    expect(screen.getByText('海鲈鱼')).toBeTruthy();
    // 前缀已剥离（「毛绒标志」不应再出现在消息文本里）
    expect(screen.getByText('未录入实体真实高度，尺度只能靠目测')).toBeTruthy();
    expect(screen.getByText('缺左栏副标题（简称 · 位置 · 材质）')).toBeTruthy();
    expect(screen.getByText('缺商品介绍正文')).toBeTruthy();

    // 3 条 warn 各一个「去填写」
    const btns = screen.getAllByText('去填写');
    expect(btns).toHaveLength(3);

    // 点第 1 条（真实高度）→ 直达 'fit'
    fireEvent.click(btns[0]);
    expect(onFix).toHaveBeenCalledWith('inst-1', 'fit');
  });

  it('fixTargetOf：真实高度→fit，其余→info', () => {
    expect(fixTargetOf({ level: 'warn', instanceId: 'x', message: '「a」未录入实体真实高度，尺度只能靠目测' })).toBe('fit');
    expect(fixTargetOf({ level: 'warn', instanceId: 'x', message: '「a」缺商品介绍正文' })).toBe('info');
    expect(fixTargetOf({ level: 'warn', instanceId: 'x', message: '「a」规格 6 项为空，右栏信息网格会空着' })).toBe('info');
  });

  it('错误项也提供「去修复」按钮（若有 instanceId）', () => {
    const onFix = vi.fn();
    render(
      <HealthIssues
        issues={[{ level: 'error', instanceId: 'inst-1', message: '「毛绒标志」未落热点，前台中栏不会出现编号 1' }]}
        aliasOf={aliasOf}
        onFix={onFix}
      />,
    );
    const btn = screen.getByText('去修复');
    fireEvent.click(btn);
    expect(onFix).toHaveBeenCalledWith('inst-1', 'info');
  });

  it('面板错误没有 instanceId 时，提供「定位面板」而不是死告警', () => {
    const onLocatePanel = vi.fn();
    render(
      <HealthIssues
        issues={[{ level: 'error', panelId: 'pnl-5', message: '海报面板「海报 5」还没上传素材' }]}
        aliasOf={aliasOf}
        onLocatePanel={onLocatePanel}
      />,
    );
    fireEvent.click(screen.getByText('定位面板'));
    expect(onLocatePanel).toHaveBeenCalledWith('pnl-5');
  });
});
