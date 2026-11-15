/**
 * ProgressPanel —— 当前执行进度面板（参考界面：CLI/API/SDK 实时状态）
 * ------------------------------------------------------------------
 * 数据由 useAgent 通过 Agent hooks 实时收集（onTool → running，onResult → success/failed）
 */
import React from 'react';
import {
  ApiOutlined,
  CheckCircleFilled,
  DownOutlined,
  RightOutlined,
  CloseCircleFilled,
  CodeOutlined,
  LoadingOutlined,
  ToolOutlined,
} from '@ant-design/icons';
import type { ProgressItem } from '../types';
import { tf } from '@/i18n/dict';

const P = '#4F46E5';
const GREEN = '#22c55e';
const RED = '#dc2626';

const CATEGORY_ICON: Record<ProgressItem['category'], React.ReactNode> = {
  CLI: <CodeOutlined />,
  API: <ApiOutlined />,
  SDK: <ToolOutlined />,
  命令: <ToolOutlined />,
};

export interface ProgressPanelProps {
  items: ProgressItem[];
}

export const ProgressPanel: React.FC<ProgressPanelProps> = ({ items }) => {
  // ★ 可折叠：默认展开；收起后只留一行标题（用户：执行进度太占地方）
  const [open, setOpen] = React.useState(true);
  if (!items.length) return null;   // 无执行任务时不占位（原"暂无执行任务"空卡是最显眼的布局空洞）
  const done = items.filter((i) => i.status !== 'running').length;
  return (
  <div style={{ width: '100%', maxWidth: 1080, margin: '0 auto 10px', background: '#fff', border: '1px solid #f1f5f9', borderRadius: 12, padding: '10px 14px', boxShadow: '0 4px 6px -1px rgba(0,0,0,0.05)', maxHeight: 220, overflowY: 'auto' }}>
    <div
      onClick={() => setOpen((v) => !v)}
      style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer',
        borderBottom: open ? '1px solid #e2e8f0' : 'none', paddingBottom: open ? 8 : 0, marginBottom: open ? 12 : 0 }}
    >
      <span style={{ fontSize: 13, fontWeight: 500, color: '#334155', display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={{ color: P }}>{open ? <DownOutlined style={{ fontSize: 10 }} /> : <RightOutlined style={{ fontSize: 10 }} />}</span>
        {tf('当前执行进度')}
        <span style={{ fontSize: 12, color: '#94a3b8', fontWeight: 400 }}>{done}/{items.length}</span>
      </span>
      <span style={{ fontSize: 12, color: '#94a3b8' }}>{tf('详情请查看右上角「执行日志」')}</span>
    </div>

    {open && items.map((it, i) => (
      <div key={`${it.key}-${i}`} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 0', borderBottom: i < items.length - 1 ? '1px solid #f1f5f9' : 'none' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ color: it.status === 'running' ? P : GREEN, fontSize: 15 }}>{CATEGORY_ICON[it.category]}</span>
          <span style={{ fontSize: 14, color: '#334155' }}>
            {it.category} · {it.name}
          </span>
          {it.intent && <span style={{ fontSize: 12, color: '#64748b', background: '#f1f5f9', padding: '2px 8px', borderRadius: 12 }}>{it.intent}</span>}
        </div>
        <span style={{ fontSize: 13, fontWeight: 500, color: it.status === 'success' ? GREEN : it.status === 'failed' ? RED : P, display: 'flex', alignItems: 'center', gap: 4 }}>
          {it.status === 'success' && <CheckCircleFilled />}
          {it.status === 'failed' && <CloseCircleFilled />}
          {it.status === 'running' && <LoadingOutlined />}
          {it.status === 'success' ? '成功' : it.status === 'failed' ? '失败' : '执行中'}
        </span>
      </div>
    ))}
  </div>
  );
};
