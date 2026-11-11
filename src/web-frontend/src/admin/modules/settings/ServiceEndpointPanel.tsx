/**
 * 后端访问地址（部署配置）面板
 *
 * 用途：项目打包成静态资源部署到任意服务器后，无需改代码/.env，
 * 管理员在此填入后端 API 地址（如 https://api.your-domain.com），
 * 前端所有业务请求与模型/引擎资源即动态指向它。
 *
 * 安全：
 *   1. 保存后立即 setApiBase（写 localStorage），全站即时生效
 *   2. 自动探活，失败给出明确提示
 *   3. ★ 环境感知：localhost 开发时阻止保存内网/IP 直连地址，避免硬编码污染
 *   4. 探活仅作提示不阻止保存（本机防火墙可能误拦正确地址）
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Input, Space, Typography,  } from 'antd';
import { message } from '@/shared/message';
import { ApiOutlined, SaveOutlined, ThunderboltOutlined, WarningOutlined } from '@ant-design/icons';
import { settingsApi } from './api';
import { getApiBase, setApiBase, getShareBase, setShareBase } from '@/utils/apiConfig';
import { tf } from '@/i18n/dict';

const { Text, Paragraph } = Typography;

const API_BASE_KEY = 'api_base_url';
const SHARE_BASE_KEY = 'share_base_url';

/**
 * 检测是否为「硬编码 IP / 局域网地址」（生产部署应避免）
 * - 内网保留段：10.x / 172.16-31.x / 192.168.x
 * - localhost / 127.x / ::1
 * - 纯 IPv4/IPv6 地址（不含域名）
 */
function isHardcodedIpHost(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const hostname = new URL(trimmed).hostname;
    // 局域网 / 回环 / 纯 IP
    return /^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|192\.168\.\d+\.\d+|\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}|[\da-fA-F:]+:[\da-fA-F:]+)/.test(hostname);
  } catch {
    return true;
  }
}

/** 检测当前是否在本地开发环境 */
function isLocalDevEnv(): boolean {
  if (typeof window === 'undefined') return false;
  const origin = window.location.origin || '';
  return /(localhost|127\.0\.0\.1|::1)(:\d+)?$/.test(origin);
}

const ServiceEndpointPanel: React.FC = () => {
  const [value, setValue] = useState<string>('');
  const [shareBaseValue, setShareBaseValue] = useState<string>('');
  const [current, setCurrent] = useState<string>('');
  const [currentShareBase, setCurrentShareBase] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testMsg, setTestMsg] = useState<{ type: 'success' | 'error' | 'warning'; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await settingsApi.getServiceEndpoints();
      const items = res.data.items;
      const apiItem = items.find((i) => i.key === API_BASE_KEY);
      const shareItem = items.find((i) => i.key === SHARE_BASE_KEY);
      setValue(apiItem?.value || '');
      // ★ share_base_url 回填策略：DB 优先，若 DB 为空则回退 localStorage
      //   （因为之前环境感知保护可能拦截了 DB 写入，但 setShareBase 已写入 localStorage）
      const dbShareVal = shareItem?.value || '';
      const localShareVal = getShareBase();
      setShareBaseValue(dbShareVal || (localShareVal !== window.location.origin ? localShareVal : ''));
      setCurrent(getApiBase() || '(同域代理默认)');
      setCurrentShareBase(getShareBase() || '(当前网页地址)');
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
      setTestMsg({ type: 'error', text: tf('请先填写后端 API 地址') });
      return;
    }
    setTesting(true);
    setTestMsg(null);
    const ok = await probe(base);
    setTesting(false);
    setTestMsg(
      ok
        ? { type: 'success', text: tf('✅ 后端可访问，保存后即可生效') }
        : { type: 'error', text: tf('❌ 无法访问该地址（请确认后端已启动且地址正确）') },
    );
  }, [value, probe]);

  const handleSave = useCallback(async () => {
    const base = value.trim();
    const shareBase = shareBaseValue.trim();

    // ★ 环境感知保护：仅对 api_base_url 生效
    //   share_base_url（分享链接/二维码）在开发环境填局域网 IP 是合理场景（手机扫码访问本机）
    if (base && isLocalDevEnv() && isHardcodedIpHost(base)) {
      setTestMsg({
        type: 'warning',
        // ★ 换行必须用真换行符（'\\n' 只写一个字面反斜杠+n 会在界面上原样显示）
        text: tf('⚠️ 当前为本地开发环境，API 地址不允许保存 IP/局域网地址。生产部署时在服务器上配置域名（如 https://api.your-domain.com）。开发环境请留空，使用 Vite proxy 同域代理。\n\n💡 提示：下方的「分享链接基础地址」可以正常填写 IP 地址（用于手机扫码）。'),
      });
      return;
    }

    setSaving(true);
    setTestMsg(null);
    try {
      // API 地址探活（仅提示不阻止）
      if (base) {
        const ok = await probe(base);
        if (!ok) {
          setTestMsg({ type: 'error', text: tf('⚠️ 当前环境探活不通，但仍已保存到数据库；部署到该地址可达的环境即可生效') });
        }
      }
      await settingsApi.saveServiceEndpoints([
        { key: API_BASE_KEY, value: base },
        { key: SHARE_BASE_KEY, value: shareBase },
      ]);
      // 立即写入前端运行时，全站即时生效
      setApiBase(base);
      setShareBase(shareBase);  // ★ share_base_url 无条件写入（含 IP）
      setCurrent(base || '(同域代理默认)');
      setCurrentShareBase(shareBase || '(当前网页地址)');
      message.success(tf('已保存并写入数据库，前端将指向该后端地址'));
    } catch (err: any) {
      message.error(err?.response?.data?.detail || '保存失败');
    } finally {
      setSaving(false);
    }
  }, [value, shareBaseValue, probe]);

  // 是否显示开发环境警告
  const showDevWarning = isLocalDevEnv() && value && isHardcodedIpHost(value);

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
        静态包部署到任意服务器后，在此填写后端 API 域名地址（含端口），前端所有请求与模型资源即动态指向它。
        留空则使用同域代理（需 Nginx 反代 /api）。保存后立即全站生效，无需改代码或重新打包。
      </Paragraph>

      {/* ★ 开发环境硬编码 IP 警告 */}
      {showDevWarning && (
        <Alert
          style={{ marginBottom: 12 }}
          type="warning"
          showIcon
          icon={<WarningOutlined />}
          message="检测到硬编码 IP / 局域网地址"
          description={
            <span style={{ color: '#faad14', fontSize: 12 }}>
              当前是本地开发环境（localhost），填写的地址包含 IP 或局域网地址。此地址换机器后将失效，
              且会导致 CORS 跨域问题。生产环境请使用域名（如 <strong>https://api.your-domain.com</strong>），
              开发环境请<strong>{tf('留空')}</strong>使用 Vite proxy 同域代理。
            </span>
          }
        />
      )}

      <Space.Compact style={{ width: '100%', maxWidth: 560 }}>
        <Input
          placeholder={tf('例如: https://api.your-domain.com（同域部署请留空）')}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          disabled={loading}
          style={{ fontFamily: 'monospace' }}
        />
      </Space.Compact>

      {/* ★ 分享链接基础地址（二维码/嵌入代码用） */}
      <div style={{ marginTop: 16, paddingTop: 16, borderTop: '1px dashed #333' }}>
        <Space align="center" style={{ marginBottom: 8 }}>
          <ThunderboltOutlined style={{ color: '#faad14', fontSize: 16 }} />
          <Text strong style={{ color: '#e6e6e6', fontSize: 13 }}>
            分享链接基础地址（二维码 / 嵌入代码）
          </Text>
        </Space>
        <Paragraph style={{ color: '#999', fontSize: 11, marginBottom: 10 }}>
          手机扫码或嵌入网站时使用的访问地址。留空则使用当前网页地址（开发环境 localhost 扫码无法访问，请填写实际 IP 或域名）。
        </Paragraph>
        <Space.Compact style={{ width: '100%', maxWidth: 560 }}>
          <Input
            placeholder={tf('例如: https://www.your-domain.com 或 http://192.168.1.100:80')}
            value={shareBaseValue}
            onChange={(e) => setShareBaseValue(e.target.value)}
            disabled={loading}
            style={{ fontFamily: 'monospace' }}
          />
        </Space.Compact>
        <div style={{ marginTop: 6 }}>
          <Text style={{ color: '#888', fontSize: 11 }}>
            当前分享链接生效地址：
          </Text>{' '}
          <Text code style={{ color: '#52c41a', fontSize: 11 }}>
            {currentShareBase}
          </Text>
        </div>
      </div>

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
          message={<span style={{ whiteSpace: 'pre-line' }}>{testMsg.text}</span>}
        />
      )}
    </div>
  );
};

export default ServiceEndpointPanel;
