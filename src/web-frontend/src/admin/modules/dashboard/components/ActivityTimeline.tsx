/**
 * ActivityTimeline —— 仪表盘「最近活动」：按天页签 + 时间线（替代宽表格）
 * ------------------------------------------------------------------
 * 用户反馈（2026-11-12）：
 *  ① 表格列太浪费空间、副标题+空白占位难看 → 改成时间线（彩色节点 + 时间 + 一句话）；
 *  ② 加页签，每个页签显示**当天的数量**（不是累计总数），随时点开看某一天；
 *  ③ 参考设计稿的"细滚动条"滑动效果。
 *
 * 数据：/audit-logs/recent（近 7 天明细）+ /audit-logs/daily-counts（按天计数，SQL 聚合，
 * 不用"最近 N 条"估算，避免页签数字撒谎）。
 */
import React from 'react';
import { Button, Tabs, Tag, Typography } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { axiosInstance } from '@/admin/core/providers';
import dayjs from 'dayjs';
import { tf } from '@/i18n/dict';

const { Text } = Typography;

interface AuditLogItem {
  id: number;
  username?: string;
  action: string;
  target_type: string;
  target_id?: string;
  target_name?: string;
  status?: string;
  created_at?: string;
}

const ACTION_TEXT: Record<string, string> = {
  upload: '上传了新模型',
  approve: '审核通过',
  reject: '审核驳回',
  update: '更新了模型',
  delete: '删除了模型',
  review: '审核模型',
  publish: '发布到官网',
};

/** 节点颜色：写/删=红、审核=绿、发布=蓝、执行=紫、其他=灰 */
const dotColor = (action: string): string => {
  if (action.includes('delete') || action.includes('reject')) return '#ff4d4f';
  if (action.includes('approve')) return '#52c41a';
  if (action.includes('publish')) return '#1677ff';
  if (action.includes('exec')) return '#722ed1';
  if (action.includes('upload') || action.includes('update')) return '#faad14';
  return '#bfbfbf';
};

const STATUS_TAG: Record<string, { color: string; text: string }> = {
  pending: { color: 'gold', text: '待审核' },
  approved: { color: 'green', text: '已通过' },
  rejected: { color: 'red', text: '已驳回' },
  published: { color: 'blue', text: '已发布' },
};

/** 库里是 UTC 字符串（无时区后缀），按 UTC 解析再转本地，避免"今天/昨天"差 8 小时 */
const toLocal = (ts?: string) => {
  if (!ts) return null;
  const iso = ts.includes('T') ? ts : ts.replace(' ', 'T');
  const d = new Date(iso.endsWith('Z') ? iso : `${iso}Z`);   // 按 UTC 解析，dayjs(Date) 自动转本地
  return Number.isNaN(d.getTime()) ? null : dayjs(d);
};
const dayKey = (ts?: string) => {
  const d = toLocal(ts);
  return d ? d.format('YYYY-MM-DD') : '';
};
const dayLabel = (key: string) => {
  const today = dayjs().format('YYYY-MM-DD');
  const yesterday = dayjs().subtract(1, 'day').format('YYYY-MM-DD');
  if (key === today) return tf('今天');
  if (key === yesterday) return tf('昨天');
  return dayjs(key).format('MM-DD');
};

export const ActivityTimeline: React.FC = () => {
  const navigate = useNavigate();
  const [items, setItems] = React.useState<AuditLogItem[]>([]);
  const [counts, setCounts] = React.useState<{ day: string; count: number }[]>([]);
  const [day, setDay] = React.useState('');
  const [loading, setLoading] = React.useState(false);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const [recent, daily] = await Promise.allSettled([
        axiosInstance.get('/audit-logs/recent', { params: { limit: 100, days: 7 } }),
        axiosInstance.get('/audit-logs/daily-counts', {
          // 传本地时差（UTC+8 → +480），后端按本地日聚合
          params: { days: 7, tz_offset_minutes: -new Date().getTimezoneOffset() },
        }),
      ]);
      if (recent.status === 'fulfilled') setItems((recent.value.data as AuditLogItem[]) || []);
      const c = daily.status === 'fulfilled' ? ((daily.value.data as { day: string; count: number }[]) || []) : [];
      const today = dayjs().format('YYYY-MM-DD');
      const merged = c.length ? c : [];
      if (!merged.some((x) => x.day === today)) merged.unshift({ day: today, count: 0 });
      setCounts(merged);
      setDay((cur) => (cur && merged.some((x) => x.day === cur) ? cur : merged[0]?.day || today));
    } finally { setLoading(false); }
  }, []);

  React.useEffect(() => { void load(); }, [load]);

  const list = React.useMemo(
    () => items.filter((it) => dayKey(it.created_at) === day),
    [items, day],
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flex: 'none' }}>
        <Text strong>{tf('最近活动')}</Text>
        <Button
          size="small" type="text" icon={<ReloadOutlined />} loading={loading}
          onClick={() => void load()} aria-label={tf('刷新最近活动')} style={{ marginLeft: 'auto' }}
        />
        <Text type="secondary" style={{ fontSize: 11 }}>{tf('近 7 天')}</Text>
      </div>

      <Tabs
        size="small"
        activeKey={day}
        onChange={setDay}
        items={counts.map((c) => ({
          key: c.day,
          label: (
            <span>
              {dayLabel(c.day)}
              <Text type="secondary" style={{ fontSize: 11, marginInlineStart: 4 }}>{c.count}</Text>
            </span>
          ),
        }))}
        tabBarStyle={{ marginBottom: 8 }}
      />

      {list.length === 0 ? (
        <div style={{ padding: '28px 0', textAlign: 'center', color: '#8c8c8c', fontSize: 12 }}>
          {tf('这一天没有系统操作记录')}
        </div>
      ) : (
        <div className="slim-scroll" style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', paddingRight: 4 }}>
          <div style={{ position: 'relative', paddingLeft: 18 }}>
            {/* 时间线竖线 */}
            <span style={{ position: 'absolute', left: 4, top: 6, bottom: 6, width: 2, background: '#f0f0f0', borderRadius: 1 }} />
            {list.map((it) => {
              const st = STATUS_TAG[it.status || ''];
              return (
                <div key={it.id} data-activity-row style={{ position: 'relative', paddingBottom: 8 }}>
                  <span style={{
                    position: 'absolute', left: -18, top: 5, width: 8, height: 8,
                    borderRadius: '50%', background: dotColor(it.action),
                  }} />
                  {/* 时间与标题同一栏（不再单占一行） */}
                  <div style={{ fontSize: 12.5, color: '#262626', lineHeight: '20px', display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0 }}>
                    <span data-activity-time style={{ fontSize: 11, color: '#bfbfbf', flex: 'none', fontVariantNumeric: 'tabular-nums' }}>
                      {toLocal(it.created_at)?.format('HH:mm') || ''}
                    </span>
                    <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    <b>{it.username || tf('系统')}</b>{' '}
                    {tf(ACTION_TEXT[it.action] || it.action)}{' '}
                    {it.target_name && (
                      it.target_type === 'model' && it.target_id ? (
                        <a onClick={() => navigate(`/admin/models?highlight=${it.target_id}`)}>{it.target_name}</a>
                      ) : (
                        <span>{it.target_name}</span>
                      )
                    )}
                    </span>
                    {st && <Tag color={st.color} style={{ marginInlineStart: 6, marginInlineEnd: 0, fontSize: 10, flex: 'none' }}>{tf(st.text)}</Tag>}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

export default ActivityTimeline;
