/**
 * AudioGuideButton —— 展厅「图文自动语音导览」播放按钮（P0 落地）
 *
 * 规格：docs/04-开发文档/展厅图文自动语音导览设计方案-v1.0.md §3
 *
 * ★ 一个组件内聚两条通道，对外无感（设计 §4.2）：
 *     · P1 文件播放（主力·全端确定）：`audioUrl` 存在 ⇒ `<audio>` 播 MP3；
 *     · P0 实时朗读（兜底·仅 PC）：无 audioUrl 且浏览器支持 ⇒ `speechSynthesis`。
 *   P1 上线后无需改本组件，只需把后端下发的 audioUrl 传进来。
 *
 * ★ 三条产品纪律（设计 §3）：
 *   ① **不做自动播放** —— 浏览器禁止无手势出声，且展厅多商品同屏会嘈杂；
 *      博物馆类比是「语音牌」不是「感应喇叭」，点击触发正好满足手势要求（iOS 也放行）。
 *   ② **同一时刻全局只播一条** —— 点新的停旧的（见 `claim/release`）。
 *   ③ **自动降噪** —— 空正文/纯标点/仅图片 ⇒ 不渲染按钮；手机端无中文 TTS 引擎时
 *      也**不渲染**（按钮在、点不出声 是比没有按钮更差的体验）。
 *
 * @date 2026-10-17
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { resolveAudioUrl } from '@/admin/modules/scene-composer/api';
import { buildSpeechText, hasSpeakableText } from './audioGuide';
import { claimNarration, releaseNarration, isActiveNarration, type NarrationPlayer } from './narrationBus';
import './showroom.css';
import { tf } from '@/i18n/dict';

interface Props {
  /** 朗读文本片段（按「标题。正文」顺序组装；null/空串自动跳过） */
  text?: Array<string | null | undefined> | string | null;
  /** P1 预生成音频地址（相对路径，内部经 resolveAudioUrl 解析） */
  audioUrl?: string | null;
  /** 按钮文案 */
  label?: string;
  /** 附加类名（不同落点的间距微调） */
  className?: string;
}

/** 播放器句柄（用于全局互斥；实现与类型都在 narrationBus） */
export type PlayerHandle = NarrationPlayer;

// —— 全局单播：同一时刻只播一条（与「点击展签朗读」共用，见 narrationBus.ts） ——
function claim(p: PlayerHandle): void {
  claimNarration(p);
}
function release(p: PlayerHandle): void {
  releaseNarration(p);
}

function speechSupported(): boolean {
  return typeof window !== 'undefined' && typeof window.speechSynthesis !== 'undefined';
}

export function AudioGuideButton({ text, audioUrl, label = tf('语音讲解'), className }: Props) {
  const parts = useMemo(() => (Array.isArray(text) ? text : [text]), [text]);
  const speakable = useMemo(() => hasSpeakableText(parts), [parts]);
  const speechText = useMemo(() => (speakable ? buildSpeechText(parts) : ''), [speakable, parts]);

  const useFile = Boolean(audioUrl);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const playerRef = useRef<PlayerHandle | null>(null);

  // —— 停止并复位（关闭按钮 / 被其它播放器抢占时调用）——
  const stop = useCallback(() => {
    const el = audioRef.current;
    if (el) {
      el.pause();
      try {
        el.currentTime = 0;
      } catch {
        /* 某些内核在 readyState=0 时置 currentTime 会抛，忽略 */
      }
    }
    if (speechSupported()) window.speechSynthesis.cancel();
    setPlaying(false);
    setProgress(0);
  }, []);

  // 注册全局播放器句柄；卸载时释放并停止本实例
  useEffect(() => {
    const handle: PlayerHandle = { stop };
    playerRef.current = handle;
    return () => {
      if (isActiveNarration(handle)) {
        releaseNarration(handle);
        stop();
      } else {
        audioRef.current?.pause();
      }
    };
  }, [stop]);

  const ensureAudioEl = useCallback((): HTMLAudioElement | null => {
    const wanted = resolveAudioUrl(audioUrl || '');
    if (!wanted) return null;
    let el = audioRef.current;
    if (!el) {
      el = new Audio();
      el.preload = 'none';
      el.addEventListener('timeupdate', () => {
        if (el!.duration > 0) setProgress(Math.min(1, el!.currentTime / el!.duration));
      });
      el.addEventListener('ended', () => {
        setPlaying(false);
        setProgress(0);
        if (playerRef.current) release(playerRef.current);
      });
      el.addEventListener('pause', () => setPlaying(false));
      audioRef.current = el;
    }
    // ★ audioUrl 变化（换商品/改文案重合成）时同步 src，避免播到旧音频
    if (el.src !== wanted) {
      el.src = wanted;
      setProgress(0);
    }
    return el;
  }, [audioUrl]);

  /** 开始播放（可能是从头播，也可能是暂停后续播） */
  const play = useCallback(() => {
    const handle = playerRef.current;
    if (!handle) return;
    claim(handle); // 抢占：停掉其它正在播放的导览

    if (useFile) {
      const el = ensureAudioEl();
      if (!el) return;
      // ★ 播放到底（ended / currentTime 已到尾部）时必须从头播：
      //   否则会命中下面的「续播」分支 → 从末尾起播 → 立刻再次 ended ⇒ 表现为「重播没反应」。
      const atEnd = el.ended || (el.duration > 0 && el.currentTime >= el.duration - 0.05);
      if (!atEnd && el.currentTime > 0 && el.paused) {
        // 播到一半被暂停 ⇒ 续播
        void el.play().catch(() => setPlaying(false));
      } else {
        try {
          el.currentTime = 0;
        } catch {
          /* 同上 */
        }
        void el.play().catch(() => setPlaying(false));
      }
      setPlaying(true);
      return;
    }

    // —— P0 实时朗读 ——
    if (!speechSupported() || !speechText) return;
    if (window.speechSynthesis.paused) {
      window.speechSynthesis.resume();
      setPlaying(true);
      return;
    }
    const u = new SpeechSynthesisUtterance(speechText);
    u.lang = 'zh-CN';
    u.onend = () => {
      setPlaying(false);
      setProgress(0);
      release(handle);
    };
    u.onerror = () => {
      setPlaying(false);
      release(handle);
    };
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
    setPlaying(true);
  }, [useFile, ensureAudioEl, speechText]);

  /** 暂停（保留进度，可续播） */
  const pause = useCallback(() => {
    if (useFile) audioRef.current?.pause();
    else if (speechSupported()) window.speechSynthesis.pause();
    setPlaying(false);
  }, [useFile]);

  const handleToggle = () => (playing ? pause() : play());
  const handleClose = () => {
    stop();
    if (playerRef.current) release(playerRef.current);
  };

  // —— 自动降噪：不满足条件直接不渲染（语音是增强项，不是必填项）——
  if (!useFile && !speakable) return null;
  if (!useFile && !speechSupported()) return null;

  const rootCls = ['sr-audio', playing ? 'is-playing' : '', className].filter(Boolean).join(' ');

  return (
    <div className={rootCls}>
      <button
        type="button"
        className="sr-audio__btn"
        onClick={handleToggle}
        aria-label={playing ? '暂停语音讲解' : `播放${label}`}
        title={playing ? '暂停语音讲解' : `播放${label}`}
      >
        <span className="sr-audio__icon" aria-hidden>
          {playing ? '❚❚' : '🔊'}
        </span>
        <span className="sr-audio__label">{playing ? '暂停' : label}</span>
      </button>

      {playing && (
        <div className="sr-audio__bar" role="status" aria-live="polite">
          <div className={`sr-audio__track${useFile ? '' : ' is-indeterminate'}`}>
            <div className="sr-audio__fill" style={useFile ? { width: `${Math.round(progress * 100)}%` } : undefined} />
          </div>
          <button type="button" className="sr-audio__close" onClick={handleClose} aria-label={tf('停止语音讲解')} title={tf('停止')}>
            ✕
          </button>
        </div>
      )}
    </div>
  );
}
