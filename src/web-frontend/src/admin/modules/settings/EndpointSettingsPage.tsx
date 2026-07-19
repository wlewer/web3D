/**
 * 服务端点配置页面
 * 
 * 独立路由页面：/admin/settings/endpoints
 * 
 * 功能：
 * - 管理后端API、WebSocket、MinIO、混元3D、Node 服务 端点地址
 * - 测试端点连通性
 * - 保存到数据库（重启不丢失）并同步到 localStorage
 * - 多级优先级：localStorage > 数据库 > 环境变量 > 默认值
 */
import React, { useState, useEffect, useCallback } from 'react';
import {
  Card, Input, Button, Space, Tag, Alert, Spin, Typography, Tooltip, message, Row, Col,
} from 'antd';
import {
  ApiOutlined, SaveOutlined, ReloadOutlined,
  CheckCircleOutlined, CloseCircleOutlined, SyncOutlined, LinkOutlined,
} from '@ant-design/icons';
import axios from 'axios';
import { STORAGE_KEY_API_BASE, setApiBase, setWsUrl } from '../../../utils/apiConfig';

const { Title, Text } = Typography;

interface EndpointItem {
  key: string;
  value: string;
  label: string;
  placeholder: string;
  source: string;
}

interface EndpointConfig {
  items: EndpointItem[];
  updatedAt: string | null;
}

const sourceConfig: Record<string, { color: string; text: string }> = {
  db: { color: 'blue', text: '数据库' },
  env: { color: 'green', text: '环境变量' },
  default: { color: 'orange', text: '默认值' },
  edited: { color: 'purple', text: '待保存' },
};

const EndpointSettingsPage: React.FC = () => {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [endpoints, setEndpoints] = useState<EndpointItem[]>([]);
  const [editValues, setEditValues] = useState<Record<string, string>>({});
  const [testing, setTesting] = useState<Record<string, boolean>>({});
  const [testResults, setTestResults] = useState<Record<string, { status: string; message: string }>>({});
  const [hasEdits, setHasEdits] = useState(false);
  const _testingLock = React.useRef<Record<string, boolean>>({});

  // 加载端点配置
  const loadEndpoints = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const token = localStorage.getItem('access_token');
      const { data } = await axios.get<EndpointConfig>('/api/v1/settings/service-endpoints', {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      setEndpoints(data.items);
      // 初始化编辑值
      const values: Record<string, string> = {};
      data.items.forEach((item) => { values[item.key] = item.value; });
      setEditValues(values);
      setHasEdits(false);
    } catch (err: any) {
      setError(err.response?.data?.detail || err.message || '加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadEndpoints(); }, [loadEndpoints]);

  // 编辑值变更
  const handleChange = (key: string, value: string) => {
    setEditValues((prev) => ({ ...prev, [key]: value }));
    setHasEdits(true);
  };

  // 测试端点连通性（防抖）
  const handleTest = async (key: string, url: string) => {
    if (!url || _testingLock.current[key]) return;
    _testingLock.current[key] = true;
    setTesting((prev) => ({ ...prev, [key]: true }));
    try {
      const token = localStorage.getItem('access_token');
      const { data } = await axios.post('/api/v1/settings/service-endpoints/test',
        { key, url },
        { headers: token ? { Authorization: `Bearer ${token}` } : {} },
      );
      setTestResults((prev) => ({ ...prev, [key]: data }));
    } catch (err: any) {
      setTestResults((prev) => ({
        ...prev,
        [key]: { status: 'error', message: err.message || '测试失败' },
      }));
    } finally {
      setTesting((prev) => ({ ...prev, [key]: false }));
      _testingLock.current[key] = false;
    }
  };

  // 保存配置
  const handleSave = async () => {
    setSaving(true);
    try {
      const token = localStorage.getItem('access_token');
      const items = Object.entries(editValues).map(([key, value]) => ({
        key,
        value: value || '',
      }));
      await axios.put('/api/v1/settings/service-endpoints',
        { items },
        { headers: token ? { Authorization: `Bearer ${token}` } : {} },
      );

      // 同步到 localStorage（通过统一工具函数）
      const apiBase = editValues['api_base_url'];
      const wsUrl = editValues['ws_url'];
      if (apiBase) setApiBase(apiBase);
      if (wsUrl) setWsUrl(wsUrl);

      setHasEdits(false);
      message.success('端点配置已保存，刷新页面后生效');
    } catch (err: any) {
      message.error(err.response?.data?.detail || err.message || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 16,
        }}
      >
        <div>
          <Title level={4} style={{ margin: 0, fontSize: 18 }}>
            <LinkOutlined style={{ marginRight: 8 }} />
            服务端点配置
          </Title>
          <Text type="secondary" style={{ fontSize: 12 }}>
            配置后端服务地址，支持动态切换。修改后需刷新页面生效。
          </Text>
        </div>
        <Space>
          <Tag color="default" style={{ fontSize: 12 }}>localStorage &gt; 数据库 &gt; 环境变量 &gt; 默认值</Tag>
          <Button icon={<ReloadOutlined />} onClick={loadEndpoints} size="small">
            刷新
          </Button>
          <Button
            type="primary"
            icon={<SaveOutlined />}
            onClick={handleSave}
            loading={saving}
            disabled={!hasEdits}
            size="small"
          >
            保存配置
          </Button>
        </Space>
      </div>

      {error && (
        <Alert type="error" message={error} closable onClose={() => setError(null)} style={{ marginBottom: 16 }} />
      )}

      <Spin spinning={loading}>
        <Row gutter={[16, 16]}>
          {endpoints.map((ep) => {
            const currentValue = editValues[ep.key] ?? ep.value;
            const testResult = testResults[ep.key];
            const isTesting = testing[ep.key];
            const source = hasEdits && editValues[ep.key] !== ep.value ? 'edited' : ep.source;

            return (
              <Col xs={24} sm={12} lg={8} key={ep.key}>
                <Card
                  size="small"
                  title={
                    <Space>
                      <ApiOutlined />
                      <span>{ep.label}</span>
                      <Tag color={sourceConfig[source]?.color} style={{ fontSize: 11 }}>
                        {sourceConfig[source]?.text}
                      </Tag>
                    </Space>
                  }
                  style={{ height: '100%' }}
                  extra={
                    <Button
                      type="link"
                      size="small"
                      icon={isTesting ? <SyncOutlined spin /> : <CheckCircleOutlined />}
                      onClick={() => handleTest(ep.key, currentValue)}
                      loading={isTesting}
                      disabled={!currentValue}
                    >
                      测试
                    </Button>
                  }
                >
                  <Input
                    value={currentValue}
                    onChange={(e) => handleChange(ep.key, e.target.value)}
                    placeholder={ep.placeholder}
                    disabled={saving}
                    style={{ marginBottom: 8 }}
                  />

                  {testResult && (
                    <div style={{ fontSize: 12, marginTop: 4 }}>
                      {testResult.status === 'success' ? (
                        <Tag color="success" icon={<CheckCircleOutlined />}>
                          {testResult.message}
                        </Tag>
                      ) : (
                        <Tag color="error" icon={<CloseCircleOutlined />}>
                          {testResult.message}
                        </Tag>
                      )}
                    </div>
                  )}

                  {currentValue && currentValue.includes('localhost') && (
                    <Text type="warning" style={{ fontSize: 11 }}>
                      ⚠ 当前使用 localhost，仅本机可访问
                    </Text>
                  )}
                </Card>
              </Col>
            );
          })}
        </Row>
      </Spin>
    </div>
  );
};

export default EndpointSettingsPage;
