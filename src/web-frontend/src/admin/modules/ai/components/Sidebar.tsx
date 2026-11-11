/**
 * Sidebar —— 可折叠左侧栏（设计图：会话历史 + 用户菜单：个人中心/设置/退出登录）
 * ------------------------------------------------------------------
 * 组件化：纯展示 + 回调，不感知数据来源（sessions 由 useChats 注入）
 * 对齐设计图（docs/mage-UI/deepseek_html_20260819_ec82d8.html）：
 *   左下角齿轮 → Dropdown【个人中心 / 设置 / 退出登录】；设置 → 配置中心抽屉
 */
import React from 'react';
import { Avatar, Button, Dropdown, Input, Tooltip } from 'antd';
import {
  DeleteOutlined,
  LogoutOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  PlusOutlined,
  RobotOutlined,
  SearchOutlined,
  SettingOutlined,
  UserOutlined,
} from '@ant-design/icons';
import type { ChatSession } from '../types';
import { tf } from '@/i18n/dict';

const P = '#4F46E5';
const BORDER = '1px solid #e2e8f0';

export interface SidebarProps {
  collapsed: boolean;
  onToggle: () => void;
  sessions: ChatSession[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onNewChat: () => void;
  onDelete: (id: string) => void;
  /** 设置 → 配置中心抽屉 */
  onOpenSettings: () => void;
  /** 个人中心 */
  onOpenProfile: () => void;
  onLogout: () => void;
}



/** 会话条目：标题 + 相对时间 + 本轮任务步数（悬停才显示删除） */
const SessionItem: React.FC<{
  s: ChatSession; active: boolean; onSelect: () => void; onDelete: () => void;
}> = ({ s, active, onSelect, onDelete }) => {
  const [hover, setHover] = React.useState(false);
  const steps = s.turns.reduce((n, t) => n + (t.tools?.length || 0), 0);
  const d = new Date(s.updatedAt || s.createdAt || Date.now());
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const time = sameDay
    ? `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    : `${d.getMonth() + 1}-${d.getDate()}`;
  return (
    <div
      onClick={onSelect}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{
        padding: '7px 10px', borderRadius: 8, cursor: 'pointer', marginBottom: 2,
        background: active ? '#e0e7ff' : hover ? '#eef2f7' : 'transparent', transition: 'background .15s',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={{
          flex: 1, minWidth: 0, fontSize: 13.5, color: active ? P : '#334155', fontWeight: active ? 600 : 400,
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        }}>{s.title}</span>
        {hover ? (
          <DeleteOutlined
            style={{ fontSize: 12, color: '#94a3b8' }}
            onClick={(e) => { e.stopPropagation(); onDelete(); }}
          />
        ) : (
          <span style={{ fontSize: 11, color: '#94a3b8', flexShrink: 0 }}>{time}</span>
        )}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 2, height: 14 }}>
        <span style={{ fontSize: 11, color: '#94a3b8' }}>
          {s.turns.filter((t) => t.role === 'user').length} 问
        </span>
        {steps > 0 && (
          <span style={{ fontSize: 11, color: '#8b5cf6', background: '#f5f3ff', borderRadius: 4, padding: '0 4px' }}>
            {steps} 步工具
          </span>
        )}
      </div>
    </div>
  );
};

export const Sidebar: React.FC<SidebarProps> = ({
  collapsed, onToggle, sessions, activeId, onSelect, onNewChat, onDelete, onOpenSettings, onOpenProfile, onLogout,
}) => {
  const [kw, setKw] = React.useState('');
  const filtered = kw ? sessions.filter((s) => s.title.includes(kw)) : sessions;

  if (collapsed) {
    return (
      <div style={{ width: 48, borderRight: BORDER, background: '#f8fafc', padding: '12px 8px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
        <RobotOutlined style={{ fontSize: 20, color: P }} />
        <Tooltip title={tf('展开侧栏')} placement="right"><Button type="text" icon={<MenuUnfoldOutlined />} onClick={onToggle} /></Tooltip>
      </div>
    );
  }

  const userMenu = {
    items: [
      { key: 'profile', icon: <UserOutlined />, label: tf('个人中心') },
      { key: 'settings', icon: <SettingOutlined />, label: tf('设置') },
      { type: 'divider' as const },
      { key: 'logout', icon: <LogoutOutlined />, label: tf('退出登录') },
    ],
    onClick: ({ key }: { key: string }) => {
      if (key === 'profile') onOpenProfile();
      else if (key === 'settings') onOpenSettings();
      else if (key === 'logout') onLogout();
    },
  };

  return (
    <aside style={{ width: 260, flexShrink: 0, borderRight: BORDER, background: '#f8fafc', display: 'flex', flexDirection: 'column', padding: 20, transition: 'all .3s' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 24 }}>
        <RobotOutlined style={{ fontSize: 24, color: P }} />
        <span style={{ fontWeight: 600, fontSize: 16, color: '#0f172a' }}>FA 智能助手</span>
        <Button type="text" size="small" icon={<MenuFoldOutlined />} onClick={onToggle} style={{ marginLeft: 'auto' }} />
      </div>

      <Button type="primary" icon={<PlusOutlined />} block style={{ marginBottom: 20, background: P, borderColor: P }} onClick={onNewChat}>
        开启新对话
      </Button>

      <Input
        prefix={<SearchOutlined style={{ color: '#94a3b8' }} />}
        placeholder={tf('搜索会话历史...')}
        allowClear
        value={kw}
        onChange={(e) => setKw(e.target.value)}
        style={{ marginBottom: 16 }}
      />

      <div style={{ flex: 1, overflowY: 'auto', marginBottom: 20 }}>
        {filtered.length === 0 && (
          <div style={{ color: '#94a3b8', fontSize: 13, textAlign: 'center', padding: '24px 0' }}>{tf('暂无会话')}</div>
        )}
        {/* 按时间分组（今天/昨天/更早）：会话一多就能分层，不再是一锅平铺 */}
        {([
          ['今天', (s: ChatSession) => new Date(s.updatedAt).toDateString() === new Date().toDateString()],
          ['昨天', (s: ChatSession) => {
            const d = new Date(s.updatedAt);
            const y = new Date(); y.setDate(y.getDate() - 1);
            return d.toDateString() === y.toDateString();
          }],
          ['更早', (s: ChatSession) => {
            const d = new Date(s.updatedAt);
            const y = new Date(); y.setDate(y.getDate() - 1);
            return d.toDateString() !== new Date().toDateString() && d.toDateString() !== y.toDateString();
          }],
        ] as [string, (s: ChatSession) => boolean][]).map(([label, pred]) => {
          const group = filtered.filter(pred);
          if (!group.length) return null;
          return (
            <div key={label} style={{ marginBottom: 10 }}>
              <div style={{ fontSize: 11, color: '#94a3b8', margin: '6px 4px', letterSpacing: 0.5 }}>{tf(label)}</div>
              {group.map((s) => (
                <SessionItem
                  key={s.id}
                  s={s}
                  active={s.id === activeId}
                  onSelect={() => onSelect(s.id)}
                  onDelete={() => onDelete(s.id)}
                />
              ))}
            </div>
          );
        })}
      </div>

      <div style={{ borderTop: BORDER, paddingTop: 16, display: 'flex', alignItems: 'center', gap: 12 }}>
        <Avatar size={36} style={{ background: '#cbd5e1', color: '#fff', fontWeight: 700 }} icon={<UserOutlined />} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 14, fontWeight: 500, color: '#0f172a' }}>{tf('超级管理员')}</div>
          <div style={{ fontSize: 12, color: '#22c55e', display: 'flex', alignItems: 'center', gap: 4 }}>
            <span style={{ width: 8, height: 8, borderRadius: 4, background: '#22c55e', display: 'inline-block' }} /> 在线
          </div>
        </div>
        <Dropdown menu={userMenu} placement="topRight" trigger={['click']}>
          <Button type="text" icon={<SettingOutlined />} />
        </Dropdown>
      </div>
    </aside>
  );
};
