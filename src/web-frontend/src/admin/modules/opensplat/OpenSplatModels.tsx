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
import { Card, Table, Tag, Button, Space, Typography, Empty, Spin, Alert, Drawer, Tooltip, Switch, Modal, InputNumber,  } from 'antd';
import { message } from '@/shared/message';
import {
  EyeOutlined, DeleteOutlined, ExperimentOutlined, ClockCircleOutlined, ReloadOutlined,
  ThunderboltOutlined, FolderOpenOutlined, CheckCircleOutlined, WarningOutlined,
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
  // ★ 是否显示精修中间检查点（默认关闭，避免列表被大量中间产物污染）
  const [showCheckpoints, setShowCheckpoints] = useState(false);
  // ★ 删除操作状态
  const [deletingUid, setDeletingUid] = useState<string | null>(null);
  const [cleaningUp, setCleaningUp] = useState(false);
  // ★ 清理天数选择（默认1天，用户可调）
  const [cleanupDays, setCleanupDays] = useState<number>(1);

  /** 删除单个模型 */
  const handleDelete = async (model: any) => {
    if (!model?.uid) return;
    setDeletingUid(model.uid);
    try {
      const base = getApiBase();
      const url = base
        ? `${base}/api/v1/experimental/opensplat/models/${encodeURIComponent(model.uid)}`.replace(/\/api\/v1\/api\/v1/, '/api/v1')
        : `/api/v1/experimental/opensplat/models/${encodeURIComponent(model.uid)}`;
      const resp = await fetch(url, { method: 'DELETE' });
      const d = await resp.json();
      if (resp.ok && d.success) {
        message.success(`已删除: ${model.name} (${d.size_mb || '?'} MB)`);
        setModels(prev => prev.filter(m => m.uid !== model.uid));
      } else {
        message.error(d.detail || d.error || '删除失败');
      }
    } catch (e: any) {
      message.error('删除失败: ' + (e.message || '网络错误'));
    } finally {
      setDeletingUid(null);
    }
  };

  /** 批量清理旧检查点 */
  const handleCleanupCheckpoints = async () => {
    const days = cleanupDays;
    if (days < 1) { message.warning('天数必须 ≥ 1'); return; }
    setCleaningUp(true);
    try {
      const base = getApiBase();
      const url = base
        ? `${base}/api/v1/experimental/opensplat/models/cleanup-checkpoints`.replace(/\/api\/v1\/api\/v1/, '/api/v1')
        : `/api/v1/experimental/opensplat/models/cleanup-checkpoints`;
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ days }),
      });
      const d = await resp.json();
      if (resp.ok && d.success) {
        message.success({
          content: `清理完成：删除 ${d.deleted_count} 个旧检查点，释放 ${d.total_freed_mb || 0} MB`,
          duration: 6,
        });
        // 刷新列表
        fetchModels();
      } else {
        message.error(d.detail || '清理失败');
      }
    } catch (e: any) {
      message.error('清理失败: ' + (e.message || '网络错误'));
    } finally {
      setCleaningUp(false);
    }
  };

  /** 带重试+降级的 fetch 封装 */
  const fetchWithFallback = useCallback(async (attempt: number = 0): Promise<any> => {
    // 取消上一次请求
    if (abortRef.current) abortRef.current.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    // 策略：优先用 getApiBase()；失败后回退到同域相对路径（走 Vite proxy / Nginx 反代）
    const base = attempt === 0 ? getApiBase() : '';
    const qs = showCheckpoints ? '?show_checkpoints=true' : '';
    const url = base
      ? `${base}/api/v1/experimental/opensplat/models${qs}`.replace(/\/api\/v1\/api\/v1/, '/api/v1')
      : `/api/v1/experimental/opensplat/models${qs}`;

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
  }, [showCheckpoints]); // ★ 2026-08-08 修复：必须依赖 showCheckpoints，否则 stale closure 导致切换开关后 URL 参数不更新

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

  useEffect(() => { fetchModels(); }, [showCheckpoints]); // ★ 切换检查点开关时重新加载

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
      title: '类型', key: 'task_type', width: 86,
      render: (_: any, r: any) => {
        // ★ 统一按后端 task_type 区分：train=初训, refine=精修
        // 优先读后端字段，其次按文件名模式推断（双重保险）
        const t = r.task || {};
        let type: string = t.task_type || (t.refine ? 'refine' : 'train');
        if (!t.task_type && !t.refine) {
          // 后端无类型信息时，按文件名推断
          const fn = (r.name || '').toLowerCase();
          if (fn.startsWith('refine') || fn.startsWith('refined')) type = 'refine';
          else if (/_\d+$/.test(fn) && /\d/.test(fn.split('_').pop() || '')) type = 'refine';
        }
        if (type === 'refine') {
          // ★ 区分「精修最终模型」和「精修中间检查点」
          if (r.is_checkpoint) {
            return <Tag color="orange" style={{ margin: 0 }}>📋 检查点</Tag>;
          }
          return <Tag color="purple" style={{ margin: 0 }}>⚡ 精修</Tag>;
        }
        return <Tag color="geekblue" style={{ margin: 0 }}>🎯 初训</Tag>;
      },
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
      // v1.3：原图/COLMAP 可用性（决定能否精修）
      title: '原图', key: 'refine', width: 90,
      render: (_: any, r: any) => {
        if (r.is_checkpoint) return <Text type="secondary">—</Text>;
        const can = !!r.can_refine;
        const reason = r.refine_reason || (can ? '可精修' : '原图/COLMAP 不可用');
        return can ? (
          <Tooltip title={reason}>
            <Tag color="green" style={{ margin: 0 }}><CheckCircleOutlined /> 可精修</Tag>
          </Tooltip>
        ) : (
          <Tooltip title={reason}>
            <Tag color="default" style={{ margin: 0 }}><WarningOutlined /> 原图丢失</Tag>
          </Tooltip>
        );
      },
    },
    {
      // v1.3：迭代历程（有效总步数 / 初训-精修来源）
      title: '迭代', key: 'step', width: 80,
      render: (_: any, r: any) => {
        const m = r.task?.metrics;
        const eff = m?.EFFECTIVE_N || r.task?.iters || r.meta?.final_step || r.meta?.train_iters;
        if (!eff) return <Text type="secondary">—</Text>;
        // 精修来源提示
        const srcHint = r.meta?.refine_source_ply ? `精修自 ${r.meta.refine_source_ply}` : (r.meta?.train_iters ? `初训 ${r.meta.train_iters} 步` : '');
        return (
          <Tooltip title={`有效总步数 ${eff}${srcHint ? `｜${srcHint}` : ''}`}>
            <Text style={{ fontSize: 12 }}>{Number(eff).toLocaleString()}</Text>
          </Tooltip>
        );
      },
    },
    {
      // v1.3：高斯数（精修 before→after）
      title: '高斯', key: 'gauss', width: 110,
      render: (_: any, r: any) => {
        const m = r.task?.metrics;
        const after = m?.OUTPUT_GAUSS;
        const before = m?.SOURCE_GAUSS;
        if (after) {
          const up = after > before;
          return (
            <Tooltip title={`精修前 ${(before || 0).toLocaleString()} → 精修后 ${after.toLocaleString()}`}>
              <span style={{ fontSize: 12, color: up ? '#16a34a' : undefined }}>
                {before ? `${Number(before).toLocaleString()}→${Number(after).toLocaleString()}` : Number(after).toLocaleString()}
                {up ? ' ▲' : ''}
              </span>
            </Tooltip>
          );
        }
        return <Text type="secondary">—</Text>;
      },
    },
    {
      // v1.3：SSIM 门禁结果（before→after + 是否提升）
      title: 'SSIM', key: 'ssim', width: 110,
      render: (_: any, r: any) => {
        const m = r.task?.metrics;
        if (m?.SSIM_BEFORE != null && m?.SSIM_AFTER != null) {
          const imp = m.IMPROVED;
          return (
            <Tooltip title={`PSNR ${m.PSNR_BEFORE?.toFixed?.(1) ?? '—'}→${m.PSNR_AFTER?.toFixed?.(1) ?? '—'} dB${imp === true ? '（已提升）' : imp === false ? '（未提升）' : ''}`}>
              <span style={{ fontSize: 12, color: imp === true ? '#16a34a' : imp === false ? '#f59e0b' : undefined }}>
                {Number(m.SSIM_BEFORE).toFixed(3)}→{Number(m.SSIM_AFTER).toFixed(3)}
                {imp === true ? ' ▲' : imp === false ? '（未提升）' : ''}
              </span>
            </Tooltip>
          );
        }
        return <Text type="secondary">—</Text>;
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
              disabled={!r.can_refine}
              onClick={() => onImportRefine(r)}
              title={r.can_refine ? '将此模型导入到「生成」页签的精修模式' : `不可精修：${r.refine_reason || '原图/COLMAP 不可用'}`}
            >
              导入精修
            </Button>
          ) : null}
          <Button size="small" icon={<DeleteOutlined />} danger
            loading={deletingUid === r.uid}
            onClick={() => {
              Modal.confirm({
                title: '确认删除',
                content: `确定要删除模型「${r.name}」吗？(${r.size_mb || '?'} MB) 此操作不可撤销。`,
                okText: '删除',
                cancelText: '取消',
                okButtonProps: { danger: true },
                onOk: () => handleDelete(r),
              });
            }}
          />
        </Space>
      ),
    },
  ];

  return (
    <Card
      title={<Space><ExperimentOutlined style={{ color: '#764ba2' }} /> 已生成的 OpenSplat 模型</Space>}
      extra={
        <Space>
          <Tooltip title="开启后显示精修训练过程中的中间检查点（默认只显示最终模型）">
            <Space size={4}>
              <Switch
                size="small"
                checked={showCheckpoints}
                onChange={(v) => setShowCheckpoints(v)}
              />
              <Text type="secondary" style={{ fontSize: 12 }}>中间检查点</Text>
            </Space>
          </Tooltip>
          <Button
            size="small"
            icon={<FolderOpenOutlined />}
            onClick={async () => {
              // ★ 2026-08-08 修复：优先尝试后端 API（需后端重启后才可用），
              //   若 404 则降级为前端直接打开目录（Windows explorer / macOS open）
              const base = getApiBase();
              try {
                const resp = await fetch(`${base}/api/v1/experimental/opensplat/open-dir`, { method: 'POST' });
                const d = await resp.json();
                if (d.ok || d.success) { message.success('已打开模型目录'); return; }
                // 后端返回错误 → 尝试前端降级
              } catch { /* 网络错误 → 前端降级 */ }

              // 前端降级：通过后端获取目录路径，再用 window.open 打开
              try {
                const resp2 = await fetch(`${base}/api/v1/experimental/opensplat/models?limit=1`);
                if (resp2.ok) {
                  // Windows: 用 file:// 协议或 Explorer URI 打开
                  // 由于浏览器安全限制，改为提示用户手动打开
                  const modelDir = 'models/opensplat/';
                  message.info({
                    content: `模型目录: ${modelDir}`,
                    duration: 5,
                  });
                  // 尝试通过后端 static 路径让浏览器打开（可能被拦截）
                  const staticUrl = base
                    ? `${base.replace(/\/api\/v1\/?$/, '')}/static-models/opensplat/`
                    : '/static-models/opensplat/';
                  window.open(staticUrl, '_blank');
                  return;
                }
              } catch { /* ignore */ }
              message.error('无法打开目录，请检查后端服务');
            }}
          >打开目录</Button>
          <Button size="small" icon={<ReloadOutlined />} onClick={fetchModels}>刷新</Button>
          <Button size="small" icon={<DeleteOutlined />} danger loading={cleaningUp}
            onClick={() => {
              Modal.confirm({
                title: '清理旧检查点',
                width: 420,
                content: (
                  <div style={{ paddingTop: 8 }}>
                    <div style={{ marginBottom: 10, color: '#4b5563', fontSize: 13 }}>
                      删除 <strong style={{ color: '#dc2626' }}>{cleanupDays} 天前</strong> 的精修中间检查点文件（*_NNNN.ply），释放磁盘空间。
                      只删除中间检查点，不影响最终模型。
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 13, whiteSpace: 'nowrap' }}>保留最近</span>
                      <InputNumber
                        min={1} max={365} value={cleanupDays}
                        onChange={(v) => setCleanupDays(v || 1)}
                        style={{ width: 70 }}
                        suffix="天"
                      />
                      <span style={{ fontSize: 12, color: '#9ca3af' }}>
                        {cleanupDays <= 1 ? '⚠️ 将删除昨天及更早的检查点' :
                         cleanupDays <= 3 ? `删除 ${cleanupDays} 天前的检查点` :
                         `仅保留近 ${cleanupDays} 天的检查点`}
                      </span>
                    </div>
                  </div>
                ),
                okText: '清理',
                cancelText: '取消',
                okButtonProps: { danger: true },
                onOk: handleCleanupCheckpoints,
              });
            }}
          >清理旧检查点</Button>
        </Space>
      }
    >
      {error && <Alert type="error" message="加载失败" description={error} showIcon style={{ marginBottom: 14 }} />}
      <Spin spinning={loading}>
        <Table
          rowKey="uid"
          columns={columns}
          dataSource={models}
          pagination={{ pageSize: 8, showTotal: (t) => `共 ${t} 个模型` }}
          locale={{ emptyText: <Empty description="暂无已生成的模型，去「生成」页签创建" /> }}
          scroll={{ x: 1080 }}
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
                {/* ★ 类型标识：初训 / 精修（双重保险：后端字段 + 文件名推断） */}
                {(previewModel.task?.task_type === 'refine' || previewModel.task?.refine ||
                  (previewModel.name || '').toLowerCase().startsWith('refine') ||
                  /_\d+$/.test(previewModel.name || '')) ? (
                  <Tag color="purple">⚡ 精修模型</Tag>
                ) : (
                  <Tag color="geekblue">🎯 初训模型</Tag>
                )}
                {previewModel.task?.device && <Tag>{String(previewModel.task.device).toUpperCase()}</Tag>}
                {previewModel.task?.finished_at && (
                  <Tag icon={<ClockCircleOutlined />}>{previewModel.task.finished_at}</Tag>
                )}
              </Space>
            </div>

            {/* v1.3：模型历程（让用户知道这个模型的完整来龙去脉） */}
            {(() => {
              const m = previewModel.task?.metrics;
              const meta = previewModel.meta || {};
              const src = meta.refine_source_ply || (meta.source_work_dir ? `原图源 ${meta.source_work_dir}` : '');
              const rows: Array<{ k: string; v: string; color?: string }> = [];
              if (src) rows.push({ k: '来源', v: src });
              if (meta.train_iters) rows.push({ k: '初训步数', v: `${Number(meta.train_iters).toLocaleString()} 步` });
              if (meta.refine_iters) rows.push({ k: '本轮精修步数', v: `${Number(meta.refine_iters).toLocaleString()} 步` });
              const eff = m?.EFFECTIVE_N || meta.final_step;
              if (eff) rows.push({ k: '有效总步数', v: `${Number(eff).toLocaleString()} 步` });
              if (m?.SOURCE_GAUSS && m?.OUTPUT_GAUSS) rows.push({
                k: '高斯', v: `${Number(m.SOURCE_GAUSS).toLocaleString()} → ${Number(m.OUTPUT_GAUSS).toLocaleString()}${m.OUTPUT_GAUSS > m.SOURCE_GAUSS ? ' ▲' : ''}`, color: m.OUTPUT_GAUSS > m.SOURCE_GAUSS ? '#16a34a' : undefined,
              });
              if (m?.SSIM_BEFORE != null && m?.SSIM_AFTER != null) rows.push({
                k: 'SSIM', v: `${Number(m.SSIM_BEFORE).toFixed(3)} → ${Number(m.SSIM_AFTER).toFixed(3)}${m.IMPROVED === true ? ' ▲（已提升）' : m.IMPROVED === false ? '（未提升）' : ''}`,
                color: m.IMPROVED === true ? '#16a34a' : m.IMPROVED === false ? '#f59e0b' : undefined,
              });
              if (m?.PSNR_BEFORE != null && m?.PSNR_AFTER != null) rows.push({ k: 'PSNR', v: `${Number(m.PSNR_BEFORE).toFixed(1)} → ${Number(m.PSNR_AFTER).toFixed(1)} dB` });
              if (rows.length === 0) return null;
              return (
                <div style={{ marginBottom: 12, padding: '10px 12px', background: '#f8fafc', border: '1px solid #eef2f7', borderRadius: 8 }}>
                  <div style={{ fontWeight: 600, marginBottom: 6, fontSize: 12, color: '#334155' }}>📈 模型历程</div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 6 }}>
                    {rows.map((r) => (
                      <div key={r.k} style={{ fontSize: 12 }}>
                        <span style={{ color: '#94a3b8', marginRight: 4 }}>{r.k}</span>
                        <span style={{ fontWeight: 600, color: r.color || '#334155' }}>{r.v}</span>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })()}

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
