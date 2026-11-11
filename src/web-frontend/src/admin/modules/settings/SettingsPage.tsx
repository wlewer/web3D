import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, App, Button, Collapse, Input, Radio, Select, Space, Spin, Switch, Tag, Tabs, Tooltip, Typography, theme } from 'antd';
import type { TabsProps } from 'antd';
import {
  ApiOutlined,
  AimOutlined,
  BgColorsOutlined,
  CloudOutlined,
  CopyOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  InfoCircleOutlined,
  KeyOutlined,
  ReloadOutlined,
  SaveOutlined,
  SafetyOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import {
  type ApiKeyCategory,
  type AiLlmTestResult,
  settingsApi,
} from './api';
import ServiceEndpointPanel from './ServiceEndpointPanel';
import ModelProtectionPanel from './ModelProtectionPanel';
import EditorAppearancePanel from './EditorAppearancePanel';
import { tf } from '@/i18n/dict';

const { Text } = Typography;
const { useToken } = theme;

// =============== 工具函数 ===============

/**
 * 布尔配置值的容错解析。
 * 后端库里历史存量出现过 Python 风格 "True"/"False"（不是 "1"/"0"），
 * 原来只认 '1'/'true' 会把「已开启」渲染成关闭 —— 界面与库不一致，属假信息。
 */
export const parseBoolValue = (v: unknown): boolean =>
  ['1', 'true', 'yes', 'on'].includes(String(v ?? '').trim().toLowerCase());

/**
 * 分类去重：全局 axios 拦截器会把对象的 snake_case key 额外生成 camelCase 别名
 * （`ai_llm` → 再存一份 `aiLlm`），导致同一分类被手风琴渲染两次。
 * 这里用「分类自身的 canonical key」（item.category）作为唯一键，别名一律丢弃。
 */
export const dedupeCategories = (
  raw: Record<string, ApiKeyCategory> | undefined,
): Record<string, ApiKeyCategory> => {
  const out: Record<string, ApiKeyCategory> = {};
  for (const [k, group] of Object.entries(raw || {})) {
    if (!group || typeof group !== 'object') continue;
    const canonical = group.items?.[0]?.category || k;
    if (out[canonical]) continue;
    out[canonical] = group;
  }
  return out;
};


/**
 * 来源标签：依据 key 的来源（db / env / none）展示，不再把「有值即环境变量」误判。
 * - db：数据库已保存（绿色）
 * - env：来自环境变量（蓝色）
 * - none 且没有值：未配置（橙色）
 * - 其它（有值但来源未知）：已配置（默认灰）
 */
const SourceTag: React.FC<{ source: string; hasValue: boolean }> = ({ source, hasValue }) => {
  if (source === 'none' && !hasValue) {
    return <Tag color="warning" style={{ margin: 0 }}>{tf('未配置')}</Tag>;
  }
  if (source === 'db') {
    return <Tag color="success" style={{ margin: 0 }}>{tf('数据库')}</Tag>;
  }
  if (source === 'env') {
    return <Tag color="processing" style={{ margin: 0 }}>{tf('环境变量')}</Tag>;
  }
  return <Tag color="default" style={{ margin: 0 }}>{tf('已配置')}</Tag>;
};

/** 复制文本到剪贴板 */
const copyText = (text: string, msg: ReturnType<typeof App.useApp>['message']) => {
  if (!text) return;
  if (navigator.clipboard?.writeText) {
    navigator.clipboard
      .writeText(text)
      .then(() => msg.success('已复制到剪贴板'))
      .catch(() => msg.error('复制失败，请手动复制'));
  } else {
    msg.warning('当前环境不支持自动复制');
  }
};

// 步骤徽标
const StepBadge: React.FC<{ step: string; accent: string }> = ({ step, accent }) => (
  <span
    style={{
      display: 'inline-flex',
      width: 20,
      height: 20,
      borderRadius: '50%',
      background: accent,
      color: '#fff',
      alignItems: 'center',
      justifyContent: 'center',
      fontSize: 11,
      fontWeight: 700,
      flexShrink: 0,
    }}
  >
    {step}
  </span>
);

// 分类元信息（图标 / 主题色 / 描述）；未知分类在渲染处走兜底
const categoryMeta: Record<string, { accent: string; icon: React.ReactNode; desc: string }> = {
  hunyuan3d: {
    accent: '#1677ff',
    icon: <CloudOutlined />,
    desc: '腾讯混元3D 专业版生成所需的 SecretId / SecretKey 凭证与运行参数',
  },
  ai_llm: {
    accent: '#722ed1',
    icon: <AimOutlined />,
    desc: 'AI 大模型参数顾问（阿里百炼 / DeepSeek）。配置有效 key 后 AI 参数优化即可生效；免费额度耗尽时填入付费 key 即可恢复。',
  },
};

// 兜底推断字段输入类型（后端未返回 inputType 时使用）
const inferInputType = (configKey: string): 'secret' | 'bool' | 'enum' | 'url' | 'text' => {
  const k = configKey.toUpperCase();
  if (k.includes('SECRET') || k.includes('API_KEY') || k.includes('_KEY') || k.includes('PASSWORD') || k.includes('TOKEN'))
    return 'secret';
  if (k.includes('_ENABLED') || k.includes('_ENABLE')) return 'bool';
  if (k.includes('BASE_URL') || k.includes('ENDPOINT') || k.includes('URL')) return 'url';
  return 'text';
};

// 通用分类渲染：按后端 inputType / options 动态出控件（ai_llm 等动态处理）
// ★ 两列自适应网格铺满宽度；长描述统一走帮助图标，避免纵向堆叠导致看不到底部
const GenericCategoryBody: React.FC<{
  categoryKey: string;
  group: ApiKeyCategory;
  edited: Record<string, string | boolean>;
  setEdited: React.Dispatch<React.SetStateAction<Record<string, string | boolean>>>;
}> = ({ categoryKey, group, edited, setEdited }) => {
  const [reveal, setReveal] = useState<Record<string, boolean>>({});
  const { token } = useToken();
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: 18 }}>
      {group.items.map((item) => {
        const key = `${categoryKey}.${item.configKey}`;
        const inputType = item.inputType ?? inferInputType(item.configKey);
        const value = (edited[key] !== undefined ? edited[key] : item.value) as string;
        const boolVal: boolean =
          inputType === 'bool' &&
          (edited[key] !== undefined ? Boolean(edited[key]) : parseBoolValue(item.value));
        const control =
          inputType === 'bool' ? (
            <Switch checked={boolVal} onChange={(checked) => setEdited((prev) => ({ ...prev, [key]: checked }))} />
          ) : inputType === 'enum' ? (
            <Select
              value={value || undefined}
              onChange={(v) => setEdited((prev) => ({ ...prev, [key]: v }))}
              style={{ width: '100%' }}
              placeholder={tf('请选择')}
              options={item.options ?? []}
            />
          ) : inputType === 'secret' ? (
            <Input.Password
              value={value}
              onChange={(e) => setEdited((prev) => ({ ...prev, [key]: e.target.value }))}
              placeholder={item.placeholder ?? '请输入或粘贴密钥'}
              style={{ width: '100%', fontFamily: 'monospace' }}
              visibilityToggle={{
                visible: !!reveal[item.configKey],
                onVisibleChange: (v) => setReveal((p) => ({ ...p, [item.configKey]: v })),
              }}
            />
          ) : (
            <Input
              value={value}
              onChange={(e) => setEdited((prev) => ({ ...prev, [key]: e.target.value }))}
              type={inputType === 'url' ? 'url' : 'text'}
              placeholder={item.placeholder ?? '请输入'}
              style={{ width: '100%', fontFamily: 'monospace' }}
              suffix={
                value ? (
                  <Tooltip title={tf('复制')}>
                    <Button
                      type="text"
                      size="small"
                      icon={<CopyOutlined />}
                      onClick={() => navigator.clipboard?.writeText(value)}
                    />
                  </Tooltip>
                ) : undefined
              }
            />
          );
        return (
          <div key={item.id} style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
              <span style={{ fontWeight: 600, fontSize: 13 }}>{item.label}</span>
              {item.description && (
                <Tooltip title={item.description}>
                  <InfoCircleOutlined style={{ color: token.colorTextTertiary, fontSize: 12, cursor: 'help' }} />
                </Tooltip>
              )}
              <span style={{ marginLeft: 'auto' }}>
                <SourceTag source={item.source} hasValue={!!value} />
              </span>
            </div>
            {control}
          </div>
        );
      })}
    </div>
  );
};

/** 分区卡片：标题带图标 + 帮助提示（+ 可选步骤徽标），内容紧凑对齐 */
const SectionCard: React.FC<{
  title: React.ReactNode;
  icon?: React.ReactNode;
  step?: string;
  accent?: string;
  help?: React.ReactNode;
  extra?: React.ReactNode;
  children: React.ReactNode;
}> = ({ title, icon, step, accent, help, extra, children }) => {
  const { token } = useToken();
  const c = accent || token.colorPrimary;
  return (
    <div
      style={{
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: token.borderRadius,
        background: token.colorBgContainer,
        marginBottom: token.marginSM,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: `${token.paddingXS}px ${token.paddingSM}px`,
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        {step && <StepBadge step={step} accent={c} />}
        {icon && (
          <span
            style={{
              width: 26, height: 26, borderRadius: 6, flexShrink: 0,
              background: c, color: '#fff',
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 14,
            }}
          >
            {icon}
          </span>
        )}
        <Text strong style={{ fontSize: token.fontSize }}>
          {title}
        </Text>
        {help && (
          <Tooltip title={help}>
            <InfoCircleOutlined style={{ color: token.colorTextTertiary, fontSize: 13, cursor: 'help' }} />
          </Tooltip>
        )}
        {extra && <div style={{ marginLeft: 'auto' }}>{extra}</div>}
      </div>
      <div style={{ padding: token.paddingSM }}>{children}</div>
    </div>
  );
};

// 凭证字段（SecretId / SecretKey）
const SecretField: React.FC<{
  label: string;
  configKey: string;
  value: string;
  isSecret: boolean;
  reveal: boolean;
  onRevealToggle: () => void;
  onChange: (v: string) => void;
  source: string;
  sourceHasValue: boolean;
  messageApi: ReturnType<typeof App.useApp>['message'];
}> = ({ label, configKey, value, isSecret, reveal, onRevealToggle, onChange, source, sourceHasValue, messageApi }) => {
  const { token } = useToken();
  return (
    <div style={{ minWidth: 0 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 6,
        }}
      >
        <span style={{ fontSize: 12, color: token.colorTextSecondary, fontWeight: 500 }}>{label}</span>
        <SourceTag source={source} hasValue={sourceHasValue} />
      </div>
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={`请输入 ${label}`}
        type={isSecret && !reveal ? 'password' : 'text'}
        suffix={
          <Space size={2}>
            {isSecret && (
              <Button
                type="text"
                size="small"
                icon={reveal ? <EyeInvisibleOutlined /> : <EyeOutlined />}
                onClick={onRevealToggle}
              />
            )}
            <Button
              type="text"
              size="small"
              icon={<CopyOutlined />}
              onClick={() => copyText(value, messageApi)}
            />
          </Space>
        }
        style={{ width: '100%', fontFamily: 'monospace' }}
      />
      <div style={{ marginTop: 4 }}>
        <Text type="secondary" style={{ fontSize: 11, fontFamily: 'monospace' }}>
          {configKey}
        </Text>
      </div>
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
      setCategories(dedupeCategories(res.data.categories));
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

// =============== AI 参数顾问：连通性自检条 ===============
// 关键：只探 /models 会误判（Key 有效但模型未开通 → 403 Unpurchased），所以后端真发 1 token。
const AiLlmTestBar: React.FC = () => {
  const [testing, setTesting] = useState(false);
  const [res, setRes] = useState<AiLlmTestResult | null>(null);

  const run = async () => {
    setTesting(true);
    try {
      const { data } = await settingsApi.testAiLlmConfig();
      setRes(data);
    } catch (e: any) {
      setRes({
        ok: false,
        provider: '',
        model: '',
        error: e?.response?.data?.detail || e?.message || '测试请求失败',
        retryable: false,
      });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
      <Button size="small" onClick={run} loading={testing}>
        {tf('测试连通性（按已保存配置）')}
      </Button>
      <Text type="secondary" style={{ fontSize: 12 }}>
        {tf('真发 1 个 token；改完参数请先「保存修改」再测')}
      </Text>
      {res &&
        (res.ok ? (
          <Tag color="green">
            {tf('连通')} {res.provider}/{res.model} · {res.latency_ms}ms
          </Tag>
        ) : (
          <Space size={4} wrap>
            <Tag color={res.retryable ? 'orange' : 'red'}>
              {res.retryable ? tf('可重试') : tf('不可重试')}
            </Tag>
            <Text type="danger" style={{ fontSize: 12 }}>
              {res.provider ? `${res.provider}/${res.model}：` : ''}
              {res.error}
            </Text>
          </Space>
        ))}
    </div>
  );
};

// =============== API 密钥配置 Tab ===============
const ApiKeyTab = () => {
  const { categories, loading, refresh } = useApiKeyConfigs();
  const [edited, setEdited] = useState<Record<string, string | boolean>>({});
  const [showGuide, setShowGuide] = useState(false);
  const [saving, setSaving] = useState(false);
  const { message: messageApi } = App.useApp();
  const [showPassword, setShowPassword] = useState<Record<string, boolean>>({});
  const { token } = useToken();

  // 自动高亮未配置项（按分类动态判断：存在非开关类字段且未填值/仅环境变量）
  useEffect(() => {
    if (!categories) return;
    const unconfigured = Object.entries(categories).some(([_cat, group]) => {
      return group.items.some(
        (it) => it.inputType !== 'bool' && (!it.value || it.source === 'none' || it.source === 'env'),
      );
    });
    if (unconfigured) setShowGuide(true);
  }, [categories]);

  const handleSave = async () => {
    if (!categories) return;
    const itemsToUpdate: { id: string; value: string | null; isActive: boolean | null }[] = [];

    Object.entries(categories).forEach(([_cat, group]) => {
      group.items.forEach((item) => {
        const key = `${item.category}.${item.configKey}`;
        if (edited[key] !== undefined) {
          let val: string | null;
          if (typeof edited[key] === 'boolean') {
            val = edited[key] ? '1' : '0';
          } else {
            val = edited[key] || null;
          }
          itemsToUpdate.push({
            id: item.id,
            value: val,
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

  const renderCategoryBody = (categoryKey: string, group: ApiKeyCategory) => {
    // 非混元3D 分类（如 ai_llm）走通用动态渲染，按后端 inputType / options 出控件
    if (categoryKey !== 'hunyuan3d') {
      return (
        <div>
          {categoryKey === 'ai_llm' && <AiLlmTestBar />}
          <GenericCategoryBody categoryKey={categoryKey} group={group} edited={edited} setEdited={setEdited} />
        </div>
      );
    }
    const secretIdItem = group.items.find((i) => i.configKey === 'HUNYUAN3D_SECRET_ID');
    const secretKeyItem = group.items.find((i) => i.configKey === 'HUNYUAN3D_SECRET_KEY');
    const endpointItem = group.items.find((i) => i.configKey === 'HUNYUAN3D_ENDPOINT');

    const endpointKey = endpointItem ? `${categoryKey}.${endpointItem.configKey}` : '';
    const endpointVal = endpointItem
      ? edited[endpointKey] ?? endpointItem.value ?? 'domestic'
      : 'domestic';

    return (
      <div>
        {/* ① 选择 API 站点 */}
        {endpointItem && (
          <SectionCard title={tf('选择 API 站点')} step="1" accent="#1677ff">
            <Radio.Group
              optionType="button"
              buttonStyle="solid"
              value={endpointVal}
              onChange={(e) => setEdited((prev) => ({ ...prev, [endpointKey]: e.target.value }))}
            >
              <Radio.Button value="domestic">{tf('国内站')}</Radio.Button>
              <Radio.Button value="intl">{tf('国际站（免费资源包）')}</Radio.Button>
            </Radio.Group>
          </SectionCard>
        )}

        {/* ② 腾讯云密钥 */}
        {secretIdItem && secretKeyItem && (
          <SectionCard title={tf('腾讯云密钥')} step="2" accent="#722ed1">
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
              <SecretField
                label="SecretId"
                configKey={secretIdItem.configKey}
                value={String(edited[`${categoryKey}.${secretIdItem.configKey}`] ?? secretIdItem.value ?? '')}
                isSecret={!!secretIdItem.isSecret}
                reveal={!!showPassword[secretIdItem.configKey]}
                onRevealToggle={() =>
                  setShowPassword((prev) => ({
                    ...prev,
                    [secretIdItem.configKey]: !prev[secretIdItem.configKey],
                  }))
                }
                onChange={(v) =>
                  setEdited((prev) => ({ ...prev, [`${categoryKey}.${secretIdItem.configKey}`]: v }))
                }
                source={secretIdItem.source}
                sourceHasValue={!!(edited[`${categoryKey}.${secretIdItem.configKey}`] ?? secretIdItem.value)}
                messageApi={messageApi}
              />
              <SecretField
                label="SecretKey"
                configKey={secretKeyItem.configKey}
                value={String(edited[`${categoryKey}.${secretKeyItem.configKey}`] ?? secretKeyItem.value ?? '')}
                isSecret={!!secretKeyItem.isSecret}
                reveal={!!showPassword[secretKeyItem.configKey]}
                onRevealToggle={() =>
                  setShowPassword((prev) => ({
                    ...prev,
                    [secretKeyItem.configKey]: !prev[secretKeyItem.configKey],
                  }))
                }
                onChange={(v) =>
                  setEdited((prev) => ({ ...prev, [`${categoryKey}.${secretKeyItem.configKey}`]: v }))
                }
                source={secretKeyItem.source}
                sourceHasValue={!!(edited[`${categoryKey}.${secretKeyItem.configKey}`] ?? secretKeyItem.value)}
                messageApi={messageApi}
              />
            </div>
          </SectionCard>
        )}
      </div>
    );
  };

  // 手风琴面板：默认只展开第一个（hunyuan3D），其余按需展开
  const collapseItems = useMemo(() => {
    if (!categories) return [];
    return categoryOrder.map((key) => {
      const group = categories[key];
      const meta = categoryMeta[key] || { accent: token.colorPrimary, icon: <KeyOutlined />, desc: '' };
      const configured = group.items.filter((it) => it.value && it.source !== 'none').length;
      const total = group.items.length;
      const allSet = configured === total;
      return {
        key,
        label: (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '2px 0' }}>
            <span
              style={{
                width: 28, height: 28, borderRadius: 7, background: meta.accent, color: '#fff',
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 14, flexShrink: 0,
              }}
            >
              {meta.icon}
            </span>
            <span style={{ fontWeight: 600, fontSize: 14 }}>{group.label}</span>
            <Tag color={allSet ? 'success' : 'warning'} style={{ flexShrink: 0, margin: 0 }}>
              {allSet ? `${total}/${total}` : `${configured}/${total}`}
            </Tag>
          </div>
        ),
        children: <div style={{ padding: '4px 0 12px' }}>{renderCategoryBody(key, group)}</div>,
      };
    });
  }, [categories, categoryOrder, token]);

  const defaultActiveKey = categoryOrder.length > 0 ? [categoryOrder[0]] : [];

  // Tabs 页签项
  const tabItems: TabsProps['items'] = useMemo(() => [
    {
      key: 'keys',
      label: tf('密钥配置'),
      icon: <KeyOutlined />,
      children: (
        <>
          {/* 待配置指引 */}
          {showGuide && categories && (
            <Alert
              type="warning" showIcon closable onClose={() => setShowGuide(false)}
              style={{ marginBottom: 16 }}
              message="检测到部分密钥 / 参数尚未配置"
              description={
                <div>
                  <p style={{ margin: '0 0 4px' }}>{tf('以下分类的密钥 / 参数尚未配置完整：')}</p>
                  <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                    {Object.entries(categories)
                      .filter(([_cat, group]) =>
                        group.items.some(
                          (it) => it.inputType !== 'bool' && (!it.value || it.source === 'none' || it.source === 'env'),
                        ),
                      )
                      .map(([cat, group]) => (
                        <li key={cat}>
                          <strong>{group.label || cat}</strong>：{categoryMeta[cat]?.desc || '请在对应分类填写密钥'}
                        </li>
                      ))}
                  </ul>
                </div>
              }
            />
          )}

          {/* 手风琴分类 */}
          <Spin spinning={loading}>
            <Collapse
              items={collapseItems}
              defaultActiveKey={defaultActiveKey}
              size="large"
              style={{ background: token.colorBgContainer }}
            />
          </Spin>
        </>
      ),
    },
    {
      key: 'endpoint',
      label: tf('部署访问地址'),
      icon: <ApiOutlined />,
      children: (
        <>
          <div style={{ marginBottom: 12, fontSize: 13, color: token.colorTextSecondary }}>
            静态包部署后，在此填写后端 API 地址（IP:端口），前端将动态指向它，无需改代码或重新打包。
          </div>
          <ServiceEndpointPanel />
        </>
      ),
    },
    {
      key: 'protection',
      label: tf('模型保护'),
      icon: <SafetyOutlined />,
      children: (
        <>
          <div style={{ marginBottom: 12, fontSize: 13, color: token.colorTextSecondary }}>
            配置模型下载权限、防盗链等安全策略。
          </div>
          <ModelProtectionPanel />
        </>
      ),
    },
    {
      key: 'editor-appearance',
      label: tf('编辑器外观'),
      icon: <BgColorsOutlined />,
      children: <EditorAppearancePanel />,
    },
  ], [categories, showGuide, loading, collapseItems, defaultActiveKey, token]);

  const [activeTab, setActiveTab] = useState(() => {
    // 支持 ?tab=lod-convert 等深链接（便于从模型转换页一键跳到对应配置）
    try {
      return new URLSearchParams(window.location.search).get('tab') || 'keys';
    } catch {
      return 'keys';
    }
  });

  return (
    <div style={{ padding: token.paddingLG, background: token.colorBgLayout, minHeight: '100%' }}>
      {/* ===== 顶部页签栏 + 操作按钮 ===== */}
      <Tabs
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as string)}
        items={tabItems}
        size="large"
        tabBarExtraContent={
          <Space size={8} wrap>
            {activeTab === 'keys' && (
              <>
                <Button size="small" icon={<SyncOutlined />} onClick={handleSync}>{tf('同步')}</Button>
                <Button size="small" icon={<ReloadOutlined />} onClick={refresh} loading={loading}>{tf('刷新')}</Button>
                <Button
                  size="small" type="primary" icon={<SaveOutlined />} loading={saving}
                  onClick={handleSave} disabled={Object.keys(edited).length === 0}
                >
                  保存修改
                </Button>
                {Object.keys(edited).length > 0 && (
                  <Tag color="gold">{Object.keys(edited).length} 项待保存</Tag>
                )}
              </>
            )}
          </Space>
        }
      />
    </div>
  );
};

// =============== 主页面 ===============

const SettingsPage: React.FC = () => {
  const { token } = useToken();
  return (
    <div style={{ padding: token.paddingLG, background: token.colorBgLayout, minHeight: '100%' }}>
      <ApiKeyTab />
    </div>
  );
};

export default SettingsPage;
