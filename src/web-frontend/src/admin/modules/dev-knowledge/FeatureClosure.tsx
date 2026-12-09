import { useCallback, useEffect, useState } from 'react';
import { App as AntApp, Button, Modal, Progress, Space, Table, Tag, Tooltip, Typography } from 'antd';
import type { TableProps } from 'antd';
import { CheckCircleOutlined, LinkOutlined, SyncOutlined } from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { devKnowledgeApi } from './api';
import { STAGES } from './constants';
import type { FeatureStatus, FeatureSyncResult } from './types';

const { Text, Paragraph } = Typography;

export function FeatureClosureBadge({ featureKey }: { featureKey: string }) {
  const [feature, setFeature] = useState<FeatureStatus | null>(null);
  const { message } = AntApp.useApp();

  useEffect(() => {
    let active = true;
    void devKnowledgeApi.features().then((data) => {
      if (active) setFeature(data.features.find((row) => row.key === featureKey) || null);
    }).catch((error) => { if (active) message.error((error as Error).message); });
    return () => { active = false; };
  }, [featureKey, message]);

  const params = new URLSearchParams({ feature: featureKey });
  if (feature?.item_id) params.set('item', feature.item_id);
  return (
    <Link
      className="devkb-feature-badge"
      aria-label={`${feature?.title || '功能'}开发闭环`}
      to={`/admin/dev-knowledge?${params.toString()}`}
    >
      <Tag icon={feature?.assets_linked ? <CheckCircleOutlined /> : <LinkOutlined />} color={feature?.assets_linked ? 'success' : 'processing'} style={{ margin: 0 }}>
        {feature?.item_id ? `${feature.public_id} · ${feature.completion}%` : '功能闭环 · 待接入'}
      </Tag>
    </Link>
  );
}

export function FeatureCatalogModal({ open, initialFeatureKey, onClose, onSynced }: {
  open: boolean;
  initialFeatureKey?: string;
  onClose: () => void;
  onSynced: (result: FeatureSyncResult) => void;
}) {
  const { message } = AntApp.useApp();
  const [features, setFeatures] = useState<FeatureStatus[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await devKnowledgeApi.features();
      setFeatures(data.features);
      setSelected(data.features.filter((row) => row.key === initialFeatureKey || !row.assets_linked).map((row) => row.key));
    } catch (error) { message.error((error as Error).message); }
    finally { setLoading(false); }
  }, [initialFeatureKey, message]);

  useEffect(() => { if (open) void load(); }, [open, load]);

  const sync = async (keys: string[]) => {
    if (!keys.length) return;
    setSyncing(true);
    try {
      const result = await devKnowledgeApi.syncFeatures(keys);
      setFeatures(result.features);
      message.success(`同步完成：新建 ${result.created}，补关联 ${result.relations_added}`);
      onSynced(result);
    } catch (error) { message.error((error as Error).message); }
    finally { setSyncing(false); }
  };

  const columns: TableProps<FeatureStatus>['columns'] = [
    {
      title: '功能与入口', dataIndex: 'title', width: 270,
      render: (_: unknown, row) => (
        <Space direction="vertical" size={3}>
          <Text strong>{row.title}</Text>
          <Link to={row.route}>{row.route}</Link>
          <Text type="secondary" style={{ fontSize: 11 }}>清单 {row.manifest_version} · {row.project_name}</Text>
        </Space>
      ),
    },
    {
      title: '资产关联', dataIndex: 'assets', width: 210,
      render: (_: unknown, row) => {
        const linked = row.assets.filter((asset) => asset.linked).length;
        return (
          <Space direction="vertical" size={4}>
            <Progress percent={Math.round(linked / row.assets.length * 100)} size="small" />
            <Text type={row.missing_assets.length ? 'warning' : 'success'} style={{ fontSize: 11 }}>
              {row.missing_assets.length ? `缺 ${row.missing_assets.join('、')}` : `资产 ${linked}/${row.assets.length}（展开行看明细）`}
            </Text>
          </Space>
        );
      },
    },
    {
      title: '闭环任务', dataIndex: 'item_id', width: 160,
      render: (_: unknown, row) => row.item_id ? (
        <Space direction="vertical" size={3}>
          <Link to={`/admin/dev-knowledge?feature=${encodeURIComponent(row.key)}&item=${encodeURIComponent(row.item_id)}`}>{row.public_id}</Link>
          <Text type="secondary">{STAGES.find((stage) => stage.id === row.stage)?.name || row.stage}</Text>
        </Space>
      ) : <Tag color="warning">尚未创建</Tag>,
    },
    {
      title: '操作', key: 'action', width: 130,
      render: (_: unknown, row) => (
        <Tooltip title="只补缺失项目与资产，不覆盖人工决策">
          <Button size="small" icon={<SyncOutlined />} loading={syncing} onClick={() => void sync([row.key])}>同步</Button>
        </Tooltip>
      ),
    },
  ];

  return (
    <Modal
      title="功能闭环接入"
      open={open}
      onCancel={onClose}
      width={980}
      className="devkb-feature-catalog-modal"
      footer={[
        <Button key="close" onClick={onClose}>关闭</Button>,
        <Button key="sync" type="primary" icon={<SyncOutlined />} loading={syncing} disabled={!selected.length} onClick={() => void sync(selected)}>
          同步所选 {selected.length} 项
        </Button>,
      ]}
    >
      <Paragraph type="secondary" ellipsis={{ rows: 2 }}>
        版本化清单自动生成项目、标签与闭环任务，并关联页面、API、数据表、测试、文档和官方仓库；已有人工试错、证据与决策不会被覆盖。
      </Paragraph>
      <Table<FeatureStatus>
        rowKey="key"
        size="small"
        loading={loading}
        columns={columns}
        dataSource={features}
        rowSelection={{ selectedRowKeys: selected, onChange: (keys) => setSelected(keys.map(String)) }}
        pagination={false}
        scroll={{ y: 420 }}
        // ★ 2026-12-09：展开行显示资产明细（页面/API/数据表/测试/文档/仓库/脚本），
        //   统一入口脚本（script 资产）在此可查，纯展示零逻辑改动 [HONGYANG]
        expandable={{
          expandedRowRender: (row) => (
            <Space direction="vertical" size={4} style={{ width: '100%' }}>
              {row.assets.map((asset) => (
                <Space key={asset.key} size={6} wrap>
                  <Tag style={{ margin: 0 }} color={asset.asset_kind === 'script' ? 'geekblue' : asset.linked ? 'default' : 'warning'}>{asset.asset_kind}</Tag>
                  <Text strong style={{ fontSize: 12 }}>{asset.title}</Text>
                  {asset.path && <Text code style={{ fontSize: 11 }}>{asset.path}</Text>}
                  {asset.url && <a href={asset.url} target="_blank" rel="noreferrer" style={{ fontSize: 11 }}>{asset.url}</a>}
                  {!asset.linked && <Tag style={{ margin: 0 }} color="warning">未关联</Tag>}
                </Space>
              ))}
            </Space>
          ),
        }}
      />
      <style>{`.devkb-feature-badge{display:inline-flex;margin-left:8px}.devkb-feature-badge .ant-tag{vertical-align:middle}`}</style>
    </Modal>
  );
}
