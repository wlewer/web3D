/**
 * 平台健康巡检（后台自动化 · 手自一体）
 *
 * 数据源（唯一真源 backend/app/services/platform_health.py，与 CLI/调度器共用）：
 *   GET  /api/v1/system/health/registry  注册项清单（说明/边界/默认级别/可修）
 *   GET  /api/v1/system/health/checks    执行只读巡检（deep=true 含 tsc）
 *   POST /api/v1/system/health/fix       安全自修（confirm + dry_run）
 *   GET  /api/v1/system/health/history   运行历史（后台列表记录）
 *   GET  /api/v1/system/health/audit     AUTO-MODE.md 审计尾部
 *   GET/POST /api/v1/system/health/settings  手自一体配置
 *
 * 设计：
 *   · 状态色对齐 Elasticsearch/K8s 语义：绿=仅低或无事 / 黄=有中危 / 红=有高危；
 *     列表默认「级别优先」排序（高→中→低）。
 *   · 列表统一使用 UnifiedTable（后台唯一表格真源，列设置/排序/列宽持久化）。
 *   · 手自一体：手动「运行/预演/执行自修」；自动则由后端调度器按开关与间隔执行。
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert, App, Badge, Button, Card, Col, Empty, InputNumber, Row, Select, Space, Switch, Tag, Tabs, Typography,
} from 'antd';
import {
  ApiOutlined, AuditOutlined, MedicineBoxOutlined, PlayCircleOutlined,
  ReloadOutlined, SettingOutlined, ThunderboltOutlined, ToolOutlined, HistoryOutlined, TableOutlined,
} from '@ant-design/icons';
import UnifiedTable, { type UnifiedTableColumn } from '@/admin/components/UnifiedTable';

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
  high: { color: 'red', text: '高' },
  medium: { color: 'orange', text: '中' },
  low: { color: 'blue', text: '低' },
};
const STATUS_META: Record<string, { badge: 'success' | 'warning' | 'error'; text: string; alert: 'success' | 'warning' | 'error' }> = {
  green: { badge: 'success', text: '绿 · 健康', alert: 'success' },
  yellow: { badge: 'warning', text: '黄 · 降级', alert: 'warning' },
  red: { badge: 'error', text: '红 · 高危', alert: 'error' },
};
const TRIGGER_CN: Record<string, string> = { manual: '手动', auto: '自动', cli: '命令行' };

const PlatformHealthPage: React.FC = () => {
  const { message, modal } = App.useApp();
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

  const loadRegistry = useCallback(async () => {
    try { const d = await apiFetch<{ checks: RegistryRow[] }>('/system/health/registry'); setRegistry(d.checks || []); } catch { /* ignore */ }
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
      setRep(d); await loadAudit(); await loadHistory();
      message.success(d.healthy ? '巡检完成：无高危问题' : `巡检完成：${d.counts.high} 个高危问题`);
    } catch (e: any) { setErr(e?.message || '巡检失败'); } finally { setRunning(false); }
  }, [deep, loadAudit, loadHistory, message]);

  const fix = useCallback(async (dryRun: boolean) => {
    setApplying(true); setErr('');
    try {
      const d = await apiFetch<Report>('/system/health/fix', {
        method: 'POST', body: JSON.stringify({ confirm: true, dry_run: dryRun, deep }),
      });
      if (d.issues) setRep(d);
      await loadAudit(); await loadHistory();
      message.success(dryRun ? '预演完成（未做任何修改）' : '自修执行完成');
    } catch (e: any) { setErr(e?.message || '执行失败'); } finally { setApplying(false); }
  }, [deep, loadAudit, loadHistory, message]);

  const confirmFix = () => {
    modal.confirm({
      title: '执行安全自修？',
      content: '只会处理三类：僵尸记录标失联、终态不一致补写 completed、服务掉线拉起。'
        + '有建造进程时服务类修复会自动跳过，不会打断正在跑的 LOD/碰撞任务。',
      okText: '确定执行', cancelText: '取消', onOk: () => fix(false),
    });
  };

  const saveSettings = useCallback(async (patch: Partial<HealthSettings>) => {
    try {
      const st = await apiFetch<HealthSettings>('/system/health/settings', {
        method: 'POST', body: JSON.stringify(patch),
      });
      setSettings((prev) => ({ ...prev, ...st }));
      message.success('自动巡检配置已保存');
    } catch (e: any) { message.error(e?.message || '保存失败'); }
  }, [message]);

  useEffect(() => { loadRegistry(); loadHistory(); loadAudit(); loadSettings(); runChecks(); },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []);

  const overall = rep ? STATUS_META[rep.status] : null;

  // ===== 本次问题列（级别优先已由后端排序） =====
  const issueColumns: UnifiedTableColumn<Issue>[] = [
    {
      title: '级别', dataIndex: 'severity', key: 'severity', width: 76, fixed: 'left',
      render: (s: string) => <Tag color={SEV_META[s]?.color || 'default'}>{SEV_META[s]?.text || s}</Tag>,
    },
    { title: '域', dataIndex: 'scope', key: 'scope', width: 92, render: (v: string) => <Tag>{v}</Tag> },
    { title: '类型', dataIndex: 'kind', key: 'kind', width: 170, ellipsis: true },
    { title: '对象', dataIndex: 'subject', key: 'subject', width: 180, ellipsis: true },
    { title: '详情', dataIndex: 'detail', key: 'detail', ellipsis: true },
    {
      title: '处理', dataIndex: 'action', key: 'action', width: 220, ellipsis: true,
      render: (v?: string) => (v ? <Typography.Text type="success">{v}</Typography.Text>
        : <Typography.Text type="secondary">—</Typography.Text>),
    },
  ];

  const historyColumns: UnifiedTableColumn<RunRow>[] = [
    { title: '时间', dataIndex: 'ts', key: 'ts', width: 170 },
    {
      title: '触发', dataIndex: 'trigger_by', key: 'trigger_by', width: 90,
      render: (v: string) => <Tag color={v === 'auto' ? 'geekblue' : v === 'cli' ? 'default' : 'green'}>{TRIGGER_CN[v] || v}</Tag>,
    },
    {
      title: '模式', dataIndex: 'mode', key: 'mode', width: 90,
      render: (v: string) => <Tag color={v === 'fix' ? 'processing' : 'default'}>{v === 'fix' ? '自修' : '只读'}</Tag>,
    },
    { title: '深度', dataIndex: 'deep', key: 'deep', width: 64, render: (v: number) => (v ? '是' : '—') },
    {
      title: '状态', dataIndex: 'status', key: 'status', width: 96,
      render: (v: string) => { const m = STATUS_META[v] || STATUS_META.green; return <Badge status={m.badge} text={m.text.split(' · ')[1] || v} />; },
    },
    { title: '高', dataIndex: 'high', key: 'high', width: 56, render: (v: number) => <span style={{ color: v ? '#cf1322' : undefined }}>{v}</span> },
    { title: '中', dataIndex: 'medium', key: 'medium', width: 56, render: (v: number) => <span style={{ color: v ? '#d46b08' : undefined }}>{v}</span> },
    { title: '低', dataIndex: 'low', key: 'low', width: 56 },
    { title: '已修', dataIndex: 'fixed', key: 'fixed', width: 64 },
    { title: '耗时(ms)', dataIndex: 'duration_ms', key: 'duration_ms', width: 100 },
    {
      title: '域', dataIndex: 'scopes', key: 'scopes', ellipsis: true,
      render: (v: string[]) => (v || []).map((s) => <Tag key={s}>{s}</Tag>),
    },
  ];

  const registryColumns: UnifiedTableColumn<RegistryRow>[] = [
    { title: '域', dataIndex: 'scope', key: 'scope', width: 100, render: (v: string) => <Tag>{v}</Tag> },
    { title: '检查项', dataIndex: 'name', key: 'name', width: 180 },
    { title: '说明', dataIndex: 'description', key: 'description', ellipsis: true },
    { title: '安全边界（不做什么）', dataIndex: 'boundary', key: 'boundary', ellipsis: true, width: 260 },
    {
      title: '默认级别', dataIndex: 'default_severity', key: 'default_severity', width: 90,
      render: (s: string) => <Tag color={SEV_META[s]?.color || 'default'}>{SEV_META[s]?.text || s}</Tag>,
    },
    { title: '可自修', dataIndex: 'fixable', key: 'fixable', width: 78, render: (v: boolean) => (v ? <Tag color="green">是</Tag> : '—') },
    { title: '修复器', dataIndex: 'fixer', key: 'fixer', width: 150, render: (v?: string) => v || '—' },
    { title: '深度项', dataIndex: 'only_deep', key: 'only_deep', width: 78, render: (v: boolean) => (v ? <Tag color="purple">是</Tag> : '—') },
  ];

  const runActions = (
    <Space wrap>
      <span style={{ fontSize: 12, color: '#8c8c8c' }}>深度检查（含 tsc，约 1~2 分钟）</span>
      <Switch size="small" checked={deep} onChange={setDeep} />
      <Button type="primary" icon={<PlayCircleOutlined />} loading={running} onClick={runChecks}>运行巡检</Button>
      <Button icon={<ApiOutlined />} loading={applying} onClick={() => fix(true)}>预演自修</Button>
      <Button danger icon={<ToolOutlined />} loading={applying} onClick={confirmFix}>执行自修</Button>
      <Button icon={<ReloadOutlined />} onClick={() => { runChecks(); loadRegistry(); loadHistory(); loadSettings(); }}>刷新</Button>
    </Space>
  );

  const disabledOptions = useMemo(
    () => registry.map((r) => ({ label: `${r.name}（${r.scope}）`, value: r.name })),
    [registry],
  );

  return (
    <div style={{ padding: 16 }}>
      {/* 总体状态 + 手动操作 */}
      <Card
        size="small"
        title={<Space><MedicineBoxOutlined />平台健康巡检（后台自动化 · 手自一体）</Space>}
        extra={runActions}
      >
        {err && <Alert type="error" showIcon message={err} style={{ marginBottom: 12 }} />}
        {rep ? (
          <>
            <Alert
              type={overall?.alert || 'info'} showIcon
              style={{ marginBottom: 12 }}
              message={<Space>
                <Badge status={overall?.badge || 'default'} />
                <b>{overall?.text}</b>
                <span>｜问题 {rep.counts.total}（高 {rep.counts.high} / 中 {rep.counts.medium} / 低 {rep.counts.low}）</span>
              </Space>}
              description={`巡检 ${rep.ts} · ${rep.mode === 'fix' ? '自修' : '只读'} · 触发 ${TRIGGER_CN[rep.trigger] || rep.trigger}`
                + ` · 检查项 ${rep.checks_run.length} 个 · 已修 ${rep.fixed_count} · 耗时 ${rep.duration_ms}ms`
                + ` · run#${rep.run_id ?? '-'}`}
            />
            <Tabs
              activeKey={activeTab}
              onChange={setActiveTab}
              items={[
                {
                  key: 'issues', label: <Space><TableOutlined />本次问题（级别优先）</Space>,
                  children: (
                    <UnifiedTable<Issue>
                      storageKey="platform_health_issues"
                      columns={issueColumns}
                      dataSource={rep.issues}
                      rowKey={(r) => `${r.scope}-${r.kind}-${r.subject || ''}-${r.check}`}
                      scroll={{ x: 1080 }}
                      pagination={{ pageSize: 10, showSizeChanger: true }}
                      emptyText={<Empty description="没有发现问题" />}
                    />
                  ),
                },
                {
                  key: 'history', label: <Space><HistoryOutlined />运行历史（后台记录）</Space>,
                  children: (
                    <UnifiedTable<RunRow>
                      storageKey="platform_health_history"
                      columns={historyColumns}
                      dataSource={runs}
                      rowKey="id"
                      scroll={{ x: 1180 }}
                      pagination={{ pageSize: 10, showSizeChanger: true }}
                      emptyText={<Empty description="暂无历史运行记录" />}
                    />
                  ),
                },
                {
                  key: 'registry', label: <Space><SettingOutlined />检查项注册表（插件化）</Space>,
                  children: (
                    <>
                      <UnifiedTable<RegistryRow>
                        storageKey="platform_health_registry"
                        columns={registryColumns}
                        dataSource={registry}
                        rowKey="name"
                        scroll={{ x: 1300 }}
                        pagination={{ pageSize: 10, showSizeChanger: false }}
                      />
                      <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: 8, marginBottom: 0 }}>
                        任何模块只要 <code>from app.services.platform_health import register_check</code> 并注册，
                        就会自动出现在这里并纳入巡检/自愈/审计——项目功能、界面组件、插件共用同一套标准。
                      </Typography.Paragraph>
                    </>
                  ),
                },
                {
                  key: 'audit', label: <Space><AuditOutlined />自动决策审计</Space>,
                  children: (
                    <pre style={{ maxHeight: 420, overflow: 'auto', fontSize: 11, lineHeight: 1.6, margin: 0, background: '#fafafa', padding: 8, borderRadius: 6 }}>
                      {audit.length ? audit.join('\n') : '（暂无决策记录）'}
                    </pre>
                  ),
                },
              ]}
            />
          </>
        ) : <Empty description="尚未运行" />}
      </Card>

      {/* 手自一体配置 */}
      <Card
        size="small" style={{ marginTop: 12 }}
        title={<Space><ThunderboltOutlined />自动巡检（手自一体 · 根据开关触发）</Space>}
        extra={<Space>
          <Tag color={settings.scheduler_running ? 'green' : 'default'}>
            调度器 {settings.scheduler_running ? '运行中' : '未运行'}
          </Tag>
          <Button icon={<HistoryOutlined />} onClick={loadHistory}>刷新历史</Button>
        </Space>}
      >
        <Row gutter={[16, 12]} align="middle">
          <Col span={6}>
            <Space>
              <Switch checked={settings.enabled}
                onChange={(v) => saveSettings({ enabled: v })} />
              <span>启用自动巡检</span>
            </Space>
          </Col>
          <Col span={6}>
            <Space>
              <Switch checked={settings.auto_fix} disabled={!settings.enabled}
                onChange={(v) => saveSettings({ auto_fix: v })} />
              <span>自动执行安全自修</span>
            </Space>
          </Col>
          <Col span={6}>
            <Space>
              <span>间隔</span>
              <InputNumber min={1} max={1440} value={settings.interval_min}
                disabled={!settings.enabled}
                onChange={(v) => setSettings((p) => ({ ...p, interval_min: Number(v) || 30 }))}
                onBlur={() => saveSettings({ interval_min: settings.interval_min })} />
              <span>分钟</span>
            </Space>
          </Col>
          <Col span={6}>
            <Space>
              <Switch size="small" checked={settings.deep} disabled={!settings.enabled}
                onChange={(v) => saveSettings({ deep: v })} />
              <span>自动含深度检查</span>
            </Space>
          </Col>
          <Col span={24}>
            <Space align="center" wrap>
              <span style={{ color: '#8c8c8c' }}>禁用项（自动巡检不执行，手动仍可全量跑）：</span>
              <Select
                mode="multiple" allowClear style={{ minWidth: 460 }}
                placeholder="选择要禁用的检查项" value={settings.disabled_checks}
                options={disabledOptions}
                onChange={(v) => saveSettings({ disabled_checks: v })}
              />
            </Space>
          </Col>
          <Col span={24}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              安全边界：自动修复只覆盖平台巡检已定义的「三类安全自修」，且当存在 splat-transform 建造进程时
              服务类修复会自动跳过，绝不打断正在跑的 LOD/碰撞；自动巡检永不删除模型/产物、不改 model_url。
              {settings.updated_at ? ` · 配置更新于 ${settings.updated_at}` : ''}
            </Typography.Text>
          </Col>
        </Row>
      </Card>
    </div>
  );
};

export default PlatformHealthPage;
