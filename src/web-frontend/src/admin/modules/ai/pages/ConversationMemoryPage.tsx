/**
 * ConversationMemoryPage —— AI 会话记忆（AI管理 → 会话记忆）
 * ------------------------------------------------------------------
 * 对应设计稿：列表页（标题筛选 + 表格 + 分页）+ 详情弹窗（字段栅格 + 消息记录时间线）。
 * 数据源：/api/v1/ai/conversations*（服务端落库，AI 对话过程中幂等写入）。
 * 与本地会话的关系：助手页面仍用 localStorage 作为"工作副本"；本页是**可审计的服务端记忆**，
 * 支持把本地历史一键导入（幂等）。
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  Button, Card, Descriptions, Input, Modal, Popconfirm, Space, Tag, Typography, message,
} from 'antd';
import {
  CommentOutlined, DeleteOutlined, EyeOutlined, ReloadOutlined, SyncOutlined,
} from '@ant-design/icons';
import UnifiedTable from '@/admin/components/UnifiedTable';
import { MarkdownMessage } from '../components/MarkdownMessage';
import axiosInstance from '../../../core/providers/axios';
import { tf } from '@/i18n/dict';

const { Text } = Typography;

interface Conversation {
  id: string;
  title: string;
  user_id?: string;
  team_id?: string;
  dept?: string;
  agent_id?: string;
  summary?: string;
  meta?: Record<string, unknown>;
  message_count?: number;
  created_at?: string;
  updated_at?: string;
  // 兼容响应拦截器可能转成 camelCase 的情况
  messageCount?: number;
  createdAt?: string;
  updatedAt?: string;
}
interface ConvMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool';
  content?: string;
  tools?: string[];
  source?: string;
  created_at?: string;
  createdAt?: string;
}

const pick = <T,>(row: Record<string, unknown>, a: string, b: string): T | undefined =>
  (row?.[a] ?? row?.[b]) as T | undefined;

const countOf = (c: Conversation) => pick<number>(c as unknown as Record<string, unknown>, 'message_count', 'messageCount') ?? 0;
const createdOf = (c: Conversation) => pick<string>(c as unknown as Record<string, unknown>, 'created_at', 'createdAt') || '';
const updatedOf = (c: Conversation) => pick<string>(c as unknown as Record<string, unknown>, 'updated_at', 'updatedAt') || '';

/** 删除服务端记忆时，同步清掉本浏览器里同 id 的本地会话，避免"删了又冒出来" */
function purgeLocalSessions(ids: string[]) {
  try {
    const raw = localStorage.getItem('ai-chats-v1');
    if (!raw) return;
    const list = JSON.parse(raw) as { id?: string }[];
    if (!Array.isArray(list) || list.length === 0) return;
    const keep = list.filter((x) => !ids.includes(String(x?.id || '')));
    localStorage.setItem('ai-chats-v1', JSON.stringify(keep));
    const active = localStorage.getItem('ai-active-chat-v1');
    if (active && ids.includes(active)) localStorage.removeItem('ai-active-chat-v1');
  } catch { /* 本地存储不可用不影响删除 */ }
}

const ROLE_UI: Record<string, { color: string; text: string; dot: string }> = {
  user: { color: 'blue', text: '用户', dot: '#1677ff' },
  assistant: { color: 'green', text: '助手', dot: '#52c41a' },
  tool: { color: 'default', text: '工具', dot: '#bfbfbf' },
};

export const ConversationMemoryPage: React.FC = () => {
  const [rows, setRows] = useState<Conversation[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [title, setTitle] = useState('');
  const [appliedTitle, setAppliedTitle] = useState('');
  const [loading, setLoading] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<React.Key[]>([]);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detail, setDetail] = useState<{ conversation: Conversation; messages: ConvMessage[]; total?: number; truncated?: boolean } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const load = useCallback(async (p = page, ps = pageSize, q = appliedTitle) => {
    setLoading(true);
    try {
      const { data } = await axiosInstance.get('/ai/conversations', {
        params: { title: q, page: p, page_size: ps },
      });
      const items = (data?.items || []) as Conversation[];
      const totalNow = Number(data?.total || 0);
      setRows(items);
      setTotal(totalNow);
      setSelectedKeys([]);
      // 删掉本页最后一条后 p 可能越界：自动回到上一页（避免空白页）
      if (items.length === 0 && p > 1 && totalNow > 0) {
        setPage(p - 1);
        void load(p - 1, ps, q);
      }
    } catch { /* 拦截器已提示 */ } finally { setLoading(false); }
  }, [page, pageSize, appliedTitle]);

  useEffect(() => { void load(1, pageSize, appliedTitle); setPage(1); /* eslint-disable-line react-hooks/exhaustive-deps */ }, [appliedTitle]);

  const openDetail = async (row: Conversation) => {
    setDetailOpen(true);
    setDetailLoading(true);
    setDetail({ conversation: row, messages: [] });
    try {
      const { data } = await axiosInstance.get(`/ai/conversations/${encodeURIComponent(row.id)}`);
      setDetail({
        conversation: (data?.conversation || row) as Conversation,
        messages: (data?.messages || []) as ConvMessage[],
        total: Number(data?.total_messages || data?.totalMessages || 0),
        truncated: !!data?.truncated,
      });
    } catch {
      /* 保留列表行信息，消息为空 */
    } finally { setDetailLoading(false); }
  };

  const removeOne = async (row: Conversation) => {
    try {
      await axiosInstance.delete(`/ai/conversations/${encodeURIComponent(row.id)}`);
      purgeLocalSessions([row.id]);
      message.success(tf('已删除'));
      void load(page, pageSize, appliedTitle);
    } catch { /* 拦截器已提示 */ }
  };

  const removeSelected = async () => {
    if (!selectedKeys.length) return;
    try {
      const { data } = await axiosInstance.post('/ai/conversations/batch-delete', { ids: selectedKeys });
      purgeLocalSessions(selectedKeys.map(String));
      message.success(`${tf('已删除')} ${data?.deleted ?? selectedKeys.length}`);
      void load(page, pageSize, appliedTitle);
    } catch { /* 拦截器已提示 */ }
  };

  const syncLocal = async () => {
    try {
      const raw = localStorage.getItem('ai-chats-v1');
      const items = raw ? (JSON.parse(raw) as unknown[]) : [];
      if (!Array.isArray(items) || items.length === 0) {
        message.info(tf('本地没有可导入的会话'));
        return;
      }
      const { data } = await axiosInstance.post('/ai/conversations/import', { items: items.slice(0, 50) });
      message.success(`${tf('已处理会话')} ${data?.conversations ?? 0} / ${tf('新增消息')} ${data?.messages ?? 0}（已存在的不重复导入）`);
      void load(1, pageSize, appliedTitle);
    } catch { /* 拦截器已提示 */ }
  };

  const columns = [
    {
      title: tf('序号'), key: 'index', width: 64,
      render: (_: unknown, __: Conversation, idx: number) => (page - 1) * pageSize + idx + 1,
    },
    {
      title: tf('会话ID'), dataIndex: 'id', key: 'id', width: 280,
      render: (id: string) => (
        <Text copyable={{ text: id }} ellipsis={{ tooltip: id }} style={{ maxWidth: 240, fontSize: 12 }}>
          {id}
        </Text>
      ),
    },
    {
      title: tf('标题'), dataIndex: 'title', key: 'title', ellipsis: true,
      render: (v: string) => <Text ellipsis={{ tooltip: v }}>{v || '—'}</Text>,
    },
    {
      title: tf('部门名称'), dataIndex: 'dept', key: 'dept', width: 130, ellipsis: true,
      render: (v: string) => <Text ellipsis={{ tooltip: v }}>{v || '—'}</Text>,
    },
    { title: tf('消息数量'), key: 'count', width: 96, render: (_: unknown, r: Conversation) => countOf(r) },
    { title: tf('创建时间'), key: 'created', width: 170, render: (_: unknown, r: Conversation) => createdOf(r) || '—' },
    { title: tf('更新时间'), key: 'updated', width: 170, render: (_: unknown, r: Conversation) => updatedOf(r) || '—' },
    {
      title: tf('操作'), key: 'op', width: 110,
      render: (_: unknown, r: Conversation) => (
        <Space size={4}>
          <Button type="link" size="small" icon={<EyeOutlined />} onClick={() => void openDetail(r)} aria-label={tf('查看详情')} />
          <Popconfirm title={tf('删除该会话及全部消息？')} okText={tf('删除')} cancelText={tf('取消')} onConfirm={() => void removeOne(r)}>
            <Button type="link" size="small" danger icon={<DeleteOutlined />} aria-label={tf('删除')} />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* 筛选 */}
      <Card size="small" styles={{ body: { padding: '12px 16px' } }}>
        <Space size={12} wrap>
          <Text>{tf('会话标题')}</Text>
          <Input
            placeholder={tf('请输入标题')}
            value={title}
            allowClear
            style={{ width: 280 }}
            onChange={(e) => setTitle(e.target.value)}
            onPressEnter={() => setAppliedTitle(title.trim())}
          />
          <Button type="primary" onClick={() => setAppliedTitle(title.trim())}>{tf('查询')}</Button>
          <Button onClick={() => { setTitle(''); setAppliedTitle(''); }}>{tf('重置')}</Button>
        </Space>
      </Card>

      {/* 列表 */}
      <Card size="small" styles={{ body: { padding: '8px 12px 12px' } }}>
        <UnifiedTable<Conversation>
          storageKey="admin_ai_conversation_memory"
          rowKey="id"
          dataSource={rows}
          columns={columns}
          loading={loading}
          rowSelection={{
            selectedRowKeys: selectedKeys,
            onChange: (keys) => setSelectedKeys(keys),
          }}
          batchRender={(keys) => (
            <Popconfirm
              title={`${tf('删除选中的')} ${keys.length} ${tf('个会话及全部消息？')}`}
              okText={tf('删除')} cancelText={tf('取消')}
              onConfirm={() => void removeSelected()}
            >
              <Button danger type="primary" icon={<DeleteOutlined />}>
                {tf('批量删除')}（{keys.length}）
              </Button>
            </Popconfirm>
          )}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            showTotal: (t) => `${tf('共')} ${t} ${tf('条')}`,
            onChange: (p, ps) => { setPage(p); setPageSize(ps); void load(p, ps, appliedTitle); },
          }}
          toolbar={(
            <Space size={8}>
              <CommentOutlined style={{ color: '#4F46E5' }} />
              <Text strong>{tf('会话记忆')}</Text>
              <Text type="secondary" style={{ fontSize: 12 }}>{tf('服务端留存 · 可审计')}</Text>
            </Space>
          )}
          actions={(
            <Space size={8}>
              <Button size="small" icon={<SyncOutlined />} onClick={() => void syncLocal()}>{tf('同步本地会话')}</Button>
              <Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={() => void load(page, pageSize, appliedTitle)}>
                {tf('刷新')}
              </Button>
            </Space>
          )}
          emptyText={tf('暂无会话记忆：与 AI 助手对话后会自动写入，也可点「同步本地会话」导入历史')}
        />
      </Card>

      {/* 详情 */}
      <Modal
        title={tf('详情')}
        open={detailOpen}
        onCancel={() => setDetailOpen(false)}
        width={1040}
        footer={<Button type="primary" onClick={() => setDetailOpen(false)}>{tf('确定')}</Button>}
        destroyOnHidden
      >
        {detail && (
          <>
            <Descriptions bordered size="small" column={3} styles={{ label: { width: 90, fontSize: 12 }, content: { fontSize: 12 } }}>
              <Descriptions.Item label={tf('会话ID')} span={2}>
                <Text copyable style={{ fontSize: 12 }}>{detail.conversation.id}</Text>
              </Descriptions.Item>
              <Descriptions.Item label={tf('标题')}>{detail.conversation.title || '—'}</Descriptions.Item>
              <Descriptions.Item label={tf('用户ID')}>{detail.conversation.user_id || '—'}</Descriptions.Item>
              <Descriptions.Item label={tf('团队ID')}>{detail.conversation.team_id || 'default'}</Descriptions.Item>
              <Descriptions.Item label={tf('部门名称')}>{detail.conversation.dept || '—'}</Descriptions.Item>
              <Descriptions.Item label={tf('Agent ID')}>{detail.conversation.agent_id || '—'}</Descriptions.Item>
              <Descriptions.Item label={tf('创建时间')}>{createdOf(detail.conversation) || '—'}</Descriptions.Item>
              <Descriptions.Item label={tf('更新时间')}>{updatedOf(detail.conversation) || '—'}</Descriptions.Item>
              <Descriptions.Item label={tf('消息数量')}>{countOf(detail.conversation)}</Descriptions.Item>
              <Descriptions.Item label={tf('会话摘要')} span={2}>
                {detail.conversation.summary || '—'}
              </Descriptions.Item>
              <Descriptions.Item label={tf('元数据')}>
                {Object.keys(detail.conversation.meta || {}).length
                  ? <Text code style={{ fontSize: 11 }}>{JSON.stringify(detail.conversation.meta)}</Text>
                  : '无'}
              </Descriptions.Item>
            </Descriptions>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '16px 0 8px' }}>
              <Text strong style={{ fontSize: 13 }}>{tf('消息记录')}</Text>
              <Text type="secondary" style={{ fontSize: 11 }}>
                {detailLoading
                  ? tf('加载中…')
                  : `${detail.messages.length}${detail.truncated ? ` / ${detail.total}` : ''} ${tf('条')}`}
                {detail.truncated ? ` · ${tf('仅显示最近 2000 条')}` : ''}
              </Text>
            </div>
            <div className="slim-scroll" style={{ maxHeight: 420, overflowY: 'auto', paddingRight: 4 }}>
              <div style={{ position: 'relative', paddingLeft: 18 }}>
                <span style={{ position: 'absolute', left: 5, top: 8, bottom: 8, width: 2, background: '#f0f0f0', borderRadius: 1 }} />
                {detail.messages.map((m) => {
                  const ui = ROLE_UI[m.role] || ROLE_UI.tool;
                  return (
                    <div key={m.id} style={{ position: 'relative', marginBottom: 10 }}>
                      <span style={{
                        position: 'absolute', left: -18, top: 6, width: 8, height: 8, borderRadius: '50%', background: ui.dot,
                      }} />
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                        <Tag color={ui.color} style={{ marginInlineEnd: 0, fontSize: 11 }}>{tf(ui.text)}</Tag>
                        <Text type="secondary" style={{ fontSize: 11 }}>
                          {pick<string>(m as unknown as Record<string, unknown>, 'created_at', 'createdAt') || ''}
                        </Text>
                        {!!m.tools?.length && (
                          <Text type="secondary" style={{ fontSize: 11 }}>· {m.tools.join(' / ')}</Text>
                        )}
                        {m.source && <Text type="secondary" style={{ fontSize: 11 }}>· {m.source}</Text>}
                      </div>
                      <div style={{
                        background: m.role === 'user' ? '#f5f8ff' : '#fafafa',
                        border: '1px solid #f0f0f0', borderRadius: 6, padding: '8px 10px',
                        fontSize: 12.5, lineHeight: 1.65, whiteSpace: m.role === 'user' ? 'pre-wrap' : 'normal',
                        wordBreak: 'break-word',
                      }}>
                        {/* 助手回答按 Markdown 渲染（聊天里就是 Markdown，原样展示 `###`/`**` 很难读） */}
                        {m.content
                          ? (m.role === 'assistant'
                            ? <MarkdownMessage content={m.content} />
                            : m.content)
                          : '（空消息）'}
                      </div>
                    </div>
                  );
                })}
                {!detailLoading && detail.messages.length === 0 && (
                  <div style={{ color: '#8c8c8c', fontSize: 12, padding: '20px 0' }}>{tf('该会话没有消息记录')}</div>
                )}
              </div>
            </div>
          </>
        )}
      </Modal>
    </div>
  );
};

export default ConversationMemoryPage;
