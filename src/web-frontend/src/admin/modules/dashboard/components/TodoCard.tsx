/**
 * 待办事项（仪表盘）
 * 与日历共用同一份「数字舞台路线计划」；红=重要/阻塞，黄=修复/进行中，绿=完成/验收通过。
 * 点击任意任务打开详情抽屉，查看/修改阶段、日期、门禁、验收与说明。
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Button, Card, Checkbox, Empty, Input, Pagination, Space, Tag, Tooltip, Typography, message } from 'antd';
import { CheckSquareOutlined, PlusOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { tf } from '@/i18n/dict';
import {
  planCounts, sortPlanTasks, STATUS_META, usePlanTasks, phaseProgress, currentPhase, gateProgress,
  type PlanStatus, type PlanTask,
} from './workPlan';
import PlanTaskDrawer from './PlanTaskDrawer';

const { Text } = Typography;

const TodoCard: React.FC = () => {
  const { tasks, add, update, remove } = usePlanTasks();
  const [text, setText] = useState('');
  const [status, setStatus] = useState<PlanStatus>('red');
  const [editing, setEditing] = useState<PlanTask | null>(null);

  const counts = useMemo(() => planCounts(tasks), [tasks]);
  const sorted = useMemo(() => sortPlanTasks(tasks), [tasks]);
  const phases = useMemo(() => phaseProgress(tasks), [tasks]);
  const current = useMemo(() => currentPhase(tasks), [tasks]);
  const gates = useMemo(() => gateProgress(tasks), [tasks]);
  const [filter, setFilter] = useState<'all' | 'open' | 'done'>('all');
  const filtered = useMemo(() => sorted.filter((t) => (filter === 'all' ? true : filter === 'done' ? t.status === 'green' : t.status !== 'green')), [sorted, filter]);
  const PAGE_SIZE = 6;
  const [page, setPage] = useState(1);
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  useEffect(() => { setPage(1); }, [filter]);
  useEffect(() => { if (page > pageCount) setPage(pageCount); }, [page, pageCount]);
  const visible = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const addQuick = () => {
    const t = text.trim();
    if (!t) { message.warning(tf('请输入待办内容')); return; }
    add({
      title: t,
      phase: '日常',
      date: dayjs().format('YYYY-MM-DD'),
      status,
      detail: '',
      acceptance: '',
      kind: 'personal',
    });
    setText('');
  };

  const toggle = (t: PlanTask) => {
    update(t.id, { status: t.status === 'green' ? 'red' : 'green' });
  };

  return (
    <Card
      data-block="todo"
      size="small"
      style={{ height: '100%', display: 'flex', flexDirection: 'column', borderTop: '2px solid #faad14' }}
      styles={{ body: { padding: '10px 12px', display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0 } }}
      title={(
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, width: '100%' }}>
          <span style={{ width: 20, height: 20, borderRadius: 6, background: '#faad141a', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: '#faad14', fontSize: 12 }}><CheckSquareOutlined /></span>
          <b style={{ fontSize: 13 }}>{tf('待办事项')}</b>
          <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 2 }}>
            {([
              ['all', `${tf('全部')}${tasks.length}`],
              ['open', `${tf('待办')}${counts.red + counts.yellow}`],
              ['done', `${tf('完成')}${counts.green}`],
            ] as const).map(([key, label]) => (
              <button key={key} type="button" onClick={() => setFilter(key)}
                style={{
                  height: 20, padding: '0 5px', borderRadius: 4, cursor: 'pointer', fontSize: 9.5,
                  color: filter === key ? '#0958d9' : '#999',
                  background: filter === key ? '#e6f4ff' : 'transparent',
                  border: 0, textDecoration: filter === key ? 'underline' : 'none',
                }}>
                {label}
              </button>
            ))}
          </span>
        </div>
      )}
    >
      <div style={{ flex: 'none', marginBottom: 6, padding: '4px 7px', background: '#fafafa', border: '1px solid #f0f0f0', borderRadius: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, whiteSpace: 'nowrap' }}>
          {current && (
            <Tag color={STATUS_META[current.status].color} style={{ marginInlineEnd: 0, fontSize: 10, lineHeight: '15px', flex: '0 0 auto' }}>
              {tf('当前')} {current.phase.split(' ')[0]}
            </Tag>
          )}
          <span style={{ fontSize: 9.5, color: '#999', flex: '0 0 auto' }}>
            {tf('完成')} {counts.green}/{tasks.length} · Gate {gates.done}/{gates.total}
          </span>
          <span
            title={phases.map((p) => `${p.phase} ${p.done}/${p.total}`).join(' · ')}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', flex: '1 1 auto' }}
          >
            {phases.map((p) => (
              <span key={p.phase} style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 9, color: '#666', flex: '0 0 auto' }}>
                <span style={{ width: 5, height: 5, borderRadius: '50%', background: STATUS_META[p.status].dot }} />
                {p.phase.split(' ')[0]} {p.done}/{p.total}
              </span>
            ))}
          </span>
        </div>
      </div>

      <Space.Compact style={{ width: '100%', flex: 'none' }}>
        <Input
          size="small"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onPressEnter={addQuick}
          placeholder={tf('＋ 添加待办，回车保存')}
        />
        <Space.Compact>
          {(['red', 'yellow'] as PlanStatus[]).map((s) => (
            <Button key={s} size="small" type={status === s ? 'primary' : 'default'}
              onClick={() => setStatus(s)}
              style={status === s ? { background: STATUS_META[s].dot, borderColor: STATUS_META[s].dot } : undefined}>
              {tf(STATUS_META[s].label)}
            </Button>
          ))}
          <Button size="small" type="primary" icon={<PlusOutlined />} onClick={addQuick} />
        </Space.Compact>
      </Space.Compact>

      <div className="slim-scroll" style={{ marginTop: 8, overflow: 'auto', flex: '1 1 auto', minHeight: 0, paddingRight: 2, display: 'flex', flexDirection: 'column' }}>
        {sorted.length === 0 ? (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={<span style={{ fontSize: 12 }}>{tf('暂无待办')}</span>} style={{ margin: 0 }} />
          </div>
        ) : visible.map((it) => {
          const m = STATUS_META[it.status];
          return (
            <div
              key={it.id}
              role="button"
              tabIndex={0}
              onClick={() => setEditing(it)}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setEditing(it); }}
              style={{ display: 'flex', alignItems: 'flex-start', gap: 6, padding: '6px 0', borderTop: '1px solid #f5f5f5', cursor: 'pointer' }}
            >
              <span onClick={(e) => e.stopPropagation()} style={{ paddingTop: 1 }}>
                <Checkbox checked={it.status === 'green'} onChange={() => toggle(it)} />
              </span>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{
                  fontSize: 12.5, lineHeight: '18px', color: it.status === 'green' ? '#bfbfbf' : '#262626',
                  textDecoration: it.status === 'green' ? 'line-through' : 'none', wordBreak: 'break-word',
                }}>
                  {it.title}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginTop: 3, flexWrap: 'wrap' }}>
                  <Tag color={m.color} style={{ marginInlineEnd: 0, fontSize: 10, lineHeight: '15px' }}>{tf(m.label)}</Tag>
                  <span style={{ fontSize: 10, color: '#999' }}>{it.date}</span>
                  <span style={{ fontSize: 10, color: '#b0b0b0' }}>{it.phase}</span>
                  {it.gate && <Tag color="blue" style={{ marginInlineEnd: 0, fontSize: 9.5, lineHeight: '14px' }}>{it.gate}</Tag>}
                </div>
              </div>
              <Tooltip title={tf('查看详情 / 验收')}>
                <span style={{ color: '#bfbfbf', fontSize: 16, lineHeight: '20px', paddingTop: 1 }}>›</span>
              </Tooltip>
            </div>
          );
        })}
      </div>

      {filtered.length > PAGE_SIZE && (
        <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 6, flex: 'none' }}>
          <Pagination simple size="small" current={page} pageSize={PAGE_SIZE}
            total={filtered.length} onChange={setPage} showSizeChanger={false} />
        </div>
      )}

      <div style={{ marginTop: 'auto', paddingTop: 6, fontSize: 10.5, color: '#999', flex: 'none' }}>
        {tf('点击任务查看详情；红=重要 黄=修复 绿=完成。')}
        <Text type="secondary" style={{ fontSize: 10.5 }}> {tf('本地保存，不影响线上数据。')}</Text>
      </div>

      <PlanTaskDrawer
        task={editing}
        onClose={() => setEditing(null)}
        onSave={(t) => { update(t.id, t); setEditing(null); }}
        onDelete={(id) => { remove(id); setEditing(null); }}
      />
    </Card>
  );
};

export default TodoCard;
