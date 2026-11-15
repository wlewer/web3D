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
import { canWriteScene } from './useSceneWriter';
import type { SceneDocument } from '../types';

/** 自动保存防抖间隔（毫秒）：足够吞掉连续拖动，又不会让用户焦虑等待 */
export const AUTOSAVE_DELAY = 900;

export type SaveState = 'idle' | 'saving' | 'saved' | 'offline' | 'conflict' | 'error';

/**
 * ★ S2-1：flush 的落地结果。`ok=false` = 本次等待期内**没有成功落库到服务端**
 *   （conflict / error / 离线降级——数据只救到了 localStorage），调用方（发布/切换/新建）
 *   必须中止后续破坏性动作，否则操作的是缺了最后几次编辑的旧快照。
 */
export interface FlushOutcome {
  ok: boolean;
  state: SaveState;
  message: string | null;
}

export interface AutoSaveApi {
  state: SaveState;
  message: string | null;
  savedAt: Date | null;
  /** 有未落地的本地改动 */
  dirty: boolean;
  /**
   * ★ S2-1：等待所有未落地改动保存完成并返回**落地结果**（旧契约只保证"发起"）。
   *   `ok=false` 时调用方必须中止发布/切换/新建等后续动作。
   */
  flush: () => Promise<FlushOutcome>;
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
  const runRef = useRef<() => Promise<FlushOutcome>>(async () => ({ ok: true, state: 'idle', message: null }));

  /** ★ S2-1：当前在飞的 PUT 的 promise——flush 必须能 await 它，而不是只拿 inFlight 布尔 */
  const inFlightPromiseRef = useRef<Promise<FlushOutcome> | null>(null);

  const run = useCallback(async (): Promise<FlushOutcome> => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (inFlightRef.current) {
      pendingRef.current = true; // 串行化：等这次落地再补
      // 该返回值只会被 fire-and-forget 调用（防抖定时器 / pending 补跑）忽略；
      // flush 走 inFlightPromiseRef 等待真实结果，不走这里。
      return { ok: true, state: 'saving', message: null };
    }
    const id = sceneIdRef.current;
    // ★ 多标签页单写者闸门：非 writer 页绝不向服务端写（否则两边自动保存互相覆盖）
    if (!canWriteScene(id)) {
      setState('saved');
      setMessage(null);
      setDirty(false);
      return { ok: true, state: 'saved', message: null };
    }
    const current = docRef.current;

    // 本地模式（无服务端场景）：整份文档暂存浏览器
    if (!id) {
      saveLocalDoc(current);
      setState('offline');
      setMessage('当前为本地草稿（未连接服务端），已暂存浏览器');
      setDirty(false);
      return { ok: true, state: 'offline', message: '当前为本地草稿（未连接服务端），已暂存浏览器' };
    }

    inFlightRef.current = true;
    setState('saving');
    const p = (async (): Promise<FlushOutcome> => {
      try {
        const res = await sceneApi.saveScene(current, versionRef.current);
        if (res.ok) {
          if (res.version != null) versionRef.current = res.version;
          setDirty(false);
          if (res.offline) {
            // ★ 网络层失败已降级 localStorage：本地没丢，但服务端没有 ⇒ 对 flush 方算"未落库"
            const msg = res.message ?? null;
            setState('offline');
            setMessage(msg);
            return { ok: false, state: 'offline', message: msg };
          }
          setState('saved');
          setMessage(null);
          setSavedAt(new Date());
          return { ok: true, state: 'saved', message: null };
        }
        if (res.conflict) {
          const msg = res.message ?? null;
          setState('conflict');
          setMessage(msg);
          return { ok: false, state: 'conflict', message: msg };
        }
        {
          const msg = res.message ?? null;
          setState('error');
          setMessage(msg);
          return { ok: false, state: 'error', message: msg };
        }
      } catch (e: any) {
        const msg = e?.message || '保存异常';
        setState('error');
        setMessage(msg);
        return { ok: false, state: 'error', message: msg };
      } finally {
        inFlightRef.current = false;
        inFlightPromiseRef.current = null;
        if (pendingRef.current) {
          pendingRef.current = false;
          void runRef.current();
        }
      }
    })();
    inFlightPromiseRef.current = p;
    return p;
  }, []);
  runRef.current = run;

  // 文档变化 → 防抖保存
  useEffect(() => {
    if (skipRef.current) {
      skipRef.current = false;
      // ★ 2026-11-12 实测：冲突后点「重新载入」= hydrate 新文档，但保存状态还停在 conflict，
      //   顶栏永远红着「保存冲突」。hydrate 是"服务端为准"的信号，这里把状态一并复位。
      setState('saved');
      setMessage(null);
      setDirty(false);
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

  /**
   * ★ S2-1：flush 语义升级「发起 → 等待落地」。
   *   旧实现 = `await run()`：飞行中只置 pending 即 return、链式补跑 fire-and-forget、
   *   结果永不上报 ⇒ 发布/切换可能带着未落库的旧快照继续走（多条丢数据路径的共同根因）。
   *   现实现：循环等待「在飞 PUT → pending 补跑 → 防抖定时器」全部收敛，返回最终落地结果。
   *   迭代上限是防御性的：flush 期间用户持续编辑不应把发布卡成活循环（到上限按最后一次结果返回）。
   */
  const flush = useCallback(async (): Promise<FlushOutcome> => {
    let last: FlushOutcome = { ok: true, state: 'idle', message: null };
    for (let i = 0; i < 20; i += 1) {
      const p = inFlightPromiseRef.current;
      if (p) {
        last = await p; // p 永不 reject（run 内部已把异常折算成结果）
        continue;
      }
      if (timerRef.current !== null) {
        last = await runRef.current();
        continue;
      }
      return last;
    }
    return last;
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
