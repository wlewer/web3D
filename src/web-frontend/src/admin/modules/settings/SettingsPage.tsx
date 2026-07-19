import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Form,
  Input,
  Popover,
  Space,
  Spin,
  Switch,
  Tabs,
  Tag,
  Typography,
  message,
  theme,
} from 'antd';
import {
  ApiOutlined,
  CheckCircleOutlined,
  CloudOutlined,
  CloseOutlined,
  EnvironmentOutlined,
  ExclamationCircleOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  InfoCircleOutlined,
  KeyOutlined,
  LinkOutlined,
  QuestionCircleOutlined,
  ReloadOutlined,
  SaveOutlined,
  SettingOutlined,
  SyncOutlined,
  ToolOutlined,
} from '@ant-design/icons';
import {
  type ApiKeyCategory,
  type ApiKeyItem,
  type EndpointItem,
  type EndpointUpdatePayload,
  settingsApi,
} from './api';

const { Title, Text, Paragraph, Link } = Typography;
const { useToken } = theme;

// =============== 工具函数 ===============

const maskValue = (value: string) => {
  if (!value || value.length <= 4) return value || '未配置';
  return `${value.slice(0, 4)}${'*'.repeat(Math.max(value.length - 8, 4))}${value.slice(-4)}`;
};

const valueRevealTag = (source: string, value?: string, token?: any) => {
  if (source === 'db') {
    return <Tag color="success">数据库</Tag>;
  }
  if (source === 'env' || (value && value.trim())) {
    return <Tag color="processing">环境变量</Tag>;
  }
  return <Tag color="warning">未配置</Tag>;
};

const categoryMeta: Record<string, { color: string; icon: React.ReactNode }> = {
  hunyuan3d: { color: '#1677ff', icon: <CloudOutlined /> },
  minio: { color: '#fa541c', icon: <ApiOutlined /> },
  oauth: { color: '#722ed1', icon: <LinkOutlined /> },
  smtp: { color: '#52c41a', icon: <ToolOutlined /> },
};

// =============== 自定义 Hook ===============

const useApiKeyConfigs = () => {
  const [categories, setCategories] = useState<Record<string, ApiKeyCategory> | undefined>(undefined);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const res = await settingsApi.getApiKeys();
      setCategories(res.data.categories);
    } catch (err) {
      console.error('获取 API 配置失败', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { categories, loading, refresh };
};

const useEndpoints = () => {
  const [endpoints, setEndpoints] = useState<EndpointItem[] | undefined>(undefined);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const res = await settingsApi.getEndpoints();
      const list = res.data.items || [];
      setEndpoints(list.sort((a: EndpointItem, b: EndpointItem) => (a.sortOrder || 0) - (b.sortOrder || 0)));
    } catch (err) {
      console.error('获取服务端点失败', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { endpoints, loading, refresh };
};

// =============== 单条配置项卡片 ===============

interface ConfigRowProps {
  item: ApiKeyItem;
  editedValue: string | undefined;
  showPassword: boolean;
  onValueChange: (value: string) => void;
  onTogglePassword: () => void;
  onToggleActive: (checked: boolean) => void;
}

const ConfigRow: React.FC<ConfigRowProps> = ({
  item,
  editedValue,
  showPassword,
  onValueChange,
  onTogglePassword,
  onToggleActive,
}) => {
  const { token } = useToken();
  const isUnconfigured = !item.value && item.source === 'none';
  const displayValue = editedValue ?? item.value ?? '';

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 16,
        padding: '12px 16px',
        borderRadius: 8,
        background: isUnconfigured ? token.colorWarningBg : token.colorFillTertiary,
        border: `1px solid ${isUnconfigured ? token.colorWarningBorder : token.colorBorderSecondary}`,
        marginBottom: 8,
        flexWrap: 'wrap',
      }}
    >
      <div style={{ flex: '1 1 280px', minWidth: 220 }}>
        <div style={{ fontWeight: 600, marginBottom: 4 }}>
          {item.label}
          <Tag
            size="small"
            style={{ marginLeft: 8, fontSize: 11 }}
            color={isUnconfigured ? 'warning' : 'default'}
          >
            {item.configKey}
          </Tag>
        </div>
        <Text type="secondary" style={{ fontSize: 12 }}>
          {item.description}
        </Text>
      </div>

      <div style={{ flex: '2 1 360px', minWidth: 260 }}>
        <Input
          value={displayValue}
          onChange={(e) => onValueChange(e.target.value)}
          placeholder={item.description || `请输入 ${item.label}`}
          type={item.isSecret && !showPassword ? 'password' : 'text'}
          suffix={
            item.isSecret ? (
              <Button
                type="text"
                size="small"
                icon={showPassword ? <EyeInvisibleOutlined /> : <EyeOutlined />}
                onClick={onTogglePassword}
              />
            ) : undefined
          }
          style={{ width: '100%' }}
          status={isUnconfigured ? 'warning' : undefined}
        />
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 180 }}>
        <Space size={8}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            启用:
          </Text>
          <Switch
            size="small"
            checked={item.isActive}
            onChange={onToggleActive}
          />
        </Space>
        <div style={{ minWidth: 64 }}>{valueRevealTag(item.source, item.value, token)}</div>
      </div>
    </div>
  );
};

// =============== API 密钥配置 Tab ===============

const ApiKeyTab = () => {
  const { categories, loading, refresh } = useApiKeyConfigs();
  const [edited, setEdited] = useState<Record<string, string>>({});
  const [showGuide, setShowGuide] = useState(false);
  const [saving, setSaving] = useState(false);
  const [messageApi, contextHolder] = message.useMessage();
  const [showPassword, setShowPassword] = useState<Record<string, boolean>>({});
  const [activeKeys, setActiveKeys] = useState<string[]>(['hunyuan3d']);
  const { token } = useToken();

  // 自动高亮未配置项
  useEffect(() => {
    if (!categories) return;
    const unconfigured = Object.entries(categories).find(([cat, group]) => {
      if (cat !== 'hunyuan3d') return false;
      return group.items.some((it: any) => !it.value && it.source === 'none');
    });
    if (unconfigured) setShowGuide(true);
  }, [categories]);

  const handleSave = async () => {
    if (!categories) return;
    const itemsToUpdate: { id: string; value: string | null; isActive: boolean | null }[] = [];

    Object.entries(categories).forEach(([cat, group]) => {
      group.items.forEach((item) => {
        const key = `${item.category}.${item.configKey}`;
        if (edited[key] !== undefined) {
          itemsToUpdate.push({
            id: item.id,
            value: edited[key] || null,
            isActive: item.isActive,
          });
        }
      });
    });

    if (itemsToUpdate.length === 0) {
      messageApi.info('没有需要保存的修改');
      return;
    }

    setSaving(true);
    try {
      const res = await settingsApi.batchUpdateApiKeys(itemsToUpdate);
      messageApi.success(`保存成功，已更新 ${res.data.updatedCount} 项配置`);
      setEdited({});
      refresh();
    } catch (err: any) {
      messageApi.error(err?.response?.data?.detail || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleSync = async () => {
    try {
      const res = await settingsApi.syncApiKeyDefinitions();
      messageApi.success(`同步完成：新增 ${res.data.added} 项，更新 ${res.data.updated} 项`);
      refresh();
    } catch (err: any) {
      messageApi.error(err?.response?.data?.detail || '同步失败');
    }
  };

  const categoryOrder = useMemo(() => {
    if (!categories) return [];
    const order = ['hunyuan3d', 'minio', 'oauth', 'smtp'];
    return Object.keys(categories).sort((a, b) => {
      const ia = order.indexOf(a);
      const ib = order.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b);
    });
  }, [categories]);

  const isHunyuan3dConfigured = useMemo(() => {
    if (!categories?.hunyuan3d) return false;
    return categories.hunyuan3d.items.every(
      (it) => it.value && it.value.trim() !== '' && it.isActive,
    );
  }, [categories]);

  const renderCategoryCard = (categoryKey: string, group: ApiKeyCategory) => {
    const meta = categoryMeta[categoryKey] || { color: token.colorPrimary, icon: <SettingOutlined /> };
    const hasUnconfigured = group.items.some((it) => !it.value && it.source === 'none');

    return (
      <Card
        key={categoryKey}
        size="small"
        style={{
          marginBottom: 16,
          borderRadius: 10,
          borderLeft: `4px solid ${meta.color}`,
        }}
        title={
          <Space>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 28,
                height: 28,
                borderRadius: '50%',
                background: meta.color,
                color: '#fff',
                fontSize: 14,
              }}
            >
              {meta.icon}
            </span>
            <span style={{ fontWeight: 600, fontSize: 16 }}>{group.label}</span>
            {hasUnconfigured && (
              <Tag color="warning" icon={<ExclamationCircleOutlined />}>
                待配置
              </Tag>
            )}
          </Space>
        }
        extra={
          group.modelHint ? (
            <Tag color="blue" style={{ maxWidth: 400 }}>
              {group.modelHint}
            </Tag>
          ) : null
        }
      >
        {categoryKey === 'hunyuan3d' && (
          <Alert
            type="info"
            showIcon
            icon={<InfoCircleOutlined />}
            message="混元3D 模型配置"
            description="该分类下的 SecretId 和 SecretKey 用于专业版 3D 生成页面的 3 个 Hunyuan3D 模型。"
            style={{ marginBottom: 16 }}
          />
        )}
        {group.items.map((item) => {
          const key = `${item.category}.${item.configKey}`;
          return (
            <ConfigRow
              key={item.id}
              item={item}
              editedValue={edited[key]}
              showPassword={!!showPassword[key]}
              onValueChange={(value) =>
                setEdited((prev) => ({ ...prev, [key]: value }))
              }
              onTogglePassword={() =>
                setShowPassword((prev) => ({ ...prev, [key]: !prev[key] }))
              }
              onToggleActive={async (checked) => {
                setSaving(true);
                try {
                  await settingsApi.batchUpdateApiKeys([
                    { id: item.id, value: null, isActive: checked },
                  ]);
                  messageApi.success('状态已更新');
                  refresh();
                } catch (err: any) {
                  messageApi.error(err?.response?.data?.detail || '更新失败');
                } finally {
                  setSaving(false);
                }
              }}
            />
          );
        })}
      </Card>
    );
  };

  return (
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      {contextHolder}

      {/* 帮助指引 - 折叠为按钮 */}
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Popover
          placement="leftTop"
          title={
            <span>
              <LinkOutlined style={{ marginRight: 8 }} />
              腾讯混元3D API 密钥获取指引
            </span>
          }
          content={
            <Paragraph style={{ margin: 0, maxWidth: 360, fontSize: 13 }}>
              1. 登录腾讯云 → 2. 开通混元3D服务 → 3. 访问
              <a
                href="https://console.cloud.tencent.com/cam/capi"
                target="_blank"
                rel="noreferrer"
              >
                密钥管理页面
              </a>
              获取 SecretId + SecretKey → 4. 在下方填入 HUNYUAN3D_SECRET_ID 和
              HUNYUAN3D_SECRET_KEY → 5. 保存 → 6. 前往“专业版3D大模型”使用
            </Paragraph>
          }
        >
          <Button type="link" icon={<QuestionCircleOutlined />} size="small">
            密钥获取指引
          </Button>
        </Popover>
      </div>

      {/* 操作栏 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <Button
          type="primary"
          icon={<SaveOutlined />}
          loading={saving}
          onClick={handleSave}
          disabled={Object.keys(edited).length === 0}
          size="small"
        >
          保存修改
        </Button>
        <Button icon={<ReloadOutlined />} onClick={refresh} loading={loading} size="small">
          刷新
        </Button>
        <Button icon={<SyncOutlined />} onClick={handleSync} size="small">
          同步配置项
        </Button>
        <Tag
          color={isHunyuan3dConfigured ? 'success' : 'warning'}
          icon={isHunyuan3dConfigured ? <CheckCircleOutlined /> : <ExclamationCircleOutlined />}
          style={{ margin: 0 }}
        >
          {isHunyuan3dConfigured ? '混元3D 已配置' : '混元3D 未配置'}
        </Tag>
      </div>

      {/* 分类配置卡片 */}
      <Spin spinning={loading}>
        {categories && (
          <>
            {categoryOrder.map((key) =>
              renderCategoryCard(key, categories[key]),
            )}
          </>
        )}
      </Spin>
    </Space>
  );
};

// =============== 服务端点 Tab 组件 ===============

const EndpointField = ({
  item,
  value,
  onChange,
}: {
  item: EndpointItem;
  value: string;
  onChange: (val: string) => void;
}) => {
  return (
    <Form.Item
      label={
        <Space>
          <Text strong>{item.label}</Text>
          <Tag color="default" style={{ fontSize: 11 }}>
            {item.key}
          </Tag>
        </Space>
      }
      extra={item.description}
      style={{ marginBottom: 16 }}
    >
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={item.placeholder}
        prefix={<LinkOutlined />}
      />
    </Form.Item>
  );
};

const EndpointTab = () => {
  const { endpoints, loading, refresh } = useEndpoints();
  const [formValues, setFormValues] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [messageApi, contextHolder] = message.useMessage();

  useEffect(() => {
    if (endpoints) {
      const values: Record<string, string> = {};
      endpoints.forEach((ep) => {
        values[ep.key] = ep.value || '';
      });
      setFormValues(values);
    }
  }, [endpoints]);

  const handleSave = async () => {
    if (!endpoints) return;
    const payload: EndpointUpdatePayload[] = endpoints
      .filter((ep) => formValues[ep.key] !== undefined)
      .map((ep) => ({
        key: ep.key,
        value: formValues[ep.key] || '',
      }));

    setSaving(true);
    try {
      const res = await settingsApi.batchUpdateEndpoints(payload);
      messageApi.success(res.data.message || '服务端点保存成功');
      refresh();
    } catch (err: any) {
      messageApi.error(err?.response?.data?.detail || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Space direction="vertical" style={{ width: '100%' }} size="large">
      {contextHolder}
      <Alert
        type="info"
        showIcon
        message="服务端点配置"
        description="配置后端服务、对象存储、WebSocket 等连接地址。修改后刷新页面即可生效。"
      />
      <Card
        size="small"
        title={
          <Space>
            <EnvironmentOutlined />
            <span>端点配置</span>
          </Space>
        }
        extra={
          <Space>
            <Button icon={<ReloadOutlined />} onClick={refresh} loading={loading}>
              刷新
            </Button>
            <Button
              type="primary"
              icon={<SaveOutlined />}
              loading={saving}
              onClick={handleSave}
            >
              保存端点
            </Button>
          </Space>
        }
        style={{ borderRadius: 8 }}
      >
        <Spin spinning={loading}>
          <Form layout="vertical">
            {endpoints?.map((item) => (
              <EndpointField
                key={item.key}
                item={item}
                value={formValues[item.key] || ''}
                onChange={(val) =>
                  setFormValues((prev) => ({ ...prev, [item.key]: val }))
                }
              />
            ))}
          </Form>
        </Spin>
      </Card>
    </Space>
  );
};

// =============== 主页面 ===============

const SettingsPage: React.FC = () => {
  const [activeTab, setActiveTab] = useState('api-keys');
  const { token } = useToken();

  const items = [
    {
      key: 'api-keys',
      label: (
        <span>
          <KeyOutlined style={{ marginRight: 8 }} />
          API 密钥配置
        </span>
      ),
      children: <ApiKeyTab />,
    },
    {
      key: 'endpoints',
      label: (
        <span>
          <ApiOutlined style={{ marginRight: 8 }} />
          服务端点
        </span>
      ),
      children: <EndpointTab />,
    },
  ];

  return (
    <div style={{ padding: 16, background: token.colorBgLayout, minHeight: '100vh' }}>
      <Space direction="vertical" size="small" style={{ width: '100%' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 4 }}>
          <Title level={4} style={{ margin: 0 }}>
            <SettingOutlined />
            系统设置
          </Title>
          <Text type="secondary" style={{ fontSize: 13 }}>
            管理 API 密钥、服务端点等全局配置
          </Text>
        </div>

        <Card bodyStyle={{ padding: 12 }} style={{ borderRadius: 8 }}>
          <Tabs
            activeKey={activeTab}
            onChange={setActiveTab}
            items={items}
            type="card"
            size="small"
          />
        </Card>
      </Space>
    </div>
  );
};

export default SettingsPage;
