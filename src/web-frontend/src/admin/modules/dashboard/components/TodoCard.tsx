/**
 * 待办事项（仪表盘右下列表之一）
 * 优先级三档：紧急(红) / 重要(橙) / 一般(灰)，勾选完成、可删除；本地存储（admin_work_todos_v1）。
 */
import React, { useCallback, useMemo, useState } from 'react';
import { Button, Card, Checkbox, Empty, Input, Select, Space, Tag, Tooltip, Typography, message } from 'antd';
import { CheckSquareOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { tf } from '@/i18n/dict';

const { Text } = Typography;
const STORE_KEY = 'admin_work_todos_v1';

type Prio = 'high' | 'mid' | 'low';
interface Todo { id: string; text: string; prio: Prio; done: boolean; at: number }

const PRIO_UI: Record<Prio, { label: string; color: string; order: number }> = {
  high: { label: '紧急', color: 'red', order: 0 },
  mid: { label: '重要', color: 'orange', order: 1 },
  low: { label: '一般', color: 'default', order: 2 },
};

function load(): Todo[] {
  try {
    const arr = JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
    return Array.isArray(arr) ? arr.filter((x) => x && x.id && x.text) : [];
  } catch { return []; }
}

const TodoCard: React.FC = () => {
  const [items, setItems] = useState<Todo[]>(load);
  const [text, setText] = useState('');
  const [prio, setPrio] = useState<Prio>('mid');

  const persist = useCallback((next: Todo[]) => {
    setItems(next);
    try { localStorage.setItem(STORE_KEY, JSON.stringify(next)); } catch { /* 忽略 */ }
  }, []);

  const add = () => {
    const t = text.trim();
    if (!t) { message.warning(tf('请输入待办内容')); return; }
    persist([...items, { id: `td-${Date.now().toString(36)}`, text: t, prio, done: false, at: Date.now() }]);
    setText('');
  };

  const sorted = useMemo(() => [...items].sort((a, b) => (Number(a.done) - Number(b.done))
    || (PRIO_UI[a.prio].order - PRIO_UI[b.prio].order)
    || (b.at - a.at)), [items]);

  const undone = items.filter((x) => !x.done).length;

  return (
    <Card
      data-block="todo"
      size="small"
      style={{ height: '100%', display: 'flex', flexDirection: 'column', borderTop: '2px solid #faad14' }}
      styles={{ body: { padding: '10px 12px', display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0 } }}
      title={(
        <Space size={6}>
          <span style={{ width: 20, height: 20, borderRadius: 6, background: '#faad141a', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: '#faad14', fontSize: 12 }}><CheckSquareOutlined /></span>
          <b style={{ fontSize: 13 }}>{tf('待办事项')}</b>
          <Tag color={undone ? 'orange' : 'green'} style={{ marginInlineEnd: 0 }}>{undone}</Tag>
          <Text type="secondary" style={{ fontSize: 11, fontWeight: 400 }}>{tf('按紧急度排序')}</Text>
        </Space>
      )}
    >
      <Space.Compact style={{ width: '100%', flex: 'none' }}>
        <Input
          size="small"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onPressEnter={add}
          placeholder={tf('＋ 添加待办，回车保存')}
        />
        <Select
          size="small"
          value={prio}
          onChange={(v) => setPrio(v)}
          style={{ width: 78 }}
          options={(['high', 'mid', 'low'] as Prio[]).map((p) => ({ value: p, label: tf(PRIO_UI[p].label) }))}
        />
        <Button size="small" type="primary" icon={<PlusOutlined />} onClick={add} />
      </Space.Compact>

      <div className="slim-scroll" style={{ marginTop: 8, overflow: 'auto', flex: '1 1 auto', minHeight: 0, paddingRight: 2, display: 'flex', flexDirection: 'column' }}>
        {sorted.length === 0 ? (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={<span style={{ fontSize: 12 }}>{tf('暂无待办')}</span>} style={{ margin: 0 }} />
          </div>
        ) : sorted.map((it) => (
          <div
            key={it.id}
            style={{ display: 'flex', alignItems: 'flex-start', gap: 6, padding: '5px 0', borderTop: '1px solid #f5f5f5' }}
          >
            <Checkbox
              checked={it.done}
              onChange={(e) => persist(items.map((x) => (x.id === it.id ? { ...x, done: e.target.checked } : x)))}
            />
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{
                fontSize: 12.5, lineHeight: '18px', color: it.done ? '#bfbfbf' : '#262626',
                textDecoration: it.done ? 'line-through' : 'none', wordBreak: 'break-word',
              }}>
                {it.text}
              </div>
              <Tag color={PRIO_UI[it.prio].color} style={{ marginTop: 2, marginInlineEnd: 0, fontSize: 10, lineHeight: '15px' }}>
                {tf(PRIO_UI[it.prio].label)}
              </Tag>
            </div>
            <Tooltip title={tf('删除')}>
              <Button
                size="small"
                type="text"
                danger
                icon={<DeleteOutlined />}
                onClick={() => persist(items.filter((x) => x.id !== it.id))}
              />
            </Tooltip>
          </div>
        ))}
      </div>

      <div style={{ marginTop: 'auto', paddingTop: 6, fontSize: 11, color: '#bfbfbf', flex: 'none' }}>
        {tf('仅本地保存：用于日常工作提醒，不影响线上数据')}
      </div>
    </Card>
  );
};

export default TodoCard;
