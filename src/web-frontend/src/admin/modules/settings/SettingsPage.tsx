import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { App, Button, Input, Modal, Radio, Select, Space, Spin, Switch, Tag, Tabs, Tooltip, Typography, theme } from 'antd';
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

// =============== API 密钥配置 Tab（网格卡片 + 编辑弹框） ===============

/** 卡片展示值：未配置=null；开关→是/否；枚举→选项文案；secret→脱敏 */
function displayValue(item: ApiKeyCategory['items'][number]): string | null {
  const v = String(item.value ?? '');
  if (!v || item.source === 'none') return null;
  const type = item.inputType ?? inferInputType(item.configKey);
  if (type === 'bool') return parseBoolValue(v) ? '是' : '否';
  if (type === 'enum') {
    if (item.configKey.includes('ENDPOINT')) {
      if (v === 'domestic') return tf('国内站');
      if (v === 'intl') return tf('国际站');
    }
    const hit = (item.options ?? []).find((o) => String(o.value) === v);
    return hit ? String(hit.label) : v;
  }
  if (type === 'secret' || item.isSecret) {
    return v.length > 12 ? `${v.slice(0, 4)}${'*'.repeat(8)}${v.slice(-4)}` : '••••••';
  }
  return v;
}

/** provider 卡片：状态点 + 名称 + x/y 已配置 + code；参数两列；底部环境变量名 + 操作行 */
const ProviderCard: React.FC<{
  catKey: string;
  group: ApiKeyCategory;
  onEdit: () => void;
  onSync: () => void;
  onTest?: () => void;
  testing?: boolean;
}> = ({ catKey, group, onEdit, onSync, onTest, testing }) => {
  const { token } = useToken();
  const meta = categoryMeta[catKey] || { accent: token.colorPrimary, icon: <KeyOutlined />, desc: '' };
  const total = group.items.length;
  const configured = group.items.filter((it) => it.value && it.source !== 'none').length;
  const allSet = total > 0 && configured === total;
  const none = configured === 0;
  const dotColor = none ? token.colorTextQuaternary : allSet ? token.colorSuccess : token.colorWarning;
  const shown = group.items.slice(0, 6);

  return (
    <div
      data-provider-card={catKey}
      style={{
        background: token.colorBgContainer,
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: 10,
        boxShadow: '0 1px 2px rgba(0,0,0,.04)',
        padding: '14px 16px',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        minWidth: 0,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
        <span style={{ width: 8, height: 8, borderRadius: '50%', background: dotColor, flex: 'none' }} />
        <span style={{ width: 24, height: 24, borderRadius: 6, background: meta.accent, color: '#fff', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, flex: 'none' }}>
          {meta.icon}
        </span>
        <span style={{ fontWeight: 600, fontSize: 15, whiteSpace: 'nowrap' }}>{group.label || catKey}</span>
        <Tag color={allSet ? 'success' : none ? 'default' : 'warning'} style={{ margin: 0, fontSize: 11 }}>
          {configured}/{total} {tf('已配置')}
        </Tag>
        <span style={{ marginLeft: 'auto', fontSize: 12, color: token.colorTextQuaternary, fontFamily: 'monospace' }}>{catKey}</span>
      </div>

      <div style={{
        display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '8px 22px',
        borderTop: `1px dashed ${token.colorSplit}`, paddingTop: 10,
      }}>
        {shown.map((it) => {
          const masked = displayValue(it);
          return (
            <div key={it.id} style={{ display: 'flex', gap: 8, alignItems: 'baseline', minWidth: 0, fontSize: 13 }}>
              <span
                title={it.label}
                style={{ color: token.colorTextTertiary, flex: 'none', minWidth: 72, maxWidth: 104, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              >
                {String(it.label).split(/[（(]/)[0]}
              </span>
              <span
                title={masked || undefined}
                style={{
                  color: masked ? token.colorText : token.colorWarning,
                  fontFamily: (it.isSecret || inferInputType(it.configKey) !== 'text' && inferInputType(it.configKey) !== 'bool' && inferInputType(it.configKey) !== 'enum') ? 'monospace' : undefined,
                  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                }}
              >
                {masked ?? tf('未配置')}
              </span>
            </div>
          );
        })}
      </div>

      <div style={{ fontSize: 11, color: token.colorTextQuaternary, fontFamily: 'monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {tf('环境变量')}：{group.items.map((it) => it.configKey).join(' · ')}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 12, borderTop: `1px solid ${token.colorSplit}`, paddingTop: 8, fontSize: 13 }}>
        <Button type="link" size="small" style={{ padding: 0 }} onClick={onEdit}>{tf('编辑')}</Button>
        {onTest && (
          <Button type="link" size="small" style={{ padding: 0 }} loading={testing} onClick={onTest}>{tf('测试连通')}</Button>
        )}
        <Button type="link" size="small" style={{ padding: 0 }} onClick={onSync}>{tf('从环境同步')}</Button>
      </div>
    </div>
  );
};

const ApiKeyTab = () => {
  const { categories, loading, refresh } = useApiKeyConfigs();
  const [editCat, setEditCat] = useState<string | null>(null);
  const [edited, setEdited] = useState<Record<string, string | boolean>>({});
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const { message: messageApi } = App.useApp();
  const { token } = useToken();

  const saveCategory = async () => {
    if (!categories || !editCat) return;
    const group = categories[editCat];
    const itemsToUpdate: { id: string; value: string | null; isActive: boolean | null }[] = [];
    group.items.forEach((item) => {
      const key = `${item.category}.${item.configKey}`;
      if (edited[key] === undefined) return;
      const val = typeof edited[key] === 'boolean' ? ((edited[key] as boolean) ? '1' : '0') : ((edited[key] as string) || null);
      itemsToUpdate.push({ id: item.id, value: val, isActive: item.isActive });
    });
    if (!itemsToUpdate.length) {
      messageApi.info(tf('没有需要保存的修改'));
      return;
    }
    setSaving(true);
    try {
      const res = await settingsApi.batchUpdateApiKeys(itemsToUpdate);
      messageApi.success(tf(`保存成功，已更新 ${res.data.updatedCount} 项配置`));
      setEdited({});
      setEditCat(null);
      refresh();
    } catch (err: any) {
      messageApi.error(err?.response?.data?.detail || tf('保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const handleSync = async () => {
    try {
      const res = await settingsApi.syncApiKeyDefinitions();
      messageApi.success(tf(`同步完成：新增 ${res.data.added} 项，更新 ${res.data.updated} 项`));
      refresh();
    } catch (err: any) {
      messageApi.error(err?.response?.data?.detail || tf('同步失败'));
    }
  };

  const handleTestAi = async () => {
    setTesting(true);
    try {
      const { data } = await settingsApi.testAiLlmConfig();
      if (data.ok) messageApi.success(tf(`连通：${data.provider}/${data.model} · ${data.latency_ms}ms`));
      else messageApi.error(`${data.provider ? `${data.provider}/${data.model}：` : ''}${data.error || tf('连通失败')}`);
    } catch (e: any) {
      messageApi.error(e?.response?.data?.detail || e?.message || tf('测试请求失败'));
    } finally {
      setTesting(false);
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

  const tabItems: TabsProps['items'] = useMemo(() => [
    {
      key: 'keys',
      label: tf('密钥配置'),
      icon: <KeyOutlined />,
      children: (
        <Spin spinning={loading}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 560px), 1fr))', gap: 14 }}>
            {categoryOrder.map((key) => {
              const group = categories?.[key];
              if (!group) return null;
              return (
                <ProviderCard
                  key={key}
                  catKey={key}
                  group={group}
                  onEdit={() => { setEdited({}); setEditCat(key); }}
                  onSync={handleSync}
                  onTest={key === 'ai_llm' ? handleTestAi : undefined}
                  testing={testing}
                />
              );
            })}
          </div>
        </Spin>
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
  ], [categories, categoryOrder, loading, testing, token]);

  const [activeTab, setActiveTab] = useState(() => {
    try {
      return new URLSearchParams(window.location.search).get('tab') || 'keys';
    } catch {
      return 'keys';
    }
  });

  const editGroup = editCat && categories ? categories[editCat] : null;

  return (
    <div style={{ padding: token.paddingLG, background: token.colorBgLayout, minHeight: '100%' }}>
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
              </>
            )}
          </Space>
        }
      />

      <Modal
        title={(
          <Space size={8}>
            <span style={{ width: 8, height: 8, borderRadius: '50%', background: editGroup && editGroup.items.every((it) => it.value && it.source !== 'none') ? token.colorSuccess : token.colorWarning }} />
            {tf('编辑')}{editGroup ? `「${editGroup.label}」` : ''}
          </Space>
        )}
        open={!!editCat && !!editGroup}
        onCancel={() => { setEditCat(null); setEdited({}); }}
        width={720}
        destroyOnHidden
        footer={(
          <Space>
            <Button onClick={() => { setEditCat(null); setEdited({}); }}>{tf('取消')}</Button>
            <Button type="primary" loading={saving} onClick={() => void saveCategory()}>{tf('保存')}</Button>
          </Space>
        )}
      >
        {editGroup && editCat && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14, paddingTop: 4 }}>
            {(() => {
              const missing = editGroup.items.filter((it) => it.inputType !== 'bool' && (!it.value || it.source === 'none' || it.source === 'env'));
              return missing.length > 0 ? (
                <div style={{ background: '#fff7e6', border: '1px solid #ffe7ba', color: '#d46b08', borderRadius: 6, padding: '8px 10px', fontSize: 12 }}>
                  {tf(`该 provider 还有 ${missing.length} 项未配置：`)}{missing.map((it) => it.label).join('、')}
                </div>
              ) : null;
            })()}
            {editCat === 'ai_llm' && <AiLlmTestBar />}
            <GenericCategoryBody categoryKey={editCat} group={editGroup} edited={edited} setEdited={setEdited} />
          </div>
        )}
      </Modal>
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
