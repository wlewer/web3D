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

import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Badge, Button, Card, Col, Row, Space, Tag, Tooltip, Typography } from 'antd';
import { axiosInstance } from '@/admin/core/providers';
import { ActivityTimeline } from './components/ActivityTimeline';
import { TechRadarCard } from './components/TechRadarCard';
import {
  useHealthOverview,
  STATUS_UI,
  SEVERITY_UI,
  type HealthLedgerRow,
  type HealthRun,
} from '@/admin/core/hooks/useHealthOverview';
import { useQuickEntries } from '@/admin/core/hooks/useQuickEntries';
import { useLanguage } from '@/i18n';
import { formatNumber } from '@/i18n/datetime';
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
const StripMetric: React.FC<{ label: string; value: React.ReactNode; color?: string; onClick?: () => void }> = ({
  label, value, color, onClick,
}) => (
  <div onClick={onClick} style={{ textAlign: 'center', minWidth: 52, cursor: onClick ? 'pointer' : 'default' }}>
    <div style={{ fontSize: 18, fontWeight: 600, lineHeight: 1.2, color: color || 'inherit' }}>{value}</div>
    <div style={{ fontSize: 11, color: '#8c8c8c', lineHeight: 1.4 }}>{label}</div>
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
  issues: HealthLedgerRow[]; latestCount: number; latestTs?: string; onGo: () => void;
}> = ({ issues, latestCount, latestTs, onGo }) => (
  <Card
    size="small"
    styles={{ body: { padding: '10px 12px' } }}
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
    <div className="slim-scroll" style={{ marginTop: 8, overflow: 'auto', maxHeight: 480, paddingRight: 4 }}>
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

/** 统计卡（紧凑版：图标 + 标题 + 数值 + 一行副文案） */
const StatCard: React.FC<{
  label: string; value?: number | null; icon: React.ReactNode; color: string; hint?: string; onClick?: () => void; lang?: string;
}> = ({ label, value, icon, color, hint, onClick, lang = 'zh-CN' }) => (
  <Card
    hoverable={!!onClick}
    onClick={onClick}
    styles={{ body: { padding: '12px 16px' } }}
    style={{ cursor: onClick ? 'pointer' : 'default' }}
  >
    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
      <span style={{ color, fontSize: 20, lineHeight: 1 }}>{icon}</span>
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 12, color: '#8c8c8c' }}>{label}</div>
        <div style={{ fontSize: 22, fontWeight: 600, lineHeight: 1.25 }}>
          {value === null || value === undefined
            ? <Text type="secondary" style={{ fontSize: 16 }}>—</Text>
            : formatNumber(value, lang)}
        </div>
      </div>
    </div>
    {hint && (
      <div style={{ fontSize: 11, color: '#bfbfbf', marginTop: 4, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {hint}
      </div>
    )}
  </Card>
);

// ==================== 页面 ====================

const Dashboard: React.FC = () => {
  const navigate = useNavigate();
  const {
    runs, latest, latestIssues, openIssues, openSeverity, loading, running, error, runChecks,
  } = useHealthOverview({ pollMs: 60000 });
  // 快捷入口按真实点击量排序（侧边栏菜单点击 + 本卡点击都计数），不足 5 个用默认入口补齐
  const { entries: quickEntries } = useQuickEntries(5);
  const { language } = useLanguage();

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

  // 快捷入口候选来自后台菜单树（见 useQuickEntries），这里不再维护静态清单

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* ① 平台巡检状态条：取代原来的「仪表盘」大标题，标题不再白占一行 */}
      <Card
        size="small"
        styles={{ body: { padding: '10px 16px' } }}
        style={{ borderLeft: `3px solid ${statusUi.color}` }}
      >
        {/* ★ 窄屏（≤992px 自动收侧栏后仍可能挤）允许换行：手机端不裁切指标 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap', rowGap: 10 }}>
          <Space size={8} style={{ flex: 'none' }}>
            <Badge status={statusUi.badge} />
            <Text strong style={{ fontSize: 15 }}>{tf('平台健康')}</Text>
            <Tag color={statusUi.color} style={{ marginInlineEnd: 0 }}>{tf(statusUi.text)}</Tag>
          </Space>

          {/* 中间信息可收缩（窄屏时只截断说明文字，不把按钮挤到第二行） */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 16, flex: '1 1 auto', minWidth: 0, flexWrap: 'wrap', rowGap: 8 }}>
            <Space size={20} align="center" style={{ maxWidth: '100%' }} wrap>
              <StripMetric label={tf('未处理')} value={openIssues.length} onClick={() => navigate(HEALTH_ROUTE)} />
              <StripMetric label={tf('高危')} value={openSeverity.high} color="#cf1322" />
              <StripMetric label={tf('降级')} value={openSeverity.medium} color="#d46b08" />
              <StripMetric label={tf('提示')} value={openSeverity.low} color="#8c8c8c" />
              <StripMetric
                label={tf('运行时异常')}
                value={errStats?.open_errors ?? errStats?.open ?? 0}
                color={errStats?.open ? '#cf1322' : '#8c8c8c'}
                onClick={() => navigate(`${HEALTH_ROUTE}?tab=frontend`)}
              />
            </Space>

            {/* 注意：antd Typography 的 ellipsis 依赖 JS 测量，在 flex + RTL 下会把长文本撑成重复行；
                改用纯 CSS 单行省略，RTL 下同样生效 */}
            <Text
              type="secondary"
              style={{
                fontSize: 12, flex: '1 1 auto', minWidth: 0, display: 'block',
                overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
              }}
            >
              {loading
                ? '巡检数据读取中…'
                : latest
                ? `${tf('最近巡检')} ${latest.ts} · ${tf(TRIGGER_CN[latest.trigger_by] || latest.trigger_by)} · ${tf('耗时')} ${latest.duration_ms}ms`
                : tf('尚无巡检记录，点「立即巡检」开始')}
            </Text>

            <span style={{ flex: 'none' }}><TrendDots runs={runs} /></span>
          </div>

          {error && <Text type="danger" style={{ fontSize: 12, flex: 'none' }}>{error}</Text>}

          <Space size={8} style={{ flex: 'none' }} wrap>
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
      </Card>

      {/* ② 统计卡：4 张紧凑卡，全部真实数据 */}
      <Row gutter={[12, 12]}>
        <Col xs={12} xl={6}>
          <StatCard
            label={tf('模型总数')}
            value={modelStats?.total ?? null}
            icon={<BoxPlotOutlined />}
            color="#52c41a"
            hint={modelStats ? `${tf('已通过')} ${modelStats.approved ?? 0} · ${tf('转换中')} ${modelStats.converting ?? 0}` : '读取中…'}
            onClick={() => navigate('/admin/models')}
            lang={language}
          />
        </Col>
        <Col xs={12} xl={6}>
          <StatCard
            label={tf('待审核模型')}
            value={modelStats?.pending ?? null}
            icon={<AuditOutlined />}
            color="#faad14"
            hint={modelStats?.pending ? tf('审核通过后才会在官网展示') : tf('暂无待审模型')}
            onClick={() => navigate('/admin/models?status=pending')}
            lang={language}
          />
        </Col>
        <Col xs={12} xl={6}>
          <StatCard
            label={tf('引擎版本')}
            value={engineTotal}
            icon={<AppstoreOutlined />}
            color="#1677ff"
            hint={tf('渲染引擎（stable / beta / archived）')}
            onClick={() => navigate('/admin/templates')}
            lang={language}
          />
        </Col>
        <Col xs={12} xl={6}>
          <StatCard
            label={tf('用户总数')}
            value={userStats?.total ?? null}
            icon={<UserOutlined />}
            color="#722ed1"
            hint={userStats ? `${tf('管理员')} ${userStats.byRole?.admin ?? 0} · ${tf('启用')} ${userStats.active ?? 0}` : tf('读取中…')}
            lang={language}
          />
        </Col>
      </Row>

      {/* ③ 快捷入口：按点击量取前 5（不足 5 个用默认入口补齐），不再单开带标题的卡片头 */}
      <Card size="small" styles={{ body: { padding: '8px 12px' } }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Tooltip title={tf('按你的真实点击量排序：点得最多的 5 个排在最前')}>
            <Text type="secondary" style={{ fontSize: 12, flex: 'none', cursor: 'help' }}>{tf('常用入口')}</Text>
          </Tooltip>
          <div style={{ display: 'flex', gap: 8, flex: 1, flexWrap: 'wrap' }}>
            {quickEntries.map((entry) => (
              <Tooltip key={entry.route} title={entry.count > 0 ? `${entry.route} · 已点击 ${entry.count} 次` : entry.route}>
                <Button
                  size="small"
                  onClick={() => { recordRouteClick(entry.route); navigate(entry.route); }}
                  style={{ flex: 1, minWidth: 118, height: 34, justifyContent: 'center', gap: 6 }}
                >
                  <span style={{ color: entry.color, display: 'inline-flex' }}>{entry.icon}</span>
                  {entry.label}
                </Button>
              </Tooltip>
            ))}
          </div>
        </div>
      </Card>

      {/* ④⑤ 左右两栏：左=开源技术雷达(6格) + 最近活动；右=巡检异常(时间轴，独立滚动)
          不再让左卡被拉齐到右卡高度 —— 那样左卡底部会留一大片空白，把「最近活动」顶出首屏 */}
      <Row gutter={[12, 12]} align="top">
        <Col xs={24} xl={14}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <TechRadarCard />
            <Card size="small" styles={{ body: { padding: '8px 12px 10px' } }}>
              <ActivityTimeline />
            </Card>
          </div>
        </Col>

        <Col xs={24} xl={10}>
          <IssueTimelineCard
            issues={openIssues}
            latestCount={latestIssues.length}
            latestTs={latest?.ts}
            onGo={() => navigate(HEALTH_ROUTE)}
          />
        </Col>
      </Row>
    </div>
  );
};

export default Dashboard;
