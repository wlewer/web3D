import { useCallback, useEffect, useState } from 'react';
import { Button, Drawer, Empty, Table, Tag, Tooltip } from 'antd';
import { AppstoreOutlined, ReloadOutlined } from '@ant-design/icons';
import { buildApiUrl } from '../../../utils/apiConfig';

type RecentRun = {
  uid: string;
  display_name?: string;
  import_uid?: string;
  status?: string;
  gate?: string;
  iters?: number;
  final_step?: number;
  res?: number;
  psnr?: number | null;
  ssim?: number | null;
  gauss?: number | null;
  seed?: string;
  elapsed_sec?: number | null;
  created_at?: string;
  model_url?: string;
  verdict?: string;
  verdict_label?: string;
  next_actions?: string[];
  missing_fields?: string[];
  cams?: number;
};

const fmtSec = (s?: number | null) => {
  if (s === undefined || s === null) return '—';
  if (s < 60) return `${Math.round(s)}s`;
  return `${Math.floor(s / 60)}m${Math.round(s % 60)}s`;
};

const fmt = (v?: number | null, digits = 2) => (v === undefined || v === null ? '—' : v.toFixed(digits));

const columns = [
  {
    title: '模型 / 版本', dataIndex: 'display_name', key: 'name', width: 280, ellipsis: true,
    render: (v: string, r: RecentRun) => <span title={r.uid}>{v || r.uid}</span>,
  },
  {
    title: '步数', key: 'step', width: 78,
    render: (_: unknown, r: RecentRun) => (r.final_step ?? r.iters ?? '—'),
  },
  { title: '分辨率', key: 'res', width: 74, render: (_: unknown, r: RecentRun) => (r.res ? `${r.res}p` : '—') },
  { title: 'PSNR', key: 'psnr', width: 72, render: (_: unknown, r: RecentRun) => fmt(r.psnr) },
  { title: 'SSIM', key: 'ssim', width: 78, render: (_: unknown, r: RecentRun) => fmt(r.ssim, 4) },
  {
    title: '高斯', key: 'gauss', width: 92,
    render: (_: unknown, r: RecentRun) => (r.gauss ? r.gauss.toLocaleString() : '—'),
  },
  { title: '种子', key: 'seed', width: 90, render: (_: unknown, r: RecentRun) => (r.seed ? <Tag>{r.seed}</Tag> : '—') },
  { title: '耗时', key: 'sec', width: 74, render: (_: unknown, r: RecentRun) => fmtSec(r.elapsed_sec) },
  {
    title: '状态', key: 'status', width: 86,
    render: (_: unknown, r: RecentRun) => (
      <Tag color={r.status === 'completed' ? (r.gate === 'block' ? 'red' : 'green') : r.status === 'failed' ? 'red' : 'blue'}>
        {r.status || '—'}
      </Tag>
    ),
  },
  {
    title: '判定 / 下一步', key: 'verdict', width: 190,
    render: (_: unknown, r: RecentRun) => {
      const color = r.verdict === 'delivery' ? 'green'
        : r.verdict === 'preview' ? 'orange'
          : r.verdict === 'needs_improve' ? 'gold' : 'red';
      return (
        <Tooltip title={(r.next_actions || []).join('；') || '—'}>
          <span>
            <Tag color={color}>{r.verdict_label || r.verdict || '—'}</Tag>
            <span style={{ fontSize: 10, color: '#64748b' }}>{r.next_actions?.[0] || ''}</span>
          </span>
        </Tooltip>
      );
    },
  },
];

export function RecentTrainingPanel() {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<RecentRun[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError('');
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 20000);
    try {
      const resp = await fetch(buildApiUrl('/api/v1/experimental/opensplat/recent-runs?limit=40'), {
        cache: 'no-store', signal: ctrl.signal,
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      setItems(Array.isArray(data?.items) ? data.items : []);
    } catch (e) {
      if (!silent) setError(String((e as Error)?.message || e).slice(0, 100));
    } finally {
      window.clearTimeout(timer);
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void load();
    const t = window.setInterval(() => { void load(true); }, 30000);
    return () => window.clearInterval(t);
  }, [open, load]);

  return (
    <>
      <Button size="small" icon={<AppstoreOutlined />} onClick={() => setOpen(true)}>
        最近训练
      </Button>
      <Drawer
        open={open}
        onClose={() => setOpen(false)}
        width={920}
        title={<span><AppstoreOutlined /> 最近训练模型参数</span>}
        extra={(
          <span style={{ display: 'inline-flex', gap: 6 }}>
            <Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>刷新</Button>
            <Button size="small" type="link" onClick={() => { window.location.href = '/admin/opensplat?tab=models'; }}>查看全部</Button>
          </span>
        )}
      >
        {error ? <div style={{ color: '#d46b08', fontSize: 12, marginBottom: 8 }}>读取最近训练失败：{error}（训练满载时接口可能变慢，稍后刷新）</div> : null}
        {!error && items.length === 0 && !loading ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无训练成品" />
        ) : (
          <Table
            size="small"
            rowKey="uid"
            dataSource={items}
            columns={columns as any}
            pagination={{ pageSize: 12, size: 'small' }}
            loading={loading && items.length === 0}
            scroll={{ x: 900 }}
          />
        )}
      </Drawer>
    </>
  );
}

export default RecentTrainingPanel;
