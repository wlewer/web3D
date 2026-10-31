// @vitest-environment jsdom
/**
 * AudioGuideButton 组件单测（P0）
 * ============================================================================
 * 保护的是**产品承诺**，不是实现细节：
 *   · 「有正文的地方才出现 🔊」—— 空/纯标点/仅图片必须**不渲染**（设计 §3.1 自动降噪）；
 *   · 手机端无 Web Speech 引擎时**也必须不渲染** —— 「按钮在、点不出声」比没有按钮更差；
 *   · 朗读内容必须是**清洗后**的文本 —— 否则 TTS 会把 Markdown 符号念出来（阴性对照）；
 *   · 同一时刻全局只播一条（点新的停旧的，设计 §3.2）。
 *
 * @date 2026-10-17
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AudioGuideButton } from './AudioGuideButton';

/** jsdom 无 Web Speech API ⇒ 造一个可断言的最小替身 */
class FakeUtterance {
  text: string;
  lang = '';
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(text: string) {
    this.text = text;
  }
}
const spoken: FakeUtterance[] = [];
const synth = {
  speak: vi.fn((u: FakeUtterance) => {
    spoken.push(u);
  }),
  cancel: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  paused: false,
};
const g = window as unknown as Record<string, unknown>;

beforeAll(() => {
  g.speechSynthesis = synth;
  g.SpeechSynthesisUtterance = FakeUtterance;
  // jsdom 未实现 HTMLMediaElement.play（P1 文件通道会用到）
  HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve());
  HTMLMediaElement.prototype.pause = vi.fn();
});

beforeEach(() => {
  spoken.length = 0;
  synth.speak.mockClear();
  synth.cancel.mockClear();
  g.speechSynthesis = synth;
});

afterEach(cleanup);

describe('自动降噪 —— 按钮何时出现', () => {
  it('有实质正文 ⇒ 渲染按钮', () => {
    render(<AudioGuideButton text={['青铜大立人', '商代晚期文物']} />);
    expect(screen.getByRole('button', { name: /播放/ })).toBeTruthy();
  });

  it('★ 空正文 / 纯空白 ⇒ 不渲染（阴性对照：否则展厅出现点了没声的 🔊）', () => {
    const { container } = render(<AudioGuideButton text={[null, undefined, '   ']} />);
    expect(container.firstChild).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('★ 纯标点 ⇒ 不渲染', () => {
    const { container } = render(<AudioGuideButton text="。。，、；：！？" />);
    expect(container.firstChild).toBeNull();
  });

  it('★ 仅图片 ⇒ 不渲染（设计 §3.1）', () => {
    const { container } = render(<AudioGuideButton text="![展图](https://x.com/a.jpg)" />);
    expect(container.firstChild).toBeNull();
  });

  it('★★ 手机端无中文 TTS 引擎 ⇒ 不渲染（按钮在但点不出声是更差的体验）', () => {
    delete g.speechSynthesis; // 模拟 iOS WKWebView / 安卓 X5 无 speechSynthesis
    const { container } = render(<AudioGuideButton text="这是一段讲解" />);
    expect(container.firstChild).toBeNull();
  });

  it('★★ P1 文件通道：有 audioUrl ⇒ 即使无 speechSynthesis 也渲染（全端确定性主力）', () => {
    delete g.speechSynthesis;
    render(<AudioGuideButton text="讲解" audioUrl="/audio-guide/abc.mp3" />);
    expect(screen.getByRole('button', { name: /播放/ })).toBeTruthy();
  });
});

describe('朗读内容与播放行为', () => {
  it('点击即播，且朗读文本已清洗（Markdown 符号不会念出来）', () => {
    render(<AudioGuideButton text={['**镇馆之宝**', '详见[官网](https://a.com)']} />);
    fireEvent.click(screen.getByRole('button', { name: /播放/ }));
    expect(spoken).toHaveLength(1);
    // ★ 阴性对照：不做清洗则会念出 "**" 与 URL
    expect(spoken[0].text).not.toContain('*');
    expect(spoken[0].text).not.toContain('https://');
    expect(spoken[0].text).toBe('镇馆之宝。详见官网');
  });

  it('按「标题。正文」组装（段间停顿）', () => {
    render(<AudioGuideButton text={['大立人', '商代晚期青铜器']} />);
    fireEvent.click(screen.getByRole('button', { name: /播放/ }));
    expect(spoken[0].text).toBe('大立人。商代晚期青铜器');
  });

  it('播放中显示讲述条（暂停 + 停止），可停止', () => {
    render(<AudioGuideButton text="一段讲解" />);
    fireEvent.click(screen.getByRole('button', { name: /播放/ }));
    expect(screen.getByRole('button', { name: /暂停/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /停止/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /停止/ }));
    expect(synth.cancel).toHaveBeenCalled();
  });

  it('不做自动播放（未点击则不发声）—— 满足浏览器手势策略', () => {
    render(<AudioGuideButton text="一段讲解" />);
    expect(synth.speak).not.toHaveBeenCalled();
  });
});

describe('P1 文件通道 —— 播放到底后重播（★ 回归：曾因命中「续播」分支导致重播无反应）', () => {
  /** jsdom 的 HTMLMediaElement 未实现时长语义 ⇒ 用可控替身还原真实播放状态 */
  class FakeAudio {
    src = '';
    preload = '';
    currentTime = 0;
    duration = 10;
    paused = true;
    ended = false;
    listeners: Record<string, Array<() => void>> = {};
    playedAt: number[] = [];
    addEventListener(type: string, fn: () => void) {
      (this.listeners[type] ||= []).push(fn);
    }
    play() {
      this.playedAt.push(this.currentTime);
      this.paused = false;
      return Promise.resolve();
    }
    pause() {
      this.paused = true;
    }
    emit(type: string) {
      (this.listeners[type] || []).forEach((f) => f());
    }
  }
  let audio: FakeAudio;

  beforeEach(() => {
    audio = new FakeAudio();
    g.Audio = class {
      constructor() {
        return audio as unknown as HTMLAudioElement;
      }
    } as unknown as typeof Audio;
  });

  it('★ 播放到底后再点 ⇒ 从头播（currentTime 归零），而非从末尾续播', () => {
    // ★ 用稳定选择器：按钮文案在 播放/暂停 之间切换，按可访问名查询会查不到
    const { container } = render(<AudioGuideButton text="讲解" audioUrl="/audio-guide/abc.mp3" />);
    const btn = container.querySelector('.sr-audio__btn') as HTMLElement;
    fireEvent.click(btn); // 第一次播放
    expect(audio.playedAt).toEqual([0]);

    // 模拟播放到底（ended 事件让组件回到「未播放」态）
    // ★ 必须包 act()：手动触发的事件若不走 act，React 状态不会及时刷新，
    //   后续点击仍会命中旧的 playing 闭包（测试会假失败）。
    audio.currentTime = audio.duration;
    audio.ended = true;
    audio.paused = true;
    act(() => {
      audio.emit('ended');
    });

    fireEvent.click(btn); // 再点一次 ⇒ 必须从头播
    expect(audio.currentTime).toBe(0);
    expect(audio.playedAt[audio.playedAt.length - 1]).toBe(0);
  });

  it('播到一半暂停后再点 ⇒ 续播（不归零）', () => {
    const { container } = render(<AudioGuideButton text="讲解" audioUrl="/audio-guide/abc.mp3" />);
    const btn = container.querySelector('.sr-audio__btn') as HTMLElement;
    fireEvent.click(btn);
    // 真实暂停路径：点按钮 → pause() → audio.pause()
    fireEvent.click(btn);
    expect(audio.paused).toBe(true);
    audio.currentTime = 4;
    fireEvent.click(btn); // 续播
    expect(audio.currentTime).toBe(4);
    expect(audio.playedAt[audio.playedAt.length - 1]).toBe(4);
  });
});

describe('全局单播 —— 同一时刻只播一条', () => {
  it('★ 点第二条时第一条被停止（阴性对照：否则多商品同屏会同时出声）', () => {
    render(
      <>
        <AudioGuideButton text="第一段讲解" label="讲解一" />
        <AudioGuideButton text="第二段讲解" label="讲解二" />
      </>,
    );
    fireEvent.click(screen.getByRole('button', { name: /播放讲解一/ }));
    const cancelAfterFirst = synth.cancel.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: /播放讲解二/ }));
    // 抢占时必定先 cancel 掉上一条
    expect(synth.cancel.mock.calls.length).toBeGreaterThan(cancelAfterFirst);
    expect(spoken).toHaveLength(2);
  });
});
