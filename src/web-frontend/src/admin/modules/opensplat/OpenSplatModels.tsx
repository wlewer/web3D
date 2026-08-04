/**
 * OpenSplat 模型列表页签
 * 展示所有已生成的 OpenSplat 高斯模型（扫描 models/opensplat/*.ply）。
 * 每个模型含：预览(PLY)、开始/结束时间、大小、编辑入口。
 */
import React, { useState, useEffect } from 'react';
import {
  Card, Table, Tag, Button, Space, Typography, Empty, Spin, Alert, Drawer, message, Tooltip,
} from 'antd';
import {
  EyeOutlined, DeleteOutlined, ExperimentOutlined, ClockCircleOutlined,
} from '@ant-design/icons';
import { getApiBase } from '../../../utils/apiConfig';
import { UniversalGaussianCardV3 } from '../../../components/3d';

const { Text } = Typography;

export const OpenSplatModels: React.FC = () => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [models, setModels] = useState<any[]>([]);
  const [previewModel, setPreviewModel] = useState<any | null>(null);
  const [previewVisible, setPreviewVisible] = useState(false);

  const fetchModels = async () => {
    setLoading(true);
    setError(null);
    try {
      const base = getApiBase();
      const resp = await fetch(`${base}/api/v1/experimental/opensplat/models`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      setModels(data?.models || []);
    } catch (e: any) {
      setError(e?.message || '加载模型列表失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { fetchModels(); }, []);

  const openPreview = (m: any) => {
    let url: string = m.result_url || '';
    if (url && url.startsWith('/')) url = `${getApiBase()}${url}`;
    setPreviewModel({ ...m, previewUrl: url });
    setPreviewVisible(true);
  };

  const columns: any[] = [
    {
      title: '模型', dataIndex: 'name', key: 'name', ellipsis: true,
      render: (name: string, r: any) => (
        <Tooltip title={r.uid}>
          <Text strong>{name}</Text>
        </Tooltip>
      ),
    },
    {
      title: '大小', dataIndex: 'size_mb', key: 'size_mb', width: 80,
      render: (v: number) => <Tag color="blue" style={{ margin: 0 }}>{v} MB</Tag>,
    },
    {
      title: '生成时间', key: 'time', width: 165, ellipsis: true,
      render: (_: any, r: any) => {
        const t = r.task || {};
        const start = t.started_at || (r.modified_at ? `完成 ${r.modified_at}` : '—');
        const end = t.finished_at || '';
        const full = end ? `${start} → ${end}` : start;
        return (
          <Tooltip title={full}>
            <Text style={{ fontSize: 12 }}>{full}</Text>
          </Tooltip>
        );
      },
    },
    {
      title: '设备', key: 'device', width: 70,
      render: (_: any, r: any) => {
        const dev = r.task?.device;
        return dev ? <Tag style={{ margin: 0 }}>{String(dev).toUpperCase()}</Tag> : <Text type="secondary">—</Text>;
      },
    },
    {
      title: 'AI 智能层', key: 'ai', width: 110,
      render: (_: any, r: any) => {
        const ai = r.task?.ai;
        if (!ai) return <Text type="secondary">—</Text>;
        const tags = [];
        if (ai.actual_steps && ai.actual_steps !== '0') tags.push(<Tag color="green" key="es">早停</Tag>);
        if (ai.filter_rejected && Number(ai.filter_rejected) > 0) tags.push(<Tag color="orange" key="f">筛选</Tag>);
        return tags.length ? <>{tags}</> : <Text type="secondary">—</Text>;
      },
    },
    {
      title: '状态', dataIndex: 'status', key: 'status', width: 80,
      render: (s: string) => {
        if (!s) return <Text type="secondary">—</Text>;
        const color = s === 'completed' ? 'green' : s === 'failed' ? 'red' : 'blue';
        return <Tag color={color}>{s}</Tag>;
      },
    },
    {
      title: '操作', key: 'action', width: 130, fixed: 'right',
      render: (_: any, r: any) => (
        <Space size={4}>
          <Button size="small" icon={<EyeOutlined />} onClick={() => openPreview(r)}>预览</Button>
          <Button size="small" icon={<DeleteOutlined />} danger onClick={() => message.info('删除功能开发中')} />
        </Space>
      ),
    },
  ];

  return (
    <Card
      title={<Space><ExperimentOutlined style={{ color: '#764ba2' }} /> 已生成的 OpenSplat 模型</Space>}
      extra={<Button size="small" onClick={fetchModels}>刷新</Button>}
    >
      {error && <Alert type="error" message="加载失败" description={error} showIcon style={{ marginBottom: 14 }} />}
      <Spin spinning={loading}>
        <Table
          rowKey="uid"
          columns={columns}
          dataSource={models}
          pagination={{ pageSize: 8, showTotal: (t) => `共 ${t} 个模型` }}
          locale={{ emptyText: <Empty description="暂无已生成的模型，去「生成」页签创建" /> }}
          scroll={{ x: 900 }}
        />
      </Spin>

      {/* 模型预览抽屉 */}
      <Drawer
        title={previewModel?.name || '模型预览'}
        placement="right"
        width={620}
        open={previewVisible}
        onClose={() => setPreviewVisible(false)}
      >
        {previewModel && previewModel.previewUrl ? (
          <>
            <div style={{ marginBottom: 12 }}>
              <Space wrap>
                <Tag color="blue">{previewModel.size_mb} MB</Tag>
                {previewModel.task?.device && <Tag>{String(previewModel.task.device).toUpperCase()}</Tag>}
                {previewModel.task?.finished_at && (
                  <Tag icon={<ClockCircleOutlined />}>{previewModel.task.finished_at}</Tag>
                )}
              </Space>
            </div>
            <div style={{ height: 420, borderRadius: 12, overflow: 'hidden', border: '1px solid #e5e7eb' }}>
              <UniversalGaussianCardV3
                modelUrl={previewModel.previewUrl}
                modelFormat="ply"
                autoRotate
                showStats
                backgroundColor="#ffffff"
                title={previewModel.name}
              />
            </div>
          </>
        ) : (
          <Empty description="模型 URL 无效，无法预览" />
        )}
      </Drawer>
    </Card>
  );
};

export default OpenSplatModels;
