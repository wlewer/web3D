/**
 * AiDock —— 全局浮动 AI 助手（后台任意页面右下角常驻）
 * ------------------------------------------------------------------
 * 依据《AI 智能体全面开放与浮动交互》§6 的"三态模型"落地第 ① ② 态：
 *   ① 悬浮球：右下角常驻，不占空间；② 侧栏面板：420px 抽屉，**不跳页、不丢当前页面状态**。
 *   （第 ③ 态"接管/计划卡"后续再做，这里不假装有。）
 *
 * 关键约束：
 * - 只在后台常规页出现；AI 助手整页 / 全屏编辑器页由 AdminLayout 决定不渲染（避免两套聊天打架）；
 * - 会话与完整页共用同一份 localStorage（ai-chats-v1 / ai-active-chat-v1），两边接力不丢上下文；
 * - 每次提问把"当前页面路径 + 菜单名"作为上下文带给模型（页面上只显示用户原文，不注入噪声）；
 * - 写操作沿用同一确认闸（destructive 必须人点确认）。
 */
import React from 'react';
import { App as AntApp, Button, Drawer, Tooltip } from 'antd';
import {
  ExpandAltOutlined,
  EnvironmentOutlined,
  PlusOutlined,
  RobotOutlined,
} from '@ant-design/icons';
import { useLocation, useNavigate } from 'react-router-dom';
import { ChatArea } from './ChatArea';
import { InputArea } from './InputArea';
import { useChats } from '../hooks/useChats';
import { useChatRunner } from '../hooks/useChatRunner';
import { useAgent } from '../hooks/useAgent';
import { getCachedMenuTree } from '../../../../admin/core/menu/useAdminMenu';
import { tf } from '@/i18n/dict';

const P = '#4F46E5';

/** 从已缓存的菜单树里找当前路由的中文名（拿不到就退回路径，绝不再打接口） */
function useCurrentPageLabel(pathname: string): string {
  return React.useMemo(() => {
    const flatten = (nodes: any[]): any[] =>
      nodes.flatMap((n) => (n?.children?.length ? [n, ...flatten(n.children)] : [n]));
    const all = flatten(getCachedMenuTree() as any[]);
    const hit = all
      .filter((n) => n?.route && (pathname === n.route || pathname.startsWith(`${n.route}/`)))
      .sort((a, b) => String(b.route).length - String(a.route).length)[0];
    const label = hit?.label?.zh || hit?.label;
    return typeof label === 'string' && label ? label : pathname;
  }, [pathname]);
}

const DockChat: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { modal, message } = AntApp.useApp();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const pageLabel = useCurrentPageLabel(pathname);
  const chats = useChats();
  const [input, setInput] = React.useState('');
  // 与完整页共用"上次选的模型"，不静默用系统默认顶替
  const modelId = React.useMemo(() => {
    try { return localStorage.getItem('ai-model-v1') || ''; } catch { return ''; }
  }, []);
  const agent = useAgent(modelId || undefined, 'system', React.useCallback((info) => new Promise<boolean>((resolve) => {
    modal.confirm({
      title: `确认执行写操作：${info.type}`,
      content: (
        <div style={{ fontSize: 12, lineHeight: 1.7 }}>
          <div style={{ color: '#595959' }}>{info.description}</div>
          <div style={{ color: '#cf1322', marginTop: 6 }}>风险级别：{info.risk}。确认后立即生效，可在执行日志中追溯。</div>
        </div>
      ),
      okText: '确认执行', cancelText: '取消', okButtonProps: { danger: info.risk === 'destructive' },
      onOk: () => resolve(true), onCancel: () => resolve(false),
    });
  }), [modal]));
  const chatsRef = React.useMemo(
    () => ({
      activeId: chats.activeId, createChat: chats.createChat, appendTurn: chats.appendTurn,
      updateTurn: chats.updateTurn,
      getTitle: (id: string) => chats.sessions.find((x) => x.id === id)?.title,
    }),
    [chats.activeId, chats.createChat, chats.appendTurn, chats.updateTurn, chats.sessions],
  );
  const memoryOpts = React.useMemo(() => ({ agentId: modelId || 'system-default' }), [modelId]);
  const { run, retry } = useChatRunner(agent, chatsRef, React.useCallback((m: string) => message.error(tf(m)), [message]), memoryOpts);
  const turns = chats.sessions.find((s) => s.id === chats.activeId)?.turns ?? [];

  const send = (atts?: { name: string; kind: string; size?: number }[]) => {
    const text = input.trim();
    if (!text || agent.running || !agent.ready) return;
    const suffix = atts?.length
      ? `\n\n【附件】${atts.map((a) => `${a.name}${a.size ? `（${Math.max(1, Math.round(a.size / 1024))}KB）` : ''}`).join('、')}`
      : '';
    setInput('');
    // 气泡里只显示用户原话；发给模型时补上"人在哪个页面"
    void run(text + suffix, `${text}${suffix}\n\n【上下文】当前页面：${pageLabel}（${pathname}）`);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '12px 16px', borderBottom: '1px solid #f1f5f9', flexShrink: 0 }}>
        <RobotOutlined style={{ color: P, fontSize: 18 }} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 14, fontWeight: 600, color: '#0f172a' }}>AI 助手</div>
          <div style={{ fontSize: 11, color: '#94a3b8' }}>随时可用 · 结论以系统真实数据为准</div>
        </div>
        <Tooltip title={tf('新对话')}>
          <Button type="text" size="small" icon={<PlusOutlined />} onClick={() => chats.createChat()} aria-label={tf('新对话')} />
        </Tooltip>
        <Tooltip title={tf('在完整页面打开')}>
          <Button
            type="text" size="small" icon={<ExpandAltOutlined />} aria-label={tf('在完整页面打开')}
            onClick={() => { onClose(); navigate('/admin/ai/assistant'); }}
          />
        </Tooltip>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '7px 16px', borderBottom: '1px solid #f1f5f9', fontSize: 12, color: '#64748b', flexShrink: 0 }}>
        <EnvironmentOutlined style={{ color: P }} />
        <span>{tf('当前页')}：{pageLabel}</span>
        <span style={{ color: '#cbd5e1' }}>·</span>
        <span style={{ color: '#94a3b8' }}>{tf('提问会自动带上这个页面路径')}</span>
      </div>

      <ChatArea narrow turns={turns} running={agent.running} onStop={agent.stop} onRetry={retry} />
      <InputArea
        narrow value={input} onChange={setInput} onSend={send} onStop={agent.stop}
        running={agent.running} context="system" onContextChange={() => { /* Dock 固定用系统上下文 */ }}
      />
    </div>
  );
};

export const AiDock: React.FC = () => {
  const [open, setOpen] = React.useState(false);
  const [hover, setHover] = React.useState(false);
  return (
    <>
      {!open && (
        <div style={{ position: 'fixed', right: 24, bottom: 24, zIndex: 1200, display: 'flex', alignItems: 'center', gap: 8 }}>
          {hover && (
            <span style={{
              background: '#0f172a', color: '#fff', fontSize: 12, padding: '4px 10px',
              borderRadius: 6, whiteSpace: 'nowrap', boxShadow: '0 4px 10px rgba(0,0,0,.15)',
            }}>{tf('问 AI 助手（当前页不用走开）')}</span>
          )}
          <Tooltip title={hover ? '' : tf('AI 助手')} placement="left">
            <button
              aria-label={tf('打开 AI 助手')}
              onMouseEnter={() => setHover(true)}
              onMouseLeave={() => setHover(false)}
              onClick={() => setOpen(true)}
              style={{
                width: 52, height: 52, borderRadius: 26, border: 'none', cursor: 'pointer',
                background: `linear-gradient(135deg, ${P}, #7c3aed)`, color: '#fff',
                display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 22,
                boxShadow: '0 10px 20px -6px rgba(79,70,229,.55)',
              }}
            >
              <RobotOutlined />
            </button>
          </Tooltip>
        </div>
      )}
      <Drawer
        placement="right"
        width={typeof window !== 'undefined' && window.innerWidth < 700 ? '100%' : 420}
        open={open}
        onClose={() => setOpen(false)}
        closable={false}
        destroyOnHidden
        styles={{ body: { padding: 0 } }}
      >
        {/* destroyOnHidden + 条件渲染：抽屉没打开就不初始化 Agent（不给每个后台页加额外开销） */}
        {open && <DockChat onClose={() => setOpen(false)} />}
      </Drawer>
    </>
  );
};

export default AiDock;
