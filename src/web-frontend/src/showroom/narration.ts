/**
 * 展厅「点击展签即朗读」播放器（2026-11-09）
 * ============================================================================
 * 背景：展签模板新增「默认开启解读播放」——落位后面板带 autoRead，展厅里
 * **点一下展签就开始朗读**（点击本身是手势，满足浏览器自动播放策略），
 * 朗读内容 = 标题 + 正文（参数行在落位时已并入正文）。
 *
 * 三条纪律（与 AudioGuideButton 完全一致，避免造第二套语言）：
 *   ① 文件优先：发布快照里命中 audioUrl ⇒ 播合成 MP3；没有 ⇒ 浏览器 TTS 兜底；
 *   ② 同一时刻全局只播一条：与 AudioGuideButton 共用 claim/release（点新的停旧的）；
 *   ③ 失败静默但**不假装成功**：返回 false，调用方不再提示"已朗读"。
 */
import { claimNarration, releaseNarration } from './narrationBus';
import { buildSpeechText, hasSpeakableText } from './audioGuide';
import { resolveAudioUrl } from '@/admin/modules/scene-composer/api';

export interface NarrationInput {
  /** 朗读文本片段（按「标题。正文」顺序组装，自动清洗） */
  text?: Array<string | null | undefined> | string | null;
  /** 发布时合成的音频地址（相对路径，内部解析为绝对地址） */
  audioUrl?: string | null;
}

interface Handle { stop: () => void }

let current: Handle | null = null;

export function stopNarration(): void {
  const h = current;
  current = null;
  if (h) {
    try { h.stop(); } catch { /* 已停（内核差异）忽略 */ }
    releaseNarration(h);
  }
}

/** 播放一条讲解；返回是否真的开始播（无内容 / 无 TTS 引擎 ⇒ false） */
export function playNarration(input: NarrationInput): boolean {
  stopNarration();
  const parts = Array.isArray(input.text) ? input.text : [input.text];
  const speakable = hasSpeakableText(parts);
  const url = input.audioUrl ? resolveAudioUrl(input.audioUrl) : '';
  if (!url && !speakable) return false;

  if (url) {
    const el = new Audio(url);
    const h: Handle = {
      stop: () => {
        el.pause();
        try { el.currentTime = 0; } catch { /* readyState=0 时置位会抛，忽略 */ }
      },
    };
    current = h;
    claimNarration(h);
    el.addEventListener('ended', () => releaseNarration(h), { once: true });
    el.play().catch(() => {
      // 自动播放被拒（无手势/静音策略）：保持静默，不弹错——按钮/再点一次是兜底
      releaseNarration(h);
      if (current === h) current = null;
    });
    return true;
  }

  if (typeof window === 'undefined' || typeof window.speechSynthesis === 'undefined') return false;
  const u = new SpeechSynthesisUtterance(buildSpeechText(parts));
  u.lang = 'zh-CN';
  const h: Handle = { stop: () => window.speechSynthesis.cancel() };
  current = h;
  claimNarration(h);
  u.onend = () => releaseNarration(h);
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(u);
  return true;
}

/** 展签面板是否具备「点击即朗读」的条件（与后端合成触发口径严格一致） */
export function panelNarratable(p: { component?: string | null; autoRead?: boolean | null; title?: string | null; text?: string | null }): boolean {
  if (p.component !== 'sign' || p.autoRead !== true) return false;
  return hasSpeakableText([p.title, p.text]);
}
