/**
 * 自动保存调度 Hook
 * =================
 * 编排器的编辑是「帧级」的（拖动滑块、旋转缩放），**绝不能每帧发请求**。
 * 本 Hook 负责：防抖 → 串行化 → 冲突/离线分类 → 状态回报。
 *
 * 三条设计红线
 * -----------
 * 1. **本地先响应**：编辑立即改内存 state，保存异步追赶，UI 永不卡顿。
 * 2. **串行不并发**：请求在飞行中时新变更只置 `pending`，落地后再补一次，
 *    否则并发 PUT 会互撞乐观锁（409 假冲突）。
 * 3. **离线不丢件**：网络层失败（无 response）降级写 localStorage 并回报
 *    `offline`；业务错误（409/400/500）**不降级**，如实报错。
 *
 * version 基线存在 ref 而非 doc：保存成功后服务端会递增 version，若回写 doc
 * 会触发新一轮自动保存 → 无限循环。放在 ref 里既避免循环又保持 CAS 正确。
 *
 * @date 2026-09-11
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { saveLocalDoc, sceneApi } from '../api';
import type { SceneDocument } from '../types';

/** 自动保存防抖间隔（毫秒）：足够吞掉连续拖动，又不会让用户焦虑等待 */
export const AUTOSAVE_DELAY = 900;

export type SaveState = 'idle' | 'saving' | 'saved' | 'offline' | 'conflict' | 'error';

export interface AutoSaveApi {
  state: SaveState;
  message: string | null;
  savedAt: Date | null;
  /** 有未落地的本地改动 */
  dirty: boolean;
  /** 立即保存（发布前、切换场景前必须调） */
  flush: () => Promise<void>;
  /** 载入/切换文档后调用：跳过紧随其后的那次自动保存 */
  skipNext: () => void;
  /** 设定 CAS 基线（切换场景 / 发布后校正） */
  setVersion: (version?: number) => void;
  /** 服务端已是最新（如刚 publish 过），清掉脏标记 */
  markClean: () => void;
}

export function useAutoSave(
  doc: SceneDocument,
  sceneId: string | null,
  disabled = false,
): AutoSaveApi {
  const [state, setState] = useState<SaveState>('idle');
  const [message, setMessage] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [dirty, setDirty] = useState(false);

  const versionRef = useRef<number | undefined>(undefined);
  const skipRef = useRef(true);
  const timerRef = useRef<number | null>(null);
  const inFlightRef = useRef(false);
  const pendingRef = useRef(false);
  const docRef = useRef(doc);
  docRef.current = doc;
  const sceneIdRef = useRef(sceneId);
  sceneIdRef.current = sceneId;

  /** 自引用：pending 落地后需要再跑一次 */
  const runRef = useRef<() => Promise<void>>(async () => {});

  const run = useCallback(async () => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (inFlightRef.current) {
      pendingRef.current = true; // 串行化：等这次落地再补
      return;
    }
    const id = sceneIdRef.current;
    const current = docRef.current;

    // 本地模式（无服务端场景）：整份文档暂存浏览器
    if (!id) {
      saveLocalDoc(current);
      setState('offline');
      setMessage('当前为本地草稿（未连接服务端），已暂存浏览器');
      setDirty(false);
      return;
    }

    inFlightRef.current = true;
    setState('saving');
    try {
      const res = await sceneApi.saveScene(current, versionRef.current);
      if (res.ok) {
        if (res.version != null) versionRef.current = res.version;
        if (res.offline) {
          setState('offline');
          setMessage(res.message ?? null);
        } else {
          setState('saved');
          setMessage(null);
          setSavedAt(new Date());
        }
        setDirty(false);
      } else if (res.conflict) {
        setState('conflict');
        setMessage(res.message ?? null);
      } else {
        setState('error');
        setMessage(res.message ?? null);
      }
    } catch (e: any) {
      setState('error');
      setMessage(e?.message || '保存异常');
    } finally {
      inFlightRef.current = false;
      if (pendingRef.current) {
        pendingRef.current = false;
        void runRef.current();
      }
    }
  }, []);
  runRef.current = run;

  // 文档变化 → 防抖保存
  useEffect(() => {
    if (skipRef.current) {
      skipRef.current = false;
      return;
    }
    if (disabled) {
      setDirty(true);
      return;
    }
    setDirty(true);
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void runRef.current();
    }, AUTOSAVE_DELAY);
    return () => {
      if (timerRef.current) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [doc, disabled]);

  const flush = useCallback(async () => {
    await runRef.current();
  }, []);

  const skipNext = useCallback(() => {
    skipRef.current = true;
  }, []);
  const setVersion = useCallback((version?: number) => {
    versionRef.current = version;
  }, []);
  const markClean = useCallback(() => {
    setDirty(false);
    setState('saved');
    setSavedAt(new Date());
  }, []);

  return { state, message, savedAt, dirty, flush, skipNext, setVersion, markClean };
}
