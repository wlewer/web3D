/**
 * 平台健康巡检（后台自动化 · 手自一体）
 *
 * 数据源（唯一真源 backend/app/services/platform_health.py，与 CLI/调度器共用）：
 *   GET  /api/v1/system/health/registry        注册项（说明/边界/默认级别/可修/修复器/模块）
 *   GET  /api/v1/system/health/checks          只读巡检（deep / scope / kinds 支持"全局·局部·定向"）
 *   POST /api/v1/system/health/fix             安全自修（confirm + dry_run）
 *   GET  /api/v1/system/health/history         运行历史（后台列表记录）
 *   GET  /api/v1/system/health/audit           AUTO-MODE.md 审计尾部
 *   GET/POST /api/v1/system/health/settings    手自一体配置（含自动范围 scope）
 *
 * 规范：列表统一 UnifiedTable；message 走 @/shared/message；危险操作 Popconfirm；
 *       状态色对齐 ES/K8s 绿黄红；列表级别优先；布局自适应。
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert, Badge, Button, Card, Col, Descriptions, Divider, Drawer, Empty, Input, Popconfirm, Popover, Row, Select, Space, Switch, Tag, Tabs, Tooltip, Typography,
} from 'antd';
import {
  ApiOutlined, AppstoreOutlined, AuditOutlined, BellOutlined, DeleteOutlined, EyeOutlined, MedicineBoxOutlined, PlayCircleOutlined, PlusOutlined, QuestionCircleOutlined,
  ReloadOutlined, SendOutlined, ThunderboltOutlined, ToolOutlined, HistoryOutlined, TableOutlined, FilterOutlined,
} from '@ant-design/icons';
import UnifiedTable, { type UnifiedTableColumn } from '@/admin/components/UnifiedTable';
import axiosInstance from '@/admin/core/providers/axios';
import { message } from '@/shared/message';
import { useNavigate } from 'react-router-dom';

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
  lifecycle_summary?: { new: number; ongoing: number; resolved: number };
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
interface PluginCheck {
  name: string; title: string; scope_cn: string; module: string; fixable: boolean;
  only_deep: boolean; default_severity: Sev; route?: string; contract_errors: string[];
}
interface PluginGroup {
  plugin: string; module_path: string; builtin: boolean; checks: PluginCheck[];
}
interface PluginsResp {
  counts: { checks: number; plugin_modules: number; violations: number; load_errors: number };
  plugins: PluginGroup[];
  load_errors: { module: string; error: string }[];
  template: string; howto: string;
}
interface HealthSettings {
  enabled: boolean; auto_fix: boolean; interval_min: number; deep: boolean;
  scope: string; disabled_checks: string[]; updated_at?: string; scheduler_running?: boolean;
}
interface NotifyChannel { type: string; url: string; name?: string }
interface NotifyConfig {
  enabled: boolean; channels: NotifyChannel[]; flap_threshold: number;
  notify_recovery: boolean; updated_at?: string;
}
const NOTIFY_TYPES = [
  { value: 'wecom', label: '企业微信' }, { value: 'dingtalk', label: '钉钉' },
  { value: 'feishu', label: '飞书' }, { value: 'slack', label: 'Slack' },
  { value: 'generic', label: '自定义 Webhook' },
];

const SEV_META: Record<string, { color: string; text: string }> = {
  high: { color: 'error', text: '高' },
  medium: { color: 'warning', text: '中' },
  low: { color: 'processing', text: '低' },
};
const STATUS_META: Record<string, { badge: 'success' | 'warning' | 'error'; text: string; alert: 'success' | 'warning' | 'error' }> = {
  green: { badge: 'success', text: '绿 · 健康', alert: 'success' },
  yellow: { badge: 'warning', text: '黄 · 降级', alert: 'warning' },
  red: { badge: 'error', text: '红 · 高危', alert: 'error' },
};
const TRIGGER_CN: Record<string, string> = { manual: '手动', auto: '自动', cli: '命令行' };
const LC_META: Record<string, { color: string; text: string }> = {
  new: { color: 'red', text: '新' },
  ongoing: { color: 'orange', text: '持续' },
  resolved: { color: 'green', text: '已恢复' },
};

const PlatformHealthPage: React.FC = () => {
  const navigate = useNavigate();
  const [deep, setDeep] = useState(false);
  const [runScope, setRunScope] = useState('');          // 手动巡检范围：''=全局
  const [running, setRunning] = useState(false);
  const [applying, setApplying] = useState(false);
  const [rep, setRep] = useState<Report | null>(null);
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [ledger, setLedger] = useState<LedgerRow[]>([]);
  const [plugins, setPlugins] = useState<PluginsResp | null>(null);
  const [ledgerCounts, setLedgerCounts] = useState<{ new: number; ongoing: number; resolved: number }>({ new: 0, ongoing: 0, resolved: 0 });
  const [registry, setRegistry] = useState<RegistryRow[]>([]);
  const [audit, setAudit] = useState<string[]>([]);
  const [settings, setSettings] = useState<HealthSettings>({
    enabled: false, auto_fix: false, interval_min: 30, deep: false, scope: '', disabled_checks: [],
  });
  const [err, setErr] = useState('');
  const [activeTab, setActiveTab] = useState('issues');
  const [fScope, setFScope] = useState('');
  const [fSev, setFSev] = useState('');
  const [regScope, setRegScope] = useState('');          // 注册表：按域筛选
  const [ledgerStatus, setLedgerStatus] = useState('');  // 台账：按状态筛选
  const [detailOpen, setDetailOpen] = useState(false);   // 运行历史·详情抽屉
  const [detailRun, setDetailRun] = useState<RunDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [notify, setNotify] = useState<NotifyConfig>({ enabled: false, channels: [], flap_threshold: 1, notify_recovery: true });
  const [notifySaving, setNotifySaving] = useState(false);
  const [notifyTesting, setNotifyTesting] = useState(false);
  const [notifyTestResult, setNotifyTestResult] = useState<{ success: boolean; message: string; results: { type: string; name?: string; ok: boolean; msg: string }[] } | null>(null);

  const loadRegistry = useCallback(async () => {
    try { const d = await apiFetch<{ checks: RegistryRow[] }>('/system/health/registry'); setRegistry(d.checks || []); }
    catch (e: any) { message.warning(`注册表读取失败：${e?.message || e}`); }
  }, []);
  const loadHistory = useCallback(async () => {
    try { const d = await apiFetch<{ runs: RunRow[] }>('/system/health/history?limit=100'); setRuns(d.runs || []); } catch { /* ignore */ }
  }, []);
  const loadAudit = useCallback(async () => {
    try { const d = await apiFetch<{ lines: string[] }>('/system/health/audit?lines=80'); setAudit(d.lines || []); } catch { /* ignore */ }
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
  const loadPlugins = useCallback(async () => {
    try { setPlugins(await apiFetch<PluginsResp>('/system/health/plugins')); } catch { /* ignore */ }
  }, []);
  const openRunDetail = useCallback(async (id: number) => {
    setDetailOpen(true); setDetailLoading(true); setDetailRun(null);
    try { setDetailRun(await apiFetch<RunDetail>(`/system/health/history/${id}`)); }
    catch (e: any) { message.error(`详情读取失败：${e?.message || e}`); }
    finally { setDetailLoading(false); }
  }, []);

  const runChecks = useCallback(async (opts?: { kinds?: string[]; persist?: boolean }) => {
    setRunning(true); setErr('');
    try {
      const parts = [`deep=${deep ? 'true' : 'false'}`];
      if (runScope) parts.push(`scope=${encodeURIComponent(runScope)}`);
      if (opts?.kinds?.length) parts.push(`kinds=${encodeURIComponent(opts.kinds.join(','))}`);
      // 页面打开时只是"预览当前状态"，不写运行历史/台账（避免每开一次页面多一条记录）；显式运行才记录。
      if (opts?.persist === false) parts.push('persist=false');
      const d = await apiFetch<Report>(`/system/health/checks?${parts.join('&')}`);
      setRep(d); await Promise.all([loadAudit(), loadHistory(), loadLedger()]);
      message.success(d.healthy ? '巡检完成：无高危问题' : `巡检完成：${d.counts.high} 个高危问题`);
    } catch (e: any) { setErr(e?.message || '巡检失败'); } finally { setRunning(false); }
  }, [deep, runScope, loadAudit, loadHistory, loadLedger]);

  const fix = useCallback(async (dryRun: boolean) => {
    setApplying(true); setErr('');
    try {
      const d = await apiFetch<Report>('/system/health/fix', {
        method: 'POST', body: JSON.stringify({ confirm: true, dry_run: dryRun, deep }),
      });
      if (d.issues) setRep(d);
      await Promise.all([loadAudit(), loadHistory(), loadLedger()]);
      const fr = d.fix_report || { attempted: 0, verified: 0, unverified: 0 };
      if (dryRun) {
        message.success(`预演完成：将处理 ${fr.attempted} 项（未做任何修改）`);
      } else if (fr.unverified > 0) {
        message.warning(`自修完成：确认修复 ${fr.verified} 项，${fr.unverified} 项未确认（需人工排查）`);
      } else {
        message.success(`自修完成：确认修复 ${fr.verified} 项（均已复核生效）`);
      }
    } catch (e: any) { setErr(e?.message || '执行失败'); } finally { setApplying(false); }
  }, [deep, loadAudit, loadHistory, loadLedger]);

  const saveSettings = useCallback(async (patch: Partial<HealthSettings>) => {
    try {
      const st = await apiFetch<HealthSettings>('/system/health/settings', {
        method: 'POST', body: JSON.stringify(patch),
      });
      setSettings((prev) => ({ ...prev, ...st }));
      message.success('自动巡检配置已保存');
    } catch (e: any) { message.error(`保存失败：${e?.message || e}`); }
  }, []);

  const loadNotify = useCallback(async () => {
    try { setNotify(await apiFetch<NotifyConfig>('/system/health/notify')); } catch { /* ignore */ }
  }, []);
  const saveNotify = useCallback(async (patch: Partial<NotifyConfig>) => {
    setNotifySaving(true);
    try {
      const st = await apiFetch<NotifyConfig>('/system/health/notify', { method: 'POST', body: JSON.stringify(patch) });
      setNotify(st); message.success('告警通知配置已保存');
    } catch (e: any) { message.error(`保存失败：${e?.message || e}`); } finally { setNotifySaving(false); }
  }, []);
  const testNotify = useCallback(async () => {
    setNotifyTesting(true); setNotifyTestResult(null);
    try {
      const d = await apiFetch<{ success: boolean; message: string; results: any[] }>('/system/health/notify/test', { method: 'POST' });
      setNotifyTestResult(d);
      if (d.success) message.success('测试已发送，请查看目标群');
      else message.warning(d.message || '发送失败');
    } catch (e: any) { message.error(`测试失败：${e?.message || e}`); } finally { setNotifyTesting(false); }
  }, []);

  useEffect(() => {
    loadRegistry(); loadHistory(); loadAudit(); loadSettings(); loadLedger(); loadPlugins(); loadNotify();
    runChecks({ persist: false });   // 打开页面=预览当前状态，不写历史/台账（显式运行才记录）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const overall = rep ? STATUS_META[rep.status] : null;
  // 域选项（中文名）：来自注册表，保证"能选的范围 = 真实存在的检查项域"
  const scopeOptions = useMemo(() => {
    const m = new Map<string, string>();
    registry.forEach((r) => m.set(r.scope, r.scope_cn || r.scope));
    return [{ value: '', label: '全局（所有域）' }, ...Array.from(m.entries()).map(([v, l]) => ({ value: v, label: `${l}（${v}）` }))];
  }, [registry]);
  const issueScopes = useMemo(() => Array.from(new Set((rep?.issues || []).map((i) => i.scope))).sort(), [rep]);
  const shownIssues = useMemo(
    () => (rep?.issues || []).filter((i) => (!fScope || i.scope === fScope) && (!fSev || i.severity === fSev)),
    [rep, fScope, fSev],
  );
  const lastAuto = useMemo(() => runs.find((r) => r.trigger_by === 'auto'), [runs]);
  const regScopes = useMemo(() => Array.from(new Set(registry.map((r) => r.scope_cn || r.scope))).sort(), [registry]);
  const shownRegistry = useMemo(() => registry.filter((r) => !regScope || (r.scope_cn || r.scope) === regScope), [registry, regScope]);
  const shownLedger = useMemo(() => ledger.filter((r) => !ledgerStatus || r.status === ledgerStatus), [ledger, ledgerStatus]);
  const pluginRows = useMemo(() => (plugins?.plugins || []).map((g) => ({
    key: g.plugin, plugin: g.plugin, builtin: g.builtin, count: g.checks.length,
    checks: g.checks.map((c) => c.name),
    violations: g.checks.reduce((a, c) => a + (c.contract_errors?.length || 0), 0),
  })), [plugins]);

  // ===== 列定义 =====
  const issueColumns: UnifiedTableColumn<Issue>[] = [
    {
      title: '级别', dataIndex: 'severity', key: 'severity', width: 84, fixed: 'left',
      render: (s: string) => <Badge status={SEV_META[s]?.color as any} text={SEV_META[s]?.text || s} />,
    },
    {
      title: '功能模块', dataIndex: 'module', key: 'module', width: 170,
      render: (v: string, r) => (
        <Space size={4}>
          <Tag>{r.scope_cn || r.scope}</Tag>
          {r.route
            ? <Typography.Link style={{ fontSize: 12 }} onClick={() => navigate(r.route!)} title={`直达 ${r.route}`}>{v || '—'}</Typography.Link>
            : <span style={{ fontSize: 12 }}>{v || '—'}</span>}
        </Space>
      ),
    },
    {
      title: '生命周期', dataIndex: 'lifecycle', key: 'lifecycle', width: 120,
      render: (v: Lifecycle | undefined, r) => {
        if (!v) return <Typography.Text type="secondary">—</Typography.Text>;
        const m = LC_META[v];
        return (
          <Tooltip title={`首次发现 ${r.first_seen || '-'} ｜ 累计观察 ${r.occurrences ?? 1} 次`}>
            <Tag color={m.color}>{m.text}{r.occurrences && r.occurrences > 1 ? ` ×${r.occurrences}` : ''}</Tag>
          </Tooltip>
        );
      },
    },
    { title: '类型', dataIndex: 'kind', key: 'kind', width: 160, ellipsis: true },
    { title: '对象', dataIndex: 'subject', key: 'subject', width: 170, ellipsis: true },
    { title: '详情', dataIndex: 'detail', key: 'detail', ellipsis: true },
    {
      title: '处理', dataIndex: 'action', key: 'action', width: 240, fixed: 'right',
      render: (v: string | undefined, r) => {
        if (v) {
          if (r.fix_verified === true) return <Typography.Text type="success">✅ 已修复并复核：{v}</Typography.Text>;
          if (r.fix_verified === false) return <Typography.Text type="danger">⚠ 修复未确认：{v}</Typography.Text>;
          return <Typography.Text type="secondary">预演：{v}</Typography.Text>;
        }
        if (!r.fixable) return <Tag>仅报告（不可自动修）</Tag>;
        return <Tag color="orange">可自修 · 本次未触发</Tag>;
      },
    },
  ];

  const historyColumns: UnifiedTableColumn<RunRow>[] = [
    { title: '时间', dataIndex: 'ts', key: 'ts', width: 170, fixed: 'left' },
    {
      title: '触发', dataIndex: 'trigger_by', key: 'trigger_by', width: 92,
      render: (v: string) => <Tag color={v === 'auto' ? 'blue' : v === 'cli' ? 'default' : 'green'}>{TRIGGER_CN[v] || v}</Tag>,
    },
    {
      title: '模式', dataIndex: 'mode', key: 'mode', width: 88,
      render: (v: string) => <Tag color={v === 'fix' ? 'purple' : 'default'}>{v === 'fix' ? '自修' : '只读'}</Tag>,
    },
    { title: '深度', dataIndex: 'deep', key: 'deep', width: 64, render: (v: number) => (v ? '是' : '—') },
    {
      title: '状态', dataIndex: 'status', key: 'status', width: 96,
      render: (v: string) => { const m = STATUS_META[v] || STATUS_META.green; return <Badge status={m.badge} text={m.text.split(' · ')[1] || v} />; },
    },
    { title: '高', dataIndex: 'high', key: 'high', width: 56, render: (v: number) => <span style={{ color: v ? '#cf1322' : undefined, fontWeight: v ? 600 : undefined }}>{v}</span> },
    { title: '中', dataIndex: 'medium', key: 'medium', width: 56, render: (v: number) => <span style={{ color: v ? '#d46b08' : undefined }}>{v}</span> },
    { title: '低', dataIndex: 'low', key: 'low', width: 56 },
    { title: '已修', dataIndex: 'fixed', key: 'fixed', width: 64,
      render: (v: number) => <Tooltip title="仅计『复核确认生效』的修复；不含预览意图与未确认(FIX-FAIL)"><span style={{ color: v ? '#389e0d' : undefined }}>{v}</span></Tooltip> },
    { title: '耗时(ms)', dataIndex: 'duration_ms', key: 'duration_ms', width: 100 },
    { title: '覆盖域', dataIndex: 'scopes', key: 'scopes', ellipsis: true, render: (v: string[]) => (v || []).map((s) => <Tag key={s}>{s}</Tag>) },
    {
      title: '操作', key: 'op', width: 84, fixed: 'right',
      render: (_: unknown, r: RunRow) => <Button size="small" type="link" icon={<EyeOutlined />} onClick={() => openRunDetail(r.id)}>详情</Button>,
    },
  ];

  const registryColumns: UnifiedTableColumn<RegistryRow>[] = [
    { title: '域', dataIndex: 'scope_cn', key: 'scope_cn', width: 110, fixed: 'left', render: (v: string, r) => <Tag>{v || r.scope}</Tag> },
    { title: '功能模块', dataIndex: 'module', key: 'module', width: 140 },
    { title: '检查项', dataIndex: 'name', key: 'name', width: 190 },
    { title: '说明（查什么·为什么）', dataIndex: 'description', key: 'description', width: 300, ellipsis: true },
    { title: '安全边界（不做什么）', dataIndex: 'boundary', key: 'boundary', width: 300, ellipsis: true },
    {
      title: '默认级别', dataIndex: 'default_severity', key: 'default_severity', width: 92,
      render: (s: string) => <Badge status={SEV_META[s]?.color as any} text={SEV_META[s]?.text || s} />,
    },
    { title: '可自修', dataIndex: 'fixable', key: 'fixable', width: 80, render: (v: boolean) => (v ? <Tag color="green">是</Tag> : '—') },
    { title: '修复器', dataIndex: 'fixer', key: 'fixer', width: 150, render: (v?: string) => v || '—' },
    {
      title: '契约', dataIndex: 'contract_errors', key: 'contract_errors', width: 96,
      render: (errs?: string[]) => {
        if (!errs || errs.length === 0) return <Tag color="green">合规</Tag>;
        return (
          <Popover title="契约违规（点击看原因）" trigger="click" placement="left"
            content={<ul style={{ paddingLeft: 16, margin: 0 }}>{errs.map((e, i) => <li key={i} style={{ fontSize: 12 }}>{e}</li>)}</ul>}>
            <Tag color="red" style={{ cursor: 'pointer' }}>⚠ {errs.length} 条违规</Tag>
          </Popover>
        );
      },
    },
    { title: '深度项', dataIndex: 'only_deep', key: 'only_deep', width: 80, fixed: 'right', render: (v: boolean) => (v ? <Tag color="purple">是</Tag> : '—') },
  ];

  const ledgerColumns: UnifiedTableColumn<LedgerRow>[] = [
    {
      title: '状态', dataIndex: 'status', key: 'status', width: 90, fixed: 'left',
      render: (v: Lifecycle) => <Badge status={v === 'new' ? 'error' : v === 'ongoing' ? 'warning' : 'success'} text={LC_META[v]?.text || v} />,
    },
    { title: '功能模块', dataIndex: 'check_name', key: 'check_name', width: 190 },
    { title: '类型', dataIndex: 'kind', key: 'kind', width: 150, ellipsis: true },
    { title: '对象', dataIndex: 'subject', key: 'subject', width: 160, ellipsis: true },
    {
      title: '级别', dataIndex: 'severity', key: 'severity', width: 80,
      render: (s: string) => <Badge status={SEV_META[s]?.color as any} text={SEV_META[s]?.text || s} />,
    },
    { title: '详情', dataIndex: 'detail', key: 'detail', ellipsis: true },
    { title: '首次发现', dataIndex: 'first_seen', key: 'first_seen', width: 160 },
    { title: '最近观察', dataIndex: 'last_seen', key: 'last_seen', width: 160 },
    { title: '观察次数', dataIndex: 'occurrences', key: 'occurrences', width: 90, sorter: (a, b) => a.occurrences - b.occurrences },
  ];

  const pluginColumns: UnifiedTableColumn<any>[] = [
    { title: '插件模块', dataIndex: 'plugin', key: 'plugin', width: 260, fixed: 'left',
      render: (v: string, r: any) => <Space><Tag color={r.builtin ? 'blue' : 'green'}>{r.builtin ? '内置' : '插件'}</Tag>{v}</Space> },
    { title: '检查项数', dataIndex: 'count', key: 'count', width: 96 },
    { title: '包含检查项', dataIndex: 'checks', key: 'checks', ellipsis: true,
      render: (v: string[]) => (v || []).map((n) => <Tag key={n}>{n}</Tag>) },
    { title: '契约状态', dataIndex: 'violations', key: 'violations', width: 120, fixed: 'right',
      render: (v: number) => (v ? <Tag color="red">⚠ {v} 条违规</Tag> : <Tag color="green">合规</Tag>) },
  ];

  const manualActions = (
    <Space wrap>
      <Tooltip title="巡检范围：全局=所有域；选具体域=只针对该功能模块（局部巡检）">
        <Select size="small" style={{ width: 168 }} value={runScope} onChange={setRunScope}
          options={scopeOptions} suffixIcon={<FilterOutlined />} />
      </Tooltip>
      <Tooltip title="勾选后追加前端 tsc 类型检查等慢项（约 1~2 分钟）">
        <Space size={4}><span style={{ fontSize: 12, color: '#8c8c8c' }}>深度</span><Switch size="small" checked={deep} onChange={setDeep} /></Space>
      </Tooltip>
      <Button type="primary" icon={<PlayCircleOutlined />} loading={running} onClick={() => runChecks()}>运行巡检</Button>
      <Tooltip title="只跑『可自修』的检查项（僵尸/终态/服务），做定向体检">
        <Button icon={<ToolOutlined />} loading={running}
          onClick={() => runChecks({ kinds: registry.filter((r) => r.fixable).map((r) => r.name) })}>
          只跑可自修项
        </Button>
      </Tooltip>
      <Button icon={<ApiOutlined />} loading={applying} onClick={() => fix(true)}>预演自修</Button>
      <Popconfirm title="执行安全自修？"
        description="仅处理三类：僵尸记录标失联 / 终态补写 completed / 服务掉线拉起。有建造进程时服务类自动跳过。"
        okText="确定执行" cancelText="取消" onConfirm={() => fix(false)}>
        <Button danger icon={<ToolOutlined />} loading={applying}>执行自修</Button>
      </Popconfirm>
      <Button icon={<ReloadOutlined />} onClick={() => { runChecks(); loadRegistry(); loadHistory(); loadSettings(); }}>刷新</Button>
    </Space>
  );

  const issuesToolbar = (
    <Space wrap>
      <FilterOutlined style={{ color: '#8c8c8c' }} />
      <Select allowClear size="small" style={{ minWidth: 130 }} placeholder="全部域"
        value={fScope || undefined} onChange={(v) => setFScope(v || '')}
        options={issueScopes.map((s) => ({ label: s, value: s }))} />
      <Select allowClear size="small" style={{ minWidth: 110 }} placeholder="全部级别"
        value={fSev || undefined} onChange={(v) => setFSev(v || '')}
        options={[{ label: '高', value: 'high' }, { label: '中', value: 'medium' }, { label: '低', value: 'low' }]} />
      {(fScope || fSev) && <Button size="small" type="link" onClick={() => { setFScope(''); setFSev(''); }}>清除筛选</Button>}
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>显示 {shownIssues.length}/{rep?.issues.length || 0}（级别优先：高→中→低）</Typography.Text>
      <Space size={6} style={{ marginLeft: 8 }}>
        <Badge status="error" text="红=高危" /><Badge status="warning" text="黄=降级" /><Badge status="success" text="绿=健康" />
      </Space>
    </Space>
  );

  const registryToolbar = (
    <Space wrap>
      <FilterOutlined style={{ color: '#8c8c8c' }} />
      <Select allowClear size="small" style={{ minWidth: 140 }} placeholder="全部域"
        value={regScope || undefined} onChange={(v) => setRegScope(v || '')}
        options={regScopes.map((s) => ({ label: s, value: s }))} />
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        共 {shownRegistry.length}/{registry.length} 个检查项 · 可自修 {registry.filter((r) => r.fixable).length} 项 · 深度项 {registry.filter((r) => r.only_deep).length} 项
      </Typography.Text>
    </Space>
  );

  const ledgerToolbar = (
    <Space wrap>
      <FilterOutlined style={{ color: '#8c8c8c' }} />
      <Select allowClear size="small" style={{ minWidth: 130 }} placeholder="全部状态"
        value={ledgerStatus || undefined} onChange={(v) => setLedgerStatus(v || '')}
        options={[{ label: '新', value: 'new' }, { label: '持续', value: 'ongoing' }, { label: '已恢复', value: 'resolved' }]} />
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        新 {ledgerCounts.new} · 持续 {ledgerCounts.ongoing} · 已恢复 {ledgerCounts.resolved}（按问题指纹跨多次巡检归并）
      </Typography.Text>
    </Space>
  );

  const historyToolbar = (
    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
      共 {runs.length} 次巡检记录 · 手动/自动/命令行共用同一套检查器 · 触发方与红黄绿状态可点表头排序
    </Typography.Text>
  );

  const tabItems = [
    {
      key: 'issues', label: <Space><TableOutlined />本次问题</Space>,
      children: (
        <UnifiedTable<Issue>
          storageKey="platform_health_issues" columns={issueColumns} dataSource={shownIssues}
          rowKey={(r) => `${r.scope}-${r.kind}-${r.subject || ''}-${r.check}`}
          toolbar={issuesToolbar} scroll={{ x: 1320 }} pagination={{ pageSize: 10 }}
          emptyText={<Empty description={rep?.issues.length ? '无匹配筛选的问题' : '没有发现问题（健康）'} />}
        />
      ),
    },
    {
      key: 'ledger', label: <Space><HistoryOutlined />问题台账（新{ledgerCounts.new}/持续{ledgerCounts.ongoing}/已恢复{ledgerCounts.resolved}）</Space>,
      children: (
        <UnifiedTable<LedgerRow>
          storageKey="platform_health_ledger" columns={ledgerColumns} dataSource={shownLedger}
          rowKey="fingerprint" toolbar={ledgerToolbar}
          actions={<Button size="small" icon={<ReloadOutlined />} onClick={loadLedger}>刷新台账</Button>}
          scroll={{ x: 1360 }} pagination={{ pageSize: 10 }}
          emptyText={<Empty description="暂无问题事件" />}
        />
      ),
    },
    {
      key: 'history', label: <Space><HistoryOutlined />运行历史</Space>,
      children: (
        <UnifiedTable<RunRow>
          storageKey="platform_health_history" columns={historyColumns} dataSource={runs} rowKey="id"
          toolbar={historyToolbar}
          actions={<Button size="small" icon={<ReloadOutlined />} onClick={loadHistory}>刷新历史</Button>}
          scroll={{ x: 1180 }} pagination={{ pageSize: 10 }} emptyText={<Empty description="暂无历史运行记录" />}
        />
      ),
    },
    {
      key: 'registry', label: <Space><ThunderboltOutlined />检查项注册表（插件化）</Space>,
      children: (
        <>
          <UnifiedTable<RegistryRow>
            storageKey="platform_health_registry" columns={registryColumns} dataSource={shownRegistry}
            rowKey="name" toolbar={registryToolbar} scroll={{ x: 1360 }} pagination={false} />
          <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: 8, marginBottom: 0 }}>
            任何模块只要 <code>from app.services.platform_health import register_check</code> 并注册，即自动纳入巡检 / 自愈 / 审计 / 本表——项目功能、界面组件、插件共用同一套标准，无需改页面或路由。
          </Typography.Paragraph>
        </>
      ),
    },
    {
      key: 'plugins', label: <Space><AppstoreOutlined />插件市场</Space>,
      children: (
        <>
          {plugins?.load_errors?.length ? (
            <Alert type="error" showIcon style={{ marginBottom: 8 }}
              message={`${plugins.load_errors.length} 个插件导入失败（未生效，需修复）`}
              description={<ul style={{ paddingLeft: 16, margin: 0 }}>{plugins.load_errors.map((e, i) => <li key={i} style={{ fontSize: 12 }}><b>{e.module}</b>：{e.error}</li>)}</ul>} />
          ) : null}
          <Alert type="info" showIcon style={{ marginBottom: 8 }}
            message={`共 ${plugins?.counts.checks ?? 0} 个检查项 · ${plugins?.counts.plugin_modules ?? 0} 个插件模块 · 契约违规 ${plugins?.counts.violations ?? 0} · 加载失败 ${plugins?.counts.load_errors ?? 0}`}
            description={plugins?.howto} />
          <UnifiedTable<any>
            storageKey="platform_health_plugins" columns={pluginColumns} dataSource={pluginRows}
            rowKey="key" actions={<Button size="small" icon={<ReloadOutlined />} onClick={loadPlugins}>刷新插件</Button>}
            scroll={{ x: 820 }} pagination={false}
            emptyText={<Empty description="暂无插件" />}
          />
          <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: 8, marginBottom: 0 }}>
            插件模板：<code>{plugins?.template || 'backend/app/services/health_plugins/TEMPLATE.py.tpl'}</code> —— 复制改名丢进插件目录即自动发现；也可迁移到你自己的包用 <code>register_check</code> 注册。
          </Typography.Paragraph>
        </>
      ),
    },
    {
      key: 'audit', label: <Space><AuditOutlined />自动决策审计</Space>,
      children: (
        <pre style={{ maxHeight: 440, overflow: 'auto', fontSize: 12, lineHeight: 1.7, margin: 0, background: '#fafafa', padding: 12, borderRadius: 6 }}>
          {audit.length ? audit.join('\n') : '（暂无决策记录）'}
        </pre>
      ),
    },
  ];

  return (
    <div style={{ padding: 12 }}>
      <Card
        size="small"
        title={<Space><MedicineBoxOutlined />平台健康巡检（后台自动化 · 手自一体）</Space>}
        extra={manualActions}
      >
        {err && <Alert type="error" showIcon closable message={err} style={{ marginBottom: 10 }} onClose={() => setErr('')} />}

        {/* 状态总览：一行内放下 状态 + 元信息 + 指标 + 趋势，避免大片留白 */}
        {rep ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 20, flexWrap: 'wrap' }}>
            <Space size={8}>
              <Badge status={overall?.badge} text={<b style={{ fontSize: 15 }}>{overall?.text}</b>} />
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {rep.ts} · {rep.mode === 'fix' ? '自修' : '只读'} · {TRIGGER_CN[rep.trigger] || rep.trigger}
                {runScope ? ` · 范围 ${rep.checks_run.length} 项` : ' · 全局'} · run#{rep.run_id ?? '-'}
              </Typography.Text>
            </Space>
            <Space size={18} wrap>
              <Metric label="问题总数" value={rep.counts.total} />
              <Metric label="高（红）" value={rep.counts.high} color="#cf1322" />
              <Metric label="中（黄）" value={rep.counts.medium} color="#d46b08" />
              <Metric label="低（绿）" value={rep.counts.low} color="#389e0d" />
              <Metric label="已修(复核)" value={rep.fix_report?.verified ?? 0} color="#1677ff" />
              <Metric label="耗时(ms)" value={rep.duration_ms} />
            </Space>
            <StatusTrend runs={runs} />
          </div>
        ) : <Empty description={err ? '加载失败，请点击右上角「刷新」重试' : '尚未运行'} />}

        <Divider style={{ margin: '14px 0 12px' }} />

        {/* 手自一体配置：与总览同卡，消除卡片间空隙 */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
          <Space size={6}>
            <ThunderboltOutlined />
            <b>自动巡检（手自一体 · 根据开关触发）</b>
            <Tooltip title="默认关闭；开启后由后端调度器按间隔自动巡检。自动修复仅覆盖『三类安全自修』，且存在建造进程时服务类修复自动跳过，绝不打断正在跑的 LOD/碰撞。范围可全局或按域局部。">
              <QuestionCircleOutlined style={{ color: '#8c8c8c' }} />
            </Tooltip>
          </Space>
          <Tag color={settings.scheduler_running ? 'green' : 'default'}>调度器 {settings.scheduler_running ? '运行中' : '未运行'}</Tag>
        </div>
        {settings.auto_fix && !settings.enabled && (
          <Alert type="warning" showIcon style={{ marginBottom: 10 }}
            message="已勾选『自动执行安全自修』，但『启用自动巡检』未开启 —— 当前不会触发任何自动动作。" />
        )}
        <Row gutter={[16, 10]} align="middle">
          <Col xs={12} md={6}><Space size={6}><Switch checked={settings.enabled} onChange={(v) => saveSettings({ enabled: v })} /><span>启用自动巡检</span></Space></Col>
          <Col xs={12} md={6}><Space size={6}><Switch checked={settings.auto_fix} disabled={!settings.enabled} onChange={(v) => saveSettings({ auto_fix: v })} /><span>自动执行安全自修</span></Space></Col>
          <Col xs={12} md={5}>
            <Space size={6}><span>间隔</span>
              <Select size="small" style={{ width: 110 }} disabled={!settings.enabled} value={settings.interval_min}
                onChange={(v) => saveSettings({ interval_min: Number(v) })}
                options={[5, 10, 15, 30, 60, 120, 360].map((m) => ({ label: `${m} 分钟`, value: m }))} />
            </Space>
          </Col>
          <Col xs={12} md={7}><Space size={6}><Switch size="small" checked={settings.deep} disabled={!settings.enabled} onChange={(v) => saveSettings({ deep: v })} /><span>自动含深度检查</span></Space></Col>
          <Col xs={24} md={10}>
            <Space size={6}><span style={{ color: '#8c8c8c' }}>自动范围：</span>
              <Select size="small" style={{ width: 200 }} disabled={!settings.enabled} value={settings.scope || ''}
                onChange={(v) => saveSettings({ scope: v })} options={scopeOptions} />
            </Space>
          </Col>
          <Col xs={24} md={14}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              上次自动巡检：{lastAuto ? `${lastAuto.ts}（${lastAuto.status === 'green' ? '绿' : lastAuto.status === 'yellow' ? '黄' : '红'} · ${lastAuto.total} 问题）` : '（尚无自动运行记录）'}
            </Typography.Text>
          </Col>
          <Col xs={24}>
            <Space align="center" wrap size={6}>
              <span style={{ color: '#8c8c8c', fontSize: 12 }}>禁用项（自动不执行，手动仍可全量跑）：</span>
              <Select size="small" mode="multiple" allowClear style={{ minWidth: 360 }} placeholder="选择要禁用的检查项"
                value={settings.disabled_checks} onChange={(v) => saveSettings({ disabled_checks: v })}
                options={registry.map((r) => ({ label: `${r.name}（${r.scope_cn || r.scope}）`, value: r.name }))} />
            </Space>
          </Col>
        </Row>

        {/* 告警通知：检测→通知闭环（跃迁/恢复/防抖），借鉴 Uptime Kuma / Alertmanager */}
        <Divider style={{ margin: '12px 0 10px' }} />
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
          <BellOutlined />
          <b>告警通知（检测→通知闭环 · 跃迁/恢复/防抖）</b>
          <Tooltip title="借鉴 Uptime Kuma / Alertmanager：仅在健康『跃迁恶化』或『恢复』时推送；连续 N 次不健康才告警，避免抖动轰炸。默认关闭，需开启开关才生效。支持企业微信/钉钉/飞书群机器人、Slack、自定义 Webhook。">
            <QuestionCircleOutlined style={{ color: '#8c8c8c' }} />
          </Tooltip>
          <Tag color={notify.enabled && notify.channels.length ? 'green' : 'default'}>
            {notify.enabled ? (notify.channels.length ? `已启用 · ${notify.channels.length} 渠道` : '已启用·未配渠道') : '未启用'}
          </Tag>
        </div>
        <Row gutter={[16, 10]} align="middle">
          <Col xs={12} md={4}><Space size={6}><Switch checked={notify.enabled} onChange={(v) => saveNotify({ enabled: v })} /><span>启用告警</span></Space></Col>
          <Col xs={12} md={6}>
            <Space size={6}><span style={{ color: '#8c8c8c' }}>连续</span>
              <Select size="small" style={{ width: 78 }} value={notify.flap_threshold}
                onChange={(v) => saveNotify({ flap_threshold: Number(v) })}
                options={[1, 2, 3, 4, 5].map((n) => ({ label: `${n} 次`, value: n }))} />
              <span>次不健康才告警</span>
            </Space>
          </Col>
          <Col xs={12} md={5}><Space size={6}><Switch size="small" checked={notify.notify_recovery} onChange={(v) => saveNotify({ notify_recovery: v })} /><span>恢复时通知</span></Space></Col>
        </Row>
        <div style={{ marginTop: 8 }}>
          {(notify.channels || []).map((ch, idx) => (
            <Space key={idx} style={{ display: 'flex', marginBottom: 6 }} wrap>
              <Select size="small" style={{ width: 130 }} value={ch.type} options={NOTIFY_TYPES}
                onChange={(v) => { const arr = [...notify.channels]; arr[idx] = { ...arr[idx], type: v }; setNotify({ ...notify, channels: arr }); }} />
              <Input size="small" style={{ width: 380 }} placeholder="webhook url（https://...）" value={ch.url}
                onChange={(e) => { const arr = [...notify.channels]; arr[idx] = { ...arr[idx], url: e.target.value }; setNotify({ ...notify, channels: arr }); }} />
              <Button size="small" danger icon={<DeleteOutlined />}
                onClick={() => { const arr = notify.channels.filter((_, i) => i !== idx); setNotify({ ...notify, channels: arr }); saveNotify({ channels: arr }); }} />
            </Space>
          ))}
          <Space wrap>
            <Button size="small" icon={<PlusOutlined />}
              onClick={() => setNotify({ ...notify, channels: [...(notify.channels || []), { type: 'wecom', url: '' }] })}>添加渠道</Button>
            <Button size="small" icon={<SendOutlined />} loading={notifyTesting}
              disabled={!notify.channels?.length} onClick={testNotify}>测试发送</Button>
            <Button size="small" type="primary" loading={notifySaving}
              onClick={() => saveNotify({ channels: notify.channels, enabled: notify.enabled, flap_threshold: notify.flap_threshold, notify_recovery: notify.notify_recovery })}>保存渠道</Button>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>群机器人填「完整 Webhook 地址」即可</Typography.Text>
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
        </div>
      </Card>

      <Card size="small" style={{ marginTop: 8 }}>
        <Tabs activeKey={activeTab} onChange={setActiveTab} items={tabItems} />
      </Card>

      <Drawer
        title={detailRun ? `巡检详情 · run#${detailRun.id}` : '巡检详情'}
        width={760} open={detailOpen} onClose={() => setDetailOpen(false)}
        destroyOnClose
      >
        {!detailRun ? <Empty description={detailLoading ? '加载中…' : '无数据'} /> : (
          <>
            <Descriptions size="small" column={2} bordered
              items={[
                { key: 'ts', label: '时间', children: detailRun.ts },
                { key: 'trig', label: '触发', children: TRIGGER_CN[detailRun.trigger_by] || detailRun.trigger_by },
                { key: 'mode', label: '模式', children: detailRun.mode === 'fix' ? '自修' : '只读' },
                { key: 'deep', label: '深度', children: detailRun.deep ? '是' : '否' },
                { key: 'status', label: '状态', children: STATUS_META[detailRun.status]?.text || detailRun.status },
                { key: 'dur', label: '耗时(ms)', children: detailRun.duration_ms },
                { key: 'cnt', label: '问题（高/中/低）', children: `${detailRun.total}（${detailRun.high}/${detailRun.medium}/${detailRun.low}）` },
                { key: 'fix', label: '复核已修', children: detailRun.fixed },
              ]}
            />
            <Divider style={{ margin: '14px 0 8px' }}>问题清单（{detailRun.issues?.length || 0}）</Divider>
            {(detailRun.issues || []).length === 0 ? <Empty description="本次无问题" /> : (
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
                    {i.action && <div style={{ fontSize: 12, marginTop: 2, color: i.fix_verified === false ? '#cf1322' : '#389e0d' }}>{i.action}</div>}
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </Drawer>
    </div>
  );
};

const Metric: React.FC<{ label: string; value: React.ReactNode; color?: string }> = ({ label, value, color }) => (
  <div style={{ minWidth: 72 }}>
    <div style={{ fontSize: 20, fontWeight: 600, lineHeight: 1.2, color: color || 'inherit' }}>{value}</div>
    <div style={{ fontSize: 12, color: '#8c8c8c' }}>{label}</div>
  </div>
);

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
