/**
 * ChatArea —— 聊天区（欢迎页 / 消息气泡列表）
 * ------------------------------------------------------------------
 * 参考界面：欢迎页（logo+标题+描述）或消息列表（user 右侧紫、ai 左侧灰）。
 * 助手消息用 Markdown 渲染；每条助手气泡带 复制 / 重试（/停止生成）操作。
 */
import React from 'react';
import { CommentOutlined, CopyOutlined, ReloadOutlined, PauseOutlined, DownOutlined, RightOutlined } from '@ant-design/icons';
import { Tag, Tooltip } from 'antd';
import type { ChatTurn } from '../types';
import { MarkdownMessage } from './MarkdownMessage';
import { tf } from '@/i18n/dict';

const P = '#4F46E5';

export interface ChatAreaProps {
  /** 窄屏：列满宽、隐藏轨道、减小内边距 */
  narrow?: boolean;
  turns: ChatTurn[];
  running: boolean;
  /** 停止当前生成 */
  onStop: () => void;
  /** 用最近一次用户消息重试 */
  onRetry: () => void;
}

function fmtTime(ts?: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;
}

/** "12 分钟前"（缓存回答的时间标注，避免把旧答案当实时结论） */
function fmtAgo(ts?: number): string {
  if (!ts) return '';
  const min = Math.max(1, Math.round((Date.now() - ts) / 60000));
  if (min < 60) return `${min} 分钟前`;
  const h = Math.round(min / 60);
  return h < 24 ? `${h} 小时前` : `${Math.round(h / 24)} 天前`;
}

export const ChatArea: React.FC<ChatAreaProps> = ({ narrow, turns, running, onStop, onRetry }) => {
  const ref = React.useRef<HTMLDivElement>(null);
  // 只在"用户本来就在底部"时跟随滚动；用户往上翻看时不再抢滚动条（参考 Qoder）
  const atBottomRef = React.useRef(true);
  const [atBottom, setAtBottom] = React.useState(true);
  React.useEffect(() => {
    // 用捕获阶段的全局滚动监听：滚动可能由内层容器触发，绑单个节点容易漏（实测按钮不出现）
    const onScroll = () => {
      const el = ref.current;
      if (!el) return;
      const near = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
      atBottomRef.current = near;
      setAtBottom(near);
    };
    window.addEventListener('scroll', onScroll, true);
    onScroll();
    return () => window.removeEventListener('scroll', onScroll, true);
  }, []);
  React.useEffect(() => {
    if (atBottomRef.current) ref.current?.scrollTo({ top: ref.current.scrollHeight, behavior: 'smooth' });
  }, [turns, running]);
  const toBottom = () => ref.current?.scrollTo({ top: ref.current.scrollHeight, behavior: 'smooth' });

  if (turns.length === 0) {
    return (
      <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ width: 64, height: 64, borderRadius: 32, background: '#eef2ff', color: P, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 28, marginBottom: 16 }}>
          <CommentOutlined />
        </div>
        <h1 style={{ fontSize: narrow ? 20 : 28, fontWeight: 600, marginBottom: 8, background: 'linear-gradient(135deg,#4F46E5,#7c3aed)', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent' }}>
          {tf('智能助手')}
        </h1>
        <p style={{ color: '#64748b', fontSize: narrow ? 13 : 15, textAlign: 'center', padding: narrow ? '0 12px' : 0 }}>{tf('我是您的专属 AI 助手，可以帮您回答问题、调用系统工具和执行任务。')}</p>
      </div>
    );
  }

  return (
    <div style={{ flex: 1, display: 'flex', minHeight: 0, position: 'relative' }}>
      <div ref={ref} style={{ flex: 1, overflowY: 'auto', padding: narrow ? '12px 12px 8px' : '24px 32px 8px' }}>
        {/* ★ 宽度站位：内容列 1080（原来偏窄两侧留大空档）、助手消息通栏、用户消息限 78% 右对齐 */}
        <div style={{ maxWidth: narrow ? '100%' : 1080, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: narrow ? 12 : 26 }}>
        {turns.map((t, i) => {
          const isUser = t.role === 'user';
          return (
          <div
            id={`ai-msg-${i}`}
            key={t.id ?? i}
            style={{ display: 'flex', flexDirection: 'column', alignItems: isUser ? 'flex-end' : 'stretch', gap: 6, scrollMarginTop: 12 }}
          >
            {/* 用户=浅底卡片（长文白字紫底可读性差）；助手=通栏正文，不再套一层白卡（减少"卡片汤"） */}
            <div
              style={{
                maxWidth: isUser ? (narrow ? '88%' : '78%') : '100%',
                width: isUser ? undefined : '100%',
                boxSizing: 'border-box',
                padding: isUser ? '10px 14px' : t.role === 'tool' ? '8px 12px' : 0,
                borderRadius: 12,
                fontSize: 14,
                lineHeight: 1.7,
                background: isUser ? '#eef2ff' : t.role === 'tool' ? '#f0fdf4' : 'transparent',
                color: isUser ? '#1e293b' : '#334155',
                border: isUser ? '1px solid #dbe4ff' : t.role === 'tool' ? '1px solid #bbf7d0' : 'none',
                borderBottomRightRadius: isUser ? 4 : 12,
                borderBottomLeftRadius: isUser ? 12 : 4,
                whiteSpace: isUser || t.role === 'tool' ? 'pre-wrap' : 'normal',
              }}
            >
              {t.role === 'tool' && <span style={{ opacity: 0.6, fontSize: 11 }}>⚙ </span>}
              {t.role === 'assistant'
                ? (t.pending && !t.text
                  ? <span className="ai-thinking">{tf('思考中')}<span>.</span><span>.</span><span>.</span></span>
                  : <MarkdownMessage content={t.text} />)
                : t.text}
            </div>

            {/* 助手操作条：时间 / 工具摘要 / 复制 / 重试 / 停止 */}
            {t.role === 'assistant' && (
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', paddingLeft: 2, flexWrap: 'wrap' }}>
                {/* 0 token 来源必须显式标注，不能让用户以为是刚问了模型 */}
                {t.source === 'kb' && (
                  <Tag color="gold" style={{ margin: 0, fontSize: 11, lineHeight: '18px' }}>知识卡直答 · 未调用模型</Tag>
                )}
                {t.source === 'cache' && (
                  <Tag color="default" style={{ margin: 0, fontSize: 11, lineHeight: '18px' }}>
                    缓存回答 · {fmtAgo(t.sourceAt)}（可点重试让模型重新生成）
                  </Tag>
                )}
                <span style={{ fontSize: 12, color: '#94a3b8' }}>{fmtTime(t.createdAt)}</span>
                <ToolMeta tools={t.tools} ms={t.durationMs} />
                <button
                  onClick={() => navigator.clipboard?.writeText(t.text)}
                  style={actionBtn}
                  title={tf('复制')}
                >
                  <CopyOutlined /> 复制
                </button>
                {t.pending && running ? (
                  <button onClick={onStop} style={{ ...actionBtn, color: '#ef4444' }} title={tf('停止生成')}>
                    <PauseOutlined /> 停止
                  </button>
                ) : (
                  <button onClick={onRetry} style={actionBtn} title={tf('重试')}>
                    <ReloadOutlined /> 重试
                  </button>
                )}
                {t.error && <span style={{ fontSize: 12, color: '#ef4444' }}>{tf('执行失败')}</span>}
              </div>
            )}
          </div>
          );
        })}
        {running && !turns.some((t) => t.pending) && (
          <div style={{ color: '#94a3b8', fontSize: 12 }}>🤔 思考 / 执行中…</div>
        )}
        </div>
      </div>
      {!narrow && <MessageRail turns={turns} />}
      {!atBottom && (
        <button
          onClick={toBottom}
          aria-label={tf('回到底部')}
          style={{
            // 居中悬在输入框上方：靠右会压住右对齐的用户气泡（实测 1395px 处遮挡）
            position: 'absolute', left: '50%', transform: 'translateX(-50%)', bottom: 12, zIndex: 5,
            width: 34, height: 34, borderRadius: 17, border: '1px solid #e2e8f0',
            background: '#fff', boxShadow: '0 4px 10px rgba(0,0,0,.08)', cursor: 'pointer',
            display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#475569',
          }}
        >
          <DownOutlined />
        </button>
      )}
    </div>
  );
};



/** 执行工具摘要（可展开看具体工具名，参考 Qoder 的"执行工具 N 次"） */
const ToolMeta: React.FC<{ tools?: string[]; ms?: number }> = ({ tools, ms }) => {
  const [open, setOpen] = React.useState(false);
  if (!tools?.length) return null;
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
      <button onClick={() => setOpen((v) => !v)} style={{ ...actionBtn, padding: '2px 2px' }}
        title={tf('展开/收起本轮工具调用')}>
        {open ? <DownOutlined style={{ fontSize: 10 }} /> : <RightOutlined style={{ fontSize: 10 }} />}
        {tf('执行工具')} {tools.length} {tf('次')}
        {ms ? ` · ${(ms / 1000).toFixed(1)}s` : ''}
      </button>
      {open && tools.map((n, i) => (
        <Tag key={`${n}-${i}`} style={{ margin: 0, fontSize: 11, lineHeight: '18px' }}>{n}</Tag>
      ))}
    </span>
  );
};

const actionBtn: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  fontSize: 12,
  color: '#64748b',
  background: 'transparent',
  border: 'none',
  cursor: 'pointer',
  padding: '2px 4px',
};


/**
 * MessageRail —— 右侧消息轨道（参考 Qoder）：每条"用户提问/助手回答"一个短横线，
 * 悬停弹预览（问 + 答摘要），点击定位到对应消息。纯导航，不参与业务逻辑。
 */
const MessageRail: React.FC<{ turns: ChatTurn[] }> = ({ turns }) => {
  // 以用户提问为刻度（回答跟随其后），避免一屏几十个刻度
  const anchors = React.useMemo(() => {
    const out: { i: number; q: string; a: string; tools: number }[] = [];
    turns.forEach((t, i) => {
      if (t.role !== 'user') return;
      const next = turns[i + 1]?.role === 'assistant' ? turns[i + 1] : null;
      out.push({ i, q: t.text || '', a: next?.text || '', tools: next?.tools?.length || 0 });
    });
    return out;
  }, [turns]);
  if (anchors.length < 2) return null;
  const jump = (i: number) => {
    document.getElementById(`ai-msg-${i}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
  return (
    <div style={{
      width: 40, flexShrink: 0, borderLeft: '1px solid #f1f5f9',
      display: 'flex', flexDirection: 'column', alignItems: 'center',
      // 少量消息时均布（贴近参考图的"通栏刻度"），多了才滚动
      justifyContent: anchors.length <= 8 ? 'space-evenly' : 'flex-start',
      gap: anchors.length <= 8 ? 0 : 10, padding: '18px 0', overflowY: 'auto',
    }}>
      {anchors.map((x, idx) => (
        <Tooltip
          key={x.i}
          placement="left"
          mouseEnterDelay={0.05}
          title={(
            <div style={{ maxWidth: 320, fontSize: 12, lineHeight: 1.6 }}>
              <div style={{ fontWeight: 600, marginBottom: 4 }}>{clip(x.q, 60)}</div>
              <div style={{ color: 'rgba(255,255,255,.6)', marginBottom: 2 }}>
                {x.tools ? `${x.tools} 次工具调用` : '无工具调用'}
              </div>
              <div style={{ color: 'rgba(255,255,255,.75)' }}>{clip(x.a, 120) || '（执行中 / 无回答）'}</div>
            </div>
          )}
        >
          <button
            onClick={() => jump(x.i)}
            aria-label={`定位到第 ${idx + 1} 条提问`}
            style={{
              width: 18, height: 6, borderRadius: 3, border: 'none', padding: 0,
              background: '#dbe3ee', cursor: 'pointer', transition: 'all .15s',
            }}
            onMouseEnter={(e) => { e.currentTarget.style.background = '#4F46E5'; e.currentTarget.style.width = '24px'; }}
            onMouseLeave={(e) => { e.currentTarget.style.background = '#dbe3ee'; e.currentTarget.style.width = '18px'; }}
          />
        </Tooltip>
      ))}
    </div>
  );
};
