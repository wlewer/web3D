/**
 * OpenSplat 模型列表页签
 * 展示所有已生成的 OpenSplat 高斯模型（扫描 models/opensplat/*.ply）。
 * 每个模型含：预览(PLY)、开始/结束时间、大小、编辑入口。
 *
 * 可靠性设计：
 *   - 自动重试（最多 3 次，指数退避）
 *   - 降级机制：getApiBase() 失败时自动回退到同域代理路径
 *   - 解决 "Failed to fetch" 因 localStorage 存储不可达旧地址导致的问题
 */
import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Card, Table, Tag, Button, Space, Typography, Empty, Spin, Alert, Drawer, message, Tooltip,
} from 'antd';
import {
  EyeOutlined, DeleteOutlined, ExperimentOutlined, ClockCircleOutlined, ReloadOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { getApiBase } from '../../../utils/apiConfig';
import { UniversalGaussianCardV3 } from '../../../components/3d';

const { Text } = Typography;

/** 最大重试次数 */
const MAX_RETRIES = 3;
/** 重试延迟基数(ms) */
const RETRY_BASE_DELAY = 800;

export interface OpenSplatModelsProps {
  /** 点击「导入精修」时回调，传入模型行数据 */
  onImportRefine?: (model: any) => void;
}

export const OpenSplatModels: React.FC<OpenSplatModelsProps> = ({ onImportRefine }) => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [models, setModels] = useState<any[]>([]);
  const [previewModel, setPreviewModel] = useState<any | null>(null);
  const [previewVisible, setPreviewVisible] = useState(false);
  const retryCountRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  /** 带重试+降级的 fetch 封装 */
  const fetchWithFallback = useCallback(async (attempt: number = 0): Promise<any> => {
    // 取消上一次请求
    if (abortRef.current) abortRef.current.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    // 策略：优先用 getApiBase()；失败后回退到同域相对路径（走 Vite proxy / Nginx 反代）
    const base = attempt === 0 ? getApiBase() : '';
    const url = base
      ? `${base}/api/v1/experimental/opensplat/models`.replace(/\/api\/v1\/api\/v1/, '/api/v1')
      : '/api/v1/experimental/opensplat/models';

    console.log(`[Models] fetch attempt=${attempt}/${MAX_RETRIES} url=${url}`);

    try {
      const resp = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      console.log('[Models] OK, models=', data?.models?.length);
      return data;
    } catch (e: any) {
      console.warn(`[Models] attempt=${attempt} failed:`, e?.message || e);

      // 还有剩余重试次数 → 退避后重试（自动降级到同域）
      if (attempt < MAX_RETRIES) {
        const delay = RETRY_BASE_DELAY * Math.pow(2, attempt);
        console.log(`[Models] retry in ${delay}ms (fallback=${attempt > 0})`);
        await new Promise(r => setTimeout(r, delay));
        return fetchWithFallback(attempt + 1);
      }
      throw e;
    }
  }, []);

  const fetchModels = async () => {
    setLoading(true);
    setError(null);
    retryCountRef.current = 0;
    try {
      const data = await fetchWithFallback(0);
      setModels(data?.models || []);
    } catch (e: any) {
      console.error('[Models] all retries exhausted:', e);
      setError(e?.message || '加载模型列表失败（请检查网络或刷新页面）');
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
      render: (_: any, r: any) => {
        const s = r.task?.status;
        if (!s) return <Text type="secondary">—</Text>;
        const color = s === 'completed' ? 'green' : s === 'failed' ? 'red' : 'blue';
        return <Tag color={color}>{s === 'completed' ? '完成' : s}</Tag>;
      },
    },
    {
      title: '操作', key: 'action', width: 180, fixed: 'right',
      render: (_: any, r: any) => (
        <Space size={4}>
          <Button size="small" icon={<EyeOutlined />} onClick={() => openPreview(r)}>预览</Button>
          {onImportRefine ? (
            <Button
              size="small"
              type="primary"
              icon={<ThunderboltOutlined />}
              onClick={() => onImportRefine(r)}
              title="将此模型导入到「生成」页签的精修模式"
            >
              导入精修
            </Button>
          ) : null}
          <Button size="small" icon={<DeleteOutlined />} danger onClick={() => message.info('删除功能开发中')} />
        </Space>
      ),
    },
  ];

  return (
    <Card
      title={<Space><ExperimentOutlined style={{ color: '#764ba2' }} /> 已生成的 OpenSplat 模型</Space>}
      extra={<Button size="small" icon={<ReloadOutlined />} onClick={fetchModels}>刷新</Button>}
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
