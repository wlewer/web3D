/**
 * 后端访问地址（部署配置）面板
 *
 * 用途：项目打包成静态资源部署到任意服务器后，无需改代码/.env，
 * 管理员在此填入后端 API 地址（如 http://服务器IP:8000），
 * 前端所有业务请求与模型/引擎资源即动态指向该地址。
 *
 * 安全：保存后立即 setApiBase（写 localStorage），全站即时生效；
 * 并自动探活，失败给出明确提示，不会把错误地址写死导致白屏。
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Input, Space, Typography,  } from 'antd';
import { message } from '@/shared/message';
import { ApiOutlined, SaveOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { settingsApi } from './api';
import { getApiBase, setApiBase } from '@/utils/apiConfig';

const { Text, Paragraph } = Typography;

const API_BASE_KEY = 'api_base_url';

const ServiceEndpointPanel: React.FC = () => {
  const [value, setValue] = useState<string>('');
  const [current, setCurrent] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testMsg, setTestMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await settingsApi.getServiceEndpoints();
      const item = res.data.items.find((i) => i.key === API_BASE_KEY);
      setValue(item?.value || '');
      setCurrent(getApiBase() || '(同域代理默认)');
    } catch {
      // 忽略加载错误，使用空值
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // 探活
  const probe = useCallback(async (base: string): Promise<boolean> => {
    const host = base.replace(/\/api\/v1\/?$/, '').replace(/\/+$/, '');
    try {
      const resp = await fetch(`${host}/health`, { method: 'GET', cache: 'no-store' });
      return resp.ok || (resp.status >= 200 && resp.status < 500);
    } catch {
      return false;
    }
  }, []);

  const handleTest = useCallback(async () => {
    const base = value.trim();
    if (!base) {
      setTestMsg({ type: 'error', text: '请先填写后端 API 地址' });
      return;
    }
    setTesting(true);
    setTestMsg(null);
    const ok = await probe(base);
    setTesting(false);
    setTestMsg(
      ok
        ? { type: 'success', text: '✅ 后端可访问，保存后即可生效' }
        : { type: 'error', text: '❌ 无法访问该地址（请确认后端已启动且地址正确）' },
    );
  }, [value, probe]);

  const handleSave = useCallback(async () => {
    const base = value.trim();
    setSaving(true);
    setTestMsg(null);
    try {
      // 直接写入数据库（管理员明确操作，无需探活通过才允许保存）。
      // 探活仅作提示，不阻止保存：避免因本机网络/防火墙导致正确地址存不进去。
      if (base) {
        const ok = await probe(base);
        if (!ok) {
          // 仅提示，不 return；保存照常进行，刷新后由 applyServerEndpoint 兜底处理
          setTestMsg({ type: 'error', text: '⚠️ 当前环境探活不通，但仍已保存到数据库；部署到该地址可达的环境即可生效' });
        }
      }
      await settingsApi.saveServiceEndpoints([{ key: API_BASE_KEY, value: base }]);
      // 立即写入前端运行时，全站即时生效
      setApiBase(base);
      setCurrent(base || '(同域代理默认)');
      message.success('已保存并写入数据库，前端将指向该后端地址');
    } catch (err: any) {
      message.error(err?.response?.data?.detail || '保存失败');
    } finally {
      setSaving(false);
    }
  }, [value, probe]);

  return (
    <div
      style={{
        border: '1px solid #303030',
        borderLeft: '3px solid #1677ff',
        borderRadius: 12,
        padding: '16px 18px',
        marginBottom: 12,
        background: '#1a1a1a',
      }}
    >
      <Space align="center" style={{ marginBottom: 10 }}>
        <ApiOutlined style={{ color: '#1677ff', fontSize: 18 }} />
        <Text strong style={{ color: '#e6e6e6', fontSize: 15 }}>
          后端访问地址（部署配置）
        </Text>
      </Space>

      <Paragraph style={{ color: '#999', fontSize: 12, marginBottom: 12 }}>
        静态包部署到任意服务器后，在此填写后端 API 地址（含端口），前端所有请求与模型资源即动态指向它。
        留空则使用同域代理（需 Nginx 反代 /api）。保存后立即全站生效，无需改代码或重新打包。
      </Paragraph>

      <Space.Compact style={{ width: '100%', maxWidth: 560 }}>
        <Input
          placeholder="例如: http://192.168.1.4:8000 或 https://api.your-domain.com"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          disabled={loading}
          style={{ fontFamily: 'monospace' }}
        />
      </Space.Compact>

      <div style={{ marginTop: 10, marginBottom: 8 }}>
        <Text style={{ color: '#888', fontSize: 12 }}>
          当前前端实际生效地址：
        </Text>{' '}
        <Text code style={{ color: '#52c41a', fontSize: 12 }}>
          {current}
        </Text>
      </div>

      <Space>
        <Button
          type="primary"
          icon={<SaveOutlined />}
          loading={saving}
          onClick={handleSave}
        >
          保存并立即生效
        </Button>
        <Button
          icon={<ThunderboltOutlined />}
          loading={testing}
          onClick={handleTest}
        >
          测试连通性
        </Button>
      </Space>

      {testMsg && (
        <Alert
          style={{ marginTop: 12 }}
          type={testMsg.type}
          showIcon
          message={testMsg.text}
        />
      )}
    </div>
  );
};

export default ServiceEndpointPanel;
