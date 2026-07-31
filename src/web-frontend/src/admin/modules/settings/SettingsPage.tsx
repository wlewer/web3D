import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Button,
  Collapse,
  Input,
  Radio,
  Select,
  Space,
  Spin,
  Switch,
  Tabs,
  Tag,
  Typography,
  Alert,
  message,
  theme,
} from 'antd';
import {
  ApiOutlined,
  CheckCircleOutlined,
  CloudOutlined,
  ExclamationCircleOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  InfoCircleOutlined,
  KeyOutlined,
  QuestionCircleOutlined,
  ReloadOutlined,
  SaveOutlined,
  SettingOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import {
  type ApiKeyCategory,
  type ApiKeyItem,
  settingsApi,
} from './api';
import ServiceEndpointPanel from './ServiceEndpointPanel';

const { Text, Paragraph } = Typography;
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
};

// 全部混元3D生成模型（与专业版生成页 PROFESSIONAL_MODELS 对齐）
// 让管理员一眼看出「这组密钥服务哪些生成模型」
const HUNYUAN3D_MODELS: { icon: string; label: string; version: string }[] = [
  { icon: '🎯', label: 'hy-3d-3.0 标准版', version: 'hy-3d-3.0' },
  { icon: '✨', label: 'hy-3d-3.1 专业版', version: 'hy-3d-3.1' },
  { icon: '⚡', label: 'HY-3D-Express 极速版', version: 'HY-3D-Express' },
];

// 配置分类 ↔ 生成模型（分类级展示，所有混元密钥共同驱动这 3 个模型）
const CATEGORY_MODELS: Record<string, { icon: string; label: string; version: string }[]> = {
  hunyuan3d: HUNYUAN3D_MODELS,
};

// 每条密钥 → 服务的生成模型（按 configKey 精确映射，做到「每条密钥对应哪个模型」一目了然）
const KEY_MODELS: Record<string, { icon: string; label: string }[]> = {
  HUNYUAN3D_SECRET_ID: HUNYUAN3D_MODELS,
  HUNYUAN3D_SECRET_KEY: HUNYUAN3D_MODELS,
};

// 非密钥类枚举配置项的下拉/分段选项
const MODE_OPTIONS = [
  { label: 'cloud（真实调用腾讯混元）', value: 'cloud' },
  { label: 'mock（仅返回示例模型，不消耗配额）', value: 'mock' },
];
const API_VERSION_OPTIONS = [
  { label: 'pro 专业版（多图 / 3.1）', value: 'pro' },
  { label: 'rapid 快速版', value: 'rapid' },
];

const KEY_ROLE: Record<string, { color: string; text: string }> = {
  HUNYUAN3D_MODE: {
    color: 'gold',
    text: '总开关：cloud = 真实调用腾讯（上面密钥才生效）；mock = 仅模拟返回示例模型',
  },
  HUNYUAN3D_API_VERSION: { color: 'default', text: '全局默认 API 版本（3.1 专业版需 pro）' },
  HUNYUAN3D_ENDPOINT: { color: 'default', text: 'API 站点：选 intl 走国际站（免费资源包）；选 domestic 走国内站' },
};

// 专业版生成页面路由（点击可直达，确认配置对应的模型）
const MODELS_LINK = '/admin/professional/generation';

// 分区卡片：让「选站点 → 填密钥 → 高级设置」步骤清晰可见
const SectionCard: React.FC<{
  title: React.ReactNode;
  step?: string;
  accent?: string;
  extra?: React.ReactNode;
  children: React.ReactNode;
}> = ({ title, step, accent, extra, children }) => {
  const { token } = theme.useToken();
  return (
    <div
      style={{
        border: `1px solid ${token.colorBorderSecondary}`,
        borderLeft: `3px solid ${accent || token.colorPrimary}`,
        borderRadius: 12,
        padding: '14px 18px',
        marginBottom: 12,
        background: token.colorBgContainer,
        boxShadow: '0 1px 2px rgba(0, 0, 0, 0.03)',
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12,
          marginBottom: 12,
        }}
      >
        <Space size={10}>
          {step && (
            <span
              style={{
                display: 'inline-flex',
                width: 24,
                height: 24,
                borderRadius: '50%',
                background: accent || token.colorPrimary,
                color: '#fff',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              {step}
            </span>
          )}
          <Text strong style={{ fontSize: 15 }}>
            {title}
          </Text>
        </Space>
        {extra}
      </div>
      {children}
    </div>
  );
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

// =============== 单条配置项卡片 ===============

interface ConfigRowProps {
  item: ApiKeyItem;
  editedValue: string | undefined;
  showPassword: boolean;
  onValueChange: (value: string) => void;
  onTogglePassword: () => void;
  onToggleActive: (checked: boolean) => void;
  // 该密钥服务的生成模型（非空时展示「用于」标签，做到密钥↔模型一目了然）
  modelNames?: { icon: string; label: string }[];
  // 非密钥类配置项的角色说明
  roleHint?: { color: string; text: string };
  // 下拉选项（提供时渲染下拉框而非文本输入，用于 API 站点等枚举配置）
  options?: { label: string; value: string }[];
}

const ConfigRow: React.FC<ConfigRowProps> = ({
  item,
  editedValue,
  showPassword,
  onValueChange,
  onTogglePassword,
  onToggleActive,
  modelNames,
  roleHint,
  options,
}) => {
  const { token } = useToken();
  const isUnconfigured = !item.value && item.source === 'none';
  const displayValue = editedValue ?? item.value ?? '';

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 16,
        padding: '10px 4px',
        borderBottom: `1px solid ${token.colorBorderSecondary}`,
      }}
    >
      {/* 左：固定宽度标签列（不再被拉伸，避免与控件间大片空白） */}
      <div style={{ flex: '0 0 210px', minWidth: 0 }}>
        <div
          style={{
            fontWeight: 600,
            fontSize: 14,
            marginBottom: 2,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          {item.label}
          <Tag
            size="small"
            style={{
              fontSize: 11,
              margin: 0,
              fontFamily: 'monospace',
              background: token.colorFillTertiary,
              color: token.colorTextSecondary,
              border: 'none',
            }}
          >
            {item.configKey}
          </Tag>
        </div>
        <Text type="secondary" style={{ fontSize: 12 }}>
          {item.description}
        </Text>
        {roleHint && (
          <div style={{ marginTop: 4, fontSize: 12, color: token.colorTextSecondary, lineHeight: 1.5 }}>
            <InfoCircleOutlined style={{ marginRight: 4, color: token.colorInfo }} />
            {roleHint.text}
          </div>
        )}
      </div>

      {/* 右：控件列（限宽，避免超宽拉伸） */}
      <div
        style={{
          flex: 1,
          minWidth: 0,
          maxWidth: 380,
          display: 'flex',
          alignItems: 'center',
          gap: 12,
        }}
      >
        {options ? (
          <Select
            value={displayValue || undefined}
            onChange={(v) => onValueChange(v)}
            options={options}
            style={{ width: '100%' }}
            status={isUnconfigured ? 'warning' : undefined}
          />
        ) : (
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
        )}
        {item.isSecret && (
          <Space size={8} style={{ flexShrink: 0 }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              启用
            </Text>
            <Switch size="small" checked={item.isActive} onChange={onToggleActive} />
          </Space>
        )}
        {item.isSecret && <div style={{ minWidth: 64 }}>{valueRevealTag(item.source, item.value, token)}</div>}
      </div>
    </div>
  );
};

// =============== SecretId / SecretKey 合并行 ===============
// 两者配对使用，合并为一行填写，避免重复标题与重复的「用于生成模型」映射
const SecretPairRow: React.FC<{
  idItem: ApiKeyItem;
  keyItem: ApiKeyItem;
  idValue: string;
  keyValue: string;
  showId: boolean;
  showKey: boolean;
  onIdChange: (v: string) => void;
  onKeyChange: (v: string) => void;
  onToggleIdPwd: () => void;
  onToggleKeyPwd: () => void;
  onToggleActive: (checked: boolean) => void;
  modelNames: { icon: string; label: string }[];
}> = ({
  idItem,
  keyItem,
  idValue,
  keyValue,
  showId,
  showKey,
  onIdChange,
  onKeyChange,
  onToggleIdPwd,
  onToggleKeyPwd,
  onToggleActive,
  modelNames,
}) => {
  const { token } = useToken();
  const active = idItem.isActive && keyItem.isActive;
  return (
    <div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12,
          marginBottom: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span
            style={{
              display: 'inline-flex',
              width: 28,
              height: 28,
              borderRadius: 8,
              background: 'rgba(114, 46, 209, 0.10)',
              color: '#722ed1',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 15,
            }}
          >
            <KeyOutlined />
          </span>
          <div>
            <div style={{ fontWeight: 600, fontSize: 14 }}>腾讯云密钥</div>
            <Text type="secondary" style={{ fontSize: 12 }}>
              SecretId 与 SecretKey 配对使用，须填写同一账号
            </Text>
          </div>
        </div>
        <Space size={8}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            启用
          </Text>
          <Switch size="small" checked={active} onChange={onToggleActive} />
          {!active && (
            <Tag color="warning" style={{ margin: 0, fontSize: 11 }}>
              已停用
            </Tag>
          )}
        </Space>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <div>
          <div
            style={{
              fontSize: 12,
              color: token.colorTextSecondary,
              marginBottom: 6,
              fontWeight: 500,
            }}
          >
            SecretId
          </div>
          <Input
            value={idValue}
            onChange={(e) => onIdChange(e.target.value)}
            placeholder="请输入 SecretId"
            disabled={!active}
            style={{ width: '100%' }}
          />
        </div>
        <div>
          <div
            style={{
              fontSize: 12,
              color: token.colorTextSecondary,
              marginBottom: 6,
              fontWeight: 500,
            }}
          >
            SecretKey
          </div>
          <Input
            value={keyValue}
            onChange={(e) => onKeyChange(e.target.value)}
            placeholder="请输入 SecretKey"
            disabled={!active}
            type={showKey ? 'text' : 'password'}
            suffix={
              <Button
                type="text"
                size="small"
                icon={showKey ? <EyeInvisibleOutlined /> : <EyeOutlined />}
                onClick={onToggleKeyPwd}
              />
            }
            style={{ width: '100%' }}
          />
        </div>
      </div>

      {modelNames && modelNames.length > 0 && (
        <div
          style={{
            marginTop: 14,
            paddingTop: 12,
            borderTop: `1px dashed ${token.colorBorderSecondary}`,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <Text type="secondary" style={{ fontSize: 12 }}>
            🔗 用于生成模型
          </Text>
          {modelNames.map((m) => (
            <Tag key={m.label} color="blue" style={{ margin: 0, fontSize: 12 }}>
              {m.icon} {m.label}
            </Tag>
          ))}
        </div>
      )}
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
    const order = ['hunyuan3d'];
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

  const renderCategoryBody = (categoryKey: string, group: ApiKeyCategory) => {
    // 把配对密钥 SecretId / SecretKey 合并为一行
    const secretIdItem = group.items.find((i) => i.configKey === 'HUNYUAN3D_SECRET_ID');
    const secretKeyItem = group.items.find((i) => i.configKey === 'HUNYUAN3D_SECRET_KEY');
    // 站点单独置顶处理，不再混入「其余项」
    const endpointItem = group.items.find((i) => i.configKey === 'HUNYUAN3D_ENDPOINT');
    const otherItems = group.items.filter(
      (i) =>
        i.configKey !== 'HUNYUAN3D_SECRET_ID' &&
        i.configKey !== 'HUNYUAN3D_SECRET_KEY' &&
        i.configKey !== 'HUNYUAN3D_ENDPOINT',
    );
    // 当前选中的站点（优先用未保存的编辑值，便于实时提示）
    const endpointKey = endpointItem ? `${categoryKey}.${endpointItem.configKey}` : '';
    const endpointVal = endpointItem
      ? edited[endpointKey] ?? endpointItem.value ?? 'domestic'
      : 'domestic';
    const isIntl = endpointVal === 'intl';

    return (
      <div>
        {/* ① 选择 API 站点 —— 置顶、醒目，直接决定下面密钥用哪个账号 */}
        {endpointItem && (
          <SectionCard
            title="选择 API 站点"
            step="1"
            accent="#1677ff"
            extra={
              <Tag color={isIntl ? 'green' : 'blue'}>
                {isIntl ? '已选：国际站 intl' : '已选：国内站 domestic'}
              </Tag>
            }
          >
            <Radio.Group
              optionType="button"
              buttonStyle="solid"
              value={endpointVal}
              onChange={(e) =>
                setEdited((prev) => ({ ...prev, [endpointKey]: e.target.value }))
              }
              style={{ marginBottom: 10 }}
            >
              <Radio.Button value="domestic">国内站 domestic</Radio.Button>
              <Radio.Button value="intl">国际站 intl（免费资源包）</Radio.Button>
            </Radio.Group>
            <div>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {isIntl
                  ? '已选择国际站：调用走腾讯混元「免费资源包」账号。请在 ② 填写【国际站账号】的 SecretId / SecretKey（与国内站账号不同）。'
                  : '已选择国内站：请在 ② 填写【国内站账号】的 SecretId / SecretKey。'}
              </Text>
            </div>
          </SectionCard>
        )}

        {/* ② 腾讯云密钥：一次性填写 SecretId + SecretKey，映射只显示一次 */}
        {secretIdItem && secretKeyItem && (
          <SectionCard
            title="腾讯云密钥（SecretId / SecretKey）"
            step="2"
            accent="#722ed1"
            extra={
              <Tag color={isIntl ? 'green' : 'blue'}>
                {isIntl ? '用于国际站' : '用于国内站'}
              </Tag>
            }
          >
            <SecretPairRow
              idItem={secretIdItem}
              keyItem={secretKeyItem}
              idValue={edited[`${categoryKey}.${secretIdItem.configKey}`] ?? secretIdItem.value ?? ''}
              keyValue={edited[`${categoryKey}.${secretKeyItem.configKey}`] ?? secretKeyItem.value ?? ''}
              showId={!!showPassword[secretIdItem.configKey]}
              showKey={!!showPassword[secretKeyItem.configKey]}
              onIdChange={(v) =>
                setEdited((prev) => ({ ...prev, [`${categoryKey}.${secretIdItem.configKey}`]: v }))
              }
              onKeyChange={(v) =>
                setEdited((prev) => ({ ...prev, [`${categoryKey}.${secretKeyItem.configKey}`]: v }))
              }
              onToggleIdPwd={() =>
                setShowPassword((prev) => ({
                  ...prev,
                  [secretIdItem.configKey]: !prev[secretIdItem.configKey],
                }))
              }
              onToggleKeyPwd={() =>
                setShowPassword((prev) => ({
                  ...prev,
                  [secretKeyItem.configKey]: !prev[secretKeyItem.configKey],
                }))
              }
              onToggleActive={async (checked) => {
                setSaving(true);
                try {
                  await settingsApi.batchUpdateApiKeys([
                    { id: secretIdItem.id, value: null, isActive: checked },
                    { id: secretKeyItem.id, value: null, isActive: checked },
                  ]);
                  messageApi.success('状态已更新');
                  refresh();
                } catch (err: any) {
                  messageApi.error(err?.response?.data?.detail || '更新失败');
                } finally {
                  setSaving(false);
                }
              }}
              modelNames={KEY_MODELS[secretIdItem.configKey]}
            />
          </SectionCard>
        )}

        {/* ③ 运行模式与版本（高级设置） */}
        <SectionCard title="运行模式与版本（高级）" step="3" accent="#fa8c16">
          {otherItems.map((item) => {
            const key = `${item.category}.${item.configKey}`;
            const rowModels = KEY_MODELS[item.configKey];
            const roleHint = KEY_ROLE[item.configKey];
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
                modelNames={rowModels}
                roleHint={roleHint}
                options={
                  item.configKey === 'HUNYUAN3D_MODE'
                    ? MODE_OPTIONS
                    : item.configKey === 'HUNYUAN3D_API_VERSION'
                      ? API_VERSION_OPTIONS
                      : undefined
                }
              />
            );
          })}
        </SectionCard>
      </div>
    );
  };

  return (
    <div style={{ maxWidth: 1280, margin: '0 auto', padding: '4px 4px 24px' }}>
      {contextHolder}

      {/* 顶部标题操作条 */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-end',
          gap: 16,
          flexWrap: 'wrap',
          marginBottom: 24,
          paddingBottom: 16,
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <div>
          <div
            style={{
              fontSize: 22,
              fontWeight: 700,
              display: 'flex',
              alignItems: 'center',
              gap: 10,
            }}
          >
            <CloudOutlined style={{ color: token.colorPrimary }} />
            API 密钥配置
          </div>
          <div style={{ fontSize: 13, color: token.colorTextSecondary, marginTop: 6 }}>
            系统设置 · 配置腾讯混元3D 生成模型所需的密钥与 API 站点
          </div>
        </div>
        <Space size={8} wrap>
          <Button icon={<SyncOutlined />} onClick={handleSync}>
            同步配置项
          </Button>
          <Button icon={<ReloadOutlined />} onClick={refresh} loading={loading}>
            刷新
          </Button>
          <Button
            type="primary"
            icon={<SaveOutlined />}
            loading={saving}
            onClick={handleSave}
            disabled={Object.keys(edited).length === 0}
          >
            保存修改
          </Button>
          {Object.keys(edited).length > 0 && (
            <Tag color="gold">{Object.keys(edited).length} 项待保存</Tag>
          )}
        </Space>
      </div>

      {/* 双栏：左概览 / 右配置 */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(260px, 320px) minmax(0, 1fr)',
          gap: 24,
          alignItems: 'start',
        }}
      >
        {/* 左侧固定概览栏 */}
        <aside
          style={{
            position: 'sticky',
            top: 24,
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}
        >
          {/* 概览 */}
          <div
            style={{
              background: token.colorBgContainer,
              border: `1px solid ${token.colorBorderSecondary}`,
              borderRadius: 12,
              padding: '16px 18px',
            }}
          >
            <div
              style={{
                fontSize: 12,
                fontWeight: 600,
                color: token.colorTextSecondary,
                letterSpacing: 0.5,
                marginBottom: 12,
              }}
            >
              配置概览
            </div>
            <Space size={8} style={{ marginBottom: 12 }}>
              <Tag
                color={isHunyuan3dConfigured ? 'success' : 'warning'}
                icon={isHunyuan3dConfigured ? <CheckCircleOutlined /> : <ExclamationCircleOutlined />}
                style={{ margin: 0, fontSize: 13, padding: '4px 10px' }}
              >
                {isHunyuan3dConfigured ? '混元3D 已配置' : '混元3D 未配置'}
              </Tag>
            </Space>
            <div style={{ fontSize: 12, color: token.colorTextSecondary, lineHeight: 1.8 }}>
              运行模式需设为 <b>cloud</b> 才真实调用腾讯；mock 仅返回示例模型。
            </div>
          </div>

          {/* 关联生成模型 */}
          <div
            style={{
              background: token.colorBgContainer,
              border: `1px solid ${token.colorBorderSecondary}`,
              borderRadius: 12,
              padding: '16px 18px',
            }}
          >
            <div
              style={{
                fontSize: 12,
                fontWeight: 600,
                color: token.colorTextSecondary,
                marginBottom: 14,
              }}
            >
              关联生成模型
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {HUNYUAN3D_MODELS.map((m) => (
                <div key={m.version} style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: 36,
                      height: 36,
                      borderRadius: 10,
                      background: token.colorPrimaryBg,
                      color: token.colorPrimary,
                      fontSize: 17,
                      flexShrink: 0,
                    }}
                  >
                    {m.icon}
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>{m.label}</div>
                    <div
                      style={{
                        fontSize: 11,
                        color: token.colorTextSecondary,
                        fontFamily: 'monospace',
                      }}
                    >
                      {m.version}
                    </div>
                  </div>
                  <Tag color="blue" style={{ margin: 0, fontSize: 11 }}>
                    已接入
                  </Tag>
                </div>
              ))}
            </div>
            <a
              href={MODELS_LINK}
              target="_blank"
              rel="noreferrer"
              style={{ fontSize: 12, marginTop: 14, display: 'inline-block' }}
            >
              前往生成页核对 →
            </a>
          </div>

          {/* 密钥获取指引 */}
          <div
            style={{
              background: token.colorBgContainer,
              border: `1px solid ${token.colorBorderSecondary}`,
              borderRadius: 12,
              padding: '16px 18px',
            }}
          >
            <div
              style={{
                fontSize: 12,
                fontWeight: 600,
                color: token.colorTextSecondary,
                marginBottom: 10,
                display: 'flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <QuestionCircleOutlined />
              密钥获取指引
            </div>
            <Paragraph
              style={{ margin: 0, fontSize: 12, color: token.colorTextSecondary, lineHeight: 1.9 }}
            >
              1. 登录腾讯云并开通混元3D 服务
              <br />
              2. 在{' '}
              <a
                href="https://console.cloud.tencent.com/cam/capi"
                target="_blank"
                rel="noreferrer"
              >
                密钥管理
              </a>{' '}
              获取 SecretId / SecretKey
              <br />
              3. 在右侧填写并保存
            </Paragraph>
          </div>
        </aside>

        {/* 右侧配置表单 */}
        <div>
          <Spin spinning={loading}>
            <Tabs
              defaultActiveKey="keys"
              size="middle"
              items={[
                {
                  key: 'keys',
                  label: (
                    <span>
                      <KeyOutlined /> API 密钥配置
                    </span>
                  ),
                  children: categories ? (
                    <Collapse
                      items={categoryOrder.map((key) => {
                        const group = categories[key];
                        const meta =
                          categoryMeta[key] || { color: token.colorPrimary, icon: <SettingOutlined /> };
                        const hasUnconfigured = group.items.some(
                          (it) => !it.value && it.source === 'none',
                        );
                        const models = CATEGORY_MODELS[key];
                        return {
                          key,
                          label: (
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                width: '100%',
                              }}
                            >
                              <Space size={8}>
                                <span
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    width: 24,
                                    height: 24,
                                    borderRadius: '50%',
                                    background: meta.color,
                                    color: '#fff',
                                    fontSize: 12,
                                  }}
                                >
                                  {meta.icon}
                                </span>
                                <span style={{ fontWeight: 600 }}>{group.label}</span>
                              </Space>
                              <span
                                style={{
                                  fontSize: 12,
                                  color: models
                                    ? token.colorTextSecondary
                                    : hasUnconfigured
                                    ? token.colorWarning
                                    : token.colorSuccess,
                                }}
                              >
                                {models
                                  ? `关联 ${models.length} 个生成模型`
                                  : hasUnconfigured
                                  ? '待配置'
                                  : '已配置'}
                              </span>
                            </div>
                          ),
                          children: renderCategoryBody(key, group),
                        };
                      })}
                      activeKey={activeKeys}
                      onChange={(keys) => setActiveKeys(keys as string[])}
                      size="small"
                    />
                  ) : null,
                },
                {
                  key: 'endpoint',
                  label: (
                    <span>
                      <ApiOutlined /> 部署访问地址
                    </span>
                  ),
                  children: (
                    <>
                      <Alert
                        type="info"
                        showIcon
                        style={{ marginBottom: 12 }}
                        message="静态包部署后，在此填写后端 API 地址（IP:端口），前端将动态指向它，无需改代码或重新打包。"
                      />
                      <ServiceEndpointPanel />
                    </>
                  ),
                },
              ]}
            />
          </Spin>
        </div>
      </div>
    </div>
  );
};

// =============== 主页面 ===============

const SettingsPage: React.FC = () => {
  const { token } = useToken();
  return (
    <div style={{ padding: 24, background: token.colorBgLayout, minHeight: '100vh' }}>
      <ApiKeyTab />
    </div>
  );
};

export default SettingsPage;
