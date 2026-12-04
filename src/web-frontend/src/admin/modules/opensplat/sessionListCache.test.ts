import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readSessionCache, writeSessionCache } from './sessionListCache';

function fakeStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
  };
}

describe('sessionListCache', () => {
  beforeEach(() => { vi.stubGlobal('sessionStorage', fakeStorage()); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('round-trips data within TTL', () => {
    writeSessionCache('k', { rows: [1, 2, 3] });
    expect(readSessionCache<{ rows: number[] }>('k', 60_000)).toEqual({ rows: [1, 2, 3] });
  });

  it('returns null after TTL expires', () => {
    writeSessionCache('k', { rows: [1] });
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 120_000);
    expect(readSessionCache('k', 60_000)).toBeNull();
    vi.restoreAllMocks();
  });

  it('ignores corrupt payloads', () => {
    sessionStorage.setItem('k', '{bad json');
    expect(readSessionCache('k', 60_000)).toBeNull();
  });
});
