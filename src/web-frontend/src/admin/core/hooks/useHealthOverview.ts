/**
 * 平台健康巡检概览（仪表盘状态条 / 顶栏通知中心共用）
 *
 * 数据源（与 /admin/settings/platform-health 同一套后端，唯一真源）：
 *   GET /api/v1/system/health/history           最近 N 次巡检（红黄绿 + 高/中/低计数）
 *   GET /api/v1/system/health/history/{id}      最近一次巡检的问题明细（含模块/路由）
 *   GET /api/v1/system/health/issues/states     问题生命周期台账（new/ongoing/resolved）
 *   GET /api/v1/system/health/checks            显式巡检（persist=true 才写历史/台账）
 *
 * 原则：
 * - 打开页面只读历史与台账（秒级、零写入），不在仪表盘"顺手"触发全量巡检；
 * - 只有点「立即巡检」才真正跑检查（persist=true，留下历史记录）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { axiosInstance } from '@/admin/core/providers';

export type HealthStatus = 'green' | 'yellow' | 'red';
export type Severity = 'high' | 'medium' | 'low';
export type IssueLifecycle = 'new' | 'ongoing' | 'resolved' | 'unverified';

export interface HealthRun {
  id: number;
  ts: string;
  trigger_by: string;
  mode: string;
  status: HealthStatus;
  total: number;
  high: number;
  medium: number;
  low: number;
  duration_ms: number;
}

/** 单次巡检里的问题明细（比台账多了模块名/直达路由，用于仪表盘直出） */
export interface HealthIssue {
  check: string;
  scope: string;
  scope_cn?: string;
  module?: string;
  route?: string;
  kind: string;
  severity: Severity;
  subject?: string;
  detail?: string;
  action?: string;
}

/** 问题台账行（按指纹跨多次巡检归并） */
export interface HealthLedgerRow {
  fingerprint: string;
  check_name: string;
  scope: string;
  kind: string;
  subject?: string;
  severity: Severity;
  detail?: string;
  first_seen: string;
  last_seen: string;
  occurrences: number;
  status: IssueLifecycle;
}

export const STATUS_UI: Record<HealthStatus | 'unknown', {
  color: string; badge: 'success' | 'warning' | 'error' | 'default'; text: string;
}> = {
  green: { color: '#389e0d', badge: 'success', text: '绿 · 健康' },
  yellow: { color: '#d46b08', badge: 'warning', text: '黄 · 降级' },
  red: { color: '#cf1322', badge: 'error', text: '红 · 高危' },
  unknown: { color: '#8c8c8c', badge: 'default', text: '尚未巡检' },
};

export const SEVERITY_UI: Record<Severity, { color: string; badge: 'error' | 'warning' | 'processing'; text: string }> = {
  high: { color: '#cf1322', badge: 'error', text: '高' },
  medium: { color: '#d46b08', badge: 'warning', text: '中' },
  low: { color: '#8c8c8c', badge: 'processing', text: '低' },
};

const SEV_ORDER: Record<Severity, number> = { high: 0, medium: 1, low: 2 };

function countSeverity(rows: { severity: Severity }[]): Record<Severity, number> {
  const acc: Record<Severity, number> = { high: 0, medium: 0, low: 0 };
  rows.forEach((r) => { if (r.severity in acc) acc[r.severity] += 1; });
  return acc;
}

export interface UseHealthOverviewOptions {
  /** 轮询间隔（毫秒）；0 = 不轮询 */
  pollMs?: number;
  /** 拉取最近多少次巡检记录 */
  runLimit?: number;
  /** 是否额外拉最近一次巡检的问题明细（顶栏通知只需要台账，可关掉省一次请求） */
  withLatestIssues?: boolean;
}

export function useHealthOverview(opts: UseHealthOverviewOptions = {}) {
  const { pollMs = 0, runLimit = 20, withLatestIssues = true } = opts;

  const [runs, setRuns] = useState<HealthRun[]>([]);
  const [latestIssues, setLatestIssues] = useState<HealthIssue[]>([]);
  const [openIssues, setOpenIssues] = useState<HealthLedgerRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const aliveRef = useRef(true);

  const reload = useCallback(async () => {
    try {
      const [hist, states] = await Promise.all([
        axiosInstance.get('/system/health/history', { params: { limit: runLimit } }),
        axiosInstance.get('/system/health/issues/states', { params: { limit: 300 } }),
      ]);
      if (!aliveRef.current) return;
      const runRows: HealthRun[] = hist.data?.runs || [];
      const ledgerRows: HealthLedgerRow[] = states.data?.states || [];
      setRuns(runRows);
      // 待复核=本轮没跑到的检查项（全量/深度），不能算"未处理"
      setOpenIssues(ledgerRows.filter((r) => r.status !== 'resolved' && r.status !== 'unverified'));
      setError('');

      if (!withLatestIssues) return;
      const latestId = runRows[0]?.id;
      if (!latestId) { setLatestIssues([]); return; }
      const detail = await axiosInstance.get(`/system/health/history/${latestId}`);
      if (!aliveRef.current) return;
      setLatestIssues(detail.data?.issues || []);
    } catch (e: any) {
      if (aliveRef.current) setError(e?.message || '巡检数据读取失败');
    } finally {
      if (aliveRef.current) setLoading(false);
    }
  }, [runLimit, withLatestIssues]);

  /** 显式执行一次巡检（写入历史/台账），失败不抛出，交给调用方看 error */
  const runChecks = useCallback(async (): Promise<{
    ok: boolean; total?: number; high?: number; medium?: number; low?: number; message?: string;
  }> => {
    setRunning(true);
    setError('');
    try {
      const res = await axiosInstance.get('/system/health/checks', {
        params: { deep: false, persist: true },
        timeout: 0,
      });
      await reload();
      const d = (res?.data || {}) as {
        total?: number; high?: number; medium?: number; low?: number;
        issues?: unknown[]; counts?: { high?: number; medium?: number; low?: number };
      };
      return {
        ok: true,
        total: Number(d.total ?? (Array.isArray(d.issues) ? d.issues.length : 0)) || 0,
        high: Number(d.high ?? d.counts?.high ?? 0) || 0,
        medium: Number(d.medium ?? d.counts?.medium ?? 0) || 0,
        low: Number(d.low ?? d.counts?.low ?? 0) || 0,
      };
    } catch (e: any) {
      setError(`巡检执行失败：${e?.message || e}`);
      return { ok: false, message: e?.message || String(e) };
    } finally {
      setRunning(false);
    }
  }, [reload]);

  useEffect(() => {
    aliveRef.current = true;
    reload();
    if (pollMs <= 0) {
      return () => { aliveRef.current = false; };
    }
    const timer = window.setInterval(reload, pollMs);
    return () => {
      aliveRef.current = false;
      window.clearInterval(timer);
    };
  }, [reload, pollMs]);

  const latest = runs[0] || null;

  // 最近一次巡检的问题：高危优先（仪表盘直出用）
  const latestSorted = useMemo(
    () => [...latestIssues].sort((a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity]),
    [latestIssues],
  );

  // 未处理问题（台账 new + ongoing）：高危优先、新问题优先
  const openSorted = useMemo(
    () => [...openIssues].sort(
      (a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity]
        || (a.status === b.status ? 0 : a.status === 'new' ? -1 : 1)
        || (a.last_seen < b.last_seen ? 1 : -1),
    ),
    [openIssues],
  );

  const latestSeverity = useMemo(() => countSeverity(latestSorted), [latestSorted]);
  const openSeverity = useMemo(() => countSeverity(openSorted), [openSorted]);

  return {
    runs,
    latest,
    /** 最近一次巡检的问题明细（高危优先） */
    latestIssues: latestSorted,
    /** 未处理问题（台账 new/ongoing，高危优先） */
    openIssues: openSorted,
    latestSeverity,
    openSeverity,
    loading,
    running,
    error,
    reload,
    runChecks,
  };
}
