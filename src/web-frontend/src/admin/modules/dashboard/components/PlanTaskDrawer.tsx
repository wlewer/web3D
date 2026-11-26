// 计划任务详情抽屉：待办卡与日历共用
import { useEffect, useState } from 'react';
import { Button, DatePicker, Drawer, Input, Select, Space, Tag, message } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import { DeleteOutlined, SaveOutlined } from '@ant-design/icons';
import { STATUS_META, type PlanStatus, type PlanTask } from './workPlan';
import { tf } from '@/i18n/dict';

const PHASES = ['G0 契约', 'P1a 单演员', 'P1b 多演员', 'P2 视频角色', 'P3 真棚', 'P4 自动调优', '日常', '手动'];

interface Props {
  task: PlanTask | null;
  onClose: () => void;
  onSave: (task: PlanTask) => void;
  onDelete: (id: string) => void;
}

export default function PlanTaskDrawer({ task, onClose, onSave, onDelete }: Props) {
  const [title, setTitle] = useState('');
  const [phase, setPhase] = useState('G0 契约');
  const [date, setDate] = useState<Dayjs>(dayjs());
  const [status, setStatus] = useState<PlanStatus>('red');
  const [gate, setGate] = useState('');
  const [detail, setDetail] = useState('');
  const [acceptance, setAcceptance] = useState('');

  useEffect(() => {
    if (!task) return;
    setTitle(task.title);
    setPhase(task.phase);
    setDate(dayjs(task.date));
    setStatus(task.status);
    setGate(task.gate || '');
    setDetail(task.detail);
    setAcceptance(task.acceptance);
  }, [task]);

  if (!task) return null;

  const save = () => {
    if (!title.trim()) { message.warning(tf('请填写任务标题')); return; }
    onSave({
      ...task,
      title: title.trim(),
      phase,
      date: date.format('YYYY-MM-DD'),
      status,
      gate: gate.trim() || undefined,
      detail: detail.trim(),
      acceptance: acceptance.trim(),
      updatedAt: Date.now(),
    });
  };

  return (
    <Drawer
      open={!!task}
      onClose={onClose}
      placement="right"
      width={560}
      zIndex={1300}
      destroyOnHidden
      styles={{
        wrapper: {
          top: 64, bottom: 'auto', height: 'auto', maxHeight: 'calc(100vh - 128px)',
          borderRadius: 12, overflow: 'hidden', boxShadow: '0 18px 48px rgba(0,0,0,.18)',
        },
        content: { height: 'auto' },
        body: { padding: '12px 16px', overflowY: 'auto' },
        footer: { padding: '8px 16px' },
      }}
      title={(
        <Space size={8}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: STATUS_META[status].dot }} />
          <span>{tf('计划详情 / 验收')}</span>
          {task.gate && <Tag color="blue">{task.gate}</Tag>}
        </Space>
      )}
      footer={(
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Button danger icon={<DeleteOutlined />} onClick={() => onDelete(task.id)}>{tf('删除')}</Button>
          <span style={{ flex: 1 }} />
          <Button onClick={onClose}>{tf('取消')}</Button>
          <Button type="primary" icon={<SaveOutlined />} onClick={save}>{tf('保存')}</Button>
        </div>
      )}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div>
          <div style={{ fontSize: 11, color: '#8c8c8c', marginBottom: 3 }}>{tf('任务标题')}</div>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <div>
            <div style={{ fontSize: 11, color: '#8c8c8c', marginBottom: 3 }}>{tf('阶段')}</div>
            <Select style={{ width: '100%' }} value={phase} onChange={setPhase}
              options={[...new Set([phase, ...PHASES])].map((p) => ({ value: p, label: p }))} />
          </div>
          <div>
            <div style={{ fontSize: 11, color: '#8c8c8c', marginBottom: 3 }}>{tf('日期')}</div>
            <DatePicker style={{ width: '100%' }} value={date} onChange={(d) => d && setDate(d)} />
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1.5fr 1fr', gap: 8 }}>
          <div>
            <div style={{ fontSize: 11, color: '#8c8c8c', marginBottom: 4 }}>{tf('状态')}</div>
            <Space size={4} wrap>
              {(Object.keys(STATUS_META) as PlanStatus[]).map((s) => {
                const m = STATUS_META[s];
                return (
                  <Button key={s} size="small"
                    type={status === s ? 'primary' : 'default'}
                    onClick={() => setStatus(s)}
                    style={status === s ? { background: m.dot, borderColor: m.dot } : undefined}>
                    <span style={{ display: 'inline-block', width: 5, height: 5, borderRadius: '50%', background: status === s ? '#fff' : m.dot, marginRight: 4 }} />
                    {tf(m.label)}
                  </Button>
                );
              })}
            </Space>
            <div style={{ fontSize: 9, color: '#aaa', marginTop: 3 }}>
              {tf('红=重要 黄=修复 绿=完成')}
            </div>
          </div>
          <div>
            <div style={{ fontSize: 11, color: '#8c8c8c', marginBottom: 4 }}>{tf('门禁')}</div>
            <Input value={gate} onChange={(e) => setGate(e.target.value)} placeholder="G0 / G1a / G2" maxLength={12} />
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <div>
            <div style={{ fontSize: 11, color: '#8c8c8c', marginBottom: 3 }}>{tf('验收标准')}</div>
            <Input.TextArea value={acceptance} onChange={(e) => setAcceptance(e.target.value)} rows={4}
              placeholder={tf('量化指标、证据包、通过条件')} />
          </div>
          <div>
            <div style={{ fontSize: 11, color: '#8c8c8c', marginBottom: 3 }}>{tf('详细说明')}</div>
            <Input.TextArea value={detail} onChange={(e) => setDetail(e.target.value)} rows={4}
              placeholder={tf('任务范围、依赖、风险、实现路径')} />
          </div>
        </div>

        <div style={{ fontSize: 9.5, color: '#aaa', borderTop: '1px solid #f0f0f0', paddingTop: 6 }}>
          {tf('状态更新会同步到待办与日历；验收通过请置为完成。')}
        </div>
      </div>
    </Drawer>
  );
}
