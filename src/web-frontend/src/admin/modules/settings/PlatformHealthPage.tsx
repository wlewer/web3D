/**
 * 平台健康巡检（后台自动化）
 *
 * 数据源：GET /api/v1/system/health/{registry,checks,audit}、POST /fix
 * 逻辑唯一真源：backend/app/services/platform_health.py（与 cron 脚本共用）。
 *
 * 页面能力：
 *   1) 运行巡检（只读）／深度检查（含前端 tsc，慢）
 *   2) 一键预演（dry_run=true，只报告"会做什么"）
 *   3) 执行安全自修（需二次确认；后端还有"有建造进程不重启/不打断"的硬护栏）
 *   4) 查看已注册检查项（插件化证明）与 AUTO-MODE.md 审计
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, App, Button, Card, Col, Descriptions, Empty, Row, Space, Switch, Table, Tag, Typography,
} from 'antd';
import {
  ApiOutlined, AuditOutlined, MedicineBoxOutlined, PlayCircleOutlined, ReloadOutlined, ToolOutlined,
} from '@ant-design/icons';

const API_BASE = '/api/v1';

async function apiFetch<T>(url: string, options?: RequestInit): Promise<T> {
  const token = localStorage.getItem('access_token');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${API_BASE}${url}`, { ...options, headers });
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const body = await res.json();
      if (body?.detail) detail = body.detail;
    } catch { /* ignore */ }
    throw new Error(detail);
  }
  return res.json() as Promise<T>;
}

interface Issue {
  check: string; scope: string; kind: string; severity: 'high' | 'medium' | 'low';
  subject?: string; detail?: string; action?: string; fixable?: boolean;
}
interface Report {
  ts: string; mode: string; deep: boolean; checks_run: string[];
  issues: Issue[]; counts: { total: number; high: number; medium: number; low: number };
  healthy: boolean; audit_lines: string[];
}

const SEV: Record<string, { color: string; text: string }> = {
  high: { color: 'red', text: '高' },
  medium: { color: 'orange', text: '中' },
  low: { color: 'blue', text: '低' },
};

const PlatformHealthPage: React.FC = () => {
  const { message, modal } = App.useApp();
  const [deep, setDeep] = useState(false);
  const [running, setRunning] = useState(false);
  const [applying, setApplying] = useState(false);
  const [rep, setRep] = useState<Report | null>(null);
  const [registry, setRegistry] = useState<any[]>([]);
  const [audit, setAudit] = useState<string[]>([]);
  const [err, setErr] = useState<string>('');

  const loadRegistry = useCallback(async () => {
    try {
      const d = await apiFetch<{ checks: any[] }>('/system/health/registry');
      setRegistry(d.checks || []);
    } catch (e: any) { /* 注册表失败不影响主流程 */ }
  }, []);

  const loadAudit = useCallback(async () => {
    try {
      const d = await apiFetch<{ lines: string[] }>('/system/health/audit?lines=80');
      setAudit(d.lines || []);
    } catch (e: any) { /* ignore */ }
  }, []);

  const runChecks = useCallback(async () => {
    setRunning(true); setErr('');
    try {
      const d = await apiFetch<Report>(`/system/health/checks?deep=${deep ? 'true' : 'false'}`);
      setRep(d);
      await loadAudit();
      message.success(d.healthy ? '巡检完成：无高危问题' : `巡检完成：${d.counts.high} 个高危问题`);
    } catch (e: any) {
      setErr(e?.message || '巡检失败');
    } finally { setRunning(false); }
  }, [deep, loadAudit, message]);

  const fix = useCallback(async (dryRun: boolean) => {
    setApplying(true); setErr('');
    try {
      const d = await apiFetch<Report>('/system/health/fix', {
        method: 'POST',
        body: JSON.stringify({ confirm: true, dry_run: dryRun, deep }),
      });
      setRep(d);
      await loadAudit();
      message.success(dryRun ? '预演完成（未做任何修改）' : '自修执行完成');
    } catch (e: any) {
      setErr(e?.message || '执行失败');
    } finally { setApplying(false); }
  }, [deep, loadAudit, message]);

  const confirmFix = () => {
    modal.confirm({
      title: '执行安全自修？',
      content: '只会处理三类：僵尸记录标失联、终态不一致补写 completed、服务掉线拉起。'
        + '有建造进程时服务类修复会自动跳过，不会打断正在跑的 LOD/碰撞任务。',
      okText: '确定执行',
      cancelText: '取消',
      onOk: () => fix(false),
    });
  };

  useEffect(() => { loadRegistry(); loadAudit(); runChecks(); }, [loadRegistry, loadAudit, runChecks]);

  const columns = [
    {
      title: '级别', dataIndex: 'severity', width: 68,
      render: (s: string) => <Tag color={SEV[s]?.color || 'default'}>{SEV[s]?.text || s}</Tag>,
    },
    { title: '域', dataIndex: 'scope', width: 88, render: (v: string) => <Tag>{v}</Tag> },
    { title: '类型', dataIndex: 'kind', width: 160, ellipsis: true },
    { title: '对象', dataIndex: 'subject', width: 180, ellipsis: true },
    { title: '详情', dataIndex: 'detail', ellipsis: true },
    {
      title: '处理', dataIndex: 'action', width: 220, ellipsis: true,
      render: (v?: string) => v ? <Typography.Text type="success">{v}</Typography.Text> : <Typography.Text type="secondary">—</Typography.Text>,
    },
  ];

  return (
    <div style={{ padding: 16 }}>
      <Card
        size="small"
        title={<Space><MedicineBoxOutlined />平台健康巡检（后台自动化）</Space>}
        extra={
          <Space wrap>
            <span style={{ fontSize: 12, color: '#8c8c8c' }}>深度检查（含前端 tsc，约 1~2 分钟）</span>
            <Switch size="small" checked={deep} onChange={setDeep} />
            <Button type="primary" icon={<PlayCircleOutlined />} loading={running} onClick={runChecks}>运行巡检</Button>
            <Button icon={<ApiOutlined />} loading={applying} onClick={() => fix(true)}>预演自修</Button>
            <Button danger icon={<ToolOutlined />} loading={applying} onClick={confirmFix}>执行自修</Button>
            <Button icon={<ReloadOutlined />} onClick={() => { runChecks(); loadRegistry(); }}>刷新</Button>
          </Space>
        }
      >
        {err && <Alert type="error" showIcon message={err} style={{ marginBottom: 12 }} />}
        {rep ? (
          <>
            <Row gutter={12} style={{ marginBottom: 12 }}>
              <Col span={6}><Card size="small"><b>{rep.counts.total}</b> 问题总数</Card></Col>
              <Col span={6}><Card size="small"><b style={{ color: '#cf1322' }}>{rep.counts.high}</b> 高危</Card></Col>
              <Col span={6}><Card size="small"><b style={{ color: '#d46b08' }}>{rep.counts.medium}</b> 中</Card></Col>
              <Col span={6}><Card size="small"><b style={{ color: '#0958d9' }}>{rep.counts.low}</b> 低</Card></Col>
            </Row>
            <Descriptions size="small" column={3} style={{ marginBottom: 8 }}>
              <Descriptions.Item label="时间">{rep.ts}</Descriptions.Item>
              <Descriptions.Item label="模式">{rep.mode}</Descriptions.Item>
              <Descriptions.Item label="检查项">{rep.checks_run.length} 个</Descriptions.Item>
            </Descriptions>
            {rep.healthy
              ? <Alert type="success" showIcon message="无高危问题" style={{ marginBottom: 10 }} />
              : <Alert type="warning" showIcon message={`存在 ${rep.counts.high} 个高危问题`} style={{ marginBottom: 10 }} />}
            <Table
              size="small" rowKey={(r: Issue) => `${r.scope}-${r.kind}-${r.subject || ''}-${r.check}`}
              dataSource={rep.issues} columns={columns as any}
              pagination={false} locale={{ emptyText: <Empty description="没有发现问题" /> }}
            />
          </>
        ) : <Empty description="尚未运行" />}
      </Card>

      <Row gutter={12} style={{ marginTop: 12 }}>
        <Col span={12}>
          <Card size="small" title={<Space><ApiOutlined />已注册检查项（插件化）</Space>}>
            <Table
              size="small" rowKey="name" dataSource={registry} pagination={false}
              columns={[
                { title: '域', dataIndex: 'scope', width: 90, render: (v: string) => <Tag>{v}</Tag> },
                { title: '检查项', dataIndex: 'name', width: 170 },
                { title: '说明', dataIndex: 'title', ellipsis: true },
                { title: '可自修', dataIndex: 'fixable', width: 70, render: (v: boolean) => v ? <Tag color="green">是</Tag> : '—' },
                { title: '深度', dataIndex: 'only_deep', width: 60, render: (v: boolean) => v ? <Tag color="purple">是</Tag> : '—' },
              ] as any}
            />
            <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: 8, marginBottom: 0 }}>
              任何模块只要 <code>from app.services.platform_health import register_check</code> 并注册，
              就会自动出现在这里并纳入巡检/自愈/审计——项目功能、界面组件、插件共用同一套标准。
            </Typography.Paragraph>
          </Card>
        </Col>
        <Col span={12}>
          <Card size="small" title={<Space><AuditOutlined />自动决策审计（AUTO-MODE.md 尾部）</Space>}>
            <pre style={{ maxHeight: 320, overflow: 'auto', fontSize: 11, lineHeight: 1.6, margin: 0, background: '#fafafa', padding: 8, borderRadius: 6 }}>
              {audit.length ? audit.join('\n') : '（暂无决策记录）'}
            </pre>
          </Card>
        </Col>
      </Row>
    </div>
  );
};

export default PlatformHealthPage;
