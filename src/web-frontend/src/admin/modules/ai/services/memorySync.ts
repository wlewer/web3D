/**
 * memorySync —— 把对话幂等写入服务端「会话记忆」
 * ------------------------------------------------------------------
 * 原则：**绝不影响对话本身**。所有请求超时 5s、失败静默（服务端日志可查）。
 * 幂等：message.id 唯一，重复同步只算一次（重试/重放不会重复计数）。
 */
import axiosInstance from '../../../core/providers/axios';

export interface SyncMessageInput {
  id: string;
  role: 'user' | 'assistant' | 'tool';
  content: string;
  tools?: string[];
  source?: string;
  createdAt?: number;
}

export interface SyncTurnInput {
  conversationId: string;
  title?: string;
  agentId?: string;
  summary?: string;
  message: SyncMessageInput;
}

/** 本地时间格式（服务端只存字符串，不猜时区） */
const fmt = (ts?: number): string => {
  const d = ts ? new Date(ts) : new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

export function syncMemoryTurn(input: SyncTurnInput): void {
  const { message } = input;
  void axiosInstance.post('/ai/conversations/sync', {
    conversation_id: input.conversationId,
    title: input.title || '',
    agent_id: input.agentId || '',
    summary: input.summary || '',
    meta: { origin: 'assistant' },
    message: {
      id: message.id,
      role: message.role,
      content: message.content || '',
      tools: message.tools || [],
      source: message.source || '',
      created_at: fmt(message.createdAt),
    },
  }, { timeout: 5000, silent: true }).catch(() => { /* 记忆失败不影响对话 */ });
}

export function deleteMemoryConversation(conversationId: string): void {
  void axiosInstance.delete(`/ai/conversations/${encodeURIComponent(conversationId)}`, { timeout: 5000, silent: true })
    .catch(() => { /* 忽略 */ });
}
