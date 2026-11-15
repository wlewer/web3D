/**
 * ExecLogDrawer —— 执行日志抽屉
 * ------------------------------------------------------------------
 * 两段数据：
 *  ① 本次会话（useAgent.logs，内存，实时）
 *  ② **服务端审计**（/system/agent/audit，跨会话、可追溯）——审计闭环的"看得见"那一环
 */
import React, { useEffect, useState } from 'react';
import { Drawer, Empty, Spin, Table, Tag, Divider } from 'antd';
import { ApiOutlined, CodeOutlined, ToolOutlined, UndoOutlined } from '@ant-design/icons';
import type { ExecLogItem } from '../types';
import { tf } from '@/i18n/dict';
import axiosInstance from '@/admin/core/providers/axios';

const P = '#4F46E5';
const RED = '#dc2626';

const CATEGORY_ICON: Record<ExecLogItem['category'], React.ReactNode> = {
  CLI: <CodeOutlined />,
  API: <ApiOutlined />,
  SDK: <ToolOutlined />,
  命令: <ToolOutlined />,
};

export interface ExecLogDrawerProps {
  open: boolean;
  onClose: () => void;
  logs: ExecLogItem[];
}

interface AuditRow {
  id: number; ts: string; tool: string; risk?: string; ok: number;
  error?: string; duration_ms: number; session_id?: string;
  args_digest?: string; fallback_from?: string;
}

function fmtDuration(ms?: number): string {
  if (!ms) return '—';
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

export const ExecLogDrawer: React.FC<ExecLogDrawerProps> = ({ open, onClose, logs }) => {
  const [auditRows, setAuditRows] = useState<AuditRow[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState('');

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setAuditLoading(true);
    setAuditError('');
    axiosInstance
      .get<{ calls: AuditRow[] }>('/system/agent/audit', { params: { limit: 100 } })
      .then((r: any) => { if (alive) setAuditRows(r.data?.calls || []); })
      .catch((e: any) => { if (alive) setAuditError(e?.message || '审计读取失败'); })
      .finally(() => { if (alive) setAuditLoading(false); });
    return () => { alive = false; };
  }, [open]);

  return (
    <Drawer
      title={
        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ color: P }}>▤</span> 执行日志详情
        </span>
      }
      width={760}
      open={open}
      onClose={onClose}
      footer={<span style={{ color: '#64748b', fontSize: 12 }}>{tf('执行日志保留最近 100 条 · 服务端审计保留最近 20000 条')}</span>}
    >
      {logs.length === 0 && <Empty description={tf('本次会话暂无执行日志，请先发送指令。')} />}

      {logs.map((log) => (
        <div key={log.id} style={{ background: '#fff', borderRadius: 8, padding: '12px 16px', marginBottom: 12, border: '1px solid #e2e8f0' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 4 }}>
            <span style={{ fontWeight: 600, fontSize: 14, color: '#0f172a', display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ color: P }}>{CATEGORY_ICON[log.category]}</span> {log.category} · {log.name}
              <span style={{ fontSize: 12, color: '#64748b', background: '#f1f5f9', padding: '2px 8px', borderRadius: 12, fontWeight: 400 }}>{log.intent}</span>
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Tag color={log.status === 'success' ? 'success' : log.status === 'failed' ? 'error' : 'warning'} style={{ margin: 0 }}>
                {log.status === 'success' ? '成功' : log.status === 'failed' ? '失败' : '阻断'}
              </Tag>
              <span
                style={{ color: RED, fontSize: 12, border: '1px solid #fecaca', background: '#fef2f2', padding: '2px 10px', borderRadius: 4, cursor: log.rollbackable ? 'pointer' : 'not-allowed', opacity: log.rollbackable ? 1 : 0.5 }}
                title={log.rollbackable ? '撤销该操作' : '当前阶段暂不支持回退（UI-2 接入 undo）'}
              >
                <UndoOutlined /> 回退此操作
              </span>
            </div>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 12px', fontSize: 12, color: '#64748b', borderTop: '1px solid #f1f5f9', paddingTop: 6, marginTop: 2 }}>
            <span>开始 {new Date(log.startedAt).toLocaleTimeString()}</span>
            <span style={{ color: '#e2e8f0' }}>|</span>
            <span>耗时 {fmtDuration(log.durationMs)}</span>
            <span style={{ color: '#e2e8f0' }}>|</span>
            <span>状态 {log.status}</span>
          </div>
          {log.response && (
            <div style={{ background: '#f8fafc', borderRadius: 4, padding: '4px 10px', fontFamily: 'monospace', fontSize: 12, color: '#334155', border: '1px solid #e2e8f0', overflowX: 'auto', whiteSpace: 'nowrap', marginTop: 4 }}>
              {log.response}
            </div>
          )}
        </div>
      ))}

      {/* ===== 服务端审计（审计闭环） ===== */}
      <Divider style={{ margin: '16px 0 10px' }}>
        <span style={{ fontSize: 12, color: '#64748b' }}>服务端审计（跨会话 · 可追溯）</span>
      </Divider>
      {auditError && <div style={{ fontSize: 12, color: RED, marginBottom: 8 }}>{auditError}</div>}
      {auditLoading ? (
        <div style={{ textAlign: 'center', padding: 16 }}><Spin /></div>
      ) : auditRows.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={tf('暂无审计记录')} />
      ) : (
        <Table<AuditRow>
          size="small"
          rowKey="id"
          dataSource={auditRows}
          pagination={{ pageSize: 8, size: 'small' }}
          columns={[
            { title: tf('时间'), dataIndex: 'ts', width: 160, render: (v: string) => <span style={{ fontFamily: 'monospace', fontSize: 12 }}>{v}</span> },
            { title: tf('工具'), dataIndex: 'tool', ellipsis: true },
            { title: tf('风险'), dataIndex: 'risk', width: 70, render: (v: string) => <Tag>{v || '—'}</Tag> },
            {
              title: tf('结果'), dataIndex: 'ok', width: 70,
              render: (v: number, r) => (v
                ? <Tag color="success">成功</Tag>
                : <Tag color="error" title={r.error || ''}>失败</Tag>),
            },
            { title: tf('耗时'), dataIndex: 'duration_ms', width: 90, render: (v: number) => fmtDuration(v) },
            {
              title: tf('参数摘要'), dataIndex: 'args_digest', ellipsis: true,
              render: (v: string) => <span style={{ fontFamily: 'monospace', fontSize: 11, color: '#64748b' }}>{v || '—'}</span>,
            },
          ]}
        />
      )}
    </Drawer>
  );
};
