/**
 * 日程日历（仪表盘右下四块之一）
 *
 * 目的：把「日常工作」落到后台首屏——点任意日期**添加事件**，点已有事件**编辑/删除**。
 * 数据：本地存储（admin_work_calendar_v1），纯前端个人日程，不依赖后端；
 *       若以后要多人共享，再换接口即可（组件只暴露 events/onChange 两个契约）。
 * 视觉：与仪表盘其余卡片一致（白底、细边、小字号），列表区用 .slim-scroll 细线滚动条。
 */
import React, { useCallback, useMemo, useState } from 'react';
import { Button, Card, DatePicker, Input, Modal, Radio, Space, Tag, Tooltip, Typography, message } from 'antd';
import { CalendarOutlined, LeftOutlined, PlusOutlined, RightOutlined } from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import { tf } from '@/i18n/dict';

const { Text } = Typography;
const STORE_KEY = 'admin_work_calendar_v1';

type EventColor = 'basic' | 'success' | 'warning' | 'danger';
interface CalEvent {
  id: string;
  title: string;
  start: string; // YYYY-MM-DD
  end?: string;  // YYYY-MM-DD（含），空=单日
  color: EventColor;
}

const COLOR_UI: Record<EventColor, { text: string; hex: string }> = {
  basic: { text: '基本', hex: '#1677ff' },
  success: { text: '成功', hex: '#52c41a' },
  warning: { text: '警告', hex: '#faad14' },
  danger: { text: '危险', hex: '#ff4d4f' },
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

const WorkCalendarCard: React.FC = () => {
  const [events, setEvents] = useState<CalEvent[]>(loadEvents);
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
      return { d, key, inMonth: d.month() === month.month(), dayEvents };
    });
  }, [month, events]);

  return (
    <Card
      size="small"
      style={{ height: '100%', display: 'flex', flexDirection: 'column', borderTop: '2px solid #1677ff' }}
      styles={{ body: { padding: '10px 12px', display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0 } }}
      title={(
        <Space size={6}>
          <span style={{ width: 20, height: 20, borderRadius: 6, background: '#1677ff1a', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: '#1677ff', fontSize: 12 }}><CalendarOutlined /></span>
          <b style={{ fontSize: 13 }}>{tf('日程日历')}</b>
          <Text type="secondary" className="card-hint-xs" style={{ fontSize: 11, fontWeight: 400 }}>{tf('点日期添加 / 点事件编辑')}</Text>
        </Space>
      )}
      extra={(
        <Space size={2}>
          <Button size="small" type="text" icon={<LeftOutlined />} onClick={() => setMonth(month.subtract(1, 'month'))} />
          <Text style={{ fontSize: 12 }}>{month.format('YYYY-MM')}</Text>
          <Button size="small" type="text" icon={<RightOutlined />} onClick={() => setMonth(month.add(1, 'month'))} />
          <Button size="small" type="link" style={{ padding: 0, fontSize: 12 }} onClick={() => setMonth(dayjs().startOf('month'))}>{tf('今天')}</Button>
        </Space>
      )}
    >
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 2, flex: 'none' }}>
        {WEEK.map((w) => (
          <div key={w} style={{ textAlign: 'center', fontSize: 11, color: '#bfbfbf', paddingBottom: 2 }}>{w}</div>
        ))}
      </div>

      <div className="slim-scroll" style={{ overflow: 'auto', flex: '1 1 auto', minHeight: 160, paddingRight: 2 }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 2 }}>
          {grid.map(({ d, key, inMonth, dayEvents }) => (
            <div
              key={key}
              onClick={() => openAdd(d)}
              title={tf('点击添加事件')}
              style={{
                minHeight: 46, borderRadius: 4, padding: '2px 3px', cursor: 'pointer',
                background: inMonth ? '#fff' : '#fafafa',
                border: d.isSame(dayjs(), 'day') ? '1px solid #91caff' : '1px solid #f5f5f5',
              }}
            >
              <div style={{ fontSize: 11, color: inMonth ? '#595959' : '#bfbfbf', lineHeight: 1.2 }}>{d.date()}</div>
              {dayEvents.slice(0, 2).map((e) => (
                <div
                  key={e.id}
                  onClick={(ev) => { ev.stopPropagation(); openEdit(e); }}
                  title={e.title}
                  style={{
                    marginTop: 2, fontSize: 10, lineHeight: '14px', height: 14, borderRadius: 3, padding: '0 3px',
                    color: '#fff', background: COLOR_UI[e.color].hex, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                  }}
                >
                  {e.title}
                </div>
              ))}
              {dayEvents.length > 2 && (
                <div style={{ fontSize: 10, color: '#8c8c8c', lineHeight: '13px' }}>+{dayEvents.length - 2}</div>
              )}
            </div>
          ))}
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 'auto', paddingTop: 6, flex: 'none' }}>
        {(Object.keys(COLOR_UI) as EventColor[]).map((c) => (
          <span key={c} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: '#8c8c8c' }}>
            <span style={{ width: 8, height: 8, borderRadius: 2, background: COLOR_UI[c].hex }} />{tf(COLOR_UI[c].text)}
          </span>
        ))}
        <Tooltip title={tf('添加一个今天的日程')}>
          <Button size="small" type="link" icon={<PlusOutlined />} style={{ marginLeft: 'auto', padding: 0, fontSize: 12 }} onClick={() => openAdd(dayjs())}>
            {tf('新增')}
          </Button>
        </Tooltip>
      </div>

      <Modal
        title={editing ? tf('编辑事件') : tf('添加事件')}
        open={open}
        onCancel={() => setOpen(false)}
        destroyOnHidden
        width={460}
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
          <div style={{ paddingLeft: 74 }}>
            <Tag style={{ marginInlineEnd: 0 }}>{tf('仅本地保存：用于个人日程提醒')}</Tag>
          </div>
        </div>
      </Modal>
    </Card>
  );
};

export default WorkCalendarCard;
