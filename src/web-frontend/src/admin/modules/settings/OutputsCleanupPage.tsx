/**
 * OutputsCleanupPage —— 临时产物清理（系统管理 → 临时产物清理）
 * ------------------------------------------------------------------
 * 背景：`outputs/` 曾累积到 77GB（探针每次 headed 运行生成一个 Chrome profile，异常退出没人清）。
 * 本页提供：
 *   · 实时统计（总体积/文件数/可清理量/最旧时间/按龄分布/一级目录）；
 *   · 手动清理：先 dry-run 预览，确认后按保留期删除（默认 7 天，可设 7/15/30）；
 *   · 自动清理设置：开关 + 保留期 + 告警阈值（>warn_gb 才自动清，每天一次）；
 *   · 巡检联动：超阈值会在「平台健康」亮问题（outputs_storage）。
 * 安全：只删 outputs/ 内、超过保留期的文件；不跟符号链接；删除前必须人确认。
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, App as AntApp, Button, Card, Col, Descriptions, InputNumber, Row, Select, Space,
  Switch, Table, Tag, Typography,
} from 'antd';
import {
  DeleteOutlined, FolderOpenOutlined, ReloadOutlined, SaveOutlined,
} from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import axiosInstance from '../../core/providers/axios';
import { tf } from '@/i18n/dict';

const { Text } = Typography;

interface Bucket { label: string; bytes: number; files: number }
interface TopDir { name: string; bytes: number; files: number; oldest: string; newest: string }
interface Scan {
  root: string; exists: boolean; total_bytes: number; total_files: number; total_dirs: number;
  oldest?: string; newest?: string; buckets: Bucket[]; top: TopDir[];
  reclaimable_bytes: number; reclaimable_files: number; retention_days: number; scanned_at: string;
}
interface Settings {
  enabled: boolean; retention_days: number; warn_gb: number; critical_gb: number;
  last_run_at?: string | null; last_result?: { deleted_files?: number; freed_bytes?: number; finished_at?: string } | null;
}

const fmtBytes = (n = 0): string => {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
};

export const OutputsCleanupPage: React.FC = () => {
  const { modal, message } = AntApp.useApp();
  const navigate = useNavigate();
  const [scan, setScan] = useState<Scan | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [cleaning, setCleaning] = useState(false);

  const load = useCallback(async (force = false) => {
    setLoading(true);
    try {
      const { data } = await axiosInstance.get('/system/outputs/summary', { params: force ? { force: true } : {} });
      setScan(data?.scan || null);
      setSettings(data?.settings || null);
    } catch { /* 拦截器已提示 */ } finally { setLoading(false); }
  }, []);

  useEffect(() => { void load(true); }, [load]);

  const saveSettings = async () => {
    if (!settings) return;
    setSaving(true);
    try {
      const { data } = await axiosInstance.put('/system/outputs/settings', {
        enabled: settings.enabled,
        retention_days: settings.retention_days,
        warn_gb: settings.warn_gb,
        critical_gb: settings.critical_gb,
      });
      setSettings(data);
      message.success(tf('设置已保存'));
    } catch { /* 拦截器已提示 */ } finally { setSaving(false); }
  };

  const startClean = async () => {
    if (!settings) return;
    setCleaning(true);
    try {
      // ① 先预览
      const { data: dry } = await axiosInstance.post('/system/outputs/cleanup', null, {
        params: { dry_run: true, retention_days: settings.retention_days },
      });
      if (!dry?.deleted_files) {
        message.info(tf('没有超过保留期的文件，无需清理'));
        return;
      }
      modal.confirm({
        title: tf('确认清理临时产物？'),
        content: (
          <div style={{ fontSize: 13, lineHeight: 1.8 }}>
            <div>将删除 <b>{dry.deleted_files}</b> 个文件、约 <b>{fmtBytes(dry.freed_bytes)}</b>，</div>
            <div>只删除 <code>{settings.retention_days}</code> 天以前的文件，<b>此操作不可恢复</b>。</div>
            {!!dry.errors?.length && <div style={{ color: '#d46b08' }}>预览发现 {dry.errors.length} 个被占用/无权限的文件将被跳过。</div>}
          </div>
        ),
        okText: tf('确认删除'), okButtonProps: { danger: true }, cancelText: tf('取消'),
        onOk: async () => {
          const { data: real } = await axiosInstance.post('/system/outputs/cleanup', null, {
            params: { dry_run: false, retention_days: settings.retention_days },
          });
          message.success(`${tf('已删除')} ${real?.deleted_files ?? 0} ${tf('个文件，释放')} ${fmtBytes(real?.freed_bytes)}`);
          await load(true);
        },
      });
    } catch { /* 拦截器已提示 */ } finally { setCleaning(false); }
  };

  const totalGb = (scan?.total_bytes || 0) / 1024 ** 3;
  const reclaimGb = (scan?.reclaimable_bytes || 0) / 1024 ** 3;
  const overWarn = settings ? totalGb >= settings.warn_gb : false;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
        <Typography.Title level={4} style={{ margin: 0 }}>{tf('临时产物清理')}</Typography.Title>
        <Text type="secondary" style={{ fontSize: 12 }}>outputs/ · {tf('探针/测试产物，可清理，非业务数据')}</Text>
      </div>
      <Alert
        type="info"
        showIcon
        message={tf('outputs/ 是探针与测试产物目录（Chrome profile、截图、日志），不属于业务数据，可安全清理')}
        description={(
          <span style={{ fontSize: 12 }}>
            {tf('刚刚实测：该目录曾累积 77GB，其中 320 个 Chrome profile 每个约 230MB。现已默认「保留 7 天、每天自动清理（超过告警阈值时）」；也可在这里手动清理。')}
          </span>
        )}
        action={<Button size="small" onClick={() => navigate('/admin/settings/platform-health')}>{tf('查看巡检')}</Button>}
      />

      <Row gutter={[12, 12]}>
        <Col xs={24} xl={16}>
          <Card
            size="small"
            title={<Space><FolderOpenOutlined /><Text strong>{tf('目录统计')}</Text><Tag color={overWarn ? 'red' : 'green'}>{overWarn ? tf('超阈值') : tf('正常')}</Tag></Space>}
            extra={<Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={() => void load(true)}>{tf('重新扫描')}</Button>}
          >
            <Descriptions size="small" column={3} bordered styles={{ label: { width: 92, fontSize: 12 }, content: { fontSize: 12 } }}>
              <Descriptions.Item label={tf('总体积')}><b>{fmtBytes(scan?.total_bytes)}</b></Descriptions.Item>
              <Descriptions.Item label={tf('文件数')}>{scan?.total_files ?? 0}</Descriptions.Item>
              <Descriptions.Item label={tf('目录数')}>{scan?.total_dirs ?? 0}</Descriptions.Item>
              <Descriptions.Item label={tf('可清理')}>
                <Text type={reclaimGb > 1 ? 'danger' : undefined}>{fmtBytes(scan?.reclaimable_bytes)}</Text>
                <span style={{ color: '#8c8c8c' }}>（{scan?.reclaimable_files ?? 0} 个文件）</span>
              </Descriptions.Item>
              <Descriptions.Item label={tf('最旧文件')}>{scan?.oldest || '—'}</Descriptions.Item>
              <Descriptions.Item label={tf('扫描时间')}>{scan?.scanned_at || '—'}</Descriptions.Item>
            </Descriptions>

            <div style={{ marginTop: 10, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {(scan?.buckets || []).map((b) => (
                <Tag key={b.label} style={{ marginInlineEnd: 0 }}>
                  {b.label}：{fmtBytes(b.bytes)} / {b.files}
                </Tag>
              ))}
            </div>

            <Table
              style={{ marginTop: 10 }}
              size="small"
              rowKey="name"
              pagination={false}
              scroll={{ y: 260 }}
              dataSource={scan?.top || []}
              columns={[
                { title: tf('一级目录'), dataIndex: 'name', ellipsis: true },
                { title: tf('大小'), dataIndex: 'bytes', width: 110, render: (v: number) => fmtBytes(v) },
                { title: tf('文件数'), dataIndex: 'files', width: 90 },
                { title: tf('最旧'), dataIndex: 'oldest', width: 160 },
                { title: tf('最新'), dataIndex: 'newest', width: 160 },
              ]}
            />
            <div style={{ marginTop: 6, fontSize: 11, color: '#8c8c8c' }}>
              {tf('根目录')}：<Text code style={{ fontSize: 11 }}>{scan?.root || '—'}</Text>
              {scan && !scan.exists && <span style={{ color: '#d46b08' }}>（目录不存在）</span>}
            </div>
          </Card>
        </Col>

        <Col xs={24} xl={8}>
          <Card size="small" title={<Text strong>{tf('清理策略')}</Text>} style={{ height: '100%' }}>
            <Space direction="vertical" size={12} style={{ width: '100%' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span>{tf('每日自动清理')}</span>
                <Switch checked={!!settings?.enabled} onChange={(v) => setSettings((s) => (s ? { ...s, enabled: v } : s))} />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span>{tf('保留期')}</span>
                <Select
                  style={{ width: 120 }}
                  value={settings?.retention_days ?? 7}
                  onChange={(v) => setSettings((s) => (s ? { ...s, retention_days: v } : s))}
                  options={[
                    { value: 7, label: tf('7 天（一周）') },
                    { value: 15, label: tf('15 天（半个月）') },
                    { value: 30, label: tf('30 天') },
                  ]}
                />
              </div>
              <Row gutter={8}>
                <Col span={12}>
                  <div style={{ fontSize: 12, color: '#8c8c8c', marginBottom: 4 }}>{tf('告警阈值 GB')}</div>
                  <InputNumber min={1} max={100000} value={settings?.warn_gb} style={{ width: '100%' }}
                    onChange={(v) => setSettings((s) => (s ? { ...s, warn_gb: Number(v || 1) } : s))} />
                </Col>
                <Col span={12}>
                  <div style={{ fontSize: 12, color: '#8c8c8c', marginBottom: 4 }}>{tf('严重阈值 GB')}</div>
                  <InputNumber min={1} max={100000} value={settings?.critical_gb} style={{ width: '100%' }}
                    onChange={(v) => setSettings((s) => (s ? { ...s, critical_gb: Number(v || 1) } : s))} />
                </Col>
              </Row>
              <Button type="primary" icon={<SaveOutlined />} loading={saving} onClick={() => void saveSettings()}>
                {tf('保存设置')}
              </Button>
              <Button danger icon={<DeleteOutlined />} loading={cleaning} onClick={() => void startClean()}>
                {tf('按保留期清理（先预览）')}
              </Button>
              <div style={{ fontSize: 11, color: '#8c8c8c', lineHeight: 1.7 }}>
                {tf('自动清理仅在总体积 ≥ 告警阈值时执行；删除后留痕（时间/数量/释放空间）。')}
                <br />
                {tf('上次清理')}：{settings?.last_run_at || '—'}
                {settings?.last_result?.deleted_files != null && (
                  <> · {tf('删除')} {settings.last_result.deleted_files} {tf('个 / 释放')} {fmtBytes(settings.last_result.freed_bytes || 0)}</>
                )}
              </div>
            </Space>
          </Card>
        </Col>
      </Row>
    </div>
  );
};

export default OutputsCleanupPage;
