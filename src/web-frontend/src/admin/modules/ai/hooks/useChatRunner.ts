/**
 * useChatRunner —— "发一条消息 → 占位气泡 → 流式回写"的统一执行内核
 * ------------------------------------------------------------------
 * 为什么单独抽出来：完整页（AiAssistantPage）和全局浮动 Dock（AiDock）是两套壳，
 * 但执行链路必须完全一致（同一份会话存储、同一套工具预算、同样的停止/失败语义）。
 * 遵循"复制只复制壳，内核 import 复用"，避免两处 doRun 各自演化出现行为漂移。
 */
import { useCallback, useRef } from 'react';
import type { MutableRefObject } from 'react';
import type { ChatTurn } from '../types';
import type { UseAgentResult } from './useAgent';
import { getCachedAnswer, putCachedAnswer } from '../services/answerCache';
import { lookupCard, renderCard } from '../services/knowledgeDirect';
import { syncMemoryTurn } from '../services/memorySync';

/** 只依赖 useChats 的这四个能力，便于测试与复用 */
export interface ChatRunnerChats {
  activeId: string | null;
  createChat: (title?: string) => string;
  appendTurn: (chatId: string, turn: ChatTurn) => void;
  updateTurn: (chatId: string, turnId: string, patch: Partial<ChatTurn>) => void;
  /** 取会话标题（写入会话记忆用）；缺省则用首条用户消息兜底 */
  getTitle?: (chatId: string) => string | undefined;
}

export interface ChatRunnerResult {
  /**
   * displayText=气泡里显示的文字；promptText=真正发给模型的文字（可附带上下文，默认同 displayText）；
   * forceModel=true 时跳过"缓存/知识卡"快路径，强制走真实模型（"重新生成"用）。
   */
  run: (displayText: string, promptText?: string, opts?: { forceModel?: boolean }) => Promise<void>;
  /** 用最近一次用户消息重试（强制走模型，避免又命中缓存） */
  retry: () => Promise<void>;
  /** 最近一次用户输入（重试/追问用） */
  lastUserTextRef: MutableRefObject<string>;
}

export function useChatRunner(
  agent: UseAgentResult,
  chats: ChatRunnerChats,
  onFailure?: (message: string) => void,
  memory?: { agentId?: string },
): ChatRunnerResult {
  const lastUserTextRef = useRef('');

  const run = useCallback(
    async (displayText: string, promptText?: string, opts?: { forceModel?: boolean }) => {
      if (agent.running || !agent.ready) return;
      let chatId = chats.activeId;
      if (!chatId) chatId = chats.createChat();
      lastUserTextRef.current = displayText;

      const assistantId = `turn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const userTurnId = `turn-${Date.now()}-u${Math.random().toString(36).slice(2, 6)}`;
      const nowTs = Date.now();
      chats.appendTurn(chatId, { id: userTurnId, role: 'user', text: displayText, createdAt: nowTs });

      // ★ 写服务端会话记忆（幂等、失败不阻塞对话）
      // 新会话的标题在 appendTurn 后才变成首句；这里先兜底，避免服务端一直是"新对话"
      const rawTitle = (chats.getTitle?.(chatId) || '').trim();
      const convTitle = (!rawTitle || rawTitle === '新对话') ? displayText.slice(0, 18) : rawTitle;
      syncMemoryTurn({
        conversationId: chatId, title: convTitle, agentId: memory?.agentId,
        message: { id: userTurnId, role: 'user', content: displayText, createdAt: nowTs },
      });

      // ★ 0 token 快路径（顺序：同问缓存 → 知识卡直答）。动作/实时类问题不会走到这里（见 knowledgeDirect）
      if (!opts?.forceModel) {
        const cached = getCachedAnswer(displayText);
        if (cached) {
          const text = cached.a;
          chats.appendTurn(chatId, {
            id: assistantId, role: 'assistant', text, source: 'cache', sourceAt: cached.ts,
            createdAt: Date.now(), tools: [], durationMs: 0,
          });
          syncMemoryTurn({
            conversationId: chatId, title: convTitle, agentId: memory?.agentId,
            message: { id: assistantId, role: 'assistant', content: text, source: 'cache', createdAt: Date.now() },
          });
          return;
        }
        const card = await lookupCard(displayText);
        if (card) {
          const text = renderCard(card);
          chats.appendTurn(chatId, {
            id: assistantId, role: 'assistant', text, source: 'kb',
            createdAt: Date.now(), tools: [], durationMs: 0,
          });
          syncMemoryTurn({
            conversationId: chatId, title: convTitle, agentId: memory?.agentId,
            message: { id: assistantId, role: 'assistant', content: text, source: 'kb', createdAt: Date.now() },
          });
          return;
        }
      }

      chats.appendTurn(chatId, { id: assistantId, role: 'assistant', text: '', pending: true, createdAt: Date.now() });

      let acc = '';
      const tools: string[] = [];
      const t0 = Date.now();
      try {
        const final = await agent.run(promptText ?? displayText, {
          onToken: (delta) => {
            acc += delta;
            chats.updateTurn(chatId, assistantId, { text: acc });
          },
          onTool: (call) => tools.push(call.name),
        });
        // 流式内容优先；final 兜底（agent 可能返回「已完成。」空回答占位）
        const answer = acc || final || '';
        // ★ 模型真的没给内容时不许显示"已完成。"（实测：系统默认模型未配 Key 会返回空流）
        if (!answer || (!acc && answer === '已完成。')) {
          chats.updateTurn(chatId, assistantId, {
            text: '⚠️ 模型没有返回内容。若当前用的是「系统默认」模型，请到「AI管理 → API模型」确认已配置可用模型/Key 后再试。',
            pending: false,
            error: true,
            tools,
            durationMs: Date.now() - t0,
          });
          return;
        }
        chats.updateTurn(chatId, assistantId, {
          text: answer,
          pending: false,
          tools,
          durationMs: Date.now() - t0,
        });
        // ★ 只缓存"没调工具"的纯知识回答：这类不依赖实时数据，复用的风险最低（带 TTL 与"缓存"标注）
        if (tools.length === 0) putCachedAnswer(displayText, answer);
        // ★ 同步最终回答到会话记忆（流式半成品不写，避免记忆被截断文本污染）
        syncMemoryTurn({
          conversationId: chatId, title: convTitle, agentId: memory?.agentId,
          message: { id: assistantId, role: 'assistant', content: answer, tools, source: 'model', createdAt: Date.now() },
        });
      } catch (e: any) {
        const aborted = e?.name === 'AbortError';
        const msg = aborted ? '已停止生成。' : `⚠️ 调用失败：${e?.message || e}`;
        chats.updateTurn(chatId, assistantId, { text: msg, pending: false, error: !aborted });
        syncMemoryTurn({
          conversationId: chatId, title: convTitle, agentId: memory?.agentId,
          message: { id: assistantId, role: 'assistant', content: msg, source: aborted ? 'aborted' : 'error', createdAt: Date.now() },
        });
        if (!aborted) onFailure?.('执行失败，请查看执行日志');
      }
    },
    [agent, chats, onFailure, memory],
  );

  const retry = useCallback(async () => {
    if (agent.running) return;
    const text = lastUserTextRef.current;
    // 用户点"重试"就是要重新生成 → 强制走模型，避免又被缓存弹回同一条
    if (text) await run(text, undefined, { forceModel: true });
  }, [agent.running, run]);

  return { run, retry, lastUserTextRef };
}
