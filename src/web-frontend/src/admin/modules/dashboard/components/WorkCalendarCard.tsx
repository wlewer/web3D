/**
 * 日程日历（仪表盘右下四块之一）
 *
 * 目的：把「日常工作」落到后台首屏——点任意日期**添加事件**，点已有事件**编辑/删除**。
 * 数据：本地存储（admin_work_calendar_v1），纯前端个人日程，不依赖后端；
 *       若以后要多人共享，再换接口即可（组件只暴露 events/onChange 两个契约）。
 * 视觉：与仪表盘其余卡片一致（白底、细边、小字号），列表区用 .slim-scroll 细线滚动条。
 */
import React, { useCallback, useMemo, useState } from 'react';
import { Button, Card, DatePicker, Input, Modal, Radio, Space, Tag, Tooltip, message } from 'antd';
import { CalendarOutlined } from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import { tf } from '@/i18n/dict';
import { STATUS_META, usePlanTasks, type PlanTask } from './workPlan';
import PlanTaskDrawer from './PlanTaskDrawer';

const STORE_KEY = 'admin_work_calendar_v1';

const PLAN_CHIP: Record<PlanTask['status'], { bg: string; fg: string }> = {
  red: { bg: '#fdecec', fg: '#b91c1c' },
  yellow: { bg: '#fff3e6', fg: '#c2410c' },
  green: { bg: '#e7f8ee', fg: '#15803d' },
};

type EventColor = 'basic' | 'success' | 'warning' | 'danger';
interface CalEvent {
  id: string;
  title: string;
  start: string; // YYYY-MM-DD
  end?: string;  // YYYY-MM-DD（含），空=单日
  color: EventColor;
}

const COLOR_UI: Record<EventColor, { text: string; bg: string; fg: string }> = {
  basic: { text: '基本', bg: '#e8f0fe', fg: '#1d4ed8' },
  success: { text: '成功', bg: '#e7f8ee', fg: '#15803d' },
  warning: { text: '警告', bg: '#fff3e6', fg: '#c2410c' },
  danger: { text: '危险', bg: '#fdecec', fg: '#b91c1c' },
};
const WEEK = ['日', '一', '二', '三', '四', '五', '六'];

function loadEvents(): CalEvent[] {
  try {
    const arr = JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
    return Array.isArray(arr) ? arr.filter((e) => e && e.id && e.start && e.title) : [];
  } catch {
    return [];
  }
}

const WorkCalendarCard: React.FC<{ cardHeight?: number }> = ({ cardHeight }) => {
  const { tasks: planTasks, update: updatePlan, remove: removePlan } = usePlanTasks();
  const [events, setEvents] = useState<CalEvent[]>(loadEvents);
  const [editingTask, setEditingTask] = useState<PlanTask | null>(null);
  const [month, setMonth] = useState<Dayjs>(dayjs().startOf('month'));
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<CalEvent | null>(null);
  const [title, setTitle] = useState('');
  const [color, setColor] = useState<EventColor>('basic');
  const [start, setStart] = useState<Dayjs | null>(null);
  const [end, setEnd] = useState<Dayjs | null>(null);

  const persist = useCallback((next: CalEvent[]) => {
    setEvents(next);
    try { localStorage.setItem(STORE_KEY, JSON.stringify(next)); } catch { /* 存储失败不阻塞 */ }
  }, []);

  const openAdd = (d?: Dayjs) => {
    setEditing(null);
    setTitle('');
    setColor('basic');
    setStart(d || dayjs());
    setEnd(null);
    setOpen(true);
  };

  const openEdit = (e: CalEvent) => {
    setEditing(e);
    setTitle(e.title);
    setColor(e.color);
    setStart(dayjs(e.start));
    setEnd(e.end ? dayjs(e.end) : null);
    setOpen(true);
  };

  const save = () => {
    if (!title.trim()) { message.warning(tf('请填写活动标题')); return; }
    if (!start) { message.warning(tf('请选择开始日期')); return; }
    if (end && end.isBefore(start, 'day')) { message.warning(tf('结束日期不能早于开始日期')); return; }
    const row: CalEvent = {
      id: editing?.id || `ev-${Date.now().toString(36)}`,
      title: title.trim(),
      start: start.format('YYYY-MM-DD'),
      end: end ? end.format('YYYY-MM-DD') : undefined,
      color,
    };
    persist(editing ? events.map((x) => (x.id === row.id ? row : x)) : [...events, row]);
    setOpen(false);
  };

  const remove = () => {
    if (!editing) return;
    persist(events.filter((x) => x.id !== editing.id));
    setOpen(false);
  };

  /** 6×7 日期格（周日开头），同月高亮 */
  const grid = useMemo(() => {
    const first = month.startOf('month');
    const lead = first.day(); // 0=周日
    const from = first.subtract(lead, 'day');
    return Array.from({ length: 42 }, (_, i) => {
      const d = from.add(i, 'day');
      const key = d.format('YYYY-MM-DD');
      const dayEvents = events.filter((e) => {
        const eEnd = e.end || e.start;
        return key >= e.start && key <= eEnd;
      });
      const dayTasks = planTasks.filter((t) => t.date === key);
      return { d, key, inMonth: d.month() === month.month(), dayEvents, dayTasks };
    });
  }, [month, events, planTasks]);

  const todayKey = dayjs().format('YYYY-MM-DD');

  return (
    <Card
      data-block="calendar"
      size="small"
      style={{ height: cardHeight ? `${cardHeight}px` : '100%', display: 'flex', flexDirection: 'column', borderTop: '2px solid #1677ff' }}
      styles={{ body: { padding: '12px 14px', display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0 } }}
    >
      {/* 头部：月份 + 上个月 / 今天 / 下个月（与设计稿一致） */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 'none', marginBottom: 10 }}>
        <Space size={6} style={{ whiteSpace: 'nowrap' }}>
          <span style={{ width: 20, height: 20, borderRadius: 6, background: '#1677ff1a', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: '#1677ff', fontSize: 12 }}>
            <CalendarOutlined />
          </span>
          <Tooltip title={tf('点日期添加事件；点已有事件可编辑/删除')}>
            <b style={{ fontSize: 14, cursor: 'help' }}>{month.format('YYYY 年 M 月')}</b>
          </Tooltip>
        </Space>
        <Space size={6} style={{ marginLeft: 'auto', flex: 'none' }}>
          <Button size="small" onClick={() => setMonth(month.subtract(1, 'month'))}>{tf('上个月')}</Button>
          <Button size="small" onClick={() => setMonth(dayjs().startOf('month'))}>{tf('今天')}</Button>
          <Button size="small" onClick={() => setMonth(month.add(1, 'month'))}>{tf('下个月')}</Button>
        </Space>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 6, fontSize: 10.5, color: '#999', flex: 'none' }}>
        {(['red', 'yellow', 'green'] as const).map((s) => (
          <span key={s} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <span style={{ width: 7, height: 7, borderRadius: '50%', background: STATUS_META[s].dot }} />
            {tf(STATUS_META[s].label)}
          </span>
        ))}
        <span style={{ marginLeft: 'auto' }}>{tf('点击计划色块查看详情/验收')}</span>
      </div>

      <div className="slim-scroll" style={{ overflow: 'auto', flex: '1 1 auto', minHeight: 200 }}>
        <div style={{ border: '1px solid #ebeef5', borderRadius: 6, overflow: 'hidden' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', background: '#fafafa', borderBottom: '1px solid #ebeef5' }}>
            {WEEK.map((w) => (
              <div key={w} style={{ textAlign: 'center', fontSize: 12, color: '#909399', padding: '6px 0' }}>{w}</div>
            ))}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)' }}>
            {grid.map(({ d, key, inMonth, dayEvents, dayTasks }, i) => {
              const isToday = key === todayKey;
              const shownTasks = dayTasks.slice(0, 2);
              const shownEvents = dayEvents.slice(0, Math.max(0, 2 - shownTasks.length));
              const extra = dayTasks.length + dayEvents.length - shownTasks.length - shownEvents.length;
              return (
                <div
                  key={key}
                  data-date={key}
                  onClick={() => openAdd(d)}
                  title={tf('点击添加事件')}
                  style={{
                    position: 'relative', minHeight: 58, padding: '3px 5px 2px',
                    cursor: 'pointer', background: isToday ? '#f5f0ff' : inMonth ? '#fff' : '#fcfcfd',
                    borderRight: i % 7 !== 6 ? '1px solid #f0f2f5' : 'none',
                    borderBottom: i < 35 ? '1px solid #f0f2f5' : 'none',
                  }}
                >
                  <div style={{
                    fontSize: 12, lineHeight: '16px',
                    color: isToday ? '#7c3aed' : inMonth ? '#606266' : '#c0c4cc',
                    fontWeight: isToday ? 700 : 400,
                  }}>
                    {String(d.date()).padStart(2, '0')}
                  </div>
                  {shownTasks.map((t) => (
                    <div
                      key={t.id}
                      data-plan-task-id={t.id}
                      onClick={(ev) => { ev.stopPropagation(); setEditingTask(t); }}
                      title={`${t.phase} · ${t.title}${t.gate ? ` · ${t.gate}` : ''}`}
                      style={{
                        marginTop: 2, fontSize: 10.5, lineHeight: '16px', height: 16, borderRadius: 3, padding: '0 4px',
                        color: PLAN_CHIP[t.status].fg, background: PLAN_CHIP[t.status].bg,
                        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                      }}
                    >
                      {t.title}
                    </div>
                  ))}
                  {shownEvents.map((e) => (
                    <div
                      key={e.id}
                      data-event-id={e.id}
                      onClick={(ev) => { ev.stopPropagation(); openEdit(e); }}
                      title={e.title}
                      style={{
                        marginTop: 2, fontSize: 10.5, lineHeight: '16px', height: 16, borderRadius: 3, padding: '0 4px',
                        color: COLOR_UI[e.color].fg, background: COLOR_UI[e.color].bg,
                        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                      }}
                    >
                      {e.title}
                    </div>
                  ))}
                  {extra > 0 && (
                    <div style={{ fontSize: 10, color: '#909399', lineHeight: '14px', paddingLeft: 2 }}>+{extra}</div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <Modal
        title={editing ? tf('编辑事件') : tf('添加事件')}
        open={open}
        onCancel={() => setOpen(false)}
        destroyOnHidden
        width={520}
        footer={(
          <Space>
            {editing
              ? <><Button danger onClick={remove}>{tf('删除')}</Button><Button type="primary" onClick={save}>{tf('更新')}</Button></>
              : <Button type="primary" onClick={save}>{tf('添加')}</Button>}
          </Space>
        )}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 4 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ width: 76, whiteSpace: 'nowrap', textAlign: 'right', color: '#8c8c8c', fontSize: 13 }}><span style={{ color: '#ff4d4f' }}>*</span> {tf('活动标题')}</span>
            <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={tf('请输入活动标题')} maxLength={40} />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ width: 76, whiteSpace: 'nowrap', textAlign: 'right', color: '#8c8c8c', fontSize: 13 }}>{tf('事件颜色')}</span>
            <Radio.Group value={color} onChange={(e) => setColor(e.target.value)}>
              {(Object.keys(COLOR_UI) as EventColor[]).map((c) => (
                <Radio key={c} value={c}>{tf(COLOR_UI[c].text)}</Radio>
              ))}
            </Radio.Group>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ width: 76, whiteSpace: 'nowrap', textAlign: 'right', color: '#8c8c8c', fontSize: 13 }}><span style={{ color: '#ff4d4f' }}>*</span> {tf('开始日期')}</span>
            <DatePicker value={start} onChange={(v) => setStart(v)} style={{ flex: 1 }} />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ width: 76, whiteSpace: 'nowrap', textAlign: 'right', color: '#8c8c8c', fontSize: 13 }}>{tf('结束日期')}</span>
            <DatePicker value={end} onChange={(v) => setEnd(v)} style={{ flex: 1 }} placeholder={tf('选择结束日期（可选）')} />
          </div>
          <div style={{ paddingLeft: 86 }}>
            <Tag style={{ marginInlineEnd: 0 }}>{tf('仅本地保存：用于个人日程提醒')}</Tag>
          </div>
        </div>
      </Modal>

      <PlanTaskDrawer
        task={editingTask}
        onClose={() => setEditingTask(null)}
        onSave={(t) => { updatePlan(t.id, t); setEditingTask(null); }}
        onDelete={(id) => { removePlan(id); setEditingTask(null); }}
      />
    </Card>
  );
};

export default WorkCalendarCard;
