/**
 * OpenSplat 模型日志页签
 * 展示 OpenSplat 训练过程的任务列表与详细日志。
 * 日志持久化于 models/opensplat/_logs/<uid>.log，记录 COLMAP + OpenSplat 全流程，
 * 用于复盘与改进。
 *
 * 可靠性设计：
 *   - 自动重试（最多 3 次，指数退避）
 *   - 降级机制：getApiBase() 失败时自动回退到同域代理路径
 *   - 解决 "Failed to fetch" 因 localStorage 存储不可达旧地址导致的问题
 */
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Card, Table, Tag, Button, Space, Typography, Empty, Spin, Alert, Drawer, Tooltip,  } from 'antd';
import { message } from '@/shared/message';
import {
  FileTextOutlined, ReloadOutlined, CheckCircleOutlined, CloseCircleOutlined, SyncOutlined,
} from '@ant-design/icons';
import { getApiBase } from '../../../utils/apiConfig';

const { Text } = Typography;
const { Paragraph } = Typography;

/** 最大重试次数 */
const MAX_RETRIES = 3;
/** 重试延迟基数(ms) */
const RETRY_BASE_DELAY = 800;

export const OpenSplatLogs: React.FC = () => {
  const [loading, setLoading] = useState(false);
  const [tasks, setTasks] = useState<any[]>([]);
  const [logLoading, setLogLoading] = useState(false);
  const [currentTask, setCurrentTask] = useState<any | null>(null);
  const [logContent, setLogContent] = useState('');
  const [logError, setLogError] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [logMetrics, setLogMetrics] = useState<any>(null);
  const [logTotalLines, setLogTotalLines] = useState(0);
  const [logLoadingMore, setLogLoadingMore] = useState(false);
  const retryCountRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  /** 带重试+降级的 fetch 封装 */
  const fetchTasksWithFallback = useCallback(async (attempt: number = 0): Promise<any> => {
    if (abortRef.current) abortRef.current.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    // 策略：优先用 getApiBase()；失败后回退到同域相对路径
    const base = attempt === 0 ? getApiBase() : '';
    const url = base
      ? `${base}/api/v1/experimental/tasks?engine=opensplat`.replace(/\/api\/v1\/api\/v1/, '/api/v1')
      : '/api/v1/experimental/tasks?engine=opensplat';

    console.log(`[Logs] fetch attempt=${attempt}/${MAX_RETRIES} url=${url}`);

    try {
      const resp = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      console.log('[Logs] OK, tasks=', data?.tasks?.length);
      return data;
    } catch (e: any) {
      console.warn(`[Logs] attempt=${attempt} failed:`, e?.message || e);

      if (attempt < MAX_RETRIES) {
        const delay = RETRY_BASE_DELAY * Math.pow(2, attempt);
        console.log(`[Logs] retry in ${delay}ms (fallback=${attempt > 0})`);
        await new Promise(r => setTimeout(r, delay));
        return fetchTasksWithFallback(attempt + 1);
      }
      throw e;
    }
  }, []);

  const fetchTasks = async () => {
    setLoading(true);
    retryCountRef.current = 0;
    try {
      const data = await fetchTasksWithFallback(0);
      setTasks(data?.tasks || []);
    } catch (e: any) {
      console.error('[Logs] all retries exhausted:', e);
      message.error('加载任务列表失败：' + (e?.message || '请检查网络或刷新页面'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { fetchTasks(); }, []);

  const openLog = async (task: any) => {
    setCurrentTask(task);
    setDrawerOpen(true);
    setLogLoading(true);
    setLogError(null);
    setLogContent('');
    setLogMetrics(null);
    setLogTotalLines(0);
    try {
      const base = getApiBase();
      const uid = task.task_id || task.uid;
      const resp = await fetch(`${base}/api/v1/experimental/task/${uid}/log`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      setLogContent(data?.log || '(暂无日志内容)');
      setLogMetrics(data?.metrics || null);
      setLogTotalLines(data?.total_lines || 0);
      if (data?.error) setLogError(data.error);
    } catch (e: any) {
      setLogError(e?.message || '读取日志失败');
    } finally {
      setLogLoading(false);
    }
  };

  // 指标卡片数据（结构化提炼，供快速复盘）
  const metricCards = logMetrics ? [
    { label: '参与图片', value: logMetrics.image_count, unit: '张' },
    { label: '注册图片', value: logMetrics.register_images, unit: '张' },
    { label: '训练步数', value: logMetrics.train_steps, unit: '步' },
    { label: '最终 Loss', value: logMetrics.final_loss, unit: '' },
    { label: '最优 Loss', value: logMetrics.best_loss, unit: '' },
    { label: '最终高斯数', value: logMetrics.final_gauss_count, unit: '' },
    { label: '新增高斯', value: logMetrics.gauss_added, unit: '' },
    { label: '剔除高斯', value: logMetrics.gauss_culled, unit: '' },
    { label: 'BA 迭代', value: logMetrics.ba_iterations, unit: '次' },
    { label: 'BA 误差', value: logMetrics.ba_final_cost, unit: 'px' },
    // v1.3 精修 / SSIM 门禁指标（有精修日志时展示）
    { label: '源步数', value: logMetrics.refine_source_step, unit: '步' },
    { label: '有效总步数', value: logMetrics.refine_effective_n, unit: '步' },
    { label: '高斯 before→after', value: logMetrics.refine_source_gauss && logMetrics.refine_output_gauss
        ? `${Number(logMetrics.refine_source_gauss).toLocaleString()}→${Number(logMetrics.refine_output_gauss).toLocaleString()}` : undefined, unit: '' },
    { label: 'SSIM before→after', value: logMetrics.ssim_before != null && logMetrics.ssim_after != null
        ? `${Number(logMetrics.ssim_before).toFixed(3)}→${Number(logMetrics.ssim_after).toFixed(3)}${logMetrics.ssim_improved ? ' ▲' : ''}` : undefined, unit: '' },
    { label: 'PSNR before→after', value: logMetrics.psnr_before != null && logMetrics.psnr_after != null
        ? `${Number(logMetrics.psnr_before).toFixed(1)}→${Number(logMetrics.psnr_after).toFixed(1)}` : undefined, unit: 'dB' },
  ].filter((c) => c.value !== undefined && c.value !== null && c.value !== 0 && c.value !== '') : [];

  const loadMoreLog = async () => {
    if (!currentTask || logLoadingMore) return;
    setLogLoadingMore(true);
    try {
      const base = getApiBase();
      const uid = currentTask.task_id || currentTask.uid;
      // 请求更多行（offset 增加），后端返回末尾 max_chars 字符
      const resp = await fetch(`${base}/api/v1/experimental/task/${uid}/log?offset=${logTotalLines}`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      // 拼接：保留现有 + 追加新请求到的
      setLogContent((prev) => prev + '\n' + (data?.log || ''));
      if (data?.total_lines) setLogTotalLines(data.total_lines);
    } catch (e: any) {
      message.error('加载更多日志失败：' + (e?.message || ''));
    } finally {
      setLogLoadingMore(false);
    }
  };

  const statusTag = (s: string) => {
    if (s === 'completed') return <Tag color="green" icon={<CheckCircleOutlined />}>完成</Tag>;
    if (s === 'failed') return <Tag color="red" icon={<CloseCircleOutlined />}>失败</Tag>;
    if (s === 'processing') return <Tag color="blue" icon={<SyncOutlined spin />}>训练中</Tag>;
    return <Tag>{s || '—'}</Tag>;
  };

  const columns: any[] = [
    {
      title: '任务 ID', key: 'id', width: 170, ellipsis: true,
      render: (_: any, r: any) => (
        <Tooltip title={r.task_id || r.uid}>
          <Text strong style={{ fontSize: 12 }}>{r.task_id || r.uid}</Text>
        </Tooltip>
      ),
    },
    {
      title: '状态', key: 'status', width: 90,
      render: (_: any, r: any) => statusTag(r.status),
    },
    {
      title: '设备', key: 'device', width: 70,
      render: (_: any, r: any) => r.device ? <Tag style={{ margin: 0 }}>{String(r.device).toUpperCase()}</Tag> : <Text type="secondary">—</Text>,
    },
    {
      title: '迭代', key: 'iters', width: 70,
      render: (_: any, r: any) => r.iters ? <Text style={{ fontSize: 12 }}>{r.iters}</Text> : <Text type="secondary">—</Text>,
    },
    {
      title: '开始时间', key: 'started_at', width: 155,
      render: (_: any, r: any) => <Text style={{ fontSize: 12 }}>{r.started_at || r.created_at || '—'}</Text>,
    },
    {
      title: '结束时间', key: 'finished_at', width: 155,
      render: (_: any, r: any) => <Text style={{ fontSize: 12 }}>{r.finished_at || '—'}</Text>,
    },
    {
      title: '操作', key: 'action', width: 110, fixed: 'right',
      render: (_: any, r: any) => (
        <Button size="small" icon={<FileTextOutlined />} onClick={() => openLog(r)}>
          日志
        </Button>
      ),
    },
  ];

  return (
    <Card
      title={<Space><FileTextOutlined style={{ color: '#764ba2' }} /> OpenSplat 训练日志</Space>}
      extra={<Button size="small" icon={<ReloadOutlined />} onClick={fetchTasks}>刷新</Button>}
    >
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 14 }}
        message="日志记录了 COLMAP SfM + OpenSplat 训练的完整过程（特征提取、匹配、BA、逐步 loss、AI 早停/筛选），对后续改进很有帮助。"
      />
      <Spin spinning={loading}>
        <Table
          rowKey="task_id"
          columns={columns}
          dataSource={tasks}
          pagination={{ pageSize: 10, showTotal: (t) => `共 ${t} 个任务` }}
          locale={{ emptyText: <Empty description="暂无训练任务记录" /> }}
          scroll={{ x: 800 }}
        />
      </Spin>

      {/* 日志查看抽屉 */}
      <Drawer
        title={currentTask ? `训练日志：${currentTask.task_id || currentTask.uid}` : '训练日志'}
        placement="right"
        width={760}
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
      >
        {logError && <Alert type="warning" message="日志提示" description={logError} showIcon style={{ marginBottom: 12 }} />}

        {/* 任务信息（状态/设备/时间/结果摘要，长内容可滚动，不撑爆抽屉） */}
        {currentTask && (
          <div style={{
            marginBottom: 12, padding: '10px 12px', background: '#f8fafc',
            border: '1px solid #eef2f7', borderRadius: 8,
          }}>
            <Space wrap size={[6, 6]} style={{ marginBottom: 6 }}>
              {statusTag(currentTask.status)}
              {currentTask.device && <Tag>{String(currentTask.device).toUpperCase()}</Tag>}
              {currentTask.iters && <Tag>迭代 {currentTask.iters}</Tag>}
              {currentTask.result_url && <Tag color="blue">已出结果</Tag>}
            </Space>
            {currentTask.message && (
              <div style={{
                fontSize: 11, color: '#475569', lineHeight: 1.5,
                maxHeight: 72, overflowY: 'auto', whiteSpace: 'pre-wrap',
                wordBreak: 'break-all',
              }}>
                {currentTask.message}
              </div>
            )}
          </div>
        )}

        {/* 结构化指标卡片（AI 提炼，便于快速复盘） */}
        {metricCards.length > 0 && (
          <div className="os-log-metrics" style={{ marginBottom: 14 }}>
            <div className="os-log-metrics-title" style={{ fontWeight: 600, marginBottom: 8, color: '#334155' }}>
              📊 关键指标（AI 自动提炼）
            </div>
            <div style={{
              display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(110px, 1fr))', gap: 8,
            }}>
              {metricCards.map((c) => (
                <div key={c.label} style={{
                  background: '#f8fafc', border: '1px solid #eef2f7', borderRadius: 8, padding: '8px 10px',
                }}>
                  <div style={{ fontSize: 11, color: '#94a3b8' }}>{c.label}</div>
                  <div style={{ fontSize: 16, fontWeight: 700, color: '#4338ca' }}>
                    {typeof c.value === 'number' && c.value > 1000 ? c.value.toLocaleString() : c.value}
                    {c.unit && <span style={{ fontSize: 11, marginLeft: 2 }}>{c.unit}</span>}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <Spin spinning={logLoading}>
          <Paragraph
            style={{
              background: '#0f172a', color: '#a5f3fc', padding: 16, borderRadius: 10,
              fontFamily: 'Consolas, Menlo, monospace', fontSize: 12, lineHeight: 1.6,
              maxHeight: 'calc(100vh - 260px)', overflow: 'auto', whiteSpace: 'pre-wrap',
            }}
          >
            {logContent || '(日志加载中或为空)'}
          </Paragraph>
          {logTotalLines > 0 && (
            <Button
              type="dashed"
              block
              loading={logLoadingMore}
              onClick={loadMoreLog}
              style={{ marginTop: 8 }}
            >
              加载更早的日志（当前已显示部分）
            </Button>
          )}
        </Spin>
      </Drawer>
    </Card>
  );
};

export default OpenSplatLogs;
