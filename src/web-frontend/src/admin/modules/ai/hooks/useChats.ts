/**
 * useChats —— 会话管理 hook（左侧历史列表 + 本地持久化）
 * ------------------------------------------------------------------
 * - localStorage 持久化（key: ai-chats-v1）
 * - CRUD：list / create / update / remove / clear
 * - 组件化：UI 组件只消费返回值，不感知存储细节
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ChatSession, ChatTurn } from '../types';

const STORAGE_KEY = 'ai-chats-v1';
const ACTIVE_KEY = 'ai-active-chat-v1';
const MAX_SESSIONS = 50;

function loadAll(): ChatSession[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw) as ChatSession[];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function saveAll(list: ChatSession[]) {
  const all = list.slice(0, MAX_SESSIONS);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
    return;
  } catch {
    /* 可能是配额超限（长回答累积）：下面逐级缩减再试，宁可少存几条，也不要一条都存不下 */
  }
  for (let keep = Math.min(all.length, 20); keep >= 1; keep = Math.floor(keep / 2)) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(all.slice(0, keep)));
      console.warn(`[ai-chats] 本地存储接近上限，本次只保留最近 ${keep} 条会话`);
      return;
    } catch {
      /* 继续缩减 */
    }
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all.slice(0, 1)));
  } catch {
    /* 隐私模式/写入被禁：只能放弃（下次回来为空是环境限制，不是逻辑问题） */
  }
}

function loadActiveId(list: ChatSession[]): string | null {
  // ★ 用户要求：回来默认落在"上次操作的那条任务"，不要每次都是空白欢迎页
  const byNewest = (a: ChatSession, b: ChatSession) =>
    (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0);
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(ACTIVE_KEY);
  } catch {
    /* 隐私模式等：忽略 */
  }
  const savedSession = saved ? list.find((s) => s.id === saved) : undefined;
  // 上次停在"刚新建还没说话"的空会话 → 优先回退到最近一条有内容的会话（否则回来仍是空白）
  if (savedSession && savedSession.turns.length > 0) return savedSession.id;
  const newestWithTurns = [...list].sort(byNewest).find((s) => s.turns.length > 0);
  if (newestWithTurns) return newestWithTurns.id;
  return savedSession?.id ?? [...list].sort(byNewest)[0]?.id ?? null;
}

export function useChats() {
  const [sessions, setSessions] = useState<ChatSession[]>(() => loadAll());
  const [activeId, setActiveId] = useState<string | null>(() => loadActiveId(loadAll()));

  useEffect(() => {
    saveAll(sessions);
  }, [sessions]);

  useEffect(() => {
    try {
      if (activeId) localStorage.setItem(ACTIVE_KEY, activeId);
      else localStorage.removeItem(ACTIVE_KEY);
    } catch {
      /* 存储失败静默 */
    }
  }, [activeId]);

  /** 新建会话（设为当前，返回 id） */
  const createChat = useCallback((title = '新对话'): string => {
    const id = `chat-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setSessions((prev) => [
      { id, title, turns: [], createdAt: Date.now(), updatedAt: Date.now() },
      ...prev,
    ]);
    setActiveId(id);
    return id;
  }, []);

  const selectChat = useCallback((id: string) => setActiveId(id), []);

  /** 追加消息到指定会话（自动补 id + 更新标题：取首条用户消息前 18 字） */
  const appendTurn = useCallback((chatId: string, turn: ChatTurn) => {
    const withId: ChatTurn = { id: `turn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, ...turn };
    setSessions((prev) =>
      prev.map((s) => {
        if (s.id !== chatId) return s;
        const turns = [...s.turns, withId];
        const title =
          s.title !== '新对话'
            ? s.title
            : turn.role === 'user'
              ? turn.text.slice(0, 18)
              : s.title;
        return { ...s, turns, title, updatedAt: Date.now() };
      }),
    );
  }, []);

  /** 局部更新某条消息（流式输出逐字写入 assistant 气泡） */
  const updateTurn = useCallback((chatId: string, turnId: string, patch: Partial<ChatTurn>) => {
    setSessions((prev) =>
      prev.map((s) => {
        if (s.id !== chatId) return s;
        const turns = s.turns.map((t) => (t.id === turnId ? { ...t, ...patch } : t));
        return { ...s, turns, updatedAt: Date.now() };
      }),
    );
  }, []);

  /** 清空会话消息（保留会话壳） */
  const clearTurns = useCallback((chatId: string) => {
    setSessions((prev) =>
      prev.map((s) => (s.id === chatId ? { ...s, turns: [], updatedAt: Date.now() } : s)),
    );
  }, []);

  const removeChat = useCallback(
    (chatId: string) => {
      const next = sessions.filter((s) => s.id !== chatId);
      setSessions(next);
      if (activeId === chatId) setActiveId(next[0]?.id ?? null);
    },
    [sessions, activeId],
  );

  const renameChat = useCallback((chatId: string, title: string) => {
    setSessions((prev) => prev.map((s) => (s.id === chatId ? { ...s, title } : s)));
  }, []);

  const clearAll = useCallback(() => setSessions([]), []);

  const active = useMemo(
    () => sessions.find((s) => s.id === activeId) ?? sessions[0] ?? null,
    [sessions, activeId],
  );

  return {
    sessions,
    activeId,
    active,
    createChat,
    selectChat,
    appendTurn,
    updateTurn,
    clearTurns,
    removeChat,
    renameChat,
    clearAll,
  };
}
