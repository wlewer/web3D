/**
 * 平台健康巡检（后台自动化 · 手自一体）
 *
 * 数据源（唯一真源 backend/app/services/platform_health.py，与 CLI/调度器共用）：
 *   GET  /api/v1/system/health/registry        注册项（说明/边界/默认级别/可修/修复器）
 *   GET  /api/v1/system/health/checks          只读巡检（deep=true 含 tsc）
 *   POST /api/v1/system/health/fix             安全自修（confirm + dry_run）
 *   GET  /api/v1/system/health/history         运行历史（后台列表记录）
 *   GET  /api/v1/system/health/audit           AUTO-MODE.md 审计尾部
 *   GET/POST /api/v1/system/health/settings    手自一体配置
 *
 * 规范遵循（对齐后台既有页面）：
 *   · 列表统一用 UnifiedTable（列设置/排序/列宽持久化；操作列 fixed:right；scroll.x 数值）；
 *   · message 走 @/shared/message 全局实例；危险操作用 Popconfirm 二次确认；
 *   · 状态色对齐 Elasticsearch/K8s 绿黄红语义，列表默认「级别优先」（后端已排序）；
 *   · 布局自适应：不写死整页高度，窄屏由 antd Row/Col + 表格横向滚动兜底。
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert, Badge, Button, Card, Col, Empty, Popconfirm, Row, Select, Space, Switch, Tag, Tabs, Tooltip, Typography,
} from 'antd';
import {
  ApiOutlined, AuditOutlined, MedicineBoxOutlined, PlayCircleOutlined, QuestionCircleOutlined,
  ReloadOutlined, ThunderboltOutlined, ToolOutlined, HistoryOutlined, TableOutlined, FilterOutlined,
} from '@ant-design/icons';
import UnifiedTable, { type UnifiedTableColumn } from '@/admin/components/UnifiedTable';
import { message } from '@/shared/message';

const API_BASE = '/api/v1';

async function apiFetch<T>(url: string, options?: RequestInit): Promise<T> {
  const token = localStorage.getItem('access_token');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${API_BASE}${url}`, { ...options, headers });
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try { const body = await res.json(); if (body?.detail) detail = body.detail; } catch { /* ignore */ }
    throw new Error(detail);
  }
  return res.json() as Promise<T>;
}

type Sev = 'high' | 'medium' | 'low';
interface Issue {
  check: string; scope: string; kind: string; severity: Sev; severity_rank: number;
  subject?: string; detail?: string; action?: string; fixable?: boolean;
}
interface Counts { total: number; high: number; medium: number; low: number }
interface Report {
  ts: string; mode: string; trigger: string; deep: boolean; checks_run: string[];
  issues: Issue[]; counts: Counts; status: 'green' | 'yellow' | 'red'; healthy: boolean;
  fixed_count: number; duration_ms: number; audit_lines: string[]; run_id?: number | null;
}
interface RunRow {
  id: number; ts: string; trigger_by: string; mode: string; deep: number;
  status: 'green' | 'yellow' | 'red'; total: number; high: number; medium: number;
  low: number; fixed: number; duration_ms: number; scopes: string[];
}
interface RegistryRow {
  name: string; scope: string; title: string; fixable: boolean; only_deep: boolean;
  default_severity: Sev; description: string; boundary: string; fixer?: string | null;
}
interface HealthSettings {
  enabled: boolean; auto_fix: boolean; interval_min: number; deep: boolean;
  disabled_checks: string[]; updated_at?: string; scheduler_running?: boolean;
}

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

const PlatformHealthPage: React.FC = () => {
  const [deep, setDeep] = useState(false);
  const [running, setRunning] = useState(false);
  const [applying, setApplying] = useState(false);
  const [rep, setRep] = useState<Report | null>(null);
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [registry, setRegistry] = useState<RegistryRow[]>([]);
  const [audit, setAudit] = useState<string[]>([]);
  const [settings, setSettings] = useState<HealthSettings>({
    enabled: false, auto_fix: false, interval_min: 30, deep: false, disabled_checks: [],
  });
  const [err, setErr] = useState('');
  const [activeTab, setActiveTab] = useState('issues');
  const [fScope, setFScope] = useState<string>('');
  const [fSev, setFSev] = useState<string>('');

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

  const runChecks = useCallback(async () => {
    setRunning(true); setErr('');
    try {
      const d = await apiFetch<Report>(`/system/health/checks?deep=${deep ? 'true' : 'false'}`);
      setRep(d); await Promise.all([loadAudit(), loadHistory()]);
      message.success(d.healthy ? '巡检完成：无高危问题' : `巡检完成：${d.counts.high} 个高危问题`);
    } catch (e: any) { setErr(e?.message || '巡检失败'); } finally { setRunning(false); }
  }, [deep, loadAudit, loadHistory]);

  const fix = useCallback(async (dryRun: boolean) => {
    setApplying(true); setErr('');
    try {
      const d = await apiFetch<Report>('/system/health/fix', {
        method: 'POST', body: JSON.stringify({ confirm: true, dry_run: dryRun, deep }),
      });
      if (d.issues) setRep(d);
      await Promise.all([loadAudit(), loadHistory()]);
      message.success(dryRun ? '预演完成（未做任何修改）' : `自修完成：处理 ${d.fixed_count ?? 0} 项`);
    } catch (e: any) { setErr(e?.message || '执行失败'); } finally { setApplying(false); }
  }, [deep, loadAudit, loadHistory]);

  const saveSettings = useCallback(async (patch: Partial<HealthSettings>) => {
    try {
      const st = await apiFetch<HealthSettings>('/system/health/settings', {
        method: 'POST', body: JSON.stringify(patch),
      });
      setSettings((prev) => ({ ...prev, ...st }));
      message.success('自动巡检配置已保存');
    } catch (e: any) { message.error(`保存失败：${e?.message || e}`); }
  }, []);

  useEffect(() => {
    loadRegistry(); loadHistory(); loadAudit(); loadSettings(); runChecks();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const overall = rep ? STATUS_META[rep.status] : null;
  const scopes = useMemo(
    () => Array.from(new Set((rep?.issues || []).map((i) => i.scope))).sort(),
    [rep],
  );
  const shownIssues = useMemo(
    () => (rep?.issues || []).filter((i) => (!fScope || i.scope === fScope) && (!fSev || i.severity === fSev)),
    [rep, fScope, fSev],
  );

  // ===== 列定义 =====
  const issueColumns: UnifiedTableColumn<Issue>[] = [
    {
      title: '级别', dataIndex: 'severity', key: 'severity', width: 84, fixed: 'left',
      render: (s: string) => <Badge status={SEV_META[s]?.color as any} text={SEV_META[s]?.text || s} />,
    },
    { title: '域', dataIndex: 'scope', key: 'scope', width: 96, render: (v: string) => <Tag>{v}</Tag> },
    { title: '类型', dataIndex: 'kind', key: 'kind', width: 170, ellipsis: true },
    { title: '对象', dataIndex: 'subject', key: 'subject', width: 180, ellipsis: true },
    { title: '详情', dataIndex: 'detail', key: 'detail', ellipsis: true },
    {
      title: '处理', dataIndex: 'action', key: 'action', width: 220, fixed: 'right',
      render: (v?: string) => (v ? <Typography.Text type="success">{v}</Typography.Text>
        : <Typography.Text type="secondary">—</Typography.Text>),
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
    { title: '已修', dataIndex: 'fixed', key: 'fixed', width: 64 },
    { title: '耗时(ms)', dataIndex: 'duration_ms', key: 'duration_ms', width: 100 },
    { title: '覆盖域', dataIndex: 'scopes', key: 'scopes', ellipsis: true, render: (v: string[]) => (v || []).map((s) => <Tag key={s}>{s}</Tag>) },
  ];

  const registryColumns: UnifiedTableColumn<RegistryRow>[] = [
    { title: '域', dataIndex: 'scope', key: 'scope', width: 100, fixed: 'left', render: (v: string) => <Tag>{v}</Tag> },
    { title: '检查项', dataIndex: 'name', key: 'name', width: 200 },
    { title: '说明（查什么·为什么）', dataIndex: 'description', key: 'description', width: 320, ellipsis: true },
    { title: '安全边界（不做什么）', dataIndex: 'boundary', key: 'boundary', width: 320, ellipsis: true },
    {
      title: '默认级别', dataIndex: 'default_severity', key: 'default_severity', width: 92,
      render: (s: string) => <Badge status={SEV_META[s]?.color as any} text={SEV_META[s]?.text || s} />,
    },
    { title: '可自修', dataIndex: 'fixable', key: 'fixable', width: 80, render: (v: boolean) => (v ? <Tag color="green">是</Tag> : '—') },
    { title: '修复器', dataIndex: 'fixer', key: 'fixer', width: 170, render: (v?: string) => v || '—' },
    { title: '深度项', dataIndex: 'only_deep', key: 'only_deep', width: 80, fixed: 'right', render: (v: boolean) => (v ? <Tag color="purple">是</Tag> : '—') },
  ];

  const manualActions = (
    <Space wrap>
      <Tooltip title="勾选后追加前端 tsc 类型检查等慢项（约 1~2 分钟）">
        <Space size={4}>
          <span style={{ fontSize: 12, color: '#8c8c8c' }}>深度</span>
          <Switch size="small" checked={deep} onChange={setDeep} />
        </Space>
      </Tooltip>
      <Button type="primary" icon={<PlayCircleOutlined />} loading={running} onClick={runChecks}>运行巡检</Button>
      <Button icon={<ApiOutlined />} loading={applying} onClick={() => fix(true)}>预演自修</Button>
      <Popconfirm
        title="执行安全自修？"
        description="仅处理三类：僵尸记录标失联 / 终态补写 completed / 服务掉线拉起。有建造进程时服务类自动跳过。"
        okText="确定执行" cancelText="取消" onConfirm={() => fix(false)}
      >
        <Button danger icon={<ToolOutlined />} loading={applying}>执行自修</Button>
      </Popconfirm>
      <Button icon={<ReloadOutlined />} onClick={() => { runChecks(); loadRegistry(); loadHistory(); loadSettings(); }}>刷新</Button>
    </Space>
  );

  const issuesToolbar = (
    <Space wrap>
      <FilterOutlined style={{ color: '#8c8c8c' }} />
      <Select
        allowClear size="small" style={{ minWidth: 130 }} placeholder="全部域"
        value={fScope || undefined} onChange={(v) => setFScope(v || '')}
        options={scopes.map((s) => ({ label: s, value: s }))}
      />
      <Select
        allowClear size="small" style={{ minWidth: 110 }} placeholder="全部级别"
        value={fSev || undefined} onChange={(v) => setFSev(v || '')}
        options={[{ label: '高', value: 'high' }, { label: '中', value: 'medium' }, { label: '低', value: 'low' }]}
      />
      {(fScope || fSev) && (
        <Button size="small" type="link" onClick={() => { setFScope(''); setFSev(''); }}>清除筛选</Button>
      )}
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        显示 {shownIssues.length}/{rep?.issues.length || 0}（级别优先：高→中→低）
      </Typography.Text>
    </Space>
  );

  const tabItems = [
    {
      key: 'issues', label: <Space><TableOutlined />本次问题</Space>,
      children: (
        <UnifiedTable<Issue>
          storageKey="platform_health_issues"
          columns={issueColumns}
          dataSource={shownIssues}
          rowKey={(r) => `${r.scope}-${r.kind}-${r.subject || ''}-${r.check}`}
          toolbar={issuesToolbar}
          scroll={{ x: 1120 }}
          pagination={{ pageSize: 10 }}
          emptyText={<Empty description={rep?.issues.length ? '无匹配筛选的问题' : '没有发现问题（健康）'} />}
        />
      ),
    },
    {
      key: 'history', label: <Space><HistoryOutlined />运行历史</Space>,
      children: (
        <UnifiedTable<RunRow>
          storageKey="platform_health_history"
          columns={historyColumns}
          dataSource={runs}
          rowKey="id"
          actions={<Button size="small" icon={<ReloadOutlined />} onClick={loadHistory}>刷新历史</Button>}
          scroll={{ x: 1180 }}
          pagination={{ pageSize: 10 }}
          emptyText={<Empty description="暂无历史运行记录" />}
        />
      ),
    },
    {
      key: 'registry', label: <Space><ThunderboltOutlined />检查项注册表（插件化）</Space>,
      children: (
        <>
          <UnifiedTable<RegistryRow>
            storageKey="platform_health_registry"
            columns={registryColumns}
            dataSource={registry}
            rowKey="name"
            scroll={{ x: 1320 }}
            pagination={false}
          />
          <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: 8, marginBottom: 0 }}>
            任何模块只要 <code>from app.services.platform_health import register_check</code> 并注册，
            即自动纳入巡检 / 自愈 / 审计 / 本表——项目功能、界面组件、插件共用同一套标准，无需改页面或路由。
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
    <div style={{ padding: 16 }}>
      {/* 状态总览 + 手动操作 */}
      <Card
        size="small" style={{ marginBottom: 12 }}
        title={<Space><MedicineBoxOutlined />平台健康巡检（后台自动化 · 手自一体）</Space>}
        extra={manualActions}
      >
        {err && <Alert type="error" showIcon closable message={err} style={{ marginBottom: 12 }} onClose={() => setErr('')} />}
        {rep ? (
          <Row gutter={[12, 12]} align="middle">
            <Col xs={24} md={10}>
              <Space size={12}>
                <Badge status={overall?.badge} text={<b style={{ fontSize: 15 }}>{overall?.text}</b>} />
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {rep.ts} · {rep.mode === 'fix' ? '自修' : '只读'} · {TRIGGER_CN[rep.trigger] || rep.trigger} · {rep.checks_run.length} 项 · run#{rep.run_id ?? '-'}
                </Typography.Text>
              </Space>
            </Col>
            <Col xs={24} md={14}>
              <Space size={16} wrap>
                <Metric label="问题总数" value={rep.counts.total} />
                <Metric label="高（红）" value={rep.counts.high} color="#cf1322" />
                <Metric label="中（黄）" value={rep.counts.medium} color="#d46b08" />
                <Metric label="低（绿）" value={rep.counts.low} color="#389e0d" />
                <Metric label="已修" value={rep.fixed_count} color="#1677ff" />
                <Metric label="耗时(ms)" value={rep.duration_ms} />
              </Space>
            </Col>
          </Row>
        ) : <Empty description="尚未运行" />}
      </Card>

      {/* 手自一体配置 */}
      <Card
        size="small" style={{ marginBottom: 12 }}
        title={<Space><ThunderboltOutlined />自动巡检（手自一体 · 根据开关触发）
          <Tooltip title="默认关闭；开启后由后端调度器按间隔自动巡检。自动修复仅覆盖平台已定义的『三类安全自修』，且存在建造进程时服务类修复自动跳过，绝不打断正在跑的 LOD/碰撞。">
            <QuestionCircleOutlined style={{ color: '#8c8c8c' }} />
          </Tooltip>
        </Space>}
        extra={<Tag color={settings.scheduler_running ? 'green' : 'default'}>调度器 {settings.scheduler_running ? '运行中' : '未运行'}</Tag>}
      >
        <Row gutter={[16, 12]} align="middle">
          <Col xs={12} md={6}>
            <Space><Switch checked={settings.enabled} onChange={(v) => saveSettings({ enabled: v })} /><span>启用自动巡检</span></Space>
          </Col>
          <Col xs={12} md={6}>
            <Space><Switch checked={settings.auto_fix} disabled={!settings.enabled} onChange={(v) => saveSettings({ auto_fix: v })} /><span>自动执行安全自修</span></Space>
          </Col>
          <Col xs={12} md={6}>
            <Space>
              <span>间隔</span>
              <Select
                style={{ width: 120 }} disabled={!settings.enabled}
                value={settings.interval_min}
                onChange={(v) => saveSettings({ interval_min: Number(v) })}
                options={[5, 10, 15, 30, 60, 120, 360].map((m) => ({ label: `${m} 分钟`, value: m }))}
              />
            </Space>
          </Col>
          <Col xs={12} md={6}>
            <Space><Switch size="small" checked={settings.deep} disabled={!settings.enabled} onChange={(v) => saveSettings({ deep: v })} /><span>自动含深度检查</span></Space>
          </Col>
          <Col xs={24}>
            <Space align="start" wrap>
              <span style={{ color: '#8c8c8c' }}>禁用项（自动巡检不执行，手动仍可全量跑）：</span>
              <Select
                mode="multiple" allowClear style={{ minWidth: 420 }} placeholder="选择要禁用的检查项"
                value={settings.disabled_checks}
                onChange={(v) => saveSettings({ disabled_checks: v })}
                options={registry.map((r) => ({ label: `${r.name}（${r.scope}）`, value: r.name }))}
              />
            </Space>
          </Col>
        </Row>
      </Card>

      {/* 列表区：统一 UnifiedTable */}
      <Card size="small">
        <Tabs activeKey={activeTab} onChange={setActiveTab} items={tabItems} destroyInactiveTabPane={false} />
      </Card>
    </div>
  );
};

const Metric: React.FC<{ label: string; value: React.ReactNode; color?: string }> = ({ label, value, color }) => (
  <div style={{ minWidth: 72 }}>
    <div style={{ fontSize: 20, fontWeight: 600, lineHeight: 1.2, color: color || 'inherit' }}>{value}</div>
    <div style={{ fontSize: 12, color: '#8c8c8c' }}>{label}</div>
  </div>
);

export default PlatformHealthPage;
