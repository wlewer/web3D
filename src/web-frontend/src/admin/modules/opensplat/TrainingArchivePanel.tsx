/**
 * 训练参数档案（M6）
 *
 * 与既有页签的分工（避免重复）：
 *  · 模型列表      —— 成品清单（能看、能精修）
 *  · 版本履历      —— 同一模型家族的多轮演进（ModelHistoryPanel）
 *  · 参数档案（本页）—— **跨模型的分组对比**（哪组参数最适合这类素材）+ 全链路档案追溯
 *
 * 数据源（M5 接口）：
 *  · GET /generation/training/records            列表（可筛选）
 *  · GET /generation/training/records/{uid}/provenance  L1~L5 全链路
 *  · GET /generation/training/params-matrix      分组统计
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Table, Drawer, Tag, Segmented, Descriptions, Empty, Button, Tooltip, Space, message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  ReloadOutlined, DatabaseOutlined, FileSearchOutlined, WarningOutlined,
} from '@ant-design/icons';
import { axiosInstance } from '@/admin/core/providers';

type TrainRow = {
  uid: string;
  status?: string;
  frame_count?: number | null;
  pose_source?: string | null;
  target_distance?: number | null;
  fov_vertical_deg?: number | null;
  has_points_seed?: boolean | null;
  seed_points?: number | null;
  iters?: number | null;
  res?: number | null;
  densify_until?: number | null;
  seed_mode?: string | null;
  driver_sha8?: string | null;
  shape_kind?: string | null;
  /** 3D/4D 录制模式区分（用户铁律：一眼区分 3D 静态 / 4D 时序） */
  rec_mode?: string | null;
  rig_camera_count?: number | null;
  rig_radius_m?: number | null;
  profile_version?: number | null;
  model_key?: string | null;
  psnr?: number | null;
  ssim?: number | null;
  psnr_full?: number | null;
  vertices?: number | null;
  gate?: string | null;
  provenance_complete?: boolean | null;
  peak_rss_mb?: number | null;
  densify_peak?: number | null;
};

type MatrixRow = {
  group: string;
  count: number;
  psnr_median?: number | null;
  psnr_max?: number | null;
  ssim_median?: number | null;
  gate_pass_rate?: number | null;
  /** 组内 PSNR 最高的样本（可点开看其完整档案） */
  sample_uid?: string | null;
};

type ProvDetail = {
  uid: string;
  provenance_complete?: boolean;
  missing_hint?: string[];
  l1_capture?: Record<string, unknown>;
  l2_import?: Record<string, unknown>;
  l3_train?: Record<string, unknown>;
  l4_result?: Record<string, unknown>;
  l5_env?: Record<string, unknown>;
  holdout_eval?: Record<string, unknown>;
  quality?: Record<string, unknown>;
  telemetry?: Record<string, unknown>;
};

const GROUP_OPTIONS = [
  { label: '提升组合', value: 'combo' },
  { label: '录制版本', value: 'version' },
  { label: '帧数', value: 'frames' },
  { label: 'densify', value: 'densify' },
  { label: '步数', value: 'iters' },
  { label: '位姿', value: 'pose_source' },
  { label: '形状', value: 'shape' },
  { label: '3D/4D 模式', value: 'mode' },
  { label: '清晰度档位', value: 'res' },
];

const fmt = (v?: number | null, digits = 2) =>
  v === undefined || v === null || Number.isNaN(v) ? '—' : Number(v).toFixed(digits);
const fmtInt = (v?: number | null) => (v === undefined || v === null ? '—' : Number(v).toLocaleString());

/** L1~L5 字段中文名（抽屉里按组展示） */
const L_LABELS: Record<string, string> = {
  l1_capture: 'L1 采集（录制侧参数）',
  l2_import: 'L2 导入（位姿契约）',
  l3_train: 'L3 训练（参数+脚本指纹）',
  l4_result: 'L4 结果（验收判据）',
  l5_env: 'L5 环境（为什么爆/没爆）',
};

const FIELD_LABELS: Record<string, string> = {
  shape_kind: '形状', bounds_radius: '包围球半径', rig_radius_m: '录制半径',
  rec_mode: '录制模式', rec_transparent: '透明背景', rig_layout: '阵列布局',
  rig_camera_count: '机位数', rig_tier_count: '层数', rig_elevation_deg: '起始俯仰',
  rig_elevation_max_deg: '最大俯仰', rig_band_gap_deg: '层间距', traj_mode: '轨迹模式',
  samples_per_ring: '每环采样', elevation_min_deg: '仰角下限', elevation_max_deg: '仰角上限',
  azimuth_span_deg: '方位跨度', radius_scale: '距离系数', fov_deg: 'FOV(°)',
  aspect: '画幅', capture_height: '采集高度', qa_pass_rate: '质检通过率',
  qa_frames: '质检帧数', qa_cameras: '质检机位',
  pose_source: '位姿来源', target_distance_min: 'target 距离(最小)', target_distance_max: 'target 距离(最大)',
  target_distance_spread_pct: '距离离散%', fov_vertical_deg: '垂直 FOV',
  has_points_seed: '自带点云种子', seed_points: '种子点数', seed_source: '种子来源',
  frame_count: '帧数', resolution: '分辨率',
  iters: '步数', res: 'res', densify_until: 'densify', seed_mode: '种子模式',
  num_downscales: 'downscales', device: '设备', backfilled: '历史回填', res_inferred: 'res为推断',
  scripts: '脚本指纹',
  densify_peak: '点数峰值', densify_final: '点数终值',
  wsl_memory_mb: 'WSL 上限(MB)', peak_rss_mb: 'RSS 峰值(MB)', cpu: 'CPU',
  nproc: '核数', engine_sha256: '引擎指纹', cpu_avg_pct: 'CPU 均值%',
};

function pretty(v: unknown): React.ReactNode {
  if (v === null || v === undefined || v === '') return <span style={{ color: '#cbd5e1' }}>—</span>;
  if (typeof v === 'boolean') return v ? <Tag color="green">是</Tag> : <Tag>否</Tag>;
  if (Array.isArray(v)) return v.join(' × ');
  if (typeof v === 'object') return <code style={{ fontSize: 11 }}>{JSON.stringify(v)}</code>;
  return String(v);
}

function ProvBlock({ title, data }: { title: string; data?: Record<string, unknown> }) {
  const rows = Object.entries(data || {});
  if (!rows.length) return <div style={{ color: '#94a3b8', fontSize: 12, marginBottom: 8 }}>{title}：无数据</div>;
  return (
    <div style={{ marginBottom: 14 }}>
      <div style={{ fontWeight: 600, fontSize: 12, marginBottom: 6, color: '#334155' }}>{title}</div>
      <Descriptions size="small" bordered column={2} styles={{ label: { width: 118, fontSize: 11 }, content: { fontSize: 11 } }}>
        {rows.map(([k, v]) => (
          <Descriptions.Item key={k} label={FIELD_LABELS[k] || k}>{pretty(v)}</Descriptions.Item>
        ))}
      </Descriptions>
    </div>
  );
}

export const TrainingArchivePanel: React.FC<{ active?: boolean }> = ({ active = true }) => {
  const [group, setGroup] = useState('frames');
  const [matrix, setMatrix] = useState<MatrixRow[]>([]);
  const [matrixTotal, setMatrixTotal] = useState(0);
  const [rows, setRows] = useState<TrainRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [passOnly, setPassOnly] = useState(false);
  const [completeOnly, setCompleteOnly] = useState(false);
  const [loading, setLoading] = useState(false);
  const [matrixLoading, setMatrixLoading] = useState(false);
  const [detail, setDetail] = useState<ProvDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const loadMatrix = useCallback(async (g: string) => {
    setMatrixLoading(true);
    try {
      const res = await axiosInstance.get('/generation/training/params-matrix', { params: { group: g } });
      const d = res.data || {};
      setMatrix(Array.isArray(d.items) ? d.items : []);
      setMatrixTotal(Number(d.total) || 0);
    } catch (e: any) {
      setMatrix([]);
      message.error(e?.response?.data?.detail || '参数矩阵读取失败');
    } finally {
      setMatrixLoading(false);
    }
  }, []);

  const loadRows = useCallback(async () => {
    setLoading(true);
    try {
      const res = await axiosInstance.get('/generation/training/records', {
        params: { limit: pageSize, offset: (page - 1) * pageSize, gate: passOnly ? 'pass' : '', complete_only: completeOnly },
      });
      const d = res.data || {};
      setRows(Array.isArray(d.items) ? d.items : []);
      setTotal(Number(d.total) || 0);
    } catch (e: any) {
      setRows([]);
      message.error(e?.response?.data?.detail || '训练档案读取失败');
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, passOnly, completeOnly]);

  useEffect(() => { void loadMatrix(group); }, [group, loadMatrix]);
  useEffect(() => { if (active) void loadRows(); }, [active, loadRows]);

  const openDetail = useCallback(async (uid: string) => {
    setDetailLoading(true);
    setDetail({ uid });
    try {
      const res = await axiosInstance.get(`/generation/training/records/${uid}/provenance`);
      setDetail(res.data || { uid });
    } catch (e: any) {
      message.error(e?.response?.data?.detail || '档案读取失败');
      setDetail(null);
    } finally {
      setDetailLoading(false);
    }
  }, []);

  const matrixColumns: ColumnsType<MatrixRow> = useMemo(() => [
    { title: '分组', dataIndex: 'group', key: 'group', width: 150, ellipsis: true },
    { title: '样本', dataIndex: 'count', key: 'count', width: 70, align: 'right' },
    { title: 'PSNR 中位', dataIndex: 'psnr_median', key: 'pm', width: 96, align: 'right', render: (v) => fmt(v) },
    { title: 'PSNR 最高', dataIndex: 'psnr_max', key: 'px', width: 96, align: 'right', render: (v) => fmt(v) },
    { title: 'SSIM 中位', dataIndex: 'ssim_median', key: 'sm', width: 96, align: 'right', render: (v) => fmt(v, 4) },
    {
      title: '达标率', dataIndex: 'gate_pass_rate', key: 'pr', width: 96, align: 'right',
      render: (v?: number | null) => {
        if (v === null || v === undefined) return '—';
        const pct = Math.round(v * 100);
        const color = pct >= 80 ? 'green' : pct >= 50 ? 'gold' : 'red';
        return <Tag color={color}>{pct}%</Tag>;
      },
    },
    {
      title: '最佳样本', dataIndex: 'sample_uid', key: 'su', width: 90,
      render: (v?: string | null) => (v
        ? <Tooltip title={v}><Button size="small" type="link" onClick={() => void openDetail(v)}>查看</Button></Tooltip>
        : '—'),
    },
  ], [openDetail]);

  const rowColumns: ColumnsType<TrainRow> = useMemo(() => [
    {
      title: '模型', dataIndex: 'uid', key: 'uid', width: 196, ellipsis: true,
      render: (v: string, r: TrainRow) => (
        <Space size={4}>
          <span title={v}>{v}</span>
          {r.provenance_complete === false && (
            <Tooltip title="记录不完整（缺脚本指纹/位姿契约等），不可作为复用样本">
              <WarningOutlined style={{ color: '#d97706' }} />
            </Tooltip>
          )}
        </Space>
      ),
    },
    {
      title: '录制版本', dataIndex: 'profile_version', key: 'ver', width: 78,
      render: (v?: number | null) => (v === null || v === undefined ? <span style={{ color: '#cbd5e1' }}>—</span> : <Tag color="blue">v{v}</Tag>),
    },
    {
      title: '3D/4D', dataIndex: 'rec_mode', key: 'rm', width: 62,
      render: (v?: string | null) => (v === '4dgs'
        ? <Tag color="purple">4D</Tag>
        : v === '3dgs' ? <Tag color="cyan">3D</Tag> : <Tag>—</Tag>),
    },
    { title: '帧', dataIndex: 'frame_count', key: 'f', width: 52, align: 'right', render: fmtInt },
    { title: 'res', dataIndex: 'res', key: 'res', width: 54, align: 'right', render: (v) => (v ? `${v}` : '—') },
    { title: '步数', dataIndex: 'iters', key: 'it', width: 58, align: 'right', render: fmtInt },
    { title: 'dens', dataIndex: 'densify_until', key: 'd', width: 54, align: 'right', render: fmtInt },
    {
      title: '位姿', dataIndex: 'pose_source', key: 'p', width: 82, ellipsis: true,
      render: (v?: string | null) => (v ? <Tag>{v}</Tag> : <Tag color="orange">未记录</Tag>),
    },
    {
      title: '距离', dataIndex: 'target_distance', key: 'td', width: 66, align: 'right',
      render: (v?: number | null) => (v === null || v === undefined ? <span style={{ color: '#d97706' }}>缺</span> : fmt(v, 3)),
    },
    { title: 'PSNR', dataIndex: 'psnr', key: 'psnr', width: 70, align: 'right', render: (v) => fmt(v) },
    { title: 'SSIM', dataIndex: 'ssim', key: 'ssim', width: 74, align: 'right', render: (v) => fmt(v, 4) },
    {
      title: '门禁', dataIndex: 'gate', key: 'g', width: 68,
      render: (v?: string | null) => (v === 'pass' ? <Tag color="green">达标</Tag> : v === 'block' ? <Tag color="red">未达</Tag> : <Tag>—</Tag>),
    },
    { title: 'RSS峰值', dataIndex: 'peak_rss_mb', key: 'rss', width: 78, align: 'right', render: (v) => (v ? `${Math.round(v)}M` : '—') },
    { title: '脚本', dataIndex: 'driver_sha8', key: 'sha', width: 74, render: (v?: string | null) => (v ? <code style={{ fontSize: 10 }}>{v}</code> : '—') },
    {
      title: '', key: 'act', width: 56,
      render: (_: unknown, r: TrainRow) => (
        <Tooltip title="查看全链路档案 L1~L5">
          <Button size="small" type="link" icon={<FileSearchOutlined />} onClick={() => void openDetail(r.uid)} />
        </Tooltip>
      ),
    },
  ], [openDetail]);

  return (
    <div className="training-archive">
      <style>{`
        .training-archive { min-width: 0; }
        .ta-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 10px; }
        .ta-section-title { font-size: 12px; font-weight: 600; color: #475569; margin: 2px 0 6px; }
        .ta-card { border: 1px solid #e5e7eb; border-radius: 8px; padding: 8px 10px; background: #fff; margin-bottom: 12px; }
        .training-archive .ant-table-cell { font-size: 12px !important; }
        .training-archive .ant-tag { margin-inline-end: 0; font-size: 11px; }
      `}</style>

      <div className="ta-toolbar">
        <DatabaseOutlined style={{ color: '#6366f1' }} />
        <span style={{ fontSize: 12, color: '#475569' }}>
          共 <b>{total}</b> 条训练记录（有 PSNR 的 <b>{matrixTotal}</b> 条参与分组统计）
        </span>
        <span style={{ flex: 1 }} />
        <Segmented size="small" options={GROUP_OPTIONS} value={group} onChange={(v) => setGroup(String(v))} />
        <Button size="small" icon={<ReloadOutlined />} loading={matrixLoading || loading}
          onClick={() => { void loadMatrix(group); void loadRows(); }}>刷新</Button>
      </div>

      <div className="ta-card">
        <div className="ta-section-title">
          {group === 'combo'
            ? '提升榜：位姿 × densify × 步数 × 帧数 组合效果（按 PSNR 中位排序，样本 ≥2 优先）'
            : group === 'version'
              ? '录制版本效果（同版本可能训练多次；看版本间差异与版本内波动）'
              : group === 'res'
                ? '清晰度档位效果（480 调试 / 960 标准 / 1440 高清 / 1920 商用）'
                : '参数分组效果（哪组参数最适合这类素材）'}
        </div>
        <Table
          size="small" rowKey="group" columns={matrixColumns} dataSource={matrix}
          loading={matrixLoading} pagination={false} scroll={{ x: 'max-content' }}
          locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无分组数据" /> }}
        />
      </div>

      <div className="ta-card">
        <div className="ta-toolbar" style={{ marginBottom: 6 }}>
          <span className="ta-section-title" style={{ margin: 0 }}>训练记录（点末列查看 L1~L5 全链路）</span>
          <span style={{ flex: 1 }} />
          <Tag.CheckableTag checked={passOnly} onChange={setPassOnly}>只看达标</Tag.CheckableTag>
          <Tag.CheckableTag checked={completeOnly} onChange={setCompleteOnly}>只看记录完整</Tag.CheckableTag>
        </div>
        <Table
          size="small" rowKey="uid" columns={rowColumns} dataSource={rows} loading={loading}
          scroll={{ x: 'max-content' }}
          pagination={{
            current: page, pageSize, total, size: 'small', showSizeChanger: true,
            pageSizeOptions: [20, 50, 100], showTotal: (t) => `共 ${t} 条`,
            onChange: (p, ps) => { setPage(p); setPageSize(ps); },
          }}
        />
      </div>

      <Drawer
        open={!!detail}
        onClose={() => setDetail(null)}
        width={720}
        title={<span><FileSearchOutlined /> 全链路档案 · {detail?.uid}</span>}
        extra={detail?.provenance_complete === false
          ? <Tag color="orange">记录不完整</Tag>
          : detail?.provenance_complete ? <Tag color="green">记录完整</Tag> : null}
      >
        {detailLoading ? <div style={{ padding: 24, color: '#94a3b8' }}>读取中…</div> : detail ? (
          <>
            {(detail.missing_hint || []).length > 0 && (
              <div style={{ marginBottom: 12, fontSize: 12, color: '#b45309', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 6, padding: '6px 8px' }}>
                缺失分组：{(detail.missing_hint || []).join('、')}
              </div>
            )}
            {(['l1_capture', 'l2_import', 'l3_train', 'l4_result', 'l5_env'] as const).map((k) => (
              <ProvBlock key={k} title={L_LABELS[k]} data={detail[k] as Record<string, unknown>} />
            ))}
          </>
        ) : null}
      </Drawer>
    </div>
  );
};

export default TrainingArchivePanel;
