/**
 * OutputsCleanupPage —— 临时产物清理（系统管理 → 临时产物清理）
 * ------------------------------------------------------------------
 * 2026-11-13 按用户要求重排：
 *   · 顶部不再放标题+大段说明，只保留一个「红线说明」图标按钮（tooltip 里写清边界）；
 *   · 页签 ①「清理目标」：按目录汇总（原有能力），表格分页、底部留白，避免被底部浮动球遮挡；
 *   · 页签 ②「可删除文件」：文件级清单（临时/测试/一次性脚本），支持勾选清理与一键清理；
 *     脚本默认不参与"一键清理"，必须勾选或显式打开开关（被文档/配置引用的脚本会标"不可删"）。
 * 红线：models/、后端静态模型、封面、标注图、VR Lab 引用素材、代码与业务文档永不删除。
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  App as AntApp, Badge, Button, Card, Checkbox, Col, Descriptions, Input, InputNumber, Row, Select,
  Space, Switch, Table, Tabs, Tag, Tooltip, Typography,
} from 'antd';
import {
  DeleteOutlined, ExclamationCircleOutlined, FolderOpenOutlined, ReloadOutlined,
  SafetyCertificateOutlined, SaveOutlined, SearchOutlined,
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
interface FileItem {
  path: string; rel: string; name: string; category: string; category_label: string;
  mode: 'auto' | 'manual' | 'script'; size: number; mtime: string; age_days: number;
  deletable: boolean; reason: string;
}
interface FilePage {
  items: FileItem[]; total: number; total_bytes: number;
  deletable_files: number; deletable_bytes: number; page: number; page_size: number; scanned_at: string;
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
  script: { color: 'purple', text: '一次性脚本' },
};

export const OutputsCleanupPage: React.FC = () => {
  const { modal, message } = AntApp.useApp();
  const navigate = useNavigate();
  const [tab, setTab] = useState('targets');

  const [data, setData] = useState<Summary | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busyKey, setBusyKey] = useState('');

  // 文件级清单
  const [filePage, setFilePage] = useState<FilePage | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [fileMode, setFileMode] = useState<'all' | 'auto' | 'manual' | 'script'>('all');
  const [fileQ, setFileQ] = useState('');
  const [onlyDeletable, setOnlyDeletable] = useState(true);
  const [includeScripts, setIncludeScripts] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [selected, setSelected] = useState<string[]>([]);
  const [fileBusy, setFileBusy] = useState(false);

  const load = useCallback(async (force = false) => {
    setLoading(true);
    try {
      const { data: s } = await axiosInstance.get('/system/temp/summary', { params: force ? { force: true } : {} });
      setData(s);
      setSettings(s?.settings || null);
    } catch { /* 拦截器已提示 */ } finally { setLoading(false); }
  }, []);

  const loadFiles = useCallback(async () => {
    setFileLoading(true);
    try {
      const { data: s } = await axiosInstance.get('/system/temp/files', {
        params: { mode: fileMode, q: fileQ, page, page_size: pageSize, only_deletable: onlyDeletable },
      });
      setFilePage(s);
    } catch { /* 拦截器已提示 */ } finally { setFileLoading(false); }
  }, [fileMode, fileQ, page, pageSize, onlyDeletable]);

  useEffect(() => { void load(true); }, [load]);
  useEffect(() => { void loadFiles(); }, [loadFiles]);
  useEffect(() => { setSelected([]); }, [fileMode, fileQ, onlyDeletable]);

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
          </div>
        ),
        okText: tf('确认删除'), okButtonProps: { danger: true }, cancelText: tf('取消'),
        onOk: async () => {
          const { data: real } = await axiosInstance.post('/system/temp/cleanup', null, {
            params: { target, dry_run: false },
          });
          message.success(`${tf('已删除')} ${real?.deleted_files ?? 0} ${tf('个文件，释放')} ${fmtBytes(real?.freed_bytes)}`);
          await load(true); await loadFiles();
        },
      });
    } catch { /* 拦截器已提示 */ } finally { setBusyKey(''); }
  };

  /** 文件级清理：先 dry-run 预览，确认后执行 */
  const startCleanFiles = async (paths: string[] | null) => {
    setFileBusy(true);
    try {
      const body = {
        paths: paths || [], all_deletable: !paths, include_scripts: includeScripts,
        dry_run: true, mode: fileMode,
      };
      const { data: dry } = await axiosInstance.post('/system/temp/cleanup-files', body);
      if (!dry?.deleted_files) {
        message.info(dry?.skipped_count
          ? `${tf('没有可删除文件')}（${dry.skipped_count} ${tf('个被规则跳过')}）`
          : tf('没有可删除文件'));
        return;
      }
      modal.confirm({
        title: paths ? `${tf('确认清理所选')}（${dry.deleted_files}）` : tf('确认清理全部可删文件'),
        width: 560,
        content: (
          <div style={{ fontSize: 13, lineHeight: 1.8 }}>
            <div>将删除 <b>{dry.deleted_files}</b> 个文件、约 <b>{fmtBytes(dry.freed_bytes)}</b>。</div>
            <div style={{ color: '#8c8c8c' }}>
              {paths ? tf('仅删除你勾选的文件；') : tf('仅删除清单中「可删」的文件（脚本需单独勾选或打开开关）；')}
              模型 / 代码 / 文档 / 数据库一律跳过，此操作不可恢复。
            </div>
            {!!dry.skipped_count && (
              <div style={{ color: '#d46b08', marginTop: 4 }}>
                {dry.skipped_count} {tf('个文件被规则跳过（未到保留期/被引用/不在白名单）')}
              </div>
            )}
          </div>
        ),
        okText: tf('确认删除'), okButtonProps: { danger: true }, cancelText: tf('取消'),
        onOk: async () => {
          const { data: real } = await axiosInstance.post('/system/temp/cleanup-files', { ...body, dry_run: false });
          message.success(`${tf('已删除')} ${real?.deleted_files ?? 0} ${tf('个文件，释放')} ${fmtBytes(real?.freed_bytes)}`);
          setSelected([]);
          await load(true); await loadFiles();
        },
      });
    } catch { /* 拦截器已提示 */ } finally { setFileBusy(false); }
  };

  const totalGb = (data?.total_bytes || 0) / 1024 ** 3;
  const reclaimGb = (data?.reclaimable_bytes || 0) / 1024 ** 3;
  const protectedBytes = (data?.protected || []).reduce((n, p) => n + (p.bytes || 0), 0);
  const overWarn = settings ? totalGb >= settings.warn_gb : false;

  const scriptDeletable = useMemo(
    () => (filePage?.items || []).filter((i) => i.mode === 'script' && i.deletable).length, [filePage]);
  const totalDeletable = filePage?.deletable_files ?? 0;

  const targetColumns = [
    { title: tf('名称'), dataIndex: 'label', key: 'label', ellipsis: true },
    {
      title: tf('模式'), dataIndex: 'mode', key: 'mode', width: 92,
      render: (m: string) => <Tag color={MODE_UI[m]?.color}>{tf(MODE_UI[m]?.text || m)}</Tag>,
    },
    {
      title: tf('大小'), dataIndex: 'bytes', key: 'bytes', width: 92,
      sorter: (a: Target, b: Target) => a.bytes - b.bytes, render: (v: number) => fmtBytes(v),
    },
    { title: tf('文件数'), dataIndex: 'files', key: 'files', width: 80 },
    { title: tf('最旧'), dataIndex: 'oldest', key: 'oldest', width: 136, render: (v: string) => v || '—' },
    {
      title: `${tf('可清理')}（${settings?.retention_days ?? 7}${tf('天')}）`, key: 'reclaim', width: 118,
      render: (_: unknown, r: Target) => (
        <Text type={r.reclaimable_bytes > 0 ? 'danger' : undefined}>{fmtBytes(r.reclaimable_bytes)}</Text>
      ),
    },
    {
      title: tf('操作'), key: 'op', width: 84,
      render: (_: unknown, r: Target) => (
        <Button size="small" danger icon={<DeleteOutlined />} loading={busyKey === r.key}
          onClick={() => void startClean(r.key, r.label)}>{tf('清理')}</Button>
      ),
    },
  ];

  const fileColumns = [
    {
      title: tf('文件'), dataIndex: 'name', key: 'name', ellipsis: true,
      render: (_: string, r: FileItem) => (
        <Tooltip title={r.rel}>
          <span style={{ fontSize: 12 }}>{r.name}</span>
        </Tooltip>
      ),
    },
    {
      title: tf('类别'), dataIndex: 'category_label', key: 'cat', width: 180,
      render: (v: string, r: FileItem) => <Tag color={MODE_UI[r.mode]?.color}>{tf(v)}</Tag>,
    },
    {
      title: tf('大小'), dataIndex: 'size', key: 'size', width: 100, align: 'right' as const,
      sorter: (a: FileItem, b: FileItem) => a.size - b.size, render: (v: number) => fmtBytes(v),
    },
    { title: tf('修改时间'), dataIndex: 'mtime', key: 'mtime', width: 150 },
    { title: tf('年龄'), dataIndex: 'age_days', key: 'age', width: 90, render: (v: number) => `${v} ${tf('天')}` },
    {
      title: tf('状态'), dataIndex: 'deletable', key: 'st', width: 220,
      render: (v: boolean, r: FileItem) => (
        <Tooltip title={r.reason}>
          <Tag color={v ? 'green' : 'default'} style={{ marginInlineEnd: 0 }}>
            {v ? tf('可删') : tf('不可删')} · {tf(r.reason).slice(0, 18)}
          </Tag>
        </Tooltip>
      ),
    },
  ];

  const targetsPane = (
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
            size="small" rowKey="key" dataSource={data?.targets || []} columns={targetColumns as any}
            pagination={{ pageSize: 10, showSizeChanger: false, showTotal: (t) => `${tf('共')} ${t} ${tf('项')}` }}
            scroll={{ x: 700 }}
          />

          <div style={{ marginTop: 12, fontSize: 12 }}>
            <Space size={6} style={{ marginBottom: 6 }}>
              <SafetyCertificateOutlined style={{ color: '#52c41a' }} />
              <Text strong>{tf('受红线保护（只展示，永不删除）')}</Text>
            </Space>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {(data?.protected || []).map((p) => (
                <Tag key={p.key} color="green" style={{ marginInlineEnd: 0 }}>{p.label}：{fmtBytes(p.bytes)}</Tag>
              ))}
            </div>
          </div>
          <div style={{ marginTop: 6, fontSize: 11, color: '#8c8c8c' }}>{tf('扫描时间')}：{data?.scanned_at || '—'}</div>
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
  );

  const filesPane = (
    <Card
      size="small"
      title={(
        <Space wrap>
          <DeleteOutlined />
          <Text strong>{tf('可删除文件')}</Text>
          <Text type="secondary" style={{ fontSize: 11 }}>
            {tf('临时产物 + 测试文件 + 一次性脚本；被引用的脚本标为不可删')}
          </Text>
        </Space>
      )}
      extra={(
        <Space size={8} wrap>
          <Checkbox checked={includeScripts} onChange={(e) => setIncludeScripts(e.target.checked)}>
            {tf('包含一次性脚本')}
          </Checkbox>
          <Button size="small" danger type="primary" icon={<DeleteOutlined />} loading={fileBusy}
            onClick={() => void startCleanFiles(null)}>
            {tf('一键清理可删文件')}
          </Button>
          <Button size="small" icon={<DeleteOutlined />} disabled={!selected.length} loading={fileBusy}
            onClick={() => void startCleanFiles(selected)}>
            {tf('清理所选')}{selected.length ? `（${selected.length}）` : ''}
          </Button>
        </Space>
      )}
    >
      <Space wrap style={{ marginBottom: 10 }} size={8}>
        <Select
          size="small" value={fileMode} onChange={(v) => { setFileMode(v); setPage(1); }} style={{ width: 160 }}
          options={[
            { value: 'all', label: tf('全部类型') },
            { value: 'auto', label: tf('自动清理目标') },
            { value: 'manual', label: tf('仅手动目标') },
            { value: 'script', label: tf('一次性脚本') },
          ]}
        />
        <Input
          size="small" allowClear prefix={<SearchOutlined />} style={{ width: 240 }}
          placeholder={tf('搜索文件名 / 路径')} value={fileQ}
          onChange={(e) => { setFileQ(e.target.value); setPage(1); }}
        />
        <Checkbox checked={onlyDeletable} onChange={(e) => { setOnlyDeletable(e.target.checked); setPage(1); }}>
          {tf('仅看可删')}
        </Checkbox>
        <Button size="small" icon={<ReloadOutlined />} loading={fileLoading} onClick={() => void loadFiles()}>
          {tf('刷新')}
        </Button>
        <Text type="secondary" style={{ fontSize: 11 }}>
          {tf('可删')} {totalDeletable} {tf('个 /')} {fmtBytes(filePage?.deletable_bytes)} · {tf('本页脚本')} {scriptDeletable}
        </Text>
      </Space>

      <Table
        size="small"
        rowKey="path"
        dataSource={filePage?.items || []}
        columns={fileColumns as any}
        loading={fileLoading}
        rowSelection={{
          selectedRowKeys: selected,
          onChange: (keys) => setSelected(keys as string[]),
          getCheckboxProps: (r: FileItem) => ({ disabled: !r.deletable }),
        }}
        pagination={{
          current: page, pageSize, total: filePage?.total ?? 0,
          showSizeChanger: true, pageSizeOptions: [20, 50, 100],
          showTotal: (t, range) => `${range[0]}-${range[1]} / ${t}`,
          onChange: (p, ps) => { setPage(p); setPageSize(ps); },
        }}
        scroll={{ x: 980 }}
      />
      <div style={{ marginTop: 8, fontSize: 11, color: '#8c8c8c' }}>
        {tf('清单口径：白名单目录内、未命中代码/文档/数据库/压缩包；临时与测试文件按保留期判定「可删」，脚本按「未被文档/配置/其他脚本引用」判定。')}
        {' '}{tf('扫描时间')}：{filePage?.scanned_at || '—'}
      </div>
    </Card>
  );

  return (
    // 底部留白：避免分页器被右下角浮动入口遮挡
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingBottom: 72 }}>
      <Tabs
        activeKey={tab}
        onChange={setTab}
        items={[
          { key: 'targets', label: <Space size={6}><FolderOpenOutlined />{tf('清理目标')}</Space>, children: targetsPane },
          { key: 'files', label: <Space size={6}><DeleteOutlined />{tf('可删除文件')}</Space>, children: filesPane },
        ]}
        tabBarExtraContent={{
          right: (
            <Tooltip
              placement="bottomRight"
              title={(
                <div style={{ fontSize: 12, lineHeight: 1.8 }}>
                  <div><b>{tf('红线（永不删除）')}</b>：models/、后端静态模型、封面、场景标注图、VR Lab 引用素材、代码与业务文档。</div>
                  <div>{tf('可清理')}：{fmtBytes(data?.reclaimable_bytes)} · {tf('受保护')}：{fmtBytes(protectedBytes)}</div>
                </div>
              )}
            >
              <Badge dot={overWarn} offset={[-2, 2]}>
                <Button
                  type="text" size="small" danger={overWarn}
                  icon={<ExclamationCircleOutlined style={{ fontSize: 16 }} />}
                  aria-label={tf('清理红线说明')}
                  onClick={() => navigate('/admin/settings/platform-health')}
                />
              </Badge>
            </Tooltip>
          ),
        }}
      />
    </div>
  );
};

export default OutputsCleanupPage;
