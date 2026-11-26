/**
 * 运行时自动播报（R2）。
 *
 * ★ 为什么必须在 app 里做而不是只在 demo 里：需求是"游客走近就自动讲解"，
 *   播报是这套能力的听觉半边；此前取证发现 app 内 speechSynthesis 出现次数为 0，
 *   也就是只有画面没有声音，验收口径上 R2 属未达。
 *
 * 三层降级（与架构文档 §4 一致）：
 *   1) 有预生成音频 URL → 播音频（质量最稳，也绕开设备语音缺失）
 *   2) 否则用系统 speechSynthesis
 *   3) 两者都不可用 → 明确回报"无可用语音"，**不谎报环境不支持**，也不静默吞掉
 *
 * 刻意做成单句互斥：走近新卡片时必须先停掉上一句，否则多卡播报会叠成一片噪音。
 */

export interface Speakable {
  /** 讲解稿文本 */
  text: string;
  /** 预生成音频 URL（优先） */
  audio?: string | null;
  /** 语速，缺省 1 */
  rate?: number;
}

let currentAudio: HTMLAudioElement | null = null;
let speaking = false;
let lastReason = '';
/** 递增序号：异步回调回来时用它判断"自己是否还作数"，避免旧 utterance 把新播报顶掉 */
let seq = 0;
/** 判定"这条 utterance 被浏览器丢掉了"的看门狗时刻（onstart  normally 几十毫秒内就到） */
const TTS_SETTLE_MS = 450;

export function isSpeaking(): boolean { return speaking; }
export function lastSkipReason(): string { return lastReason; }

export function stopSpeech(): void {
  seq += 1;
  speaking = false;
  try {
    if (typeof window !== 'undefined' && window.speechSynthesis) window.speechSynthesis.cancel();
  } catch { /* 环境没有 TTS 引擎时不该抛断渲染 */ }
  if (currentAudio) {
    try { currentAudio.pause(); } catch { /* ignore */ }
    currentAudio = null;
  }
}

/**
 * 播报一张卡片。
 * @returns 是否真的开始了播报（false 时 reason 说明原因，供 UI 如实显示）
 */
export function speak(item: Speakable | null | undefined): { ok: boolean; channel: 'audio' | 'tts' | 'none'; reason: string } {
  const text = (item?.text || '').trim();
  if (!item || !text) {
    // 空讲解稿不是错误，但也不能显示成"正在播报"
    stopSpeech();
    lastReason = 'empty';
    return { ok: false, channel: 'none', reason: 'empty' };
  }

  stopSpeech();
  const my = ++seq;

  // 1) 预生成音频优先
  if (item.audio) {
    const el = new Audio(item.audio);
    el.preload = 'auto';
    currentAudio = el;
    speaking = true;
    el.onended = () => { if (my === seq) speaking = false; };
    el.onerror = () => {
      if (my !== seq) return;
      // 音频挂了要能降级到系统语音，而不是整条播报消失
      speaking = false;
      currentAudio = null;
      speakTts(text, my, item.rate);
    };
    el.play().then(() => {
      if (my === seq) { lastReason = ''; speaking = true; }
    }).catch(() => {
      // 移动端/未交互时会被 autoplay 策略拦截：如实记录，交给上层提示用户点一下
      if (my !== seq) return;
      speaking = false;
      lastReason = 'audio-blocked';
      speakTts(text, my, item.rate);
    });
    return { ok: true, channel: 'audio', reason: '' };
  }

  return speakTts(text, my, item.rate);
}

function speakTts(text: string, my: number, rate = 1): { ok: boolean; channel: 'audio' | 'tts' | 'none'; reason: string } {
  if (typeof window === 'undefined' || !window.speechSynthesis) {
    lastReason = 'no-tts-engine';
    return { ok: false, channel: 'none', reason: 'no-tts-engine' };
  }
  const u = new SpeechSynthesisUtterance(text);
  u.rate = rate;
  u.lang = 'zh-CN';
  // ★ 以前这里在 speak() 之前就把 speaking 置 true 并返回 ok:true —— 而浏览器在没有用户手势时
  //   会把 utterance 悄悄丢掉（onstart 永不触发），于是产品"以为在播"，观众全程静音、
  //   界面无提示、也不重播。现在只认引擎自己的信号：onstart，或看门狗时刻的 speaking 读数。
  let started = false;
  u.onstart = () => { if (my !== seq) return; started = true; speaking = true; lastReason = ''; };
  u.onend = () => { if (my === seq) speaking = false; };
  u.onerror = () => { if (my !== seq) return; speaking = false; if (!started) lastReason = 'tts-blocked'; };
  speaking = false;
  lastReason = 'tts-starting';
  try {
    window.speechSynthesis.speak(u);
  } catch {
    lastReason = 'tts-blocked';
    return { ok: false, channel: 'none', reason: 'tts-blocked' };
  }
  setTimeout(() => {
    if (my !== seq || started) return;
    if (window.speechSynthesis?.speaking) { started = true; speaking = true; lastReason = ''; }
    else { speaking = false; lastReason = 'tts-blocked'; }
  }, TTS_SETTLE_MS);
  // 即时返回值只代表"已提交给引擎"；是否真的在说，以 isSpeaking()/lastSkipReason() 为准。
  return { ok: true, channel: 'tts', reason: '' };
}
