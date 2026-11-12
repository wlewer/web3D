/**
 * Web3D Admin - 仪表盘
 *
 * 版面（2026-11-10 用户反馈「红色标注的标题栏太浪费纵向空间，底部列表被挤到首屏外」）：
 * 1. 不再放「仪表盘」大标题 + 各卡片头；第一行直接是「平台巡检状态条」——
 *    红黄绿总状态、未处理问题（高/中/低）、最近巡检时间、近 20 次趋势、立即巡检/巡检中心入口。
 * 2. 统计卡收敛为 4 张紧凑卡，全部取真实接口（原「今日访问 1,893 / +23%」是写死的假数据）。
 * 3. 快捷入口压成一行 chips，去掉带标题的卡片头。
 * 4. 巡检异常问题直出在状态条下方（仅当本次巡检有问题时出现，最多 4 条 + 查看全部）。
 * 5. 最近活动表格用 UnifiedTable 自带工具条承载标题，10 条一屏可见、可横向滚动。
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Badge, Button, Card, Col, Divider, Row, Space, Tag, Tooltip, Typography } from 'antd';
import { axiosInstance } from '@/admin/core/providers';
import { ActivityTimeline } from './components/ActivityTimeline';
import { TechRadarCard } from './components/TechRadarCard';
import WorkCalendarCard from './components/WorkCalendarCard';
import TodoCard from './components/TodoCard';
import RecentModelsCard from './components/RecentModelsCard';
import FeatureLogCard from './components/FeatureLogCard';
import {
  useHealthOverview,
  STATUS_UI,
  SEVERITY_UI,
  type HealthLedgerRow,
  type HealthRun,
} from '@/admin/core/hooks/useHealthOverview';
import { useQuickEntries } from '@/admin/core/hooks/useQuickEntries';
import { recordRouteClick } from '@/admin/core/hooks/quickEntryStore';
import {
  ArrowRightOutlined,
  BoxPlotOutlined,
  ExclamationCircleOutlined,
  PlayCircleOutlined,
  UserOutlined,
  AppstoreOutlined,
  AuditOutlined,
} from '@ant-design/icons';
import { tf } from '@/i18n/dict';

const { Text } = Typography;

const HEALTH_ROUTE = '/admin/settings/platform-health';

const TRIGGER_CN: Record<string, string> = { manual: '手动', auto: '自动', cli: '命令行' };

// ==================== 小组件 ====================

/** 状态条里的小指标：数值在上、标签在下，横向排布不占额外行 */
/** 顶部指标：方框小卡（每个数字一个框，参考设计稿 v2） */
const StripMetric: React.FC<{
  label: string; value: React.ReactNode; color?: string; onClick?: () => void; icon?: React.ReactNode; title?: string;
}> = ({ label, value, color, onClick, icon, title }) => (
  <div
    data-metric
    onClick={onClick}
    title={title}
    style={{
      flex: '1 1 0', minWidth: 0, padding: '4px 8px',
      background: '#fff', border: '1px solid #eef0f3', borderRadius: 8,
      display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
      cursor: onClick ? 'pointer' : 'default',
    }}
  >
    {icon && <span style={{ display: 'inline-flex', fontSize: 14, lineHeight: 1, flex: 'none' }}>{icon}</span>}
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 17, fontWeight: 600, lineHeight: 1.15, color: color || 'inherit', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{value}</div>
      <div style={{ fontSize: 11, color: '#8c8c8c', lineHeight: 1.3, whiteSpace: 'nowrap' }}>{label}</div>
    </div>
  </div>
);

/** 近 N 次巡检状态趋势（最新在右）：一眼看出是在变好还是变坏 */
const TrendDots: React.FC<{ runs: HealthRun[] }> = ({ runs }) => {
  const recent = useMemo(() => [...runs].slice(0, 12).reverse(), [runs]);
  if (recent.length < 2) return null;
  const dot = (s: string) => (s === 'red' ? '#cf1322' : s === 'yellow' ? '#d46b08' : '#389e0d');
  return (
    <Space size={6}>
      <Text type="secondary" style={{ fontSize: 11 }}>{tf('近')} {recent.length} {tf('次')}</Text>
      <Space size={3}>
        {recent.map((r) => (
          <Tooltip
            key={r.id}
            title={`${r.ts} · ${TRIGGER_CN[r.trigger_by] || r.trigger_by} · 耗时 ${r.duration_ms}ms · 问题 ${r.total}（高${r.high}/中${r.medium}/低${r.low}）`}
          >
            <span style={{ display: 'inline-block', width: 9, height: 9, borderRadius: '50%', background: dot(r.status) }} />
          </Tooltip>
        ))}
      </Space>
    </Space>
  );
};

/** 巡检异常时间轴的一行：时间在前、标题在后（不单开时间列），圆点+竖线走时间轴 */
const IssueTimelineRow: React.FC<{
  time: string; color: string; title: string; detail?: string; count?: number; last?: boolean; onClick?: () => void;
}> = ({ time, color, title, detail, count, last, onClick }) => (
  <div onClick={onClick} style={{ position: 'relative', display: 'flex', gap: 8, cursor: onClick ? 'pointer' : 'default', paddingBottom: last ? 0 : 12 }}>
    {/* 时间轴竖线：贯穿本条（含下方间距），到最后一个点截止 */}
    {!last && <span style={{ position: 'absolute', left: 4, top: 13, bottom: 0, width: 1, background: '#dcdcdc' }} />}
    <span style={{ position: 'relative', width: 9, height: 9, borderRadius: '50%', background: color, marginTop: 4, flex: 'none' }} />
    <div style={{ minWidth: 0, flex: 1 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 0 }}>
        <span style={{ fontSize: 11, color: '#8c8c8c', fontVariantNumeric: 'tabular-nums', flex: 'none' }}>{time}</span>
        <Text strong style={{ fontSize: 12.5, flex: 1, minWidth: 0 }} ellipsis={{ tooltip: title }}>{title}</Text>
        {!!count && count > 1 && (
          <Tag style={{ marginInlineEnd: 0, fontSize: 10, lineHeight: '16px' }}>×{count}</Tag>
        )}
      </div>
      {detail && (
        <div
          style={{
            fontSize: 11, color: '#8c8c8c', marginTop: 2,
            display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden',
          }}
          title={detail}
        >
          {detail}
        </div>
      )}
    </div>
  </div>
);

/** 巡检异常卡（右侧）：时间轴，与「最近活动」同一视觉语言 */
const IssueTimelineCard: React.FC<{
  issues: HealthLedgerRow[]; latestCount: number; latestTs?: string; onGo: () => void; cardHeight?: number;
}> = ({ issues, latestCount, latestTs, onGo, cardHeight }) => (
  <Card
    data-block="issues"
    size="small"
    style={{
      // 与左列（雷达 + 最近活动）等高的唯一可靠方式：直接给定高度（内容区 flex 滚动）
      height: cardHeight ? `${cardHeight}px` : '100%',
      display: 'flex', flexDirection: 'column', borderTop: '2px solid #ff4d4f',
    }}
    styles={{ body: { padding: '10px 12px', flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' } }}
  >
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 'none' }}>
      <ExclamationCircleOutlined style={{ color: issues.length ? '#faad14' : '#52c41a' }} />
      <Text strong>{tf('巡检异常')}</Text>
      <Tag color={issues.length ? 'red' : 'green'} style={{ marginInlineEnd: 0 }}>{issues.length}</Tag>
      <Text type="secondary" style={{ fontSize: 11 }} ellipsis>
        {latestTs ? `${tf('本次巡检')} ${latestCount} ${tf('条')} · ${latestTs.slice(5, 16)}` : ''}
      </Text>
      <Button size="small" type="link" style={{ marginLeft: 'auto', padding: 0 }} onClick={onGo}>
        {tf('全部')} <ArrowRightOutlined />
      </Button>
    </div>
    <div className="slim-scroll" style={{ marginTop: 8, overflow: 'auto', flex: '1 1 auto', minHeight: 120, paddingRight: 4 }}>
      {issues.length === 0 ? (
        <div style={{ padding: '28px 0', textAlign: 'center', color: '#8c8c8c', fontSize: 12 }}>
          {tf('当前没有未处理问题')}
        </div>
      ) : issues.map((it, i) => {
        const sev = SEVERITY_UI[it.severity] || SEVERITY_UI.low;
        return (
          <IssueTimelineRow
            key={it.fingerprint}
            time={(it.last_seen || '').slice(5, 16)}
            color={sev.color}
            title={it.kind}
            detail={it.detail || it.subject || it.check_name}
            count={it.occurrences}
            last={i === issues.length - 1}
            onClick={onGo}
          />
        );
      })}
    </div>
  </Card>
);

const Dashboard: React.FC = () => {
  const navigate = useNavigate();
  const {
    runs, latest, latestIssues, openIssues, openSeverity, loading, running, error, runChecks,
  } = useHealthOverview({ pollMs: 60000 });
  // 快捷入口按真实点击量排序（侧边栏菜单点击 + 本卡点击都计数），不足 5 个用默认入口补齐
  // 仪表盘页自身不做「快捷入口」（点了原地不动）；腾出的名额由其他菜单补位
  const { entries: quickEntries } = useQuickEntries(5, ['/admin', '/admin/dashboard']);

  const [modelStats, setModelStats] = useState<any>(null);
  const [userStats, setUserStats] = useState<any>(null);
  const [engineTotal, setEngineTotal] = useState<number | null>(null);
  // 运行时异常（前端+后端）：与巡检台同一真源 GET /system/errors/stats
  const [errStats, setErrStats] = useState<{ open: number; open_errors?: number; open_perf?: number; events: number } | null>(null);

  // 统计卡：三个真实接口并行取；任一失败只影响自己那张卡（不阻断整页）
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const { data } = await axiosInstance.get('/system/errors/stats?hours=24');
        if (alive) setErrStats(data || null);
      } catch { /* 采集不可用不影响仪表盘 */ }
    };
    load();
    const t = setInterval(load, 60000);
    return () => { alive = false; clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let alive = true;
    Promise.allSettled([
      axiosInstance.get('/models/stats'),
      axiosInstance.get('/users/stats'),
      axiosInstance.get('/render-engines', { params: { page: 1, page_size: 1 } }),
    ]).then(([m, u, e]) => {
      if (!alive) return;
      if (m.status === 'fulfilled') setModelStats(m.value.data);
      if (u.status === 'fulfilled') setUserStats(u.value.data);
      if (e.status === 'fulfilled') setEngineTotal(Number(e.value.data?.total ?? 0));
    });
    return () => { alive = false; };
  }, []);

  const statusUi = STATUS_UI[latest?.status ?? 'unknown'];

  // 新版版面尺寸联动（对齐设计稿）：
  //   ④ 巡检异常 高度 = ① 雷达高度；
  //   ⑤ 日历 高度 = 左列总高 − 雷达高 − 12（把巡检异常省下的空间让给日历）；
  //   左右两列因此像素级等高，页面底部不出现空白。
  const leftColRef = useRef<HTMLDivElement>(null);
  const radarRef = useRef<HTMLDivElement>(null);
  const [radarH, setRadarH] = useState(320);
  const [calH, setCalH] = useState(380);
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return undefined;
    const calc = () => {
      const lel = leftColRef.current;
      const rel = radarRef.current;
      if (!lel || !rel) return;
      const rh = rel.offsetHeight;
      const lh = lel.offsetHeight;
      if (rh > 0) setRadarH(Math.round(rh));
      if (rh > 0 && lh > 0) setCalH(Math.max(340, Math.round(lh - rh - 12)));
    };
    const ro = new ResizeObserver(calc);
    if (leftColRef.current) ro.observe(leftColRef.current);
    if (radarRef.current) ro.observe(radarRef.current);
    calc();
    return () => ro.disconnect();
  }, []);

  // 快捷入口候选来自后台菜单树（见 useQuickEntries），这里不再维护静态清单

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* ① 平台状态 + 资源计数 + 常用入口：合并成一张紧凑卡（两行），把纵向空间还给下方内容 */}
      <Card
        size="small"
        styles={{ body: { padding: '8px 14px' } }}
        style={{ borderLeft: `3px solid ${statusUi.color}` }}
      >
        <div style={{ display: 'flex', alignItems: 'stretch', gap: 10, flexWrap: 'wrap', rowGap: 8 }}>
          {/* ① 平台状态块（含最近巡检时间） */}
          <div style={{ flex: 'none', display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 4, paddingRight: 12, borderRight: '1px solid #f0f0f0' }}>
            <Space size={6}>
              <Badge status={statusUi.badge} />
              <Text strong style={{ fontSize: 15 }}>{tf('平台健康')}</Text>
              <Tag color={statusUi.color} style={{ marginInlineEnd: 0 }}>{tf(statusUi.text)}</Tag>
            </Space>
            <Text type="secondary" style={{ fontSize: 11, paddingLeft: 18 }}>
              {loading ? tf('读取中…') : latest ? `${tf('最近巡检')} ${latest.ts.slice(5, 16)}` : tf('暂无巡检记录')}
            </Text>
          </div>

          {/* ② 黄·降级相关信息：5 个方框指标 */}
          <div data-group="health" style={{
            flex: '2 1 400px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 5,
            padding: '6px 10px 8px', borderRadius: 8, background: '#fffaf2', border: '1px solid #ffe9cf',
          }}>
            <span style={{ fontSize: 11, lineHeight: 1, color: '#a06a2c' }}>{tf('黄·降级相关信息')}</span>
            <div style={{ display: 'flex', gap: 8 }}>
              <StripMetric label={tf('未处理')} value={openIssues.length} onClick={() => navigate(HEALTH_ROUTE)} title={tf('未处理问题台账')} />
              <StripMetric label={tf('高危')} value={openSeverity.high} color="#cf1322" />
              <StripMetric label={tf('降级')} value={openSeverity.medium} color="#d46b08" />
              <StripMetric label={tf('提示')} value={openSeverity.low} color="#8c8c8c" />
              <StripMetric
                label={tf('运行时异常')}
                value={errStats?.open_errors ?? errStats?.open ?? 0}
                color={errStats?.open ? '#cf1322' : '#8c8c8c'}
                onClick={() => navigate(`${HEALTH_ROUTE}?tab=frontend`)}
              />
            </div>
          </div>

          {/* ③ 模型、待审、引擎、用户：4 个带图标的方框 */}
          <div data-group="res" style={{
            flex: '2 1 360px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 5,
            padding: '6px 10px 8px', borderRadius: 8, background: '#f6f8ff', border: '1px solid #e0e7ff',
          }}>
            <span style={{ fontSize: 11, lineHeight: 1, color: '#4f5aa8' }}>{tf('模型、待审、引擎、用户')}</span>
            <div style={{ display: 'flex', gap: 8 }}>
              <StripMetric icon={<BoxPlotOutlined style={{ color: '#52c41a' }} />} label={tf('模型')} value={modelStats?.total ?? null}
                onClick={() => navigate('/admin/models')} title={modelStats ? `${tf('已通过')} ${modelStats.approved ?? 0} · ${tf('转换中')} ${modelStats.converting ?? 0}` : ''} />
              <StripMetric icon={<AuditOutlined style={{ color: '#faad14' }} />} label={tf('待审')} value={modelStats?.pending ?? null}
                onClick={() => navigate('/admin/models?status=pending')} title={tf('审核通过后才在官网展示')} />
              <StripMetric icon={<AppstoreOutlined style={{ color: '#1677ff' }} />} label={tf('引擎')} value={engineTotal}
                onClick={() => navigate('/admin/templates')} title={tf('渲染引擎（stable / beta / archived）')} />
              <StripMetric icon={<UserOutlined style={{ color: '#722ed1' }} />} label={tf('用户')} value={userStats?.total ?? null}
                onClick={() => navigate('/admin/users')} title={userStats ? `${tf('管理员')} ${userStats.byRole?.admin ?? 0} · ${tf('启用')} ${userStats.active ?? 0}` : ''} />
            </div>
          </div>

          {/* ④ 右侧：时间 + 趋势 + 操作 */}
          <div style={{ marginLeft: 'auto', flex: 'none', display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'flex-end', gap: 6, paddingLeft: 10, borderLeft: '1px solid #f0f0f0' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Tooltip
                title={latest
                  ? `${tf('最近巡检')} ${latest.ts} · ${tf(TRIGGER_CN[latest.trigger_by] || latest.trigger_by)} · ${tf('耗时')} ${latest.duration_ms}ms`
                  : tf('尚无巡检记录，点「立即巡检」开始')}
              >
                <Text type="secondary" style={{ fontSize: 11, whiteSpace: 'nowrap', cursor: 'help' }}>
                  {loading ? tf('读取中…') : latest ? `${latest.ts.slice(5, 16)} · ${tf(TRIGGER_CN[latest.trigger_by] || latest.trigger_by)}` : tf('暂无巡检')}
                </Text>
              </Tooltip>
              <TrendDots runs={runs} />
            </div>
            <Space size={6}>
              <Tooltip title={tf('执行一次只读巡检并记录结果（不会自动修改任何东西）')}>
                <Button size="small" icon={<PlayCircleOutlined />} loading={running} onClick={() => runChecks()}>
                  {tf('立即巡检')}
                </Button>
              </Tooltip>
              <Button size="small" type="link" style={{ padding: 0 }} onClick={() => navigate(HEALTH_ROUTE)}>
                {tf('巡检中心')} <ArrowRightOutlined />
              </Button>
            </Space>
          </div>
        </div>

        {error && <Text type="danger" style={{ fontSize: 12 }}>{error}</Text>}

        <Divider style={{ margin: '6px 0' }} />

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', rowGap: 6 }}>
          <Tooltip title={tf('按你的真实点击量排序：点得最多的 5 个排在最前')}>
            <Text type="secondary" style={{ fontSize: 12, flex: 'none', cursor: 'help' }}>{tf('常用入口')}</Text>
          </Tooltip>
          {/* 五个入口：独立 div 磁贴，3 + 2 两行铺满（比小按钮更醒目、点击区域更大） */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 8, flex: '1 1 420px', minWidth: 0 }}>
            {quickEntries.map((entry, i) => (
              <Tooltip key={entry.route} title={entry.count > 0 ? `${entry.route} · 已点击 ${entry.count} 次` : entry.route}>
                <div
                  data-quick-entry={entry.route}
                  role="button"
                  tabIndex={0}
                  onClick={() => { recordRouteClick(entry.route); navigate(entry.route); }}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { recordRouteClick(entry.route); navigate(entry.route); } }}
                  style={{
                    gridColumn: i < 3 ? 'span 2' : 'span 3',
                    height: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
                    border: '1px solid #eef0f3', borderRadius: 8, background: '#fafbfc',
                    cursor: 'pointer', fontSize: 13, color: '#262626', minWidth: 0, transition: 'all .15s',
                  }}
                  onMouseEnter={(e) => { e.currentTarget.style.borderColor = '#c7d2fe'; e.currentTarget.style.background = '#f5f7ff'; }}
                  onMouseLeave={(e) => { e.currentTarget.style.borderColor = '#eef0f3'; e.currentTarget.style.background = '#fafbfc'; }}
                >
                  <span style={{ color: entry.color, display: 'inline-flex', fontSize: 16 }}>{entry.icon}</span>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{entry.label}</span>
                </div>
              </Tooltip>
            ))}
          </div>
        </div>
      </Card>

      {/* ④⑤ 设计稿版面：左 = 雷达 + [最近活动 ｜ 最新功能]；右 = [巡检异常(与雷达同高) + 日历] */}
      <Row gutter={[12, 12]} align="stretch">
        <Col xs={24} xl={14}>
          <div ref={leftColRef} style={{ display: 'flex', flexDirection: 'column', gap: 12, height: '100%' }}>
            <div ref={radarRef} style={{ flex: 'none' }}>
              <TechRadarCard />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gridTemplateRows: '380px', gap: 12, flex: 'none' }}>
              <Card
                data-block="activity"
                size="small"
                style={{ height: '100%', minHeight: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column', borderTop: '2px solid #13c2c2' }}
                styles={{ body: { padding: '10px 12px', flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' } }}
              >
                <ActivityTimeline />
              </Card>
              <FeatureLogCard />
            </div>
          </div>
        </Col>
        <Col xs={24} xl={10}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, height: '100%' }}>
            <IssueTimelineCard
              issues={openIssues}
              latestCount={latestIssues.length}
              latestTs={latest?.ts}
              onGo={() => navigate(HEALTH_ROUTE)}
              cardHeight={radarH}
            />
            <WorkCalendarCard cardHeight={calH} />
          </div>
        </Col>
      </Row>

      {/* ⑥⑦ 底部只保留两块：待办事项 ｜ 最近新增模型 */}
      <Row gutter={[12, 12]} align="stretch">
        <Col xs={24} xl={12}><TodoCard /></Col>
        <Col xs={24} xl={12}><RecentModelsCard /></Col>
      </Row>
    </div>
  );
};

export default Dashboard;
