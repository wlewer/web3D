/**
 * 多标签页「单写者锁」（2026-11-13）
 * ============================================================================
 * 问题：同一场景在两个标签页打开时，两边自动保存会互相覆盖（CAS 只防同基线）。
 * 方案：localStorage 租约 + 心跳（4s 租约 12s）。同一时刻只有一个标签页被认定为 writer；
 *      非 writer 页整页接管提示、自动保存被闸门拦住；writer 被抢走时同样降级为接管页。
 *      关闭 writer 页（pagehide 释放）或被抢后，其它页在下一次心跳自动接管。
 * 说明：这是"防覆盖"的工程锁，不是安全边界——同源页面总能改写 localStorage。
 */
import { useCallback, useEffect, useRef, useState } from 'react';

const LEASE_MS = 12_000;
const HB_MS = 4_000;
const TAB_ID = (() => {
  try {
    let v = sessionStorage.getItem('web3d:tab');
    if (!v) { v = Math.random().toString(36).slice(2, 10); sessionStorage.setItem('web3d:tab', v); }
    return v;
  } catch {
    return Math.random().toString(36).slice(2, 10);
  }
})();

const lockKey = (sceneId: string) => `web3d:writer:${sceneId}`;

type Lock = { tab: string; at: number };

/** 场景 → 本页是否 writer（供自动保存等非 React 路径同步判断；未登记视为可写，旧行为零变化） */
const registry = new Map<string, boolean>();

export function canWriteScene(sceneId: string | null | undefined): boolean {
  if (!sceneId) return true;
  return registry.get(sceneId) ?? true;
}

function readLock(sceneId: string): Lock | null {
  try {
    const raw = localStorage.getItem(lockKey(sceneId));
    if (!raw) return null;
    const o = JSON.parse(raw) as Lock;
    return o && typeof o.tab === 'string' && typeof o.at === 'number' ? o : null;
  } catch {
    return null;
  }
}

function writeLock(sceneId: string): void {
  try { localStorage.setItem(lockKey(sceneId), JSON.stringify({ tab: TAB_ID, at: Date.now() })); } catch { /* 配额/隐私模式：退化为无锁 */ }
}

function otherActive(lock: Lock | null): boolean {
  return !!lock && lock.tab !== TAB_ID && Date.now() - lock.at < LEASE_MS;
}

export interface SceneWriter {
  /** 本页是否 writer（false ⇒ 显示接管页、自动保存被闸门拦截） */
  writer: boolean;
  /** 另一页正在编辑（writer 状态被占用/被抢） */
  otherActive: boolean;
  /** 用户显式接管（另一页下一次心跳会降级为接管页） */
  takeover: () => void;
}

export function useSceneWriter(sceneId: string | null | undefined): SceneWriter {
  const [writer, setWriter] = useState(false);
  const [other, setOther] = useState(false);
  const writerRef = useRef(false);

  useEffect(() => {
    if (!sceneId) { writerRef.current = true; setWriter(true); setOther(false); return; }
    const set = (w: boolean, o: boolean) => {
      if (writerRef.current !== w) writerRef.current = w;
      registry.set(sceneId, w);
      setWriter(w);
      setOther(o);
    };
    const claim = () => { writeLock(sceneId); set(true, false); };

    const first = readLock(sceneId);
    if (otherActive(first)) set(false, true); else claim();

    const hb = window.setInterval(() => {
      const lock = readLock(sceneId);
      if (writerRef.current) {
        if (otherActive(lock)) { set(false, true); return; }   // 被别的页面接管
        writeLock(sceneId);                                     // 续约
        set(true, false);
      } else if (otherActive(lock)) {
        set(false, true);
      } else {
        claim();                                                // 原 writer 已离开 → 自动接管
      }
    }, HB_MS);

    const onStorage = (e: StorageEvent) => {
      if (e.key !== lockKey(sceneId)) return;
      const lock = readLock(sceneId);
      if (writerRef.current) {
        if (otherActive(lock)) set(false, true);
      } else if (!otherActive(lock)) {
        claim();
      }
    };
    const release = () => {
      const lock = readLock(sceneId);
      if (lock?.tab === TAB_ID) { try { localStorage.removeItem(lockKey(sceneId)); } catch { /* ignore */ } }
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('pagehide', release);
    return () => {
      window.clearInterval(hb);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('pagehide', release);
      registry.delete(sceneId);
      release();
    };
  }, [sceneId]);

  const takeover = useCallback(() => {
    if (!sceneId) return;
    writeLock(sceneId);
    writerRef.current = true;
    registry.set(sceneId, true);
    setWriter(true);
    setOther(false);
  }, [sceneId]);

  return { writer, otherActive: other, takeover };
}
