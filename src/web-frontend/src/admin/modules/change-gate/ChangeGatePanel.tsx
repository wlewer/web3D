import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  App as AntApp, Alert, Button, Card, Descriptions, Drawer, Empty, Input, Select,
  Space, Table, Tag, Timeline, Typography,
} from 'antd';
import type { TableProps } from 'antd';
import { ReloadOutlined, SyncOutlined } from '@ant-design/icons';
import UnifiedTable from '../../components/UnifiedTable';
import { changeGateApi } from '../dev-knowledge/api';
import type { ChangeGateDetail, ChangeGateItem, ChangeGateSummary } from '../dev-knowledge/types';

const { Text, Paragraph } = Typography;

const STATUS: Record<string, { text: string; color: string }> = {
  draft: { text: '草稿', color: 'default' },
  spec: { text: '规格', color: 'blue' },
  plan: { text: '计划', color: 'blue' },
  implement: { text: '实现中', color: 'processing' },
  verify: { text: '待复核', color: 'gold' },
  review: { text: '复核中', color: 'orange' },
  closed: { text: '已收尾', color: 'green' },
  blocked: { text: '阻塞', color: 'red' },
  'rolled-back': { text: '已回滚', color: 'default' },
};

const TIER: Record<string, string> = { L0: 'default', L1: 'blue', L2: 'orange', L3: 'red' };
const EVIDENCE: Record<string, { text: string; color: string }> = {
  pass: { text: '通过', color: 'green' },
  fail: { text: '失败', color: 'red' },
  missing: { text: '缺失', color: 'default' },
};
const AUDIT: Record<string, { text: string; color: string }> = {
  ok: { text: '干净', color: 'green' },
  warn: { text: '关注', color: 'gold' },
  fail: { text: '问题', color: 'red' },
};

function fmt(value?: string | null) {
  if (!value) return '-';
  return String(value).replace('T', ' ').slice(0, 19);
}

function Stat({ label, value, color }: { label: string; value: React.ReactNode; color?: string }) {
  return (
    <div style={{ minWidth: 82 }}>
      <div style={{ fontSize: 11, color: '#8c8c8c' }}>{label}</div>
      <div style={{ fontSize: 18, fontWeight: 650, color: color || '#262626', lineHeight: 1.3 }}>{value}</div>
    </div>
  );
}

export const ChangeGatePanel: React.FC = () => {
  const { message } = AntApp.useApp();
  const navigate = useNavigate();
  const startCommand = 'npm run gate:start -- --title "..." --files "..."';
  const [items, setItems] = useState<ChangeGateItem[]>([]);
  const [summary, setSummary] = useState<ChangeGateSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [status, setStatus] = useState('');
  const [tier, setTier] = useState('');
  const [q, setQ] = useState('');
  const [detail, setDetail] = useState<ChangeGateDetail | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [page, sum] = await Promise.all([
        changeGateApi.changes({ status, tier, q, limit: 200 }),
        changeGateApi.summary(),
      ]);
      setItems(page.items || []);
      setSummary(sum);
    } catch {
      // 拦截器已提示；面板保持空态，不影响经验闭环视图
    } finally {
      setLoading(false);
    }
  }, [status, tier, q]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void load(); }, q ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [load, q]);

  const openDetail = async (id: string) => {
    setDetailOpen(true);
    setDetail(null);
    setDetailLoading(true);
    try {
      setDetail(await changeGateApi.change(id));
    } catch {
      setDetailOpen(false);
    } finally {
      setDetailLoading(false);
    }
  };

  const doSync = async () => {
    setSyncing(true);
    try {
      const result = await changeGateApi.sync({ dry_run: false });
      if (result?.skipped) message.info('当前环境没有 .change-gate 工作区，已跳过');
      else message.success(`同步完成：新增 ${result?.inserted ?? 0} · 更新 ${result?.updated ?? 0} · 未变 ${result?.unchanged ?? 0}`);
      await load();
    } catch { /* 拦截器已提示 */ } finally { setSyncing(false); }
  };

  const copyStart = async () => {
    try {
      await navigator.clipboard.writeText(startCommand);
      message.success('建单命令已复制');
    } catch {
      message.warning('复制失败，请手动选择命令');
    }
  };

  const columns: TableProps<ChangeGateItem>['columns'] = [
    {
      title: '变更单', dataIndex: 'change_id', key: 'change_id', width: 195,
      render: (value: string, row) => (
        <Space size={4}>
          <Text code style={{ fontSize: 12 }}>{value}</Text>
          {row.source_missing && <Tag color="red">源缺失</Tag>}
        </Space>
      ),
    },
    {
      title: '标题', dataIndex: 'title', key: 'title', ellipsis: true,
      render: (value: string, row) => (
        <div>
          <Text strong>{value}</Text>
          <div style={{ fontSize: 11, color: '#8c8c8c' }}>
            {row.owner || '-'} · {row.scope_files?.length || 0} 个文件
            {row.sync_state === 'error' ? ' · 同步失败' : ''}
          </div>
        </div>
      ),
    },
    { title: '分级', dataIndex: 'tier', key: 'tier', width: 70, render: (value: string) => <Tag color={TIER[value]}>{value}</Tag> },
    {
      title: '状态', dataIndex: 'status', key: 'status', width: 95,
      render: (value: string) => <Tag color={STATUS[value]?.color}>{STATUS[value]?.text || value}</Tag>,
    },
    {
      title: '证据', dataIndex: 'evidence_status', key: 'evidence_status', width: 80,
      render: (value: string) => <Tag color={EVIDENCE[value]?.color}>{EVIDENCE[value]?.text || value}</Tag>,
    },
    {
      title: '复核', dataIndex: 'review_verdict', key: 'review_verdict', width: 85,
      render: (value: string, row) => row.tier === 'L1' || row.tier === 'L0'
        ? <Text type="secondary">-</Text>
        : <Tag color={value === 'pass' ? 'green' : 'default'}>{value === 'pass' ? '已通过' : '待复核'}</Tag>,
    },
    {
      title: '审计', dataIndex: 'audit_status', key: 'audit_status', width: 80,
      render: (value: string) => value
        ? <Tag color={AUDIT[value]?.color}>{AUDIT[value]?.text || value}</Tag>
        : <Text type="secondary">未审计</Text>,
    },
    { title: '同步', dataIndex: 'last_synced_at', key: 'last_synced_at', width: 145, render: (value: string) => <Text type="secondary">{fmt(value)}</Text> },
  ];

  const summaryNode = useMemo(() => summary && (
    <Card size="small" styles={{ body: { padding: '10px 14px' } }}>
      <Space size={24} wrap>
        <Stat label="变更单" value={summary.total} />
        <Stat label="已收尾" value={summary.by_status?.closed || 0} color="#389e0d" />
        <Stat label="待处理" value={(summary.total || 0) - (summary.by_status?.closed || 0) - (summary.by_status?.['rolled-back'] || 0)} />
        <Stat label="审计问题" value={summary.audit_fail || 0} color={summary.audit_fail ? '#cf1322' : '#262626'} />
        <Stat label="需关注" value={summary.audit_warn || 0} color={summary.audit_warn ? '#d48806' : '#262626'} />
        <Stat label="源缺失" value={summary.source_missing || 0} color={summary.source_missing ? '#cf1322' : '#262626'} />
        <Stat
          label="提交覆盖"
          value={summary.coverage?.checked ? `${summary.coverage.with_gate}/${summary.coverage.checked}` : '-'}
          color={summary.coverage?.missing ? '#d48806' : '#262626'}
        />
        <Stat label="最近同步" value={<span style={{ fontSize: 12 }}>{fmt(summary.last_synced_at)}</span>} />
        <Stat label="最近审计" value={<span style={{ fontSize: 12 }}>{fmt(summary.last_audited_at)}</span>} />
      </Space>
    </Card>
  ), [summary]);

  return (
    <div className="devkb-page">
      {summaryNode}
      {/* ★ 2026-12-09 体验优化：筛选/搜索/操作并入 UnifiedTable.toolbar 单行卡片，
          修复「两个下拉一行、搜索框独占一行、按钮再一行」的三行散排；页头标题栏同步移除（左侧菜单已有标题）。 */}
      <UnifiedTable<ChangeGateItem>
        storageKey="change-gate"
        rowKey="change_id"
        loading={loading}
        columns={columns}
        dataSource={items}
        pagination={{ pageSize: 20, showSizeChanger: true, pageSizeOptions: [20, 50, 100] }}
        scroll={{ x: 1050 }}
        onRow={(row) => ({ onClick: () => void openDetail(row.change_id), style: { cursor: 'pointer' } })}
        toolbarCard
        toolbar={(
          <>
            <Select
              value={status || undefined}
              placeholder="全部状态"
              allowClear
              style={{ width: 135 }}
              onChange={(value) => setStatus(value || '')}
              options={Object.entries(STATUS).map(([value, item]) => ({ value, label: item.text }))}
            />
            <Select
              value={tier || undefined}
              placeholder="全部分级"
              allowClear
              style={{ width: 110 }}
              onChange={(value) => setTier(value || '')}
              options={['L0', 'L1', 'L2', 'L3'].map((value) => ({ value }))}
            />
            <Input
              placeholder="搜索 ID / 标题 / 负责人"
              value={q}
              allowClear
              style={{ width: 220 }}
              onChange={(event) => setQ(event.target.value)}
            />
            <span style={{ flex: 1 }} />
            <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>刷新</Button>
            <Button type="primary" icon={<SyncOutlined />} loading={syncing} onClick={() => void doSync()}>重新同步</Button>
          </>
        )}
      />

      {!items.length && !loading && (
        <Card className="devkb-empty" styles={{ body: { padding: '30px 24px' } }}>
          <Empty description="当前没有变更单（0 不是故障）" image={Empty.PRESENTED_IMAGE_SIMPLE} />
          <div style={{ maxWidth: 760, margin: '0 auto' }}>
            {summary?.coverage && summary.coverage.checked > 0 ? (
              <Alert
                type={summary.coverage.missing > 0 ? 'warning' : 'success'}
                showIcon
                message={`代码提交覆盖：${summary.coverage.with_gate}/${summary.coverage.checked}`}
                description={`统计自 ${summary.coverage.since || '-'}；未带 Change-Gate 的代码提交 ${summary.coverage.missing} 个${
                  summary.coverage.missing_commits?.[0]
                    ? `，例如 ${summary.coverage.missing_commits[0].commit} ${summary.coverage.missing_commits[0].subject}`
                    : ''
                }`}
              />
            ) : (
              <Alert
                type="info"
                showIcon
                message="还没有代码提交覆盖数据"
                description="后台审计任务会统计近 7 天代码提交是否带 Change-Gate；可去任务中心手动执行一次审计。"
              />
            )}
            <div style={{
              marginTop: 14, background: '#fafafa', border: '1px solid #eef0f3',
              borderRadius: 8, padding: '12px 16px',
            }}>
              <Text strong>接入三步</Text>
              <ol style={{ margin: '8px 0 0', paddingLeft: 20, color: '#5c667a', fontSize: 13 }}>
                <li>在仓库运行 <Text code>{startCommand}</Text>，把本次改动文件写进 <Text code>--files</Text></li>
                <li>按提示执行 baseline → verify → close；L2+ 需独立复核</li>
                <li>回到本页点「重新同步」，或等每日 08:50 自动同步</li>
              </ol>
            </div>
            <Space style={{ marginTop: 14 }}>
              <Button type="primary" onClick={() => void copyStart()}>复制建单命令</Button>
              <Button onClick={() => navigate('/admin/tasks')}>去任务中心看同步/审计</Button>
            </Space>
          </div>
        </Card>
      )}

      <Drawer
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
        width={760}
        title={detail ? `${detail.change_id} · ${detail.title}` : '变更单详情'}
        loading={detailLoading}
      >
        {detail && <ChangeGateDetailView detail={detail} onRefresh={() => void openDetail(detail.change_id)} />}
      </Drawer>
    </div>
  );
};

const ChangeGateDetailView: React.FC<{ detail: ChangeGateDetail; onRefresh: () => void }> = ({ detail, onRefresh }) => {
  const manifest = detail.manifest;
  const evidence = detail.evidence;
  const status = STATUS[detail.status];
  return (
    <Space direction="vertical" size={14} style={{ width: '100%' }}>
      {(detail.source_missing || detail.sync_state === 'error') && (
        <Alert
          type="warning"
          showIcon
          message={detail.source_missing ? '本地变更单文件已不存在' : '同步失败'}
          description={detail.source_missing ? '后台投影仍保留，供历史查询；如需恢复，请把文件补回工作区后重新同步。' : detail.sync_error}
          action={<Button size="small" onClick={onRefresh}>刷新</Button>}
        />
      )}
      <Descriptions
        size="small"
        column={2}
        items={[
          { key: 'tier', label: '分级', children: <Tag color={TIER[detail.tier]}>{detail.tier}</Tag> },
          { key: 'status', label: '状态', children: <Tag color={status?.color}>{status?.text || detail.status}</Tag> },
          { key: 'owner', label: '负责人', children: detail.owner || '-' },
          { key: 'branch', label: '分支', children: detail.branch || '-' },
          { key: 'base', label: '基线', children: <Text code>{detail.base_commit?.slice(0, 10) || '-'}</Text> },
          { key: 'head', label: 'HEAD', children: <Text code>{detail.head_commit?.slice(0, 10) || '-'}</Text> },
          { key: 'started', label: '开始', children: fmt(detail.started_at) },
          { key: 'closed', label: '收尾', children: fmt(detail.closed_at) },
          { key: 'evidence', label: '证据', children: <Tag color={EVIDENCE[detail.evidence_status]?.color}>{EVIDENCE[detail.evidence_status]?.text || detail.evidence_status}</Tag> },
          { key: 'review', label: '复核', children: detail.review_verdict || '-' },
          { key: 'sync', label: '最近同步', children: fmt(detail.last_synced_at) },
          { key: 'audit', label: '最近审计', children: fmt(detail.last_audited_at) },
        ]}
      />

      <Section title="范围">
        {(detail.scope_files || []).length ? (
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {detail.scope_files.map((file) => <li key={file}><Text code>{file}</Text></li>)}
          </ul>
        ) : <Text type="secondary">未填写</Text>}
        {!!manifest?.scope?.outOfScope?.length && (
          <Paragraph type="secondary" style={{ margin: '8px 0 0' }}>
            不做：{manifest.scope.outOfScope.join('；')}
          </Paragraph>
        )}
      </Section>

      {(manifest?.spec || manifest?.plan?.steps?.length) && (
        <Section title="规格 / 计划">
          {manifest?.spec?.goal && <Paragraph style={{ marginBottom: 4 }}>目标：{manifest.spec.goal}</Paragraph>}
          {manifest?.spec?.acceptance && <Paragraph style={{ marginBottom: 4 }}>验收：{manifest.spec.acceptance}</Paragraph>}
          {!!manifest?.plan?.steps?.length && (
            <ol style={{ margin: 0, paddingLeft: 18 }}>
              {manifest.plan.steps.map((step, index) => <li key={`${index}-${step}`}>{step}</li>)}
            </ol>
          )}
        </Section>
      )}

      <Section title="基线">
        {manifest?.baseline ? (
          <Space direction="vertical" size={2}>
            <Text>类型：{manifest.baseline.kind || '-'}</Text>
            {manifest.baseline.command && <Text code>{manifest.baseline.command}</Text>}
            {manifest.baseline.expected && <Text>预期：{manifest.baseline.expected}</Text>}
            {manifest.baseline.note && <Text type="secondary">{manifest.baseline.note}</Text>}
          </Space>
        ) : <Text type="secondary">未记录</Text>}
      </Section>

      <Section title="门禁">
        {evidence?.commands?.length ? (
          <Table
            size="small"
            rowKey="id"
            pagination={false}
            dataSource={evidence.commands}
            columns={[
              { title: 'gate', dataIndex: 'id', width: 160 },
              { title: '退出码', dataIndex: 'exit', width: 80, render: (v: number | null) => (v === 0 ? <Tag color="green">0</Tag> : <Tag color="red">{v ?? 'null'}</Tag>) },
              { title: '耗时', dataIndex: 'ms', width: 90, render: (v: number) => `${v ?? 0}ms` },
              { title: '命令', dataIndex: 'cmd', ellipsis: true },
            ]}
          />
        ) : <Text type="secondary">无 evidence</Text>}
        {evidence?.commands?.filter((cmd) => cmd.exit !== 0).slice(0, 2).map((cmd) => (
          <Paragraph key={`tail-${cmd.id}`} style={{ marginTop: 8, marginBottom: 0 }}>
            <Text type="secondary">{cmd.id} tail：</Text>
            <pre style={{ maxHeight: 140, overflow: 'auto', background: '#fafafa', padding: 8, fontSize: 12 }}>{cmd.tail || '(空)'}</pre>
          </Paragraph>
        ))}
      </Section>

      <Section title="复核">
        {manifest?.review ? (
          <Space direction="vertical" size={2}>
            <Text>结论：{manifest.review.verdict}</Text>
            <Text>复核人：{manifest.review.reviewer}</Text>
            {manifest.review.note && <Text type="secondary">{manifest.review.note}</Text>}
            {detail.dev_item_id && <Text>知识项：<Text code>{detail.dev_item_id}</Text></Text>}
          </Space>
        ) : <Text type="secondary">未复核</Text>}
      </Section>

      <Section title="事件">
        {detail.events?.length ? (
          <Timeline
            items={detail.events.map((event, index) => ({
              key: `${event.ts}-${index}`,
              color: event.event === 'synced' ? 'blue' : event.event === 'linked' ? 'green' : 'gray',
              children: (
                <div>
                  <Text strong>{event.event}</Text>
                  <Text type="secondary"> · {fmt(event.ts)} · {event.actor || '-'}</Text>
                  {!!event.detail && Object.keys(event.detail).length > 0 && (
                    <div style={{ fontSize: 12, color: '#8c8c8c' }}>{JSON.stringify(event.detail)}</div>
                  )}
                </div>
              ),
            }))}
          />
        ) : <Text type="secondary">暂无事件</Text>}
      </Section>

      {detail.drift_files?.length > 0 && (
        <Alert type="error" showIcon message="范围外改动" description={detail.drift_files.join('、')} />
      )}
    </Space>
  );
};

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <div>
    <Text strong style={{ display: 'block', marginBottom: 6 }}>{title}</Text>
    {children}
  </div>
);
