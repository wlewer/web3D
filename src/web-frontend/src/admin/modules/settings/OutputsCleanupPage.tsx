/**
 * OutputsCleanupPage —— 临时产物清理（系统管理 → 临时产物清理）
 * ------------------------------------------------------------------
 * 背景：outputs/ 曾 77GB（探针每轮一个 Chrome profile）；另有 .work、tests/data、
 * VR Lab 缓存、探针日志/截图等临时产物。用户要求：>7 天自动清理，且绝不误删模型/代码（红线）。
 *
 * 本页：多目录白名单统计（auto=每日自动；manual=只能手动；受保护目录只展示绝不删）；
 * 一键清理 auto / 单目录清理都先 dry-run 预览再确认；保留期 7/15/30；巡检联动 outputs_storage。
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, App as AntApp, Button, Card, Col, Descriptions, InputNumber, Row, Select, Space,
  Switch, Table, Tag, Typography,
} from 'antd';
import {
  DeleteOutlined, FolderOpenOutlined, ReloadOutlined, SafetyCertificateOutlined, SaveOutlined,
} from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import axiosInstance from '../../core/providers/axios';
import { tf } from '@/i18n/dict';

const { Text } = Typography;

interface Target {
  key: string; label: string; mode: 'auto' | 'manual'; rel: string; path: string;
  retention_days: number; exists: boolean; bytes: number; files: number;
  oldest?: string; newest?: string; reclaimable_bytes: number; reclaimable_files: number;
}
interface Protected { key: string; label: string; path: string; exists: boolean; bytes: number; files: number }
interface Settings {
  enabled: boolean; retention_days: number; warn_gb: number; critical_gb: number;
  last_run_at?: string | null; last_result?: { deleted_files?: number; freed_bytes?: number } | null;
}
interface Summary {
  total_bytes: number; total_files: number; reclaimable_bytes: number;
  targets: Target[]; protected: Protected[]; scanned_at: string; settings: Settings;
}

const fmtBytes = (n = 0): string => {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
};

const MODE_UI: Record<string, { color: string; text: string }> = {
  auto: { color: 'green', text: '自动清理' },
  manual: { color: 'gold', text: '仅手动' },
};

export const OutputsCleanupPage: React.FC = () => {
  const { modal, message } = AntApp.useApp();
  const navigate = useNavigate();
  const [data, setData] = useState<Summary | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busyKey, setBusyKey] = useState('');

  const load = useCallback(async (force = false) => {
    setLoading(true);
    try {
      const { data: s } = await axiosInstance.get('/system/temp/summary', { params: force ? { force: true } : {} });
      setData(s);
      setSettings(s?.settings || null);
    } catch { /* 拦截器已提示 */ } finally { setLoading(false); }
  }, []);

  useEffect(() => { void load(true); }, [load]);

  const saveSettings = async () => {
    if (!settings) return;
    setSaving(true);
    try {
      const { data: s } = await axiosInstance.put('/system/temp/settings', {
        enabled: settings.enabled,
        retention_days: settings.retention_days,
        warn_gb: settings.warn_gb,
        critical_gb: settings.critical_gb,
      });
      setSettings(s);
      message.success(tf('设置已保存'));
    } catch { /* 拦截器已提示 */ } finally { setSaving(false); }
  };

  const startClean = async (target: string, label: string) => {
    setBusyKey(target);
    try {
      const { data: dry } = await axiosInstance.post('/system/temp/cleanup', null, {
        params: { target, dry_run: true },
      });
      if (!dry?.deleted_files) {
        message.info(`${label}：${tf('没有超过保留期的可清理文件')}`);
        return;
      }
      modal.confirm({
        title: `${tf('确认清理')}：${label}`,
        content: (
          <div style={{ fontSize: 13, lineHeight: 1.8 }}>
            <div>将删除 <b>{dry.deleted_files}</b> 个文件、约 <b>{fmtBytes(dry.freed_bytes)}</b>。</div>
            <div style={{ color: '#8c8c8c' }}>
              只删除白名单目录内、超过保留期的文件；<b>模型 / 代码 / 文档 / 压缩包一律跳过</b>。此操作不可恢复。
            </div>
            {!!dry.errors?.length && <div style={{ color: '#d46b08' }}>有 {dry.errors.length} 个文件被占用/无权限，将跳过。</div>}
          </div>
        ),
        okText: tf('确认删除'), okButtonProps: { danger: true }, cancelText: tf('取消'),
        onOk: async () => {
          const { data: real } = await axiosInstance.post('/system/temp/cleanup', null, {
            params: { target, dry_run: false },
          });
          message.success(`${tf('已删除')} ${real?.deleted_files ?? 0} ${tf('个文件，释放')} ${fmtBytes(real?.freed_bytes)}`);
          await load(true);
        },
      });
    } catch { /* 拦截器已提示 */ } finally { setBusyKey(''); }
  };

  const totalGb = (data?.total_bytes || 0) / 1024 ** 3;
  const reclaimGb = (data?.reclaimable_bytes || 0) / 1024 ** 3;
  const protectedBytes = (data?.protected || []).reduce((n, p) => n + (p.bytes || 0), 0);
  const overWarn = settings ? totalGb >= settings.warn_gb : false;

  const columns = [
    { title: tf('名称'), dataIndex: 'label', key: 'label', ellipsis: true },
    {
      title: tf('模式'), dataIndex: 'mode', key: 'mode', width: 100,
      render: (m: string) => <Tag color={MODE_UI[m]?.color}>{tf(MODE_UI[m]?.text || m)}</Tag>,
    },
    {
      title: tf('大小'), dataIndex: 'bytes', key: 'bytes', width: 100,
      sorter: (a: Target, b: Target) => a.bytes - b.bytes, render: (v: number) => fmtBytes(v),
    },
    { title: tf('文件数'), dataIndex: 'files', key: 'files', width: 90 },
    { title: tf('最旧'), dataIndex: 'oldest', key: 'oldest', width: 150, render: (v: string) => v || '—' },
    {
      title: `${tf('可清理')}（${settings?.retention_days ?? 7}${tf('天')}）`, key: 'reclaim', width: 140,
      render: (_: unknown, r: Target) => (
        <Text type={r.reclaimable_bytes > 0 ? 'danger' : undefined}>{fmtBytes(r.reclaimable_bytes)}</Text>
      ),
    },
    {
      title: tf('操作'), key: 'op', width: 100,
      render: (_: unknown, r: Target) => (
        <Button size="small" danger icon={<DeleteOutlined />} loading={busyKey === r.key}
          onClick={() => void startClean(r.key, r.label)}>{tf('清理')}</Button>
      ),
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
        <Typography.Title level={4} style={{ margin: 0 }}>{tf('临时产物清理')}</Typography.Title>
        <Text type="secondary" style={{ fontSize: 12 }}>
          {tf('多目录白名单 · 超过保留期自动清理 · 模型/代码红线保护')}
        </Text>
      </div>

      <Alert
        type="info"
        showIcon
        message={tf('红线：模型（models/）、后端静态模型、封面、场景标注图、VR Lab 页面引用素材、代码与业务文档，永不删除')}
        description={(
          <span style={{ fontSize: 12 }}>
            {tf('只清理临时产物：outputs / .work / tests-data 图片 / VR Lab 缓存 / LOD 测试产物 / 探针日志与截图。删除前一律先预览，可单目录清理。')}
          </span>
        )}
        action={<Button size="small" onClick={() => navigate('/admin/settings/platform-health')}>{tf('查看巡检')}</Button>}
      />

      <Row gutter={[12, 12]}>
        <Col xs={24} xl={17}>
          <Card
            size="small"
            title={(
              <Space>
                <FolderOpenOutlined />
                <Text strong>{tf('清理目标')}</Text>
                <Tag color={overWarn ? 'red' : 'green'}>{overWarn ? tf('超阈值') : tf('正常')}</Tag>
              </Space>
            )}
            extra={<Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={() => void load(true)}>{tf('重新扫描')}</Button>}
          >
            <Descriptions size="small" column={4} bordered styles={{ label: { width: 84, fontSize: 12 }, content: { fontSize: 12 } }}>
              <Descriptions.Item label={tf('临时总量')}><b>{fmtBytes(data?.total_bytes)}</b></Descriptions.Item>
              <Descriptions.Item label={tf('文件数')}>{data?.total_files ?? 0}</Descriptions.Item>
              <Descriptions.Item label={tf('可清理')}>
                <Text type={reclaimGb > 1 ? 'danger' : undefined}>{fmtBytes(data?.reclaimable_bytes)}</Text>
              </Descriptions.Item>
              <Descriptions.Item label={`${tf('受保护')}（${tf('不删')}）`}>{fmtBytes(protectedBytes)}</Descriptions.Item>
            </Descriptions>

            <div style={{ margin: '10px 0' }}>
              <Button type="primary" danger icon={<DeleteOutlined />} loading={busyKey === 'auto'}
                onClick={() => void startClean('auto', tf('全部自动目标'))}>
                {tf('清理全部自动目标（先预览）')}
              </Button>
              <Text type="secondary" style={{ fontSize: 11, marginInlineStart: 8 }}>
                {tf('上次清理')}：{settings?.last_run_at || '—'}
                {settings?.last_result?.deleted_files != null && (
                  <> · {tf('删除')} {settings.last_result.deleted_files} {tf('个 / 释放')} {fmtBytes(settings.last_result.freed_bytes || 0)}</>
                )}
              </Text>
            </div>

            <Table
              size="small"
              rowKey="key"
              pagination={false}
              dataSource={data?.targets || []}
              columns={columns as any}
              scroll={{ x: 760 }}
            />

            <div style={{ marginTop: 12, fontSize: 12 }}>
              <Space size={6} style={{ marginBottom: 6 }}>
                <SafetyCertificateOutlined style={{ color: '#52c41a' }} />
                <Text strong>{tf('受红线保护（只展示，永不删除）')}</Text>
              </Space>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {(data?.protected || []).map((p) => (
                  <Tag key={p.key} color="green" style={{ marginInlineEnd: 0 }}>
                    {p.label}：{fmtBytes(p.bytes)}
                  </Tag>
                ))}
              </div>
            </div>
            <div style={{ marginTop: 6, fontSize: 11, color: '#8c8c8c' }}>
              {tf('扫描时间')}：{data?.scanned_at || '—'}
            </div>
          </Card>
        </Col>

        <Col xs={24} xl={7}>
          <Card size="small" title={<Text strong>{tf('清理策略')}</Text>} style={{ height: '100%' }}>
            <Space direction="vertical" size={12} style={{ width: '100%' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span>{tf('每日自动清理（auto 目标）')}</span>
                <Switch checked={!!settings?.enabled} onChange={(v) => setSettings((s) => (s ? { ...s, enabled: v } : s))} />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span>{tf('保留期')}</span>
                <Select
                  style={{ width: 150 }}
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
              <div style={{ fontSize: 11, color: '#8c8c8c', lineHeight: 1.7 }}>
                {tf('自动清理仅在临时总量 ≥ 告警阈值时执行；只处理 auto 目标。')}
                <br />
                {tf('数据库备份（backups/）仅手动、只删 web3d.db.bak-* 且保留最新 1 份；代码压缩包与业务文档永不删。')}
              </div>
            </Space>
          </Card>
        </Col>
      </Row>
    </div>
  );
};

export default OutputsCleanupPage;
