/**
 * 系统设置 - API 密钥配置页面
 *
 * 独立路由页面：/admin/settings/api-keys
 *
 * 功能：
 * - 按分类展示所有 API 密钥配置项
 * - 密钥值脱敏显示（前3位 + 星号 + 后4位）
 * - 支持编辑和保存
 * - 显示值来源（数据库 / 环境变量 / 未配置）
 * - 保存后自动刷新列表
 */

import React, { useState, useEffect, useCallback } from 'react';
import {
  Card,
  Input,
  Switch,
  Button,
  Space,
  Tag,
  Alert,
  Spin,
  Tooltip,
  Typography,
  Table,
  message,
} from 'antd';
import {
  KeyOutlined,
  SaveOutlined,
  SyncOutlined,
  EyeOutlined,
  EyeInvisibleOutlined,
  EditOutlined,
  CheckOutlined,
  CloseOutlined,
} from '@ant-design/icons';
import { settingsApi, type ApiKeyCategory, type ApiKeyItem, type ApiKeyUpdateItem } from './api';

const { Title, Text } = Typography;

// 分类颜色映射
const categoryColors: Record<string, string> = {
  hunyuan3d: '#1677ff',
  tongyi3d: '#eb2f96',
  minio: '#52c41a',
  oauth: '#722ed1',
  smtp: '#fa8c16',
};

// 值来源标签配置
const sourceConfig: {
  [key: string]: { color: string; text: string };
} = {
  db: { color: 'green', text: '数据库' },
  env: { color: 'blue', text: '环境变量' },
  none: { color: 'default', text: '未配置' },
};

/**
 * API 密钥配置页面
 */
const SettingsPage: React.FC = () => {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [categories, setCategories] = useState<Record<string, ApiKeyCategory>>({});
  const [error, setError] = useState<string | null>(null);

  // 编辑状态
  const [editingIds, setEditingIds] = useState<Set<string>>(new Set());
  const [editValues, setEditValues] = useState<Record<string, string>>({});
  const [editActiveFlags, setEditActiveFlags] = useState<Record<string, boolean | null>>({});
  const [showValues, setShowValues] = useState<Set<string>>(new Set());

  // 加载密钥配置
  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await settingsApi.getApiKeys();
      setCategories(res.data.categories);
    } catch (err: any) {
      setError(err?.response?.data?.detail || '加载密钥配置失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // 编辑操作
  const handleStartEdit = (id: string) => {
    setEditingIds((prev) => new Set([...prev, id]));
    setEditValues((prev) => ({ ...prev, [id]: '' }));
  };

  const handleConfirmEdit = (id: string) => {
    setEditingIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  };

  const handleCancelEdit = (id: string) => {
    setEditingIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    setEditValues((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setEditActiveFlags((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const handleEditValueChange = (id: string, val: string) => {
    setEditValues((prev) => ({ ...prev, [id]: val }));
  };

  const handleToggleActive = (id: string, checked: boolean) => {
    setEditActiveFlags((prev) => ({ ...prev, [id]: checked }));
  };

  const handleToggleShowValue = (id: string) => {
    setShowValues((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // 保存所有修改
  const handleSave = async () => {
    if (editingIds.size === 0) {
      message.info('没有需要保存的修改');
      return;
    }

    setSaving(true);
    try {
      const items: ApiKeyUpdateItem[] = Array.from(editingIds).map((id) => ({
        id,
        value: editValues[id]?.trim() || null,
        isActive: editActiveFlags[id] ?? null,
      }));

      const res = await settingsApi.batchUpdateApiKeys(items);
      message.success(res.data.message);

      // 清除编辑状态
      setEditingIds(new Set());
      setEditValues({});
      setEditActiveFlags({});

      // 刷新列表
      await fetchData();
    } catch (err: any) {
      message.error(err?.response?.data?.detail || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  // 同步配置定义
  const handleSync = async () => {
    setSyncing(true);
    try {
      const res = await settingsApi.syncApiKeyDefinitions();
      message.success(res.data.message);
      await fetchData();
    } catch (err: any) {
      message.error(err?.response?.data?.detail || '同步失败');
    } finally {
      setSyncing(false);
    }
  };

  const hasEdits = editingIds.size > 0;

  // 把分类数据打平为表格数据源
  const flattenItems = Object.entries(categories).flatMap(([catKey, category]) =>
    category.items.map((item) => ({ ...item, _catKey: catKey }))
  );

  const columns = [
    {
      title: '配置项',
      key: 'label',
      width: 220,
      render: (_: any, record: ApiKeyItem & { _catKey: string }) => (
        <div>
          <div style={{ fontWeight: 500 }}>{record.label}</div>
          <div style={{ fontSize: 12, color: '#8c8c8c' }}>
            <code style={{ background: '#f5f5f5', padding: '0 4px', borderRadius: 3 }}>
              {record.configKey}
            </code>
          </div>
        </div>
      ),
    },
    {
      title: '分类',
      dataIndex: '_catKey',
      key: 'category',
      width: 120,
      render: (catKey: string) => (
        <Tag color={categoryColors[catKey] || 'default'}>
          {categories[catKey]?.label || catKey}
        </Tag>
      ),
    },
    {
      title: '值',
      key: 'value',
      render: (_: any, record: ApiKeyItem & { _catKey: string }) => {
        const isEditing = editingIds.has(record.id);

        if (isEditing) {
          return (
            <Space.Compact>
              <Input.Password
                style={{ width: 280 }}
                value={editValues[record.id] || ''}
                onChange={(e) => handleEditValueChange(record.id, e.target.value)}
                placeholder={record.value ? '留空则不修改' : `请输入${record.label}`}
              />
              <Tooltip title="确认修改">
                <Button type="primary" icon={<CheckOutlined />} onClick={() => handleConfirmEdit(record.id)} />
              </Tooltip>
              <Tooltip title="取消">
                <Button icon={<CloseOutlined />} onClick={() => handleCancelEdit(record.id)} />
              </Tooltip>
            </Space.Compact>
          );
        }

        return (
          <Space>
            <Input
              style={{ width: 240 }}
              value={showValues.has(record.id) ? record.value : (record.value || '(未配置)')}
              readOnly
              size="small"
            />
            {record.value && (
              <Tooltip title={showValues.has(record.id) ? '隐藏' : '显示'}>
                <Button
                  type="text"
                  size="small"
                  icon={showValues.has(record.id) ? <EyeInvisibleOutlined /> : <EyeOutlined />}
                  onClick={() => handleToggleShowValue(record.id)}
                />
              </Tooltip>
            )}
          </Space>
        );
      },
    },
    {
      title: '来源',
      key: 'source',
      width: 100,
      render: (_: any, record: ApiKeyItem & { _catKey: string }) => {
        const s = sourceConfig[record.source];
        return <Tag color={s.color}>{s.text}</Tag>;
      },
    },
    {
      title: '启用',
      key: 'is_active',
      width: 80,
      render: (_: any, record: ApiKeyItem & { _catKey: string }) => {
        if (editingIds.has(record.id)) {
          return (
            <Switch
              size="small"
              checked={editActiveFlags[record.id] ?? record.isActive}
              onChange={(checked) => handleToggleActive(record.id, checked)}
            />
          );
        }
        return <Switch size="small" checked={record.isActive} disabled />;
      },
    },
    {
      title: '说明',
      dataIndex: 'description',
      key: 'description',
      ellipsis: { showTitle: true },
      render: (text: string) =>
        text ? (
          <Tooltip title={text}>
            <Text type="secondary" style={{ fontSize: 12 }}>{text}</Text>
          </Tooltip>
        ) : null,
    },
    {
      title: '操作',
      key: 'action',
      width: 80,
      render: (_: any, record: ApiKeyItem & { _catKey: string }) => {
        if (editingIds.has(record.id)) return null;
        return (
          <Button
            type="link"
            size="small"
            icon={<EditOutlined />}
            onClick={() => handleStartEdit(record.id)}
          >
            编辑
          </Button>
        );
      },
    },
  ];

  return (
    <div>
      {/* 紧凑标题栏：标题 + 操作按钮同一行 */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 12,
        }}
      >
        <div>
          <Title level={4} style={{ margin: 0, fontSize: 18 }}>
            <KeyOutlined style={{ marginRight: 8 }} />
            API 密钥配置
          </Title>
          <Text type="secondary" style={{ fontSize: 12 }}>
            数据库配置优先级高于环境变量（.env），修改后立即生效。
          </Text>
        </div>
        <Space>
          <Tag color="green" style={{ fontSize: 12 }}>数据库 &gt; 环境变量 &gt; 默认值</Tag>
          <Tooltip title="同步预定义配置项（不会覆盖已有值）">
            <Button icon={<SyncOutlined />} onClick={handleSync} loading={syncing} size="small">
              同步配置项
            </Button>
          </Tooltip>
          <Button
            type="primary"
            icon={<SaveOutlined />}
            onClick={handleSave}
            loading={saving}
            disabled={!hasEdits}
            size="small"
          >
            保存修改{hasEdits ? ` (${editingIds.size})` : ''}
          </Button>
        </Space>
      </div>

      {/* 表格 */}
      <Spin spinning={loading}>
        {error ? (
          <Alert
            type="error"
            message="加载失败"
            description={error}
            showIcon
            action={
              <Button size="small" onClick={fetchData}>
                重试
              </Button>
            }
          />
        ) : (
          <Card size="small" bordered bodyStyle={{ padding: '12px 16px' }}>
            <Table
              dataSource={flattenItems}
              columns={columns}
              rowKey="id"
              pagination={{
                pageSize: 10,
                showSizeChanger: true,
                showQuickJumper: true,
                showTotal: (total: number) => `共 ${total} 条`,
                pageSizeOptions: [10, 20, 50],
              }}
              size="small"
              rowClassName={(record) =>
                editingIds.has(record.id) ? 'ant-table-row-editing' : ''
              }
              scroll={{ x: 'max-content' }}
            />
          </Card>
        )}
      </Spin>

      {/* 编辑行高亮样式 */}
      <style>{`
        .ant-table-row-editing {
          background-color: #f0f5ff !important;
        }
        .ant-table-row-editing:hover > td {
          background-color: #e6f4ff !important;
        }
      `}</style>
    </div>
  );
};

export default SettingsPage;
