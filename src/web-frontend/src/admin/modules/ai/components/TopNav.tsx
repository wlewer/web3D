/**
 * TopNav —— 顶部导航（折叠按钮 + 标题 + 模型切换 + 执行日志 + 连接状态）
 * ------------------------------------------------------------------
 * 纯展示组件：连接状态 / 模型列表由父级注入；模型标签可点击切换（UI-3）
 */
import React from 'react';
import { Button, Dropdown, Tag, Tooltip } from 'antd';
import { ApartmentOutlined, ExperimentOutlined, MenuUnfoldOutlined, RobotOutlined } from '@ant-design/icons';
import type { ModelConfig } from '../types';
import { tf } from '@/i18n/dict';

const P = '#4F46E5';

export interface TopNavProps {
  /** 窄屏：隐藏连接标签、日志按钮只留图标、标题更短 */
  narrow?: boolean;
  /** 窄屏：打开会话抽屉 */
  onOpenNav?: () => void;
  /** 打开「智能体成长」面板（经验库 / 改进提案 / 研究想法） */
  onOpenGrowth?: () => void;
  /** 当前会话标题（替代与侧栏重复的"AI 智能助手"标题） */
  title?: string;
  onOpenLogs: () => void;
  /** 连接状态（探活 /api/v1/llm/deepseek） */
  connected: boolean;
  checking: boolean;
  /** 模型列表（系统默认 + 自建） */
  models?: ModelConfig[];
  selectedModelId?: string;
  onSelectModel?: (id: string) => void;
}

export const TopNav: React.FC<TopNavProps> = ({
  onOpenLogs, connected, checking,
  models = [], selectedModelId = '', onSelectModel, title, narrow, onOpenNav, onOpenGrowth,
}) => {
  const currentModel = selectedModelId
    ? models.find((m) => m.id === selectedModelId)?.name ?? '自定义模型'
    : '系统默认';

  const modelMenu = {
    items: [
      { key: '', label: tf('系统默认'), icon: <RobotOutlined /> },
      ...models.map((m) => ({ key: m.id, label: `${m.name}（${m.model_id}）` })),
    ],
    onClick: ({ key }: { key: string }) => onSelectModel?.(key),
  };

  return (
    <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: narrow ? '10px 16px' : '12px 32px', borderBottom: '1px solid #f1f5f9', flexShrink: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
        {/* 窄屏没有常驻侧栏，用这里打开会话抽屉 */}
        {narrow && onOpenNav && (
          <Button type="text" icon={<MenuUnfoldOutlined />} onClick={onOpenNav} aria-label={tf('会话列表')} />
        )}
        {/* ★ 折叠按钮与标题已移除：侧栏顶部已有 ☰ 与品牌名，顶部重复会让用户分不清"哪个才是导航" */}
        {!narrow && (
          <div style={{ fontWeight: 500, fontSize: 15, color: '#334155', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 420 }} title={title}>
            {title || tf('新对话')}
          </div>
        )}
        {onSelectModel ? (
          <Dropdown menu={modelMenu} trigger={['click']}>
            <Tag color="purple" style={{ marginLeft: 4, cursor: 'pointer' }}>🧠 {currentModel} ▾</Tag>
          </Dropdown>
        ) : (
          <Tag color="purple" style={{ marginLeft: 4 }}>{currentModel}</Tag>
        )}
      </div>

      <div style={{ display: 'flex', gap: narrow ? 6 : 12, alignItems: 'center', flexShrink: 0 }}>
        {onOpenGrowth && (
          <Tooltip title={tf('经验库 / 改进提案 / 研究想法')}>
            <Button icon={<ExperimentOutlined />} onClick={onOpenGrowth}>
              {!narrow && tf('成长')}
            </Button>
          </Tooltip>
        )}
        <Tooltip title={tf('执行日志')}>
          <Button icon={<ApartmentOutlined />} onClick={onOpenLogs} style={{ borderColor: '#c7d2fe', color: P, background: '#eef2ff' }}>
            {!narrow && tf('执行日志')}
          </Button>
        </Tooltip>
        {!narrow && <Tooltip title={connected ? 'LLM 代理已连接' : 'LLM 代理未连接/未配置'}>
          <Tag
            icon={checking ? <span style={{ fontSize: 10 }}>⏳</span> : undefined}
            color={checking ? 'default' : connected ? 'success' : 'error'}
            style={{ borderRadius: 16, padding: '3px 12px', cursor: 'default' }}
          >
            {checking ? '检测中' : connected ? '已连接' : '未连接'}
          </Tag>
        </Tooltip>}
      </div>
    </header>
  );
};
