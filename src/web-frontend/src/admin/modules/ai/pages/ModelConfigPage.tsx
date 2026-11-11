/**
 * ModelConfigPage —— 模型管理页（AI管理 → 模型管理 子菜单）
 * ------------------------------------------------------------------
 * 对接后端 /api/v1/llm/models（Key 加密存储、返回脱敏）：
 * 列表 / 新增（6 厂商预设）/ 编辑（API Key 留空=保留）/ 删除（确认）
 * 表单逻辑抽取至共享组件 ModelFormModal（与 AI 助手「配置中心」抽屉复用）
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Popconfirm, Space, Table, Tag, Typography } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import axiosInstance from '../../../core/providers/axios';
import { ModelFormModal } from '../components/ModelFormModal';
import type { ModelConfig } from '../types';
import { tf } from '@/i18n/dict';

const { Title, Text } = Typography;

type TestResult = {
  ok: boolean;
  mode?: string;
  status?: number;
  latency_ms?: number;
  models?: number | null;
  error?: string;
  retryable?: boolean;
};

export const ModelConfigPage: React.FC = () => {
  const [list, setList] = useState<ModelConfig[]>([]);
  const [loading, setLoading] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ModelConfig | null>(null);
  // 连通性结果按 id 留存：只在用户点「测试」后出现，绝不冒充实时
  const [testingId, setTestingId] = useState<string>('');
  const [results, setResults] = useState<Record<string, TestResult>>({});

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await axiosInstance.get<ModelConfig[]>('/llm/models');
      setList(data);
    } catch {
      /* 拦截器已提示 */
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleDelete = async (m: ModelConfig) => {
    try {
      await axiosInstance.delete(`/llm/models/${m.id}`);
      await load();
    } catch {
      /* 拦截器已提示 */
    }
  };

  const handleTest = async (m: ModelConfig) => {
    setTestingId(m.id);
    try {
      const { data } = await axiosInstance.post<TestResult>(`/llm/models/${m.id}/test`, {});
      setResults((prev) => ({ ...prev, [m.id]: data }));
    } catch (e: any) {
      // 404/500 也如实入表，避免界面看起来「什么都没发生」
      setResults((prev) => ({
        ...prev,
        [m.id]: { ok: false, error: e?.response?.data?.detail || e?.message || '测试请求失败', retryable: false },
      }));
    } finally {
      setTestingId('');
    }
  };

  const renderTest = (r: ModelConfig) => {
    const t = results[r.id];
    if (!t) return <Text type="secondary">-</Text>;
    if (t.ok) {
      return (
        <Space size={4} wrap>
          <Tag color="green">{tf('连通')}</Tag>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {t.latency_ms}ms{t.mode === 'models' && t.models != null ? ` · ${t.models} ${tf('个模型')}` : ''}
          </Text>
        </Space>
      );
    }
    return (
      <Space size={4} wrap>
        <Tag color={t.retryable ? 'orange' : 'red'}>
          {t.retryable ? tf('可重试') : tf('不可重试')}
        </Tag>
        <Text
          type="danger"
          style={{ fontSize: 12, display: 'inline-block', maxWidth: 150, verticalAlign: 'middle' }}
          ellipsis={{ tooltip: t.error }}
        >
          {t.error}
        </Text>
      </Space>
    );
  };

  const columns = [
    { title: tf('配置名称'), dataIndex: 'name', key: 'name', width: 170, render: (v: string, r: ModelConfig) => (
      <div>
        <Text strong>{v}</Text>
        {r.has_key && <div><Tag color="green" style={{ marginTop: 2 }}>{tf('已配 Key')}</Tag></div>}
      </div>
    )},
    { title: 'Base URL', dataIndex: 'base_url', key: 'base_url', ellipsis: true },
    { title: tf('模型 ID'), dataIndex: 'model_id', key: 'model_id', width: 150, ellipsis: true },
    { title: tf('温度'), dataIndex: 'temperature', key: 'temperature', width: 60 },
    { title: tf('状态'), dataIndex: 'is_active', key: 'is_active', width: 70, render: (v: boolean) => (
      <Tag color={v ? 'success' : 'default'}>{v ? '启用' : '停用'}</Tag>
    )},
    { title: tf('连通性'), key: 'conn', width: 200, render: (_: unknown, r: ModelConfig) => renderTest(r) },
    { title: tf('操作'), key: 'ops', width: 180, render: (_: unknown, r: ModelConfig) => (
      <Space>
        <Button type="link" size="small" loading={testingId === r.id} onClick={() => handleTest(r)}>{tf('测试')}</Button>
        <Button type="link" size="small" onClick={() => { setEditing(r); setModalOpen(true); }}>{tf('编辑')}</Button>
        <Popconfirm title={tf('删除该模型配置？')} okText="删除" okButtonProps={{ danger: true }} onConfirm={() => handleDelete(r)}>
          <Button type="link" size="small" danger>{tf('删除')}</Button>
        </Popconfirm>
      </Space>
    )},
  ];

  return (
    <div style={{ padding: 24, maxWidth: 1080, margin: '0 auto' }}>
      <Card>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
          <div>
            <Title level={4} style={{ margin: 0 }}>{tf('模型管理')}</Title>
            <Text type="secondary">{tf('当前使用：')}<Tag color="purple" style={{ marginLeft: 4 }}>{tf('系统默认')}</Tag></Text>
          </div>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => { setEditing(null); setModalOpen(true); }}>{tf('新增模型')}</Button>
        </div>

        <Alert
          type="info" showIcon style={{ marginBottom: 16 }}
          message="支持 OpenAI、DeepSeek、通义千问、Moonshot、智谱、Ollama 等任何 OpenAI 兼容服务；API Key 后端加密存储，列表仅展示脱敏值。"
        />

        <Table
          rowKey="id"
          loading={loading}
          dataSource={list}
          columns={columns}
          pagination={false}
          locale={{ emptyText: '暂无模型配置，点击右上角「新增模型」添加' }}
        />
      </Card>

      <ModelFormModal
        open={modalOpen}
        editing={editing}
        okText="新增"
        onClose={() => setModalOpen(false)}
        onSaved={() => load()}
      />
    </div>
  );
};

export default ModelConfigPage;
