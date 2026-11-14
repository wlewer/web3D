/**
 * 平台健康巡检（后台自动化 · 纯粹监测）
 *
 * 数据源（唯一真源 backend/app/services/platform_health.py，与 CLI/调度器共用）：
 *   GET  /api/v1/system/health/registry        检查项清单（说明/边界/默认级别/模块）
 *   GET  /api/v1/system/health/checks          只读巡检（deep / scope / kinds）
 *   GET  /api/v1/system/health/history         运行历史
 *   GET  /api/v1/system/health/issues/states   问题台账（新/持续/已恢复）
 *   GET/POST /api/v1/system/health/settings    自动巡检配置
 *   GET/POST /api/v1/system/health/notify      告警通知配置（跃迁/恢复/防抖）
 *
 * 定位：只做「自动检测 + 通知」闭环，不含自修与开发者向信息，保持页面纯粹。
 * 规范：列表统一 UnifiedTable；message 走 @/shared/message；状态色对齐 ES/K8s 绿黄红。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert, Badge, Button, Card, Col, Descriptions, Divider, Drawer, Dropdown, Empty, Input, Modal, Row, Select, Skeleton, Space, Switch, Tag, Tabs, Tooltip, Typography,
} from 'antd';
import {
  BellOutlined, BugOutlined, DeleteOutlined, EyeOutlined, PlayCircleOutlined, PlusOutlined,
  ReloadOutlined, SendOutlined, ThunderboltOutlined, HistoryOutlined, TableOutlined, FilterOutlined, SettingOutlined,
  TeamOutlined,
} from '@ant-design/icons';
import UnifiedTable, { type UnifiedTableColumn } from '@/admin/components/UnifiedTable';
import axiosInstance from '@/admin/core/providers/axios';
import { message } from '@/shared/message';
import { useNavigate } from 'react-router-dom';
import { tf } from '@/i18n/dict';

/** 秒 → "2h13m" / "37m"（进程自证展示用） */
function fmtUptime(sec?: number): string {
  const v = Number(sec || 0);
  if (!v) return '';
  if (v < 60) return `${v}s`;
  const h = Math.floor(v / 3600);
  const m = Math.floor((v % 3600) / 60);
  return h ? `${h}h${m}m` : `${m}m`;
}

// ★ 统一走项目共享 axios 实例（带 401 → 刷新 token → 重试 拦截器）。
//   旧实现用裸 fetch + localStorage 里的 access_token：access_token 过期后 401
//   "Could not validate credentials"，且不会自动刷新 ⇒ 整页数据加载失败（截图真因）。
//   共享实例会自动刷新并保持登录态，与后台其它页面一致。
async function apiFetch<T>(url: string, options?: { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: unknown }): Promise<T> {
  let data: unknown = options?.body;
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch { /* 保留原样 */ }
  }
  const res = await axiosInstance.request<T>({ url, method: options?.method || 'GET', data, timeout: 0 });
  return res.data;
}

type Sev = 'high' | 'medium' | 'low';
type Lifecycle = 'new' | 'ongoing' | 'resolved';
interface Issue {
  check: string; scope: string; scope_cn: string; module: string; route?: string; entry?: string;
  kind: string; severity: Sev; severity_rank: number; subject?: string; detail?: string;
  action?: string; fixable?: boolean; fix_verified?: boolean;
  lifecycle?: Lifecycle; first_seen?: string; occurrences?: number; is_new?: boolean;
  /** 规则层：被静默（带到期）或被根因抑制（两者都不计入状态色） */
  silenced?: boolean; silence_until?: string; silence_reason?: string; inhibited_by?: string;
}
interface LedgerRow {
  fingerprint: string; check_name: string; scope: string; kind: string; subject?: string;
  severity: Sev; detail?: string; first_seen: string; last_seen: string; occurrences: number;
  status: Lifecycle;
}
interface Report {
  ts: string; mode: string; trigger: string; deep: boolean; checks_run: string[];
  issues: Issue[]; counts: { total: number; high: number; medium: number; low: number };
  status: 'green' | 'yellow' | 'red'; healthy: boolean; fixed_count: number;
  fix_report?: { attempted: number; verified: number; unverified: number };
  duration_ms: number; audit_lines: string[]; run_id?: number | null;
  stale_age_s?: number;   // 预览结果年龄（stale-while-revalidate；>0 表示后台正在刷新）
  full_scan?: boolean;    // 本轮是否含全量扫描
  skipped_full?: string[]; // 未开全量而被跳过的检查项
  lifecycle_summary?: { new: number; ongoing: number; resolved: number };
  /** 进程自证：后端 uptime/boot_count（用于识别"偷偷重启还显示绿"） */
  runtime?: { started_at?: string; boot_count?: number; uptime_s?: number };
  /** 每项检查本轮耗时（ms）：缓存命中会很小，用于观察"自动扫描成本" */
  timings?: Record<string, number>;
}
interface RunRow {
  id: number; ts: string; trigger_by: string; mode: string; deep: number;
  status: 'green' | 'yellow' | 'red'; total: number; high: number; medium: number;
  low: number; fixed: number; duration_ms: number; scopes: string[];
}
interface RunDetail {
  found: boolean; id: number; ts: string; trigger_by: string; mode: string; deep: number;
  status: 'green' | 'yellow' | 'red'; total: number; high: number; medium: number; low: number;
  fixed: number; duration_ms: number; scopes: string[]; issues: Issue[];
  fix_report?: { attempted: number; verified: number; unverified: number };
}
interface RegistryRow {
  name: string; scope: string; scope_cn: string; module: string; title: string;
  fixable: boolean; only_deep: boolean; default_severity: Sev; description: string;
  boundary: string; fixer?: string | null; plugin_module?: string; contract_errors?: string[];
}
/** 在线会话（人工浏览器 / 自动化探针） */
interface SessionRow {
  session_id: string; route: string; user: string; kind: 'human' | 'probe';
  reason: string; started_at?: string; last_seen?: string; heap_mb?: number | null;
  visibility?: string; gl_ctx?: number; ua?: string;
}

/** 前端运行时异常（指纹归并后的一行） */
interface FeErrRow {
  fingerprint: string; kind: 'error' | 'unhandledrejection' | 'resource' | 'api' | 'backend' | 'task' | 'perf';
  source?: 'frontend' | 'backend';
  message: string; route?: string; component?: string; count: number;
  status: 'open' | 'resolved' | 'silenced'; first_seen: string; last_seen: string;
}
interface HealthSettings {
  enabled: boolean; auto_fix: boolean; interval_min: number; deep: boolean;  scope: string; disabled_checks: string[]; updated_at?: string; scheduler_running?: boolean;
}
interface NotifyChannel { type: string; url: string; name?: string }
interface NotifyConfig {
  enabled: boolean; channels: NotifyChannel[]; flap_threshold: number;
  notify_recovery: boolean; updated_at?: string;
}
const NOTIFY_TYPES = [
  { value: 'wecom', label: tf('企业微信') }, { value: 'dingtalk', label: tf('钉钉') },
  { value: 'feishu', label: tf('飞书') }, { value: 'slack', label: 'Slack' },
  { value: 'generic', label: tf('自定义 Webhook') },
];

const SEV_META: Record<string, { color: string; text: string }> = {
  high: { color: 'error', text: tf('高') },
  medium: { color: 'warning', text: tf('中') },
  low: { color: 'processing', text: tf('低') },
};
const STATUS_META: Record<string, { badge: 'success' | 'warning' | 'error'; text: string; alert: 'success' | 'warning' | 'error' }> = {
  green: { badge: 'success', text: tf('绿 · 健康'), alert: 'success' },
  yellow: { badge: 'warning', text: tf('黄 · 降级'), alert: 'warning' },
  red: { badge: 'error', text: tf('红 · 高危'), alert: 'error' },
};
const TRIGGER_CN: Record<string, string> = { manual: '手动', auto: '自动', cli: '命令行' };
const LC_META: Record<string, { color: string; text: string }> = {
  new: { color: 'red', text: tf('新') },
  ongoing: { color: 'orange', text: tf('持续') },
  resolved: { color: 'green', text: tf('已恢复') },
  // 本次巡检没跑到的检查项（全量/深度类）：待复核，不计入"未处理/高危"
  unverified: { color: 'default', text: tf('待复核') },
};

const PlatformHealthPage: React.FC = () => {
  const navigate = useNavigate();
  const [runScope, setRunScope] = useState('');          // 手动巡检范围：''=全局
  const [running, setRunning] = useState(false);
  const [rep, setRep] = useState<Report | null>(null);
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [ledger, setLedger] = useState<LedgerRow[]>([]);
  const [ledgerCounts, setLedgerCounts] = useState<{ new: number; ongoing: number; resolved: number; unverified?: number }>({ new: 0, ongoing: 0, resolved: 0, unverified: 0 });
  const [registry, setRegistry] = useState<RegistryRow[]>([]);
  const [settings, setSettings] = useState<HealthSettings>({
    enabled: false, auto_fix: false, interval_min: 30, deep: false, scope: '', disabled_checks: [],
  });
  const [err, setErr] = useState('');
  // 支持深链：/admin/settings/platform-health?tab=frontend（仪表盘「运行时异常」指标点进来直达）
  const [activeTab, setActiveTab] = useState(() => {
    try {
      const t = new URLSearchParams(window.location.search).get('tab') || '';
      return ['issues', 'ledger', 'frontend', 'history', 'registry'].includes(t) ? t : 'issues';
    } catch { return 'issues'; }
  });
  const [fScope, setFScope] = useState('');
  const [fSev, setFSev] = useState('');
  const [fKind, setFKind] = useState('');   // 点「类型」单元格即按该类型筛选
  const [regScope, setRegScope] = useState('');          // 注册表：按域筛选
  const [ledgerStatus, setLedgerStatus] = useState('');  // 台账：按状态筛选
  const [detailOpen, setDetailOpen] = useState(false);   // 运行历史·详情抽屉
  const [detailRun, setDetailRun] = useState<RunDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [cfgDrawer, setCfgDrawer] = useState<'' | 'auto' | 'notify' | 'silence'>('');   // 配置抽屉（替代两个折叠行，L1）
  const [fullScan, setFullScan] = useState(false);
  const staleFetchRef = useRef(0);   // SWR 补刷次数（防循环）   // 全量扫描开关：默认关（含源码全树扫描/tsc）
  const [notify, setNotify] = useState<NotifyConfig>({ enabled: false, channels: [], flap_threshold: 1, notify_recovery: true });
  const [notifySaving, setNotifySaving] = useState(false);
  const [notifyTesting, setNotifyTesting] = useState(false);
  const [notifyTestResult, setNotifyTestResult] = useState<{ success: boolean; message: string; results: { type: string; name?: string; ok: boolean; msg: string }[] } | null>(null);

  const loadRegistry = useCallback(async () => {
    try { const d = await apiFetch<{ checks: RegistryRow[] }>('/system/health/registry'); setRegistry(d.checks || []); }
    catch (e: any) { message.warning(`注册表读取失败：${e?.message || e}`); }
  }, []);
  // 在线会话：区分「你的浏览器」与「探针」（探针不计入崩溃/内存告警）
  const [sessions, setSessions] = useState<{ human: number; probe: number; items: SessionRow[] }>({ human: 0, probe: 0, items: [] });
  const [sessLoading, setSessLoading] = useState(false);
  const loadSessions = useCallback(async () => {
    setSessLoading(true);
    try { const d = await apiFetch<{ human: number; probe: number; items: SessionRow[] }>('/system/page/sessions?minutes=30'); setSessions(d); }
    catch { /* 静默：会话列表不影响巡检主体 */ }
    finally { setSessLoading(false); }
  }, []);
  useEffect(() => { void loadSessions(); }, [loadSessions]);

  const loadHistory = useCallback(async () => {
    try { const d = await apiFetch<{ runs: RunRow[] }>('/system/health/history?limit=100'); setRuns(d.runs || []); } catch { /* ignore */ }
  }, []);
  const loadSettings = useCallback(async () => {
    try { setSettings(await apiFetch<HealthSettings>('/system/health/settings')); } catch { /* ignore */ }
  }, []);
  const loadLedger = useCallback(async () => {
    try {
      const d = await apiFetch<{ states: LedgerRow[]; counts: { new: number; ongoing: number; resolved: number } }>('/system/health/issues/states?limit=300');
      setLedger(d.states || []); setLedgerCounts(d.counts || { new: 0, ongoing: 0, resolved: 0 });
    } catch { /* ignore */ }
  }, []);
  // 前端运行时异常（运行时采集，指纹归并）——巡检是周期体检，抓不到"用户当场遇到的报错"
  const [feErrors, setFeErrors] = useState<FeErrRow[]>([]);
  const [feIncludePerf, setFeIncludePerf] = useState(false);   // 慢请求默认不混入异常列表
  const feErrorCount = useMemo(() => feErrors.filter((e) => e.status === 'open' && e.kind !== 'perf').length, [feErrors]);
  const fePerfCount = useMemo(() => feErrors.filter((e) => e.status === 'open' && e.kind === 'perf').length, [feErrors]);
  const shownFeErrors = useMemo(
    () => (feIncludePerf ? feErrors : feErrors.filter((e) => e.kind !== 'perf')),
    [feErrors, feIncludePerf],
  );
  const [feLoading, setFeLoading] = useState(false);
  const [feStatus, setFeStatus] = useState<'open' | ''>('open');
  const loadFeErrors = useCallback(async () => {
    setFeLoading(true);
    try {
      const qs = new URLSearchParams({ hours: '72', limit: '200' });
      if (feStatus) qs.set('status', feStatus);
      const d = await apiFetch<{ items: FeErrRow[] }>(`/system/errors?${qs.toString()}`);
      setFeErrors(d.items || []);
    } catch { /* ignore */ } finally { setFeLoading(false); }
  }, [feStatus]);
  const setFeErrorStatus = useCallback(async (fp: string, status: 'resolved' | 'silenced' | 'open') => {
    try {
      await apiFetch(`/system/errors/${fp}/status?status=${status}`, { method: 'POST' });
      message.success(status === 'resolved' ? '已标记为已解决' : status === 'silenced' ? '已静默该指纹' : '已重新打开');
      await loadFeErrors();
    } catch (e: any) {
      message.error(`操作失败：${e?.message || e}`);
    }
  }, [loadFeErrors]);

  // 静默（带到期，到期自动恢复）——只降噪，不隐藏问题、不计入状态色
  const [silenceTarget, setSilenceTarget] = useState<Issue | null>(null);
  const [silenceReason, setSilenceReason] = useState('');
  const [silenceHours, setSilenceHours] = useState(24);
  const [silenceBusy, setSilenceBusy] = useState(false);
  const [silences, setSilences] = useState<{ active: any[]; history: any[] }>({ active: [], history: [] });
  const loadSilences = useCallback(async () => {
    try {
      const d = await apiFetch<{ active: any[]; history: any[] }>('/system/health/silences?limit=100');
      setSilences({ active: d.active || [], history: d.history || [] });
    } catch { /* ignore */ }
  }, []);
  const submitSilence = useCallback(async () => {
    if (!silenceTarget) return;
    setSilenceBusy(true);
    try {
      await apiFetch('/system/health/silences', {
        method: 'POST',
        body: JSON.stringify({
          target_type: 'kind', target: silenceTarget.kind,
          hours: silenceHours, reason: silenceReason || '手动静默',
        }),
      });
      message.success(`已静默「${kindLabel(silenceTarget.kind)}」${silenceHours} 小时（到期自动恢复）`);
      setSilenceTarget(null);
      await Promise.all([loadSilences(), runChecks({ persist: false, silent: true, force: true })]);
    } catch (e: any) {
      message.error(`静默失败：${e?.message || e}`);
    } finally { setSilenceBusy(false); }
  }, [silenceTarget, silenceHours, silenceReason, loadSilences]);
  const revokeSilence = useCallback(async (id: number) => {    try {
      await apiFetch(`/system/health/silences/${id}/revoke`, { method: 'POST' });
      message.success('已解除静默');
      await Promise.all([loadSilences(), runChecks({ persist: false, silent: true, force: true })]);
    } catch (e: any) {
      message.error(`解除失败：${e?.message || e}`);
    }
  }, [loadSilences]);

  // 诊断卡：AI 结论按指纹留存，台账里可回看（不再只是"一次性对话"）
  const [diagCounts, setDiagCounts] = useState<Record<string, number>>({});
  const [diagOpen, setDiagOpen] = useState(false);
  const [diagFp, setDiagFp] = useState('');
  const [diagTitle, setDiagTitle] = useState('');
  const [diagItems, setDiagItems] = useState<any[]>([]);
  const [diagLoading, setDiagLoading] = useState(false);
  const openDiagnoses = useCallback(async (fp: string, issue?: Issue) => {
    setDiagFp(fp);
    setDiagTitle(issue ? `${kindLabel(issue.kind)} · ${issue.subject || '—'}` : fp);
    setDiagOpen(true); setDiagLoading(true); setDiagItems([]);
    try {
      const d = await apiFetch<{ items: any[] }>(`/system/health/diagnoses?fingerprint=${encodeURIComponent(fp)}&limit=20`);
      setDiagItems(d.items || []);
    } catch { /* ignore */ } finally { setDiagLoading(false); }
  }, []);
  const openRunDetail = useCallback(async (id: number) => {
    setDetailOpen(true); setDetailLoading(true); setDetailRun(null);
    try { setDetailRun(await apiFetch<RunDetail>(`/system/health/history/${id}`)); }
    catch (e: any) { message.error(`详情读取失败：${e?.message || e}`); }
    finally { setDetailLoading(false); }
  }, []);

  const runChecks = useCallback(async (opts?: { kinds?: string[]; persist?: boolean; silent?: boolean; force?: boolean }) => {
    setRunning(true); setErr('');
    try {
      const parts = ['deep=false'];
      if (fullScan) parts.push('full=true');   // 全量扫描只能由开关显式开启
      if (runScope) parts.push(`scope=${encodeURIComponent(runScope)}`);
      if (opts?.kinds?.length) parts.push(`kinds=${encodeURIComponent(opts.kinds.join(','))}`);
      // 页面打开时只是"预览当前状态"，不写运行历史/台账（避免每开一次页面多一条记录）；显式运行才记录。
      if (opts?.persist === false) parts.push('persist=false');
      // 改完静默规则等"要立刻看到效果"的场景：跳过 SWR 缓存，同步重跑（否则会出现规则已解除、行还挂标签）
      if (opts?.force) parts.push('refresh=true');
      const d = await apiFetch<Report>(`/system/health/checks?${parts.join('&')}`);
      setRep(d); await Promise.all([loadHistory(), loadLedger()]);
      // ★ SWR：返回的是旧数据时，后台刷新约 1~2s 完成 → 自动补拉一次（最多 3 次防循环）
      if (typeof d.stale_age_s === 'number' && d.stale_age_s > 25 && staleFetchRef.current < 3) {
        staleFetchRef.current += 1;
        setTimeout(() => { runChecks({ persist: false, silent: true }); }, 1600);
      } else if (typeof d.stale_age_s === 'number' && d.stale_age_s <= 25) {
        staleFetchRef.current = 0;
      }
      // 预览(persist=false)与后台补刷一律静默，只有用户主动点「运行巡检」才提示
      if (!opts?.silent && opts?.persist !== false) {
        message.success(d.healthy ? '巡检完成：无高危问题' : `巡检完成：${d.counts.high} 个高危问题`);
      }
    } catch (e: any) { setErr(e?.message || '巡检失败'); } finally { setRunning(false); }
  }, [runScope, fullScan, loadHistory, loadLedger]);

  const saveSettings = useCallback(async (patch: Partial<HealthSettings>) => {
    try {
      const st = await apiFetch<HealthSettings>('/system/health/settings', {
        method: 'POST', body: JSON.stringify(patch),
      });
      setSettings((prev) => ({ ...prev, ...st }));
      message.success(tf('自动巡检配置已保存'));
    } catch (e: any) { message.error(`保存失败：${e?.message || e}`); }
  }, []);

  const loadNotify = useCallback(async () => {
    try { setNotify(await apiFetch<NotifyConfig>('/system/health/notify')); } catch { /* ignore */ }
  }, []);
  const saveNotify = useCallback(async (patch: Partial<NotifyConfig>) => {
    setNotifySaving(true);
    try {
      const st = await apiFetch<NotifyConfig>('/system/health/notify', { method: 'POST', body: JSON.stringify(patch) });
      setNotify(st); message.success(tf('告警通知配置已保存'));
    } catch (e: any) { message.error(`保存失败：${e?.message || e}`); } finally { setNotifySaving(false); }
  }, []);
  const testNotify = useCallback(async () => {
    setNotifyTesting(true); setNotifyTestResult(null);
    try {
      const d = await apiFetch<{ success: boolean; message: string; results: any[] }>('/system/health/notify/test', { method: 'POST' });
      setNotifyTestResult(d);
      if (d.success) message.success(tf('测试已发送，请查看目标群'));
      else message.warning(d.message || '发送失败');
    } catch (e: any) { message.error(`测试失败：${e?.message || e}`); } finally { setNotifyTesting(false); }
  }, []);

  useEffect(() => {
    loadRegistry(); loadHistory(); loadSettings(); loadLedger(); loadNotify(); loadSilences();
    runChecks({ persist: false, silent: true });   // 打开页面=预览当前状态，不写历史/台账（显式运行才记录）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 前端异常：首次进入 + 切换「只看未处理/全部」时刷新（loadFeErrors 依赖 feStatus）
  useEffect(() => { loadFeErrors(); }, [loadFeErrors]);
  // 切到该页签时再拉一次：页面打开后新产生的异常（比如刚才别的操作炸了）也要能看到
  useEffect(() => { if (activeTab === 'frontend') loadFeErrors(); }, [activeTab, loadFeErrors]);

  // 诊断卡计数：每次拿到巡检结果后批量查一次（避免逐行 N+1）
  useEffect(() => {
    const issues = rep?.issues || [];
    if (!issues.length) { setDiagCounts({}); return; }
    const fps = Array.from(new Set(issues.map((i) => `${i.check}|${i.kind}|${i.subject || ''}`))).slice(0, 200);
    let alive = true;
    (async () => {
      try {
        const d = await apiFetch<{ counts: Record<string, number> }>(
          `/system/health/diagnoses/counts?fingerprints=${encodeURIComponent(fps.join(','))}`);
        if (alive) setDiagCounts(d.counts || {});
      } catch { /* ignore */ }
    })();
    return () => { alive = false; };
  }, [rep]);

  const overall = rep ? STATUS_META[rep.status] : null;
  // 域选项（中文名）：来自注册表，保证"能选的范围 = 真实存在的检查项域"
  const scopeOptions = useMemo(() => {
    const m = new Map<string, string>();
    registry.forEach((r) => m.set(r.scope, r.scope_cn || r.scope));
    return [{ value: '', label: tf('全局（所有域）') }, ...Array.from(m.entries()).map(([v, l]) => ({ value: v, label: `${l}（${v}）` }))];
  }, [registry]);
  const issueScopes = useMemo(() => Array.from(new Set((rep?.issues || []).map((i) => i.scope))).sort(), [rep]);
  const shownIssues = useMemo(
    () => (rep?.issues || []).filter((i) => (!fScope || i.scope === fScope)
      && (!fSev || i.severity === fSev) && (!fKind || i.kind === fKind)),
    [rep, fScope, fSev, fKind],
  );
  const lastAuto = useMemo(() => runs.find((r) => r.trigger_by === 'auto'), [runs]);
  const regScopes = useMemo(() => Array.from(new Set(registry.map((r) => r.scope_cn || r.scope))).sort(), [registry]);
  const shownRegistry = useMemo(() => registry.filter((r) => !regScope || (r.scope_cn || r.scope) === regScope), [registry, regScope]);
  const shownLedger = useMemo(() => ledger.filter((r) => !ledgerStatus || r.status === ledgerStatus), [ledger, ledgerStatus]);

  // ===== 列定义 =====
  // 类型 → 中文（原始 kind 放 tooltip，避免"英文 + 截断"看不懂）
  const KIND_CN: Record<string, string> = {
    collision_walk_disabled: '不开放行走（已决策）', collision_walk_bad: '碰撞行走不达标',
    collision_product_missing: '碰撞产物缺失', collision_product_empty: '碰撞产物为空',
    collision_size_mismatch: '碰撞体积不一致', collision_product_unverifiable: '碰撞产物无法核对',
    lod_tmp_large: 'LOD 中间件偏大', lod_index_missing: 'LOD 索引缺失', lod_index_empty: 'LOD 索引为空',
    lod_index_unreadable: 'LOD 索引损坏', lod_chunks_missing: 'LOD 分块缺失',
    asset_missing: '资产文件缺失', asset_empty: '资产文件为空', stream_entry_missing: '渲染入口缺失',
    sog_empty: 'SOG 为空', sog_meta_empty: 'SOG 索引为空', sog_data_missing: 'SOG 数据文件缺失',
    zombie_record: '僵尸任务记录', terminal_unwritten: '终态未写', invisible_build: '隐形建造',
    orphan_task: '孤儿任务记录（源模型已删）', orphan_outputs: '无主产物目录（可隔离）',
    models_orphan: 'models 无引用文件/目录', models_placeholder: 'models 占位/截断文件',
    lod_staging_orphan: 'LOD 暂存残留', models_backup: 'models 备份/任务源（保留）',
    thumbnail_missing: '缺海报（审核通过）',
    stale_status: '状态长时间未更新', port_down: '端口未监听', disk_low: '磁盘不足',
    viewer_asset_missing: 'viewer 脚本缺失', router_import_missing: '路由未导入',
    tsc_error: '前端类型错误', tsc_timeout: '类型检查超时', dependency_missing: '依赖缺失',
    path_not_writable: '目录不可写', checker_error: '检查器异常', cannot_verify: '无法核对',
    db_missing: '数据源缺失', db_unreachable: '数据源不可达',
    auto_never_run: '自动巡检未运行', auto_stale: '自动巡检停摆',
    plugin_contract_violation: '插件契约违规', plugin_load_error: '插件加载失败',
    // 运行时自证 / 事件类（新增 kind 必须有中文，否则表格里是一串英文，可读性差）
    runtime_error: '运行时异常', backend_unclean_exit: '后端非正常退出', backend_started_recently: '后端刚启动',
    log_too_large: '日志过大', frontend_runtime_error: '前端运行时异常', event_channel: '采集通道',
  };
  const kindLabel = (k: string) => KIND_CN[k] || String(k || '').replace(/_/g, ' ');
  // 生命周期只在"已入库台账"的数据上才有值；预览态全是 —，默认不显示该列
  const hasLifecycle = useMemo(() => (rep?.issues || []).some((i) => !!i.lifecycle), [rep]);

  const issueColumns: UnifiedTableColumn<Issue>[] = [
    {
      title: tf('级别'), dataIndex: 'severity', key: 'severity', width: 132, fixed: 'left',
      render: (s: string, r: Issue) => (
        <Space size={4} wrap>
          <Badge status={SEV_META[s]?.color as any} text={SEV_META[s]?.text || s} />
          {r.silenced && (
            <Tooltip title={`静默至 ${r.silence_until || '-'}${r.silence_reason ? `：${r.silence_reason}` : ''}（到期自动恢复）`}>
              <Tag color="default" style={{ margin: 0 }}>{tf('已静默')}</Tag>
            </Tooltip>
          )}
          {r.inhibited_by && (
            <Tooltip title={`根因「${kindLabel(r.inhibited_by)}」在本次巡检中已出现，本项为其派生结论，暂不计入状态色`}>
              <Tag color="blue" style={{ margin: 0 }}>{tf('已抑制')}</Tag>
            </Tooltip>
          )}
        </Space>
      ),
    },
    {
      // ★ 2026-11-10（L2）：新增「时间」列——本次观测/首次发现时间，避免"不知道什么时候出现的"
      title: tf('时间'), dataIndex: 'first_seen', key: 'time', width: 150, fixed: 'left',
      render: (v: string | undefined) => (
        <Tooltip title={v ? `首次发现 ${v}` : `本次巡检 ${rep?.ts || '-'}（尚未入库台账时显示本次时间，首次发现以台账为准）`}>
          <span style={{ fontFamily: 'ui-monospace,Consolas,monospace', fontSize: 12 }}>{v || rep?.ts || '—'}</span>
        </Tooltip>
      ),
    },
    {
      title: tf('功能模块'), dataIndex: 'module', key: 'module', width: 170,
      render: (v: string, r) => (
        <Space size={4}>
          <Tag>{r.scope_cn || r.scope}</Tag>
          {r.route
            ? <Typography.Link style={{ fontSize: 12 }} onClick={() => navigate(r.route!)} title={`直达 ${r.route}`}>{v || '—'}</Typography.Link>
            : <span style={{ fontSize: 12 }}>{v || '—'}</span>}
        </Space>
      ),
    },
    ...(hasLifecycle ? [{
      title: tf('生命周期'), dataIndex: 'lifecycle', key: 'lifecycle', width: 110,
      render: (v: Lifecycle | undefined, r: Issue) => {
        if (!v) return <Typography.Text type="secondary">—</Typography.Text>;
        const m = LC_META[v];
        return (
          <Tooltip title={`首次发现 ${r.first_seen || '-'} ｜ 累计观察 ${r.occurrences ?? 1} 次`}>
            <Tag color={m.color}>{m.text}{r.occurrences && r.occurrences > 1 ? ` ×${r.occurrences}` : ''}</Tag>
          </Tooltip>
        );
      },
    } as UnifiedTableColumn<Issue>] : []),
    {
      title: tf('类型'), dataIndex: 'kind', key: 'kind', width: 156, ellipsis: true,
      render: (k: string) => (
        <Tooltip title={`${k}（点击按此类型筛选）`}>
          <Typography.Text
            style={{ fontSize: 12, cursor: 'pointer', color: fKind === k ? '#1677ff' : undefined }}
            onClick={() => setFKind(fKind === k ? '' : k)}
          >
            {kindLabel(k)}
          </Typography.Text>
        </Tooltip>
      ),
    },
    { title: tf('对象'), dataIndex: 'subject', key: 'subject', width: 170, ellipsis: true },
    {
      title: tf('详情'), dataIndex: 'detail', key: 'detail', ellipsis: true,
      render: (v: string) => (
        <Tooltip title={v} placement="topLeft"><span style={{ fontSize: 12 }}>{v || '—'}</span></Tooltip>
      ),
    },
    {
      title: tf('操作'), key: 'ai', width: 96, fixed: 'right',
      render: (_: unknown, r: Issue) => {
        // 巡检 ↔ 智能体最小闭环：把这条问题原文带过去，模型用 health.issues 取证后给处置建议。
        // 只预填不自动发送（避免误扣额度/误操作），用户可在助手里再补充。
        const fp = `${r.check}|${r.kind}|${r.subject || ''}`;
        const ask = `平台巡检发现问题：类型 ${kindLabel(r.kind)}（${r.kind}），对象「${r.subject || '—'}」，级别 ${r.severity}。`
          + `详情：${String(r.detail || '').slice(0, 300)}`
          + `。指纹：${fp}`
          + '。请先调用 health.issues 核对该问题的现状，再给出可能原因与最小风险的处理步骤；证据不足请直说。'
          + '诊断完成后，调用 health.saveDiagnosis 把结论（摘要+建议步骤）存成诊断卡，指纹用上面这个。';
        // 三个操作收进下拉：列宽固定 96px，不再把"AI 诊断/诊断卡/静默"挤成竖排
        return (
          <Dropdown
            trigger={['click']}
            menu={{
              items: [
                { key: 'ask', label: tf('AI 诊断') },
                ...((diagCounts[fp] || 0) > 0 ? [{ key: 'diag', label: `${tf('诊断卡')}（${diagCounts[fp]}）` }] : []),
                { key: 'silence', label: tf('静默') },
              ],
              onClick: ({ key }) => {
                if (key === 'ask') navigate(`/admin/ai/assistant?ask=${encodeURIComponent(ask)}`);
                else if (key === 'diag') openDiagnoses(fp, r);
                else if (key === 'silence') { setSilenceTarget(r); setSilenceReason(''); setSilenceHours(24); }
              },
            }}
          >
            <Button size="small" type="link" style={{ padding: 0 }}>{tf('操作')}</Button>
          </Dropdown>
        );
      },
    },
  ];

  const feColumns: UnifiedTableColumn<FeErrRow>[] = [
    {
      title: tf('类型'), dataIndex: 'kind', key: 'kind', width: 130,
      render: (v: string) => {
        const cn: Record<string, string> = {
          error: '前端异常', unhandledrejection: '未捕获 Promise', resource: '资源加载失败', api: '接口 5xx/断网',
          backend: '后端 5xx/未捕获', task: '任务异常(无人 await)',
        };
        const color = v === 'backend' || v === 'error' ? 'red' : v === 'api' ? 'orange' : v === 'task' ? 'volcano' : 'blue';
        return <Tag color={color}>{cn[v] || v}</Tag>;
      },
    },
    {
      title: tf('来源'), dataIndex: 'source', key: 'source', width: 84,
      render: (v: string) => <Tag color={v === 'backend' ? 'geekblue' : 'default'}>{v === 'backend' ? tf('后端') : tf('前端')}</Tag>,
    },
    { title: tf('次数'), dataIndex: 'count', key: 'count', width: 70, sorter: (a, b) => a.count - b.count },
    { title: tf('页面'), dataIndex: 'route', key: 'route', width: 220, ellipsis: true },
    {
      title: tf('消息'), dataIndex: 'message', key: 'message', ellipsis: true,
      render: (v: string) => (
        <Tooltip title={v} placement="topLeft"><span style={{ fontSize: 12 }}>{v || '—'}</span></Tooltip>
      ),
    },
    { title: tf('最近发生'), dataIndex: 'last_seen', key: 'last_seen', width: 160 },
    {
      title: tf('状态'), dataIndex: 'status', key: 'status', width: 90,
      render: (v: string) => (
        <Tag color={v === 'open' ? 'red' : v === 'resolved' ? 'green' : 'default'}>
          {v === 'open' ? '未处理' : v === 'resolved' ? '已解决' : '已静默'}
        </Tag>
      ),
    },
    {
      title: tf('操作'), key: 'ops', width: 150,
      render: (_: unknown, r: FeErrRow) => (
        <Space size={4}>
          {r.status !== 'resolved' && (
            <Typography.Link style={{ fontSize: 12 }} onClick={() => setFeErrorStatus(r.fingerprint, 'resolved')}>
              {tf('标记已解决')}
            </Typography.Link>
          )}
          {r.status !== 'silenced' && (
            <Typography.Link style={{ fontSize: 12 }} onClick={() => setFeErrorStatus(r.fingerprint, 'silenced')}>
              {tf('静默')}
            </Typography.Link>
          )}
          {r.status !== 'open' && (
            <Typography.Link style={{ fontSize: 12 }} onClick={() => setFeErrorStatus(r.fingerprint, 'open')}>
              {tf('重新打开')}
            </Typography.Link>
          )}
        </Space>
      ),
    },
  ];

  const historyColumns: UnifiedTableColumn<RunRow>[] = [
    { title: tf('时间'), dataIndex: 'ts', key: 'ts', width: 170, fixed: 'left' },
    {
      title: tf('触发'), dataIndex: 'trigger_by', key: 'trigger_by', width: 92,
      render: (v: string) => <Tag color={v === 'auto' ? 'blue' : v === 'cli' ? 'default' : 'green'}>{TRIGGER_CN[v] || v}</Tag>,
    },
    {
      title: tf('状态'), dataIndex: 'status', key: 'status', width: 96,
      render: (v: string) => { const m = STATUS_META[v] || STATUS_META.green; return <Badge status={m.badge} text={m.text.split(' · ')[1] || v} />; },
    },
    { title: tf('高'), dataIndex: 'high', key: 'high', width: 56, render: (v: number) => <span style={{ color: v ? '#cf1322' : undefined, fontWeight: v ? 600 : undefined }}>{v}</span> },
    { title: tf('中'), dataIndex: 'medium', key: 'medium', width: 56, render: (v: number) => <span style={{ color: v ? '#d46b08' : undefined }}>{v}</span> },
    { title: tf('低'), dataIndex: 'low', key: 'low', width: 56 },
    { title: tf('耗时(ms)'), dataIndex: 'duration_ms', key: 'duration_ms', width: 100 },
    { title: tf('覆盖域'), dataIndex: 'scopes', key: 'scopes', ellipsis: true, render: (v: string[]) => (v || []).map((s) => <Tag key={s}>{s}</Tag>) },
    {
      title: tf('操作'), key: 'op', width: 84, fixed: 'right',
      render: (_: unknown, r: RunRow) => <Button size="small" type="link" icon={<EyeOutlined />} onClick={() => openRunDetail(r.id)}>{tf('详情')}</Button>,
    },
  ];

  const registryColumns: UnifiedTableColumn<RegistryRow>[] = [
    { title: tf('域'), dataIndex: 'scope_cn', key: 'scope_cn', width: 110, fixed: 'left', render: (v: string, r) => <Tag>{v || r.scope}</Tag> },
    { title: tf('功能模块'), dataIndex: 'module', key: 'module', width: 140 },
    { title: tf('检查项'), dataIndex: 'name', key: 'name', width: 190 },
    {
      title: tf('最近耗时'), key: 'ms', width: 100, align: 'right' as const,
      render: (_: unknown, r: RegistryRow) => {
        const ms = rep?.timings?.[r.name];
        if (ms == null) return <Typography.Text type="secondary">—</Typography.Text>;
        const color = ms >= 2000 ? '#cf1322' : ms >= 500 ? '#d46b08' : '#52c41a';
        return <span style={{ color }}>{ms} ms</span>;
      },
    },
    { title: tf('说明（查什么·为什么）'), dataIndex: 'description', key: 'description', width: 300, ellipsis: true },
    { title: tf('安全边界（不做什么）'), dataIndex: 'boundary', key: 'boundary', width: 300, ellipsis: true },
    {
      title: tf('默认级别'), dataIndex: 'default_severity', key: 'default_severity', width: 92,
      render: (s: string) => <Badge status={SEV_META[s]?.color as any} text={SEV_META[s]?.text || s} />,
    },
  ];

  const ledgerColumns: UnifiedTableColumn<LedgerRow>[] = [
    {
      title: tf('状态'), dataIndex: 'status', key: 'status', width: 90, fixed: 'left',
      render: (v: Lifecycle) => <Badge status={v === 'new' ? 'error' : v === 'ongoing' ? 'warning' : 'success'} text={LC_META[v]?.text || v} />,
    },
    { title: tf('功能模块'), dataIndex: 'check_name', key: 'check_name', width: 190 },
    { title: tf('类型'), dataIndex: 'kind', key: 'kind', width: 150, ellipsis: true },
    { title: tf('对象'), dataIndex: 'subject', key: 'subject', width: 160, ellipsis: true },
    {
      title: tf('级别'), dataIndex: 'severity', key: 'severity', width: 80,
      render: (s: string) => <Badge status={SEV_META[s]?.color as any} text={SEV_META[s]?.text || s} />,
    },
    { title: tf('详情'), dataIndex: 'detail', key: 'detail', ellipsis: true },
    { title: tf('首次发现'), dataIndex: 'first_seen', key: 'first_seen', width: 160 },
    { title: tf('最近观察'), dataIndex: 'last_seen', key: 'last_seen', width: 160 },
    { title: tf('观察次数'), dataIndex: 'occurrences', key: 'occurrences', width: 90, sorter: (a, b) => a.occurrences - b.occurrences },
  ];

  const manualActions = (
    <Space wrap>
      <Tooltip title={tf('巡检范围：全局=所有域；选具体域=只针对该功能模块（局部巡检）')}>
        <Select size="small" style={{ width: 168 }} value={runScope} onChange={setRunScope}
          options={scopeOptions} suffixIcon={<FilterOutlined />} />
      </Tooltip>
      <Tooltip title={tf('全量扫描：含源码全树扫描（路由遮蔽/接口契约/漏 await）与 tsc 类型检查，耗时数秒~十几秒。默认关闭，仅在需要时手动开启。')}>
        <Space size={4}>
          <span style={{ fontSize: 12, color: '#8c8c8c' }}>{tf('全量扫描')}</span>
          <Switch size="small" checked={fullScan} onChange={setFullScan} />
        </Space>
      </Tooltip>
      <Dropdown
        trigger={['click']}
        menu={{
          items: [
            { key: 'silence', label: `${tf('静默规则')}${silences.active.length ? `（${silences.active.length} 条生效）` : ''}` },
            { key: 'auto', label: `${tf('自动巡检')}${settings.enabled ? `（每 ${settings.interval_min} 分钟）` : tf('（未启用）')}` },
            { key: 'notify', label: `${tf('告警通知')}${notify.enabled && notify.channels.length ? `（${notify.channels.length} 渠道）` : tf('（未启用）')}` },
          ],
          onClick: ({ key }) => {
            if (key === 'silence') { setCfgDrawer('silence'); loadSilences(); }
            else if (key === 'auto') setCfgDrawer('auto');
            else setCfgDrawer('notify');
          },
        }}
      >
        <Button icon={<SettingOutlined />}>{tf('配置')}</Button>
      </Dropdown>
      <Button type="primary" icon={<PlayCircleOutlined />} loading={running} onClick={() => runChecks()}>{tf('运行巡检')}</Button>
      <Button icon={<ReloadOutlined />} onClick={() => { runChecks(); loadRegistry(); loadHistory(); loadSettings(); }}>{tf('刷新')}</Button>
    </Space>
  );

  const issuesToolbar = (
    <Space wrap>
      <FilterOutlined style={{ color: '#8c8c8c' }} />
      <Select allowClear size="small" style={{ minWidth: 130 }} placeholder={tf('全部域')}
        value={fScope || undefined} onChange={(v) => setFScope(v || '')}
        options={issueScopes.map((s) => ({ label: s, value: s }))} />
      <Select allowClear size="small" style={{ minWidth: 110 }} placeholder={tf('全部级别')}
        value={fSev || undefined} onChange={(v) => setFSev(v || '')}
        options={[{ label: tf('高'), value: 'high' }, { label: tf('中'), value: 'medium' }, { label: tf('低'), value: 'low' }]} />
      {fKind && <Tag closable color="blue" onClose={() => setFKind('')} style={{ margin: 0 }}>{tf('类型')}：{kindLabel(fKind)}</Tag>}
      {(fScope || fSev || fKind) && <Button size="small" type="link" onClick={() => { setFScope(''); setFSev(''); setFKind(''); }}>{tf('清除筛选')}</Button>}
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>显示 {shownIssues.length}/{rep?.issues.length || 0}</Typography.Text>
    </Space>
  );

  const registryToolbar = (
    <Space wrap>
      <FilterOutlined style={{ color: '#8c8c8c' }} />
      <Select allowClear size="small" style={{ minWidth: 140 }} placeholder={tf('全部域')}
        value={regScope || undefined} onChange={(v) => setRegScope(v || '')}
        options={regScopes.map((s) => ({ label: s, value: s }))} />
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        共 {shownRegistry.length}/{registry.length} 个检查项
      </Typography.Text>
    </Space>
  );

  const ledgerToolbar = (
    <Space wrap>
      <FilterOutlined style={{ color: '#8c8c8c' }} />
      <Select allowClear size="small" style={{ minWidth: 130 }} placeholder={tf('全部状态')}
        value={ledgerStatus || undefined} onChange={(v) => setLedgerStatus(v || '')}
        options={[{ label: tf('新'), value: 'new' }, { label: tf('持续'), value: 'ongoing' }, { label: tf('已恢复'), value: 'resolved' }, { label: tf('待复核'), value: 'unverified' }]} />
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        新 {ledgerCounts.new} · 持续 {ledgerCounts.ongoing} · 已恢复 {ledgerCounts.resolved} · 待复核 {ledgerCounts.unverified ?? 0}（全量/深度类本轮未跑，不算未处理）
      </Typography.Text>
    </Space>
  );

  const historyToolbar = (
    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
      共 {runs.length} 次巡检记录 · 手动/自动/命令行共用同一套检查器 · 触发方与红黄绿状态可点表头排序
    </Typography.Text>
  );

  const selfSid = (() => { try { return sessionStorage.getItem('page-session-id') || ''; } catch { return ''; } })();
  const sessionColumns = [
    {
      title: tf('类型'), dataIndex: 'kind', key: 'kind', width: 150,
      render: (k: string, r: SessionRow) => (k === 'probe'
        ? <Tooltip title={r.reason || '自动化探针'}><Tag color="purple">{tf('探针')}</Tag></Tooltip>
        : <Tag color="green">{r.session_id === selfSid ? tf('你（当前）') : tf('人工浏览器')}</Tag>),
    },
    { title: tf('页面'), dataIndex: 'route', key: 'route', ellipsis: true },
    { title: tf('用户'), dataIndex: 'user', key: 'user', width: 120 },
    { title: tf('最近心跳'), dataIndex: 'last_seen', key: 'seen', width: 160 },
    {
      title: tf('JS 堆'), dataIndex: 'heap_mb', key: 'heap', width: 100, align: 'right' as const,
      render: (v?: number | null) => (v != null ? `${v} MB` : '—'),
    },
    { title: tf('可见性'), dataIndex: 'visibility', key: 'vis', width: 90, render: (v?: string) => v || '—' },
    {
      title: tf('识别依据'), dataIndex: 'reason', key: 'reason', ellipsis: true,
      render: (v?: string, r?: SessionRow) => (r?.kind === 'probe' ? (v || 'UA 兜底判定') : tf('普通浏览器')),
    },
  ];

  const tabItems = [
    {
      key: 'issues', label: <Space><TableOutlined />{tf('本次问题')}</Space>,
      children: (
        <UnifiedTable<Issue>
          storageKey="platform_health_issues" columns={issueColumns} dataSource={shownIssues}
          rowKey={(r) => `${r.scope}-${r.kind}-${r.subject || ''}-${r.check}`}
          toolbar={issuesToolbar} scroll={{ x: 1320 }} pagination={{ pageSize: 10 }}
          emptyText={running && !rep ? <Empty description={tf('巡检中…')} /> : <Empty description={rep?.issues.length ? tf('无匹配筛选的问题') : tf('没有发现问题（健康）')} />}
        />
      ),
    },
    {
      key: 'ledger', label: <Space><HistoryOutlined />{tf('问题台账')}</Space>,
      children: (
        <UnifiedTable<LedgerRow>
          storageKey="platform_health_ledger" columns={ledgerColumns} dataSource={shownLedger}
          rowKey="fingerprint" toolbar={ledgerToolbar}
          actions={<Button size="small" icon={<ReloadOutlined />} onClick={loadLedger}>{tf('刷新台账')}</Button>}
          scroll={{ x: 1360 }} pagination={{ pageSize: 10 }}
          emptyText={<Empty description={tf('暂无问题事件')} />}
        />
      ),
    },
    {
      key: 'frontend',
      label: (
        <Space>
          <BugOutlined />
          {tf('运行时异常')}
          {feErrorCount > 0 && (
            <Tooltip title={`${feErrorCount} 类未处理异常${fePerfCount ? `；另有 ${fePerfCount} 类慢请求（默认不混入）` : ''}`}>
              <Tag color="red" style={{ marginInlineStart: 2 }}>{feErrorCount}</Tag>
            </Tooltip>
          )}
        </Space>
      ),
      children: (
        <UnifiedTable<FeErrRow>
          storageKey="platform_health_frontend_errors" columns={feColumns} dataSource={shownFeErrors}
          rowKey="fingerprint" loading={feLoading}
          actions={
            <Space size={8}>
              <Select
                size="small" value={feStatus} style={{ width: 120 }}
                onChange={(v) => { setFeStatus(v); }}
                options={[{ value: 'open', label: tf('只看未处理') }, { value: '', label: tf('全部状态') }]}
              />
              <Tooltip title={tf('慢请求（perf）默认不混入异常列表：它不代表故障，只看趋势')}>
                <Space size={4}>
                  <Switch size="small" checked={feIncludePerf} onChange={setFeIncludePerf} />
                  <span style={{ fontSize: 12, color: '#8c8c8c' }}>{tf('含慢请求')}</span>
                </Space>
              </Tooltip>
              <Button size="small" icon={<ReloadOutlined />} onClick={loadFeErrors}>{tf('刷新')}</Button>
            </Space>
          }
          scroll={{ x: 1120 }} pagination={{ pageSize: 10 }}
          emptyText={<Empty description={tf('近期没有采集到前端异常')} />}
        />
      ),
    },
    {
      key: 'sessions',
      label: (
        <Space>
          <TeamOutlined />
          {tf('在线会话')}
          <Tooltip title={tf('人工浏览器（你）与自动化探针分开计数；探针不计入崩溃/内存告警')}>
            <Tag color={sessions.probe ? 'purple' : 'default'} style={{ marginInlineStart: 2 }}>
              {sessions.human} / {sessions.probe}
            </Tag>
          </Tooltip>
        </Space>
      ),
      children: (
        <UnifiedTable<SessionRow>
          storageKey="platform_health_sessions" columns={sessionColumns}
          dataSource={sessions.items} rowKey="session_id" loading={sessLoading}
          actions={<Button size="small" icon={<ReloadOutlined />} onClick={() => void loadSessions()}>{tf('刷新会话')}</Button>}
          scroll={{ x: 1080 }} pagination={{ pageSize: 10 }}
          emptyText={<Empty description={tf('近 30 分钟没有在线会话')} />}
        />
      ),
    },
    {
      key: 'history', label: <Space><HistoryOutlined />{tf('运行历史')}</Space>,
      children: (
        <UnifiedTable<RunRow>
          storageKey="platform_health_history" columns={historyColumns} dataSource={runs} rowKey="id"
          toolbar={historyToolbar}
          actions={<Button size="small" icon={<ReloadOutlined />} onClick={loadHistory}>{tf('刷新历史')}</Button>}
          scroll={{ x: 1180 }} pagination={{ pageSize: 10 }} emptyText={<Empty description={tf('暂无历史运行记录')} />}
        />
      ),
    },
    {
      key: 'registry', label: <Space><ThunderboltOutlined />{tf('检查项清单')}</Space>,
      children: (
        <UnifiedTable<RegistryRow>
          storageKey="platform_health_registry" columns={registryColumns} dataSource={shownRegistry}
          rowKey="name" toolbar={registryToolbar} scroll={{ x: 1180 }} pagination={false} />
      ),
    },
  ];

  const tabContent = useMemo(
    () => Object.fromEntries(tabItems.map((t) => [t.key, t.children])),
    [tabItems],
  );

  return (
    <div style={{ padding: '0 8px 8px' }}>
      <Card size="small" styles={{ body: { paddingTop: 0, paddingBottom: 6 } }}>
        {err && <Alert type="error" showIcon closable message={err} style={{ marginBottom: 10 }} onClose={() => setErr('')} />}

        {/* 页签置顶：右侧空档放操作（范围/全量/运行/刷新），把纵向空间让给下方列表 */}
        <Tabs
          activeKey={activeTab}
          onChange={setActiveTab}
          items={tabItems.map((t) => ({ key: t.key, label: t.label }))}
          tabBarExtraContent={{ right: manualActions }}
        />

        {/* 状态行：只保留"现在怎么样"；配置入口收右端，调度器/上次自动/跳过项收进 tooltip */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '0 0 6px', flexWrap: 'wrap' }}>
          {rep ? (
            <>
              <Badge status={overall?.badge} text={<b style={{ fontSize: 13 }}>{overall?.text}</b>} />
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {rep.ts.slice(5, 16)} · {TRIGGER_CN[rep.trigger] || rep.trigger} · {runScope ? `${rep.checks_run.length} 项` : tf('全局')}
                {rep.runtime?.uptime_s ? ` · ${tf('后端运行')} ${fmtUptime(rep.runtime.uptime_s)}（#${rep.runtime.boot_count ?? 1}）` : ''}{' · '}
              </Typography.Text>
              <Typography.Text style={{ fontSize: 12 }}>
                <b>{rep.counts.total}</b> {tf('问题')}
                <span style={{ color: '#cf1322' }}> · {tf('高')}{rep.counts.high}</span>
                <span style={{ color: '#d46b08' }}> · {tf('中')}{rep.counts.medium}</span>
                <span style={{ color: '#389e0d' }}> · {tf('低')}{rep.counts.low}</span>
                <span style={{ color: '#8c8c8c' }}> · {rep.duration_ms}ms</span>
              </Typography.Text>
              {typeof rep.stale_age_s === 'number' && rep.stale_age_s >= 10 && (
                <Tag color="orange" style={{ margin: 0 }}>{rep.stale_age_s}s {tf('前数据·刷新中')}</Tag>
              )}
              <StatusTrend runs={runs} />
            </>
          ) : running ? (
            <Skeleton active paragraph={{ rows: 1 }} title={false} style={{ width: 280 }} />
          ) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={err ? tf('加载失败，请点「刷新」') : tf('尚未运行')} />}

        </div>

        {tabContent[activeTab]}
      </Card>

      {/* ===== 配置抽屉：自动巡检（替代原折叠行） ===== */}
      <Drawer
        title={<Space><ThunderboltOutlined />{tf('自动巡检配置')}</Space>}
        width={520} open={cfgDrawer === 'auto'} onClose={() => setCfgDrawer('')} destroyOnHidden
      >
        <Row gutter={[16, 16]} align="middle">
          <Col span={24}>
            <Space size={6}>
              <Switch checked={settings.enabled} onChange={(v) => saveSettings({ enabled: v })} />
              <span>{tf('启用自动巡检')}</span>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>{tf('开启后由后端调度器按间隔自动巡检')}</Typography.Text>
            </Space>
          </Col>
          <Col span={12}>
            <Space size={6}><span>{tf('间隔')}</span>
              <Select size="small" style={{ width: 120 }} disabled={!settings.enabled} value={settings.interval_min}
                onChange={(v) => saveSettings({ interval_min: Number(v) })}
                options={[5, 10, 15, 30, 60, 120, 360].map((m) => ({ label: `${m} ${tf('分钟')}`, value: m }))} />
            </Space>
          </Col>
          <Col span={12}>
            <Space size={6}><span style={{ color: '#8c8c8c' }}>{tf('范围')}</span>
              <Select size="small" style={{ width: 200 }} disabled={!settings.enabled} value={settings.scope || ''}
                onChange={(v) => saveSettings({ scope: v })} options={scopeOptions} />
            </Space>
          </Col>
          <Col span={24}>
            <div style={{ color: '#8c8c8c', fontSize: 12, marginBottom: 6 }}>{tf('禁用检查项（自动不执行，手动仍可全量跑）：')}</div>
            <Select size="small" mode="multiple" allowClear style={{ width: '100%' }} placeholder={tf('选择要排除的检查项')}
              value={settings.disabled_checks} onChange={(v) => saveSettings({ disabled_checks: v })}
              options={registry.map((r) => ({ label: `${r.name}（${r.scope_cn || r.scope}）`, value: r.name }))} />
          </Col>
          <Col span={24}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {tf('上次自动巡检：')}{lastAuto ? `${lastAuto.ts}（${lastAuto.status === 'green' ? tf('绿') : lastAuto.status === 'yellow' ? tf('黄') : tf('红')} · ${lastAuto.total} ${tf('问题')}）` : tf('（尚无自动运行记录）')}
            </Typography.Text>
          </Col>
        </Row>
      </Drawer>

      {/* ===== 配置抽屉：告警通知（替代原折叠行） ===== */}
      <Drawer
        title={<Space><BellOutlined />{tf('告警通知配置')}</Space>}
        width={560} open={cfgDrawer === 'notify'} onClose={() => setCfgDrawer('')} destroyOnHidden
      >
        <Row gutter={[16, 16]} align="middle">
          <Col span={24}>
            <Space size={6}>
              <Switch checked={notify.enabled} onChange={(v) => saveNotify({ enabled: v })} />
              <span>{tf('启用告警')}</span>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>{tf('仅健康跃迁/恢复时推送 · 连续 N 次不健康才告警')}</Typography.Text>
            </Space>
          </Col>
          <Col span={12}>
            <Space size={6}><span style={{ color: '#8c8c8c' }}>{tf('连续')}</span>
              <Select size="small" style={{ width: 90 }} value={notify.flap_threshold}
                onChange={(v) => saveNotify({ flap_threshold: Number(v) })}
                options={[1, 2, 3, 4, 5].map((n) => ({ label: `${n} ${tf('次')}`, value: n }))} />
              <span>{tf('次不健康才告警')}</span>
            </Space>
          </Col>
          <Col span={12}>
            <Space size={6}><Switch size="small" checked={notify.notify_recovery} onChange={(v) => saveNotify({ notify_recovery: v })} /><span>{tf('恢复时通知')}</span></Space>
          </Col>
          <Col span={24}>
            {(notify.channels || []).map((ch, idx) => (
              <Space key={idx} style={{ display: 'flex', marginBottom: 6 }} wrap>
                <Select size="small" style={{ width: 130 }} value={ch.type} options={NOTIFY_TYPES}
                  onChange={(v) => { const arr = [...notify.channels]; arr[idx] = { ...arr[idx], type: v }; setNotify({ ...notify, channels: arr }); }} />
                <Input size="small" style={{ width: 300 }} placeholder="webhook url（https://...）" value={ch.url}
                  onChange={(e) => { const arr = [...notify.channels]; arr[idx] = { ...arr[idx], url: e.target.value }; setNotify({ ...notify, channels: arr }); }} />
                <Button size="small" danger icon={<DeleteOutlined />}
                  onClick={() => { const arr = notify.channels.filter((_, i) => i !== idx); setNotify({ ...notify, channels: arr }); saveNotify({ channels: arr }); }} />
              </Space>
            ))}
            <Space wrap>
              <Button size="small" icon={<PlusOutlined />}
                onClick={() => setNotify({ ...notify, channels: [...(notify.channels || []), { type: 'wecom', url: '' }] })}>{tf('添加渠道')}</Button>
              <Button size="small" icon={<SendOutlined />} loading={notifyTesting}
                disabled={!notify.channels?.length} onClick={testNotify}>{tf('测试发送')}</Button>
              <Button size="small" type="primary" loading={notifySaving}
                onClick={() => saveNotify({ channels: notify.channels, enabled: notify.enabled, flap_threshold: notify.flap_threshold, notify_recovery: notify.notify_recovery })}>{tf('保存渠道')}</Button>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>{tf('填群机器人的完整 Webhook 地址')}</Typography.Text>
            </Space>
            {notifyTestResult && (
              <Alert style={{ marginTop: 8 }} type={notifyTestResult.success ? 'success' : 'error'} showIcon
                message={notifyTestResult.message}
                description={notifyTestResult.results?.length ? (
                  <ul style={{ paddingLeft: 16, margin: 0 }}>
                    {notifyTestResult.results.map((r, i) => <li key={i} style={{ fontSize: 12 }}>{r.name || r.type}：{r.ok ? '✅ ok' : `❌ ${r.msg}`}</li>)}
                  </ul>
                ) : undefined} />
            )}
          </Col>
        </Row>
      </Drawer>

      <Drawer
        title={detailRun ? `巡检详情 · run#${detailRun.id}` : '巡检详情'}
        width={760} open={detailOpen} onClose={() => setDetailOpen(false)}
        destroyOnHidden
      >
        {!detailRun ? <Empty description={detailLoading ? '加载中…' : '无数据'} /> : (
          <>
            <Descriptions size="small" column={2} bordered
              items={[
                { key: 'ts', label: tf('时间'), children: detailRun.ts },
                { key: 'trig', label: tf('触发'), children: TRIGGER_CN[detailRun.trigger_by] || detailRun.trigger_by },
                { key: 'status', label: tf('状态'), children: STATUS_META[detailRun.status]?.text || detailRun.status },
                { key: 'dur', label: tf('耗时(ms)'), children: detailRun.duration_ms },
                { key: 'cnt', label: tf('问题（高/中/低）'), children: `${detailRun.total}（${detailRun.high}/${detailRun.medium}/${detailRun.low}）` },
              ]}
            />
            <Divider style={{ margin: '14px 0 8px' }}>问题清单（{detailRun.issues?.length || 0}）</Divider>
            {(detailRun.issues || []).length === 0 ? <Empty description={tf('本次无问题')} /> : (
              <div style={{ maxHeight: 'calc(100vh - 340px)', overflow: 'auto' }}>
                {detailRun.issues.map((i, idx) => (
                  <div key={`${i.check}-${i.kind}-${i.subject || ''}-${idx}`}
                    style={{ padding: '8px 0', borderBottom: '1px solid #f0f0f0' }}>
                    <Space wrap size={6}>
                      <Badge status={SEV_META[i.severity]?.color as any} text={SEV_META[i.severity]?.text || i.severity} />
                      <Tag>{i.scope_cn || i.scope}</Tag>
                      <Typography.Text strong>{i.kind}</Typography.Text>
                      <Typography.Text type="secondary">{i.check}</Typography.Text>
                      {i.subject && <Tag color="blue">{i.subject}</Tag>}
                    </Space>
                    <div style={{ fontSize: 12, color: '#595959', marginTop: 4, lineHeight: 1.6 }}>{i.detail}</div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </Drawer>

      {/* ===== 静默规则（带到期，自动恢复） ===== */}
      <Drawer
        title={<Space><FilterOutlined />{tf('静默规则')}</Space>}
        width={560} open={cfgDrawer === 'silence'}
        onClose={() => setCfgDrawer('')} destroyOnHidden
      >
        <Alert
          type="info" showIcon style={{ marginBottom: 12 }}
          message={tf('静默只降噪，不隐藏问题')}
          description={tf('被静默的问题仍会出现在「本次问题」里（带「已静默」标签），但不计入状态色、不触发告警；到期自动恢复，所有建立/解除/到期都留痕。最长 30 天，不支持永久静默。')}
        />
        <Divider style={{ margin: '8px 0' }}>生效中（{silences.active.length}）</Divider>
        {silences.active.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={tf('暂无生效规则')} />
        ) : silences.active.map((r) => (
          <div key={r.id} style={{ padding: '8px 0', borderBottom: '1px solid #f0f0f0' }}>
            <Space size={6} wrap>
              <Tag color="purple">{r.target_type}</Tag>
              <Typography.Text strong>{r.target}</Typography.Text>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {tf('到期')} {r.expires_at}
              </Typography.Text>
              <Button size="small" type="link" onClick={() => revokeSilence(r.id)}>{tf('解除')}</Button>
            </Space>
            <div style={{ fontSize: 12, color: '#8c8c8c', marginTop: 2 }}>
              {r.reason || '—'} · {r.created_by || '-'} · {r.created_at}
            </div>
          </div>
        ))}
        <Divider style={{ margin: '12px 0 8px' }}>最近结束（{silences.history.filter((h) => h.revoked_at).length}）</Divider>
        {silences.history.filter((h) => h.revoked_at).slice(0, 20).map((r) => (
          <div key={`h-${r.id}`} style={{ fontSize: 12, color: '#8c8c8c', padding: '4px 0' }}>
            <Tag color={r.ended_reason === 'expired' ? 'default' : 'orange'}>
              {r.ended_reason === 'expired' ? tf('到期恢复') : tf('手动解除')}
            </Tag>
            {r.target_type}:{r.target} · {r.revoked_at}
          </div>
        ))}
      </Drawer>

      {/* ===== 新建静默（行内「静默」入口） ===== */}
      <Modal
        title={tf('静默这个问题类型？')}
        open={!!silenceTarget}
        onCancel={() => setSilenceTarget(null)}
        onOk={submitSilence}
        okText={tf('静默')}
        confirmLoading={silenceBusy}
        destroyOnHidden
      >
        {silenceTarget && (
          <div style={{ fontSize: 13, lineHeight: 1.8 }}>
            <div>
              <Tag>{silenceTarget.scope_cn || silenceTarget.scope}</Tag>
              <Typography.Text strong>{kindLabel(silenceTarget.kind)}</Typography.Text>
              <Typography.Text type="secondary">（{silenceTarget.kind}）</Typography.Text>
            </div>
            <div style={{ color: '#8c8c8c', fontSize: 12 }}>
              {tf('按「问题类型」静默：同类问题全部生效（不是只静默这一条）。问题仍会列出，只是不计状态色/不告警。')}
            </div>
            <div style={{ marginTop: 10 }}>
              <Space size={8}>
                <span>{tf('静默时长')}</span>
                <Select
                  size="small" value={silenceHours} style={{ width: 130 }}
                  onChange={(v) => setSilenceHours(Number(v))}
                  options={[1, 6, 24, 72, 168, 720].map((h) => ({ value: h, label: h >= 24 ? `${h / 24} ${tf('天')}` : `${h} ${tf('小时')}` }))}
                />
              </Space>
            </div>
            <Input
              style={{ marginTop: 10 }} value={silenceReason} onChange={(e) => setSilenceReason(e.target.value)}
              placeholder={tf('理由（会记入规则历史，例如：已决策不开放行走 / 已知历史产物待重建）')}
              maxLength={120}
            />
          </div>
        )}
      </Modal>

      {/* ===== 诊断卡（AI 结论留存） ===== */}
      <Drawer
        title={<Space><HistoryOutlined />{tf('诊断卡')} · {diagTitle}</Space>}
        width={620} open={diagOpen} onClose={() => setDiagOpen(false)} destroyOnHidden
      >
        <div style={{ fontSize: 11, fontFamily: 'ui-monospace,Consolas,monospace', color: '#8c8c8c', marginBottom: 8, wordBreak: 'break-all' }}>
          {diagFp}
        </div>
        {diagLoading ? <Skeleton active paragraph={{ rows: 3 }} /> : diagItems.length === 0 ? (
          <Empty description={tf('该问题还没有诊断卡（在 AI 助手里诊断后可保存）')} />
        ) : diagItems.map((c: any) => (
          <div key={c.id} style={{ borderBottom: '1px solid #f0f0f0', padding: '10px 0' }}>
            <Space size={6} wrap>
              <Tag color="purple">{c.source === 'ai' ? 'AI' : tf('手动')}</Tag>
              <Tag color={c.confidence === 'high' ? 'green' : c.confidence === 'low' ? 'default' : 'blue'}>{c.confidence}</Tag>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {c.created_at} · {c.created_by || '-'}{c.model ? ` · ${c.model}` : ''}
              </Typography.Text>
            </Space>
            <div style={{ marginTop: 6, fontSize: 13, lineHeight: 1.75, whiteSpace: 'pre-wrap' }}>{c.summary}</div>
            {c.root_cause && (
              <div style={{ fontSize: 12, color: '#8c8c8c', marginTop: 4 }}>{tf('可能原因：')}{c.root_cause}</div>
            )}
            {(c.actions || []).length > 0 && (
              <ol style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12, lineHeight: 1.8 }}>
                {(c.actions as string[]).map((a, i) => <li key={i}>{a}</li>)}
              </ol>
            )}
          </div>
        ))}
      </Drawer>
    </div>
  );
};

/** 近 N 次巡检状态趋势（红/黄/绿点，最新在右）：一眼看出"是在变好还是变坏"。 */
const StatusTrend: React.FC<{ runs: RunRow[] }> = ({ runs }) => {
  const recent = useMemo(() => [...runs].slice(0, 20).reverse(), [runs]);
  if (recent.length < 2) return null;
  const dot = (s: string) => (s === 'red' ? '#cf1322' : s === 'yellow' ? '#d46b08' : '#389e0d');
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>近 {recent.length} 次趋势：</Typography.Text>
      <Space size={4}>
        {recent.map((r) => (
          <Tooltip key={r.id} title={`${r.ts} · ${TRIGGER_CN[r.trigger_by] || r.trigger_by} · ${r.mode === 'fix' ? '自修' : '只读'} · 高${r.high}/中${r.medium}/低${r.low}`}>
            <span style={{ display: 'inline-block', width: 12, height: 12, borderRadius: '50%', background: dot(r.status) }} />
          </Tooltip>
        ))}
      </Space>
    </div>
  );
};

export default PlatformHealthPage;
