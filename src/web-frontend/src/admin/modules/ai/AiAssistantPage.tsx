/**
 * AiAssistantPage —— 后台「AI管理 → AI智能助手」主页面（设计图对齐）
 * ------------------------------------------------------------------
 * 组件化组装（避免大文件，各模块独立可维护）：
 *   Sidebar（会话侧栏 + 个人中心/设置/退出登录） + TopNav（顶部/连接状态）
 *   + ChatArea（聊天区） + ProgressPanel（执行进度） + InputArea（输入区）
 *   + ExecLogDrawer（执行日志详情抽屉）
 *   + SettingsDrawer（设置→配置中心：当前使用/模型列表/空状态引导）
 *   + ModelFormModal（新增/编辑模型：预设下拉 + Temperature + 「新增并使用」）
 * 状态/数据层：
 *   useChats（会话 CRUD + localStorage） + useAgent（底座四层 + 进度/日志收集）
 *   + useConnectionStatus（后端探活）；模型切换经 /api/v1/llm/models
 *
 * @phase 后台接入 · UI-1/2/3/4 + 设计图对齐（docs/mage-UI/deepseek_html_20260819_ec82d8.html）
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { App as AntApp, Avatar, Button, Drawer, Modal, Tag } from 'antd';
import { UserOutlined, LogoutOutlined } from '@ant-design/icons';
import axiosInstance from '../../core/providers/axios';
import { Sidebar } from './components/Sidebar';
import { TopNav } from './components/TopNav';
import { ChatArea } from './components/ChatArea';
import { ProgressPanel } from './components/ProgressPanel';
import { InputArea } from './components/InputArea';
import { ExecLogDrawer } from './components/ExecLogDrawer';
import { SettingsDrawer } from './components/SettingsDrawer';
import { ModelFormModal } from './components/ModelFormModal';
import { GrowthDrawer } from './components/GrowthDrawer';
import { useChats } from './hooks/useChats';
import { useChatRunner } from './hooks/useChatRunner';
import { deleteMemoryConversation } from './services/memorySync';
import { useAgent } from './hooks/useAgent';
import { useConnectionStatus } from './hooks/useConnectionStatus';
import type { ModelConfig } from './types';
import { tf } from '@/i18n/dict';

/** ★ v0.2.18 修复：移除原 useRef aliveRef + useEffect(() => () => aliveRef.current=false)，
 *   原写法在 React StrictMode 双 mount 下，cleanup 立即把 aliveRef.current 置 false，
 *   导致第一轮 async loadModels 在 setModels 前判断 aliveRef.current === false，
 *   最终 models state 永远是空 → 配置中心抽屉"再次打开列表空"。
 *   现在直接 setModels —— 此页面 AiAssistantPage 几乎不会被卸载（路由内挂在 /admin/ai/assistant），
 *   即使真卸载，setState 也不会引发 UI 崩溃（React 18+ 已支持，在 dev 模式仅给 warning）。 */
const AiAssistantPage: React.FC = () => {
  const { modal, message } = AntApp.useApp();

  // ★ 降级必须显式告知（ADR-002：不许静默换模型）
  useEffect(() => {
    const onFallback = (e: Event) => {
      const d = (e as CustomEvent).detail || {};
      message.warning(`主模型不可用（${d.from || '主模型'}），已切换备用模型：${d.to || '备用'}`, 5);
    };
    window.addEventListener('agent:model-fallback', onFallback as EventListener);
    return () => window.removeEventListener('agent:model-fallback', onFallback as EventListener);
  }, [message]);
  const navigate = useNavigate();

  // 会话 + Agent + 连接
  const { sessions, activeId, createChat, selectChat, removeChat, appendTurn, updateTurn } = useChats();

  // 模型列表（UI-3：自建模型切换；配置中心抽屉共用同一份数据）
  const [models, setModels] = useState<ModelConfig[]>([]);
  // ★ 记住上次选的模型：浮动 Dock 与完整页共用同一选择，避免"页面用 A、Dock 偷偷用系统默认"
  const [selectedModelId, setSelectedModelId] = useState<string>(() => {
    try { return localStorage.getItem('ai-model-v1') || ''; } catch { return ''; }
  }); // '' = 系统默认
  const modelIdRef = useRef(selectedModelId);   // loadModels 里做校验时读 ref，避免把副作用塞进 setState 回调
  useEffect(() => {
    modelIdRef.current = selectedModelId;
    try {
      if (selectedModelId) localStorage.setItem('ai-model-v1', selectedModelId);
      else localStorage.removeItem('ai-model-v1');
    } catch { /* 忽略 */ }
  }, [selectedModelId]);
  const loadModels = useCallback(async () => {
    try {
      const resp = await axiosInstance.get<ModelConfig[]>('/llm/models');
      const data = resp.data || [];
      setModels(data);
      // 上次选的模型被删/不可用 → 显式告知并退回系统默认（不静默切换）
      const cur = modelIdRef.current;
      if (cur && !data.some((m) => m.id === cur)) {
        setSelectedModelId('');
        message.warning('上次使用的模型已不可用，已切回系统默认');
      }
    } catch {
      /* 拦截器已提示 */
    }
  }, [message]);
  useEffect(() => {
    loadModels();
  }, [loadModels]);

  // UI 状态（context 须在 useAgent 之前声明，避免 TDZ）
  const [collapsed, setCollapsed] = useState(false);
  const [input, setInput] = useState('');
  const [context, setContext] = useState('system');
  const [logsOpen, setLogsOpen] = useState(false);
  // 设置 → 配置中心抽屉 + 新增/编辑模型弹窗 + 个人中心
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [growthOpen, setGrowthOpen] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [editingModel, setEditingModel] = useState<ModelConfig | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);

  // ★ 巡检台「AI 诊断」跳转过来：?ask=… → 预填输入框（只预填、不自动发送，避免误扣额度/误操作）
  const [searchParams, setSearchParams] = useSearchParams();
  const askHandledRef = useRef(false);
  useEffect(() => {
    if (askHandledRef.current) return;
    const ask = searchParams.get('ask');
    if (!ask) return;
    askHandledRef.current = true;
    setInput(ask);
    const next = new URLSearchParams(searchParams);
    next.delete('ask');
    setSearchParams(next, { replace: true }); // 清参数：刷新不会重复预填
  }, [searchParams, setSearchParams]);

  const agent = useAgent(selectedModelId || undefined, context, useCallback((info) => new Promise<boolean>((resolve) => {
    modal.confirm({
      title: `确认执行写操作：${info.type}`,
      content: (
        <div style={{ fontSize: 12, lineHeight: 1.7 }}>
          <div style={{ color: '#595959' }}>{info.description}</div>
          <pre style={{ marginTop: 8, maxHeight: 160, overflow: 'auto', background: '#fafafa', padding: 8, borderRadius: 4, fontSize: 11 }}>
            {JSON.stringify(info.payload ?? {}, null, 2)}
          </pre>
          <div style={{ color: '#cf1322' }}>风险级别：{info.risk}。确认后立即生效，可在执行日志中追溯。</div>
        </div>
      ),
      okText: '确认执行', cancelText: '取消', okButtonProps: { danger: info.risk === 'destructive' },
      onOk: () => resolve(true), onCancel: () => resolve(false),
    });
  }), [modal]));
  const { connected, checking } = useConnectionStatus();

  // 窄屏（手机/小窗）：侧栏改为抽屉、聊天列满宽、隐藏右侧轨道（Chrome 设备模式口径）
  const [narrow, setNarrow] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(max-width: 900px)');
    const apply = () => setNarrow(mq.matches);
    apply();
    mq.addEventListener?.('change', apply);
    return () => mq.removeEventListener?.('change', apply);
  }, []);

  const activeSession = sessions.find((s) => s.id === activeId) ?? null;
  const turns = activeSession?.turns ?? [];

  /** 执行内核（与浮动 Dock 共用，避免两套 doRun 漂移） */
  const chatsRef = useMemo(
    () => ({
      activeId, createChat, appendTurn, updateTurn,
      // 会话记忆需要标题（首条消息前是"新对话"，写入后再更新）
      getTitle: (id: string) => sessions.find((x) => x.id === id)?.title,
    }),
    [activeId, createChat, appendTurn, updateTurn, sessions],
  );
  const onRunFailure = useCallback((m: string) => message.error(tf(m)), [message]);
  const memoryOpts = useMemo(() => ({ agentId: selectedModelId || 'system-default' }), [selectedModelId]);
  const { run: doRun, retry: handleRetry } = useChatRunner(agent, chatsRef, onRunFailure, memoryOpts);

  /** 发送：写入用户消息 → Agent 执行 → 回写结果 */
  const handleSend = useCallback((atts?: { name: string; kind: string; size?: number }[]) => {
    const text = input.trim();
    if (!text || agent.running || !agent.ready) return;
    const suffix = atts?.length
      ? `

【附件】${atts.map((a) => `${a.name}${a.size ? `（${Math.max(1, Math.round(a.size / 1024))}KB）` : ''}`).join('、')}`
      : '';
    setInput('');
    void doRun(text + suffix);
  }, [input, agent, doRun]);

  const handleDeleteChat = useCallback(
    (id: string) => {
      modal.confirm({
        title: tf('删除会话'),
        content: tf('该会话的历史消息将被移除（本地存储），确定删除？'),
        okText: tf('删除'),
        okButtonProps: { danger: true },
        onOk: () => {
          removeChat(id);
          // 服务端会话记忆同步删除（失败不影响本地删除）
          deleteMemoryConversation(id);
        },
      });
    },
    [modal, removeChat],
  );

  const handleLogout = useCallback(() => {
    modal.confirm({ title: tf('退出登录'), content: tf('确定退出当前账号？'), onOk: () => navigate('/admin/login') });
  }, [modal, navigate]);

  /** 删除模型配置（配置中心抽屉）—— 立即从 state 移除 + 后台 GET 兜底刷新 */
  const handleDeleteModel = useCallback(
    async (m: ModelConfig) => {
      try {
        await axiosInstance.delete(`/llm/models/${m.id}`);
        // ★ 立即本地移除（避免异步 GET 失败导致"已删但还显示"）
        setModels((prev) => prev.filter((x) => x.id !== m.id));
        if (selectedModelId === m.id) setSelectedModelId('');
        message.success(`已删除「${m.name}」`);
        loadModels();
      } catch {
        /* 拦截器已提示 */
      }
    },
    [selectedModelId, loadModels, message],
  );

  /** 模型表单保存回调：新增 → 立即切换使用并合并到列表（不等异步 GET） */
  const handleModelSaved = useCallback(
    (created?: ModelConfig) => {
      if (created) {
        // ★ 关键：先把 created 合并到 models state（处理新增/编辑两种情况）
        //   之前只 setSelectedModelId + 异步 loadModels，GET 失败被静默 → 抽屉空状态
        setModels((prev) => {
          const idx = prev.findIndex((m) => m.id === created.id);
          if (idx >= 0) {
            const cp = [...prev];
            cp[idx] = created;
            return cp;
          }
          return [...prev, created];
        });
        setSelectedModelId(created.id);
        message.success(`已新增并使用「${created.name}」`);
      } else {
        message.success(tf('配置已保存'));
      }
      // 后台兜底再 GET 一次，确保与服务端最终一致
      loadModels().catch((err) => console.warn('[Models] reload after save failed', err));
    },
    [loadModels, message],
  );

  return (
    // ★ 高度按后台 Content 的真实可视角算：顶栏 64 + Content 上下 padding 24*2，否则底部输入框会被裁掉；
    //   窄屏再用负 margin 抵消 Content 的 24px 内边距，避免手机上聊天列被两侧留白挤成一条
    <div style={{
      display: 'flex',
      height: narrow ? 'calc(100vh - 64px)' : 'calc(100vh - 112px)',
      margin: narrow ? -24 : 0,
      background: '#fff',
      borderRadius: narrow ? 0 : 16,
      overflow: 'hidden',
      boxShadow: narrow ? 'none' : '0 20px 25px -5px rgba(0,0,0,0.1)',
    }}>
      {/* 左：桌面=可折叠侧栏；窄屏=抽屉（侧栏常驻会吃掉本就不够的宽度） */}
      {narrow ? (
        <Drawer placement="left" width={300} open={navOpen} onClose={() => setNavOpen(false)} closable={false} styles={{ body: { padding: 0 } }}>
          <Sidebar
            collapsed={false}
            onToggle={() => setNavOpen(false)}
            sessions={sessions}
            activeId={activeId}
            onSelect={(id) => { selectChat(id); setNavOpen(false); }}
            onNewChat={() => { createChat(); setNavOpen(false); }}
            onDelete={handleDeleteChat}
            onOpenSettings={() => { setSettingsOpen(true); setNavOpen(false); }}
            onOpenProfile={() => { setProfileOpen(true); setNavOpen(false); }}
            onLogout={handleLogout}
          />
        </Drawer>
      ) : (
        <Sidebar
          collapsed={collapsed}
          onToggle={() => setCollapsed((v) => !v)}
          sessions={sessions}
          activeId={activeId}
          onSelect={selectChat}
          onNewChat={() => createChat()}
          onDelete={handleDeleteChat}
          onOpenSettings={() => setSettingsOpen(true)}
          onOpenProfile={() => setProfileOpen(true)}
          onLogout={handleLogout}
        />
      )}

      {/* 右：主交互区 */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        <TopNav
          narrow={narrow}
          onOpenNav={() => setNavOpen(true)}
          onOpenGrowth={() => setGrowthOpen(true)}
          title={activeSession?.title}
          onOpenLogs={() => setLogsOpen(true)}
          connected={connected}
          checking={checking}
          models={models}
          selectedModelId={selectedModelId}
          onSelectModel={setSelectedModelId}
        />
        <ChatArea
          narrow={narrow}
          turns={turns}
          running={agent.running}
          onStop={agent.stop}
          onRetry={handleRetry}
        />
        {/* 与聊天列同宽：外面这层内边距必须和 ChatArea 一致，否则面板会比消息宽出一截 */}
        <div style={{ padding: narrow ? '0 10px' : '0 32px' }}>
          <ProgressPanel items={agent.progress} />
        </div>
        <InputArea
          narrow={narrow}
          value={input}
          onChange={setInput}
          onSend={handleSend}
          onStop={agent.stop}
          running={agent.running}
          context={context}
          onContextChange={setContext}
        />
      </div>

      {/* 执行日志详情抽屉 */}
      <ExecLogDrawer open={logsOpen} onClose={() => setLogsOpen(false)} logs={agent.logs} />

      {/* 设置 → 配置中心抽屉（设计图：当前使用 + 模型列表 + 空状态引导） */}
      <SettingsDrawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        models={models}
        selectedModelId={selectedModelId}
        onSelectModel={setSelectedModelId}
        onAddModel={() => { setEditingModel(null); setFormOpen(true); }}
        onEditModel={(m) => { setEditingModel(m); setFormOpen(true); }}
        onDeleteModel={handleDeleteModel}
      />

      {/* 智能体成长：经验库 / 改进提案 / 研究想法 */}
      <GrowthDrawer open={growthOpen} onClose={() => setGrowthOpen(false)} />

      {/* 新增/编辑模型弹窗（预设下拉 + Temperature + 新增并使用） */}
      <ModelFormModal
        open={formOpen}
        editing={editingModel}
        onClose={() => setFormOpen(false)}
        onSaved={handleModelSaved}
      />

      {/* 个人中心（设计图占位：账号信息 + 退出） */}
      <Modal
        title={tf('个人中心')}
        open={profileOpen}
        onCancel={() => setProfileOpen(false)}
        footer={null}
      >
        <div style={{ textAlign: 'center', padding: '12px 0 20px' }}>
          <Avatar size={64} icon={<UserOutlined />} style={{ background: '#cbd5e1', marginBottom: 12 }} />
          <div style={{ fontSize: 16, fontWeight: 600, color: '#0f172a' }}>{tf('超级管理员')}</div>
          <div style={{ fontSize: 12, color: '#94a3b8', margin: '4px 0 16px' }}>{tf('系统管理员 · 全部权限')}</div>
          <Tag color="success">{tf('在线')}</Tag>
        </div>
        <Button block icon={<LogoutOutlined />} danger onClick={handleLogout}>
          退出登录
        </Button>
      </Modal>
    </div>
  );
};

export default AiAssistantPage;
