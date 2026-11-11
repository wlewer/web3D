/**
 * 「点击展签即朗读」触发口径单测
 * ★ 这条判据必须与后端 `audio_guide._iter_speech_targets` 的展签分支严格一致：
 *   component==='sign' && autoRead===true && 有可朗读文本（标题或正文）。
 *   放宽 = 给永不朗读的展签白合成音频；收紧 = 展厅点了没声。
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect } from 'vitest';
import { panelNarratable } from './narration';

describe('panelNarratable（展签自动讲解触发口径）', () => {
  it('展签 + autoRead + 正文 ⇒ 可朗读', () => {
    expect(panelNarratable({ component: 'sign', autoRead: true, title: '设备铭牌', text: '型号 YRS-2500' })).toBe(true);
  });

  it('autoRead 缺省或关闭 ⇒ 不朗读（旧场景零变化）', () => {
    expect(panelNarratable({ component: 'sign', title: 'x', text: 'y' })).toBe(false);
    expect(panelNarratable({ component: 'sign', autoRead: false, title: 'x', text: 'y' })).toBe(false);
  });

  it('非展签组件 ⇒ 不朗读', () => {
    expect(panelNarratable({ component: 'kpi', autoRead: true, title: 'x', text: 'y' })).toBe(false);
    expect(panelNarratable({ component: 'image', autoRead: true, text: 'y' })).toBe(false);
  });

  it('只有标题也算内容（与后端 title 放行一致）', () => {
    expect(panelNarratable({ component: 'sign', autoRead: true, title: '设备铭牌' })).toBe(true);
  });

  it('纯标点 / 空白 ⇒ 不朗读', () => {
    expect(panelNarratable({ component: 'sign', autoRead: true, title: '。。', text: '   ' })).toBe(false);
    expect(panelNarratable({ component: 'sign', autoRead: true, title: null, text: null })).toBe(false);
  });
});
