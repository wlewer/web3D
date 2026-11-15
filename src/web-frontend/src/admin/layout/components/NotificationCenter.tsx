/**
 * 顶栏通知中心
 *
 * 把「巡检异常」与「待审核事项」变成可点、可读的通知（替换原先写死的 Badge count={5}）。
 * 数据源（全部真实接口，不造假数字）：
 *   - 巡检未处理问题：GET /system/health/issues/states（new/ongoing，跨多次巡检归并）
 *   - 待审核模型数：GET /models/stats（pending）
 *   - 运行时异常（前端+后端）：GET /system/errors?status=open
 * 颜色语义（一处判定，全局一致）：high=红 / medium=橙 / low=灰；
 * 顶栏铃铛按"最高等级"着色，紧急情况一眼可辨。
 * 已读状态：localStorage 按通知 id 记录（纯前端，刷新/重启后仍保留）；
 * 点条目即已读并跳转到处理页，「全部已读」一键清空未读。
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Badge, Button, Empty, Popover, Space, Tag, Typography } from 'antd';
import { ArrowRightOutlined, BellOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { axiosInstance } from '@/admin/core/providers';
import { useHealthOverview } from '@/admin/core/hooks/useHealthOverview';
import { tf } from '@/i18n/dict';

const { Text } = Typography;

const READ_KEY = 'admin_notify_read_ids';
const HEALTH_ROUTE = '/admin/settings/platform-health';

type NotifyLevel = 'error' | 'warning' | 'processing';
type Sev = 'high' | 'medium' | 'low';
/** 通知归类：紧急（需立刻处理）/ 重要（要跟进）/ 提示（了解即可） */
type NotifyCat = 'urgent' | 'important' | 'info';

interface NotifyItem {
  id: string;
  level: NotifyLevel;
  cat: NotifyCat;
  title: string;
  desc?: string;
  time?: string;
  route: string;
}

const CAT_UI: Record<NotifyCat, { label: string; color: string; order: number }> = {
  urgent: { label: '紧急', color: 'red', order: 0 },
  important: { label: '重要', color: 'orange', order: 1 },
  info: { label: '提示', color: 'default', order: 2 },
};
const sevToCat = (sev: Sev | undefined): NotifyCat => (sev === 'high' ? 'urgent' : sev === 'medium' ? 'important' : 'info');

function loadReadIds(): string[] {
  try {
    const arr = JSON.parse(localStorage.getItem(READ_KEY) || '[]');
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export const NotificationCenter: React.FC = () => {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<number | null>(null);
  const [readIds, setReadIds] = useState<string[]>(loadReadIds);
  // 顶栏常驻：只要台账（未处理问题），不拉最近一次巡检明细，省一次请求
  const { openIssues, loading } = useHealthOverview({ pollMs: 60000, withLatestIssues: false });
  // 运行时异常（前端+后端 + 慢接口 perf）：与巡检台同一真源
  const [runtime, setRuntime] = useState<any[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () => axiosInstance
      .get('/system/errors?status=open&limit=20')
      .then((res) => { if (alive) setRuntime(res.data?.items || []); })
      .catch(() => { /* 采集不可用不影响通知中心 */ });
    load();
    const t = setInterval(load, 60000);
    return () => { alive = false; clearInterval(t); };
  }, [open]);

  // 待审核模型数：挂载时取一次，每次打开面板再刷新（审核完立刻能看到变化）
  useEffect(() => {
    let alive = true;
    axiosInstance
      .get('/models/stats')
      .then((res) => { if (alive) setPending(Number(res.data?.pending ?? 0)); })
      .catch(() => { /* 无权限/接口异常时不显示待审通知 */ });
    return () => { alive = false; };
  }, [open]);

  const items = useMemo<NotifyItem[]>(() => {
    const list: NotifyItem[] = [];
    if (pending && pending > 0) {
      list.push({
        id: `pending-review:${pending}`,
        level: 'processing',
        cat: 'important',
        title: `${pending} 个模型待审核`,
        desc: '审核通过后才会出现在官网模型库',
        route: '/admin/models',
      });
    }
    // 同一类问题常命中多个对象、明细一致 —— 合并成「类型 ×N」，避免一条通知刷满屏
    const grouped = new Map<string, { row: typeof openIssues[number]; count: number }>();
    openIssues.forEach((row) => {
      const key = `${row.kind}|${row.detail || row.subject || ''}`;
      const hit = grouped.get(key);
      if (hit) hit.count += 1;
      else grouped.set(key, { row, count: 1 });
    });
    // 运行时异常：同 kind+页面 合并，按严重度着色（后端 5xx 红、前端异常橙、低等级灰）
    const rt = new Map<string, { row: any; count: number }>();
    // perf（慢请求）单列聚合：性能问题要看得见，但不应与"异常"混在一条里
    const perfRows = runtime.filter((r) => r.kind === 'perf');
    if (perfRows.length) {
      list.push({
        id: `perf:${perfRows.length}`,
        level: 'processing',
        cat: 'info',
        title: `慢请求 ${perfRows.length} 类`,
        desc: `最慢：${perfRows[0].route || '-'}（${String(perfRows[0].message || '').slice(0, 50)}）`,
        time: perfRows[0].last_seen,
        route: `${HEALTH_ROUTE}?tab=frontend`,
      });
    }
    runtime.filter((r) => r.kind !== 'perf').forEach((row) => {
      const key = `${row.kind}|${row.route || ''}`;
      const hit = rt.get(key);
      if (hit) hit.count += 1;
      else rt.set(key, { row, count: 1 });
    });
    Array.from(rt.entries()).slice(0, 6).forEach(([key, { row, count }]) => {
      const sev: Sev = row.severity || 'medium';
      list.push({
        id: `runtime:${key}:${row.count || 1}`,
        level: sev === 'high' ? 'error' : sev === 'medium' ? 'warning' : 'processing',
        cat: sevToCat(sev),
        title: `${row.kind === 'perf' ? '慢请求' : '运行时异常'}${count > 1 ? ` ×${count}` : ''}${row.route ? ` · ${row.route}` : ''}`,
        desc: row.message,
        time: row.last_seen,
        route: `${HEALTH_ROUTE}?tab=frontend`,
      });
    });

    Array.from(grouped.entries()).slice(0, 8).forEach(([key, { row, count }]) => {
      list.push({
        id: `health:${key}`,
        level: row.severity === 'high' ? 'error' : row.severity === 'medium' ? 'warning' : 'processing',
        cat: sevToCat(row.severity),
        title: `${row.kind || row.check_name}${count > 1 ? ` ×${count}` : ''}`,
        desc: [row.scope, row.detail || row.subject].filter(Boolean).join(' · '),
        time: row.last_seen,
        route: HEALTH_ROUTE,
      });
    });
    // 紧急→重要→提示；同级按时间倒序（最新的在上面）
    return list.sort((a, b) => (CAT_UI[a.cat].order - CAT_UI[b.cat].order)
      || String(b.time || '').localeCompare(String(a.time || '')));
  }, [openIssues, pending, runtime]);

  const unread = useMemo(() => items.filter((i) => !readIds.includes(i.id)), [items, readIds]);
  // 铃铛颜色 = 未读里最高等级（紧急一眼可见）
  const catCounts = useMemo(() => ({
    urgent: unread.filter((i) => i.cat === 'urgent').length,
    important: unread.filter((i) => i.cat === 'important').length,
    info: unread.filter((i) => i.cat === 'info').length,
  }), [unread]);
  const bellColor = useMemo(() => {
    if (unread.some((i) => i.cat === 'urgent')) return '#cf1322';
    if (unread.some((i) => i.cat === 'important')) return '#d46b08';
    const rank: Record<string, number> = { error: 3, warning: 2, processing: 1 };
    let top = 'default';
    let best = 0;
    unread.forEach((i) => {
      const r = rank[i.level] || 0;
      if (r > best) { best = r; top = i.level; }
    });
    return top === 'error' ? '#cf1322' : top === 'warning' ? '#d46b08' : top === 'processing' ? '#8c8c8c' : undefined;
  }, [unread]);

  const markRead = useCallback((ids: string[]) => {
    setReadIds((prev) => {
      const next = Array.from(new Set([...prev, ...ids]));
      try { localStorage.setItem(READ_KEY, JSON.stringify(next)); } catch { /* 忽略存储失败 */ }
      return next;
    });
  }, []);

  const go = (item: NotifyItem) => {
    markRead([item.id]);
    setOpen(false);
    navigate(item.route);
  };

  const content = (
    <div style={{ width: 360 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingBottom: 8, borderBottom: '1px solid #f0f0f0' }}>
        <Space size={6}>
          <Text strong>{tf('通知')}</Text>
          {unread.length > 0 && <Tag color="red" style={{ marginInlineEnd: 0 }}>{unread.length} 未读</Tag>}
          {catCounts.urgent > 0 && <Tag color="red" style={{ marginInlineEnd: 0, fontSize: 11 }}>紧急 {catCounts.urgent}</Tag>}
          {catCounts.important > 0 && <Tag color="orange" style={{ marginInlineEnd: 0, fontSize: 11 }}>重要 {catCounts.important}</Tag>}
          {catCounts.info > 0 && <Tag style={{ marginInlineEnd: 0, fontSize: 11 }}>提示 {catCounts.info}</Tag>}
        </Space>
        <Button type="link" size="small" disabled={unread.length === 0} onClick={() => markRead(items.map((i) => i.id))}>
          全部已读
        </Button>
      </div>

      <div style={{ maxHeight: 340, overflow: 'auto' }}>
        {items.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={loading ? '加载中…' : '暂无通知（巡检无异常、无待审模型）'}
            style={{ padding: '20px 0', fontSize: 12 }}
          />
        ) : (['urgent', 'important', 'info'] as NotifyCat[]).map((cat) => {
          const rows = items.filter((i) => i.cat === cat);
          if (!rows.length) return null;
          const ui = CAT_UI[cat];
          return (
            <div key={cat}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '7px 6px 3px' }}>
                <Tag color={ui.color} style={{ marginInlineEnd: 0, fontSize: 11 }}>{tf(ui.label)}</Tag>
                <Text type="secondary" style={{ fontSize: 11 }}>{rows.length}</Text>
              </div>
              {rows.map((item) => {
                const isUnread = !readIds.includes(item.id);
                return (
                  <div
                    key={item.id}
                    onClick={() => go(item)}
                    onMouseEnter={(e) => { e.currentTarget.style.background = '#fafafa'; }}
                    onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                    style={{ display: 'flex', gap: 10, padding: '8px 6px', borderBottom: '1px solid #f5f5f5', cursor: 'pointer', alignItems: 'flex-start' }}
                  >
                    <span style={{ marginTop: 6, flex: 'none' }}>
                      <Badge status={item.level as 'default' | 'error' | 'warning' | 'processing' | 'success'} />
                    </span>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 13, fontWeight: isUnread ? 600 : 400, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {item.title}
                      </div>
                      {item.desc && (
                        <div style={{ fontSize: 12, color: '#8c8c8c', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={item.desc}>
                          {item.desc}
                        </div>
                      )}
                      {item.time && <div style={{ fontSize: 11, color: '#bfbfbf' }}>{String(item.time).slice(5, 16).replace('T', ' ')}</div>}
                    </div>
                    {isUnread && <span style={{ width: 6, height: 6, borderRadius: 3, background: '#ff4d4f', marginTop: 7, flex: 'none' }} />}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>

      <div style={{ paddingTop: 8, textAlign: 'center' }}>
        <Button type="link" size="small" onClick={() => { setOpen(false); navigate(HEALTH_ROUTE); }}>
          打开巡检中心 <ArrowRightOutlined />
        </Button>
      </div>
    </div>
  );

  return (
    <Popover
      content={content}
      trigger="click"
      placement="bottomRight"
      arrow={false}
      open={open}
      onOpenChange={setOpen}
    >
      <Badge count={unread.length} size="small" offset={[-2, 2]} color={bellColor}>
        <Button type="text" icon={<BellOutlined style={bellColor ? { color: bellColor } : undefined} />} aria-label={tf('通知')} />
      </Badge>
    </Popover>
  );
};

export default NotificationCenter;
