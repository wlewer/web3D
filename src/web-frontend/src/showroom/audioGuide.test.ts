/**
 * 语音导览文本清洗单测（P0）
 * ============================================================================
 * 保护的是**线上语义**，不是实现细节：
 *   · 「空/纯标点/仅图片」必须判不可朗读 —— 判错则展厅到处出现点了没声的 🔊；
 *   · 清洗规则必须与 P1 后端 `audio_guide.clean_for_tts` 同口径 —— 分叉则文本与音频漂移；
 *   · `CLEAN_RULE_VERSION` 变更必须能观测（阴性对照：规则升级但版本号不动 ⇒ 旧音频不重合成）。
 *
 * @date 2026-10-17
 */
import { describe, expect, it } from 'vitest';
import { CLEAN_RULE_VERSION, MAX_TTS_CHARS, buildSpeechText, cleanForTts, composeSpeech, hasSpeakableText } from './audioGuide';

describe('composeSpeech —— 多段组装', () => {
  it('按「标题。正文」拼接，段间补句号停顿', () => {
    expect(composeSpeech(['青铜大立人', '商代晚期', '出土于三星堆二号坑'])).toBe(
      '青铜大立人。商代晚期。出土于三星堆二号坑',
    );
  });

  it('跳过 null / undefined / 空串，不产生悬空句号', () => {
    expect(composeSpeech([null, '标题', undefined, '  ', '正文'])).toBe('标题。正文');
  });

  it('段尾已带句号时不重复堆叠', () => {
    expect(composeSpeech(['标题。', '正文'])).toBe('标题。正文');
  });

  it('单字符串入参等价单段', () => {
    expect(composeSpeech('独段')).toBe('独段');
  });
});

describe('cleanForTts —— 清洗规则', () => {
  it('剥离 Markdown 强调/引用/标题符号', () => {
    expect(cleanForTts('**重点** _斜体_ # 标题 ## 二级 > 引用')).toBe('重点 斜体 标题 二级 引用');
  });

  it('Markdown 链接保留文案、裸 URL 丢弃', () => {
    // ★ URL 被移除后原位留一个空格（= 朗读停顿），不是拼接成一团
    expect(cleanForTts('详见[官网](https://a.com/x)与 https://b.com/y 页面')).toBe('详见官网与 页面');
  });

  it('剥离 emoji 与变体选择符', () => {
    expect(cleanForTts('镇馆之宝🔥✨')).toBe('镇馆之宝');
  });

  it('剥离行首列表符号', () => {
    expect(cleanForTts('- 第一条\n* 第二条\n+ 第三条')).toBe('第一条 第二条 第三条');
  });

  it('换行与多余空白归一为单空格（朗读即自然停顿）', () => {
    // ★ 归一后的空格是**朗读停顿**，不是要被清掉的噪音 —— 只剥离标点前的空格
    expect(cleanForTts('第一段。\n\n\n  第二段  文字  ')).toBe('第一段。 第二段 文字');
  });

  it('标点前多余空格归一', () => {
    expect(cleanForTts('你好 。 世界 ！')).toBe('你好。 世界！');
  });

  it('★ 阴性对照：不做清洗则 Markdown 符号会被原样读出', () => {
    // 组件侧若漏掉 cleanForTts，TTS 会把「**」等符号念出来（设计 §六 P0 阴性对照）。
    const raw = '**重点**';
    expect(raw).toContain('**'); // 旧写法：符号仍在
    expect(cleanForTts(raw)).not.toContain('*'); // 新写法：已剥离
  });
});

describe('cleanForTts —— 超长截断', () => {
  it('超过上限则截断并追加省略提示', () => {
    const long = '字'.repeat(MAX_TTS_CHARS + 100);
    const out = cleanForTts(long);
    expect(out.length).toBeLessThan(MAX_TTS_CHARS + 20);
    expect(out).toContain('已省略后续');
  });

  it('未超长则不追加省略提示（零破坏）', () => {
    expect(cleanForTts('短文本')).toBe('短文本');
  });

  it('自定义上限可覆盖缺省值', () => {
    expect(cleanForTts('一二三四五', 3)).toBe('一二三…（内容较长，已省略后续）');
  });
});

describe('hasSpeakableText —— 按钮是否出现（自动降噪）', () => {
  it('有实质正文 ⇒ 可读', () => {
    expect(hasSpeakableText(['标题', '这是一段介绍'])).toBe(true);
  });

  it('空 / null / 全空白 ⇒ 不可读（不渲染按钮）', () => {
    expect(hasSpeakableText([])).toBe(false);
    expect(hasSpeakableText([null, undefined, '   '])).toBe(false);
  });

  it('★ 纯标点 ⇒ 不可读（否则出现点了没声的按钮）', () => {
    expect(hasSpeakableText(['。。，、；：！？'])).toBe(false);
    expect(hasSpeakableText(['--- *** '])).toBe(false);
  });

  it('★ 仅图片 ⇒ 不可读（设计 §3.1：仅图片不出现按钮）', () => {
    expect(hasSpeakableText(['![展图](https://x.com/a.jpg)'])).toBe(false);
  });

  it('图片 + 正文 ⇒ 可读（正文保留、图片丢弃）', () => {
    expect(hasSpeakableText(['![展图](https://x.com/a.jpg)', '这是说明文字'])).toBe(true);
  });
});

describe('buildSpeechText —— 组装+清洗一步到位', () => {
  it('等价于 composeSpeech → cleanForTts', () => {
    expect(buildSpeechText(['**标题**', '正文 https://x.com '])).toBe('标题。正文');
  });
});

describe('CLEAN_RULE_VERSION —— 规则版本契约', () => {
  it('当前为 1，且为字符串（P1 直接入 hash）', () => {
    expect(CLEAN_RULE_VERSION).toBe('1');
    expect(typeof CLEAN_RULE_VERSION).toBe('string');
  });
});
