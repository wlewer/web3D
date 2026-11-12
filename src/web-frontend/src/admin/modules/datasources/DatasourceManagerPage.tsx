/**
 * 数据源管理页（twin_datasources）
 * =================================
 * 数字孪生看板的「数据源」统一管理入口（S2-3）：
 *  - 列表（类型/端点/密钥/轮询/状态）
 *  - 新建 / 编辑（REST · WebSocket）
 *  - **一键连接测试**（返回延迟/状态码/样本/错误）
 *  - 删除
 *
 * 安全：密钥（token）明文只在提交时上行；服务端加密存储、返回一律脱敏（***）。
 *       编辑时**留空 = 保留原密钥**（后端键级合并）。
 *
 * UI：吸顶操作栏 + 内容区可滚动；长说明走 Tooltip。
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  DeleteOutlined,
  EditOutlined,
  PlusOutlined,
  ReloadOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import {
  createDatasource,
  deleteDatasource,
  listDatasources,
  testDatasource,
  updateDatasource,
} from './api';
import type {
  DatasourceFormValue,
  DatasourceRecord,
  DatasourceTestResult,
  DatasourceType,
} from './types';
import { tf } from '@/i18n/dict';

const TYPE_LABEL: Record<DatasourceType, string> = {
  rest: 'REST',
  ws: 'WebSocket',
  db: '数据库',
  excel: 'Excel',
};
const TYPE_COLOR: Record<DatasourceType, string> = {
  rest: 'blue',
  ws: 'purple',
  db: 'geekblue',
  excel: 'green',
};
const TYPE_OPTIONS = [
  { label: tf('REST（HTTP 接口）'), value: 'rest' },
  { label: tf('WebSocket（实时推送）'), value: 'ws' },
];

/** 从配置里取端点展示 */
function endpointOf(record: DatasourceRecord): string {
  const cfg = record.config ?? {};
  const ep = cfg.endpoint ?? cfg.url;
  return typeof ep === 'string' && ep ? ep : '—';
}

/** 表单值 → 后端 config（snake 契约；留空键不提交 = 保留原值） */
function buildConfig(v: DatasourceFormValue): Record<string, unknown> {
  const cfg: Record<string, unknown> = {};
  if (v.endpoint?.trim()) cfg.endpoint = v.endpoint.trim();
  if (v.type === 'rest') cfg.method = (v.method || 'GET').toUpperCase();
  if (v.headersText?.trim()) {
    // 解析失败由调用方 try/catch 提示
    cfg.headers = JSON.parse(v.headersText);
  }
  if (v.token?.trim()) cfg.token = v.token.trim();
  return cfg;
}

export const DatasourceManagerPage: React.FC = () => {
  const [rows, setRows] = useState<DatasourceRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<DatasourceRecord | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ name: string; result: DatasourceTestResult } | null>(null);
  const [form] = Form.useForm<DatasourceFormValue>();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setRows(await listDatasources());
    } catch (e) {
      message.error(`加载数据源失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({ type: 'rest', method: 'GET', refreshInterval: 30 } as DatasourceFormValue);
    setModalOpen(true);
  };

  const openEdit = (record: DatasourceRecord) => {
    setEditing(record);
    const cfg = record.config ?? {};
    form.resetFields();
    form.setFieldsValue({
      name: record.name,
      type: record.type,
      endpoint: String(cfg.endpoint ?? cfg.url ?? ''),
      method: String(cfg.method ?? 'GET'),
      headersText: cfg.headers ? JSON.stringify(cfg.headers, null, 2) : '',
      token: '', // ★ 留空 = 保留原密钥（服务端已脱敏，绝不回填 ***）
      refreshInterval: record.refreshInterval ?? 30,
    } as DatasourceFormValue);
    setModalOpen(true);
  };

  const handleSubmit = async () => {
    const values = await form.validateFields();
    let config: Record<string, unknown>;
    try {
      config = buildConfig(values);
    } catch {
      message.error(tf('请求头必须是合法 JSON'));
      return;
    }
    setSubmitting(true);
    try {
      if (editing) {
        await updateDatasource(editing.id, {
          name: values.name,
          config,
          refresh_interval: values.refreshInterval,
        });
        message.success(tf('已更新'));
      } else {
        await createDatasource({
          name: values.name,
          type: values.type,
          config,
          refresh_interval: values.refreshInterval,
        });
        message.success(tf('已创建'));
      }
      setModalOpen(false);
      await load();
    } catch (e) {
      message.error(`保存失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (record: DatasourceRecord) => {
    try {
      await deleteDatasource(record.id);
      message.success(tf('已删除'));
      await load();
    } catch (e) {
      message.error(`删除失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const handleTest = async (record: DatasourceRecord) => {
    setTestingId(record.id);
    try {
      const result = await testDatasource(record.id);
      setTestResult({ name: record.name, result });
    } catch (e) {
      setTestResult({
        name: record.name,
        result: { ok: false, type: record.type, error: e instanceof Error ? e.message : String(e) },
      });
    } finally {
      setTestingId(null);
    }
  };

  const columns: ColumnsType<DatasourceRecord> = [
    {
      title: tf('名称'),
      dataIndex: 'name',
      key: 'name',
      render: (name: string, r) => (
        <Space direction="vertical" size={0}>
          <span style={{ fontWeight: 600 }}>{name}</span>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {r.id.slice(0, 8)}
          </Typography.Text>
        </Space>
      ),
    },
    {
      title: tf('类型'),
      dataIndex: 'type',
      key: 'type',
      width: 110,
      render: (t: DatasourceType) => <Tag color={TYPE_COLOR[t] ?? 'default'}>{TYPE_LABEL[t] ?? t}</Tag>,
    },
    {
      title: tf('端点'),
      key: 'endpoint',
      ellipsis: true,
      render: (_: unknown, r) => {
        const ep = endpointOf(r);
        return (
          <Tooltip title={ep}>
            <span style={{ fontFamily: 'monospace', fontSize: 12 }}>{ep}</span>
          </Tooltip>
        );
      },
    },
    {
      title: tf('密钥'),
      dataIndex: 'hasSecret',
      key: 'hasSecret',
      width: 80,
      render: (has: boolean) =>
        has ? <Tag color="orange">{tf('已配置')}</Tag> : <Typography.Text type="secondary">—</Typography.Text>,
    },
    {
      title: tf('轮询'),
      dataIndex: 'refreshInterval',
      key: 'refreshInterval',
      width: 90,
      render: (v?: number | null) =>
        v ? <Typography.Text style={{ fontSize: 12 }}>{v}s</Typography.Text> : <Typography.Text type="secondary">{tf('推送')}</Typography.Text>,
    },
    {
      title: tf('状态'),
      dataIndex: 'isActive',
      key: 'isActive',
      width: 80,
      render: (on: boolean) => <Tag color={on ? 'success' : 'default'}>{on ? '启用' : '停用'}</Tag>,
    },
    {
      title: tf('操作'),
      key: 'action',
      width: 200,
      render: (_: unknown, r) => (
        <Space size={4}>
          <Button
            size="small"
            icon={<ThunderboltOutlined />}
            loading={testingId === r.id}
            onClick={() => void handleTest(r)}
          >
            {tf('测试')}
          </Button>
          <Button size="small" icon={<EditOutlined />} onClick={() => openEdit(r)} />
          <Popconfirm title={tf('确认删除该数据源？')} onConfirm={() => void handleDelete(r)}>
            <Button size="small" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {/* 吸顶操作栏 */}
      <div
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 2,
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          padding: '12px 16px',
          background: '#fff',
          borderBottom: '1px solid #f0f0f0',
        }}
      >
        <Typography.Title level={5} style={{ margin: 0 }}>
          {tf('数据源')}
        </Typography.Title>
        <Tooltip title={tf('配置后可在看板区块中绑定；密钥加密存储、列表脱敏显示。编辑时留空密钥 = 保留原值。')}>
          <Typography.Text type="secondary" style={{ fontSize: 12, cursor: 'help' }}>
            ⓘ 说明
          </Typography.Text>
        </Tooltip>
        <div style={{ flex: 1 }} />
        <Button icon={<ReloadOutlined />} onClick={() => void load()}>
          {tf('刷新')}
        </Button>
        <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
          {tf('新建数据源')}
        </Button>
      </div>

      {/* 内容区（可滚） */}
      <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: 16 }}>
        <Table<DatasourceRecord>
          rowKey="id"
          columns={columns}
          dataSource={rows}
          loading={loading}
          pagination={{ pageSize: 20, showSizeChanger: false }}
          locale={{ emptyText: '暂无数据源，点击右上角「新建数据源」开始' }}
        />
      </div>

      {/* 新建 / 编辑弹窗 */}
      <Modal
        open={modalOpen}
        title={editing ? `编辑数据源 · ${editing.name}` : '新建数据源'}
        onCancel={() => setModalOpen(false)}
        onOk={() => void handleSubmit()}
        confirmLoading={submitting}
        destroyOnHidden
        width={560}
      >
        <Form form={form} layout="vertical" style={{ marginTop: 8 }}>
          <Form.Item name="name" label={tf('名称')} rules={[{ required: true, message: tf('请输入名称') }]}>
            <Input placeholder={tf('例如：园区能耗接口')} maxLength={100} />
          </Form.Item>
          <Form.Item name="type" label={tf('类型')} rules={[{ required: true }]}>
            <Select options={TYPE_OPTIONS} disabled={!!editing} />
          </Form.Item>
          <Form.Item
            name="endpoint"
            label={tf('端点地址')}
            rules={[{ required: true, message: tf('请输入端点地址') }]}
            extra="REST 填 http(s)://…；WebSocket 填 ws(s)://… 或 /api/v1/dashboard/ws?datasource_id=…"
          >
            <Input placeholder="https://api.example.com/metrics" />
          </Form.Item>
          <Form.Item noStyle shouldUpdate={(p, c) => p.type !== c.type}>
            {({ getFieldValue }) =>
              getFieldValue('type') === 'rest' ? (
                <Form.Item name="method" label={tf('请求方法')}>
                  <Select
                    options={[
                      { label: 'GET', value: 'GET' },
                      { label: 'POST', value: 'POST' },
                    ]}
                  />
                </Form.Item>
              ) : null
            }
          </Form.Item>
          <Form.Item
            name="headersText"
            label={tf('请求头（JSON，可选）')}
            extra='例如 {"Authorization": "Bearer xxx"}；含密钥的键会在列表中脱敏'
          >
            <Input.TextArea rows={3} placeholder='{"Accept": "application/json"}' />
          </Form.Item>
          <Form.Item
            name="token"
            label={tf('鉴权令牌（可选）')}
            extra={editing ? '留空 = 保留原密钥（不会清空）' : '明文仅在提交时上行，服务端加密存储'}
          >
            <Input.Password placeholder={editing ? '留空保留原值' : 'sk-…'} autoComplete="new-password" />
          </Form.Item>
          <Form.Item name="refreshInterval" label={tf('轮询间隔（秒）')} extra="WebSocket 类型忽略此项（由推送驱动）">
            <InputNumber min={1} max={86400} style={{ width: '100%' }} />
          </Form.Item>
        </Form>
      </Modal>

      {/* 连接测试结果 */}
      <Modal
        open={!!testResult}
        title={`连接测试 · ${testResult?.name ?? ''}`}
        onCancel={() => setTestResult(null)}
        footer={<Button onClick={() => setTestResult(null)}>{tf('关闭')}</Button>}
        width={560}
      >
        {testResult && (
          <Space direction="vertical" style={{ width: '100%' }} size={12}>
            <Alert
              type={testResult.result.ok ? 'success' : 'error'}
              showIcon
              message={testResult.result.ok ? '连接成功' : '连接失败'}
              description={
                <div style={{ fontSize: 12, lineHeight: 1.8 }}>
                  <div>类型：{testResult.result.type}</div>
                  {typeof testResult.result.latencyMs === 'number' && (
                    <div>延迟：{testResult.result.latencyMs} ms</div>
                  )}
                  {typeof testResult.result.statusCode === 'number' && (
                    <div>状态码：{testResult.result.statusCode}</div>
                  )}
                  {testResult.result.error && <div>错误：{testResult.result.error}</div>}
                </div>
              }
            />
            {testResult.result.sample && (
              <div>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {tf('响应样本')}
                </Typography.Text>
                <pre
                  style={{
                    margin: '6px 0 0',
                    padding: 10,
                    maxHeight: 220,
                    overflow: 'auto',
                    background: '#fafafa',
                    border: '1px solid #f0f0f0',
                    borderRadius: 4,
                    fontSize: 12,
                  }}
                >
                  {testResult.result.sample}
                </pre>
              </div>
            )}
          </Space>
        )}
      </Modal>
    </div>
  );
};

export default DatasourceManagerPage;
