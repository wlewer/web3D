/**
 * TechRadarCard —— 开源技术雷达（GitHub 3D/4D 前沿 + 咱们依赖库版本）
 * ------------------------------------------------------------------
 * 数据来自后端 /system/tech-radar（真实 GitHub API，抓取结果落 SQLite）：
 *   · 图片转 3D / 视频转 3D / 4D / 高斯泼溅 / 神经渲染：按星标排序，主流方向门槛 ≥1 万★；
 *     视频/4D 属早期方向，星标普遍偏低 → 后端按全量取并在这里明确标注（不假装有 1 万星）；
 *   · 咱们依赖库：作者、最新 release、与本地版本是否落后（"有更新"）。
 * 点击任意条目直达 GitHub（target=_blank）。抓不到/限流时**如实显示原因**，不拿假数据凑数。
 */
import React from 'react';
import { App as AntApp, Button, Card, Empty, Spin, Tabs, Tag, Tooltip, Typography } from 'antd';
import { ForkOutlined, GithubOutlined, LeftOutlined, ReloadOutlined, RightOutlined, StarFilled, SyncOutlined } from '@ant-design/icons';
import { axiosInstance } from '@/admin/core/providers';
import dayjs from 'dayjs';
import { tf } from '@/i18n/dict';

const { Text } = Typography;

interface RadarItem {
  repo_full_name: string;
  owner: string;
  owner_avatar: string;
  description: string;
  stars: number;
  forks: number;
  language?: string;
  topics?: string[];
  html_url: string;
  homepage?: string;
  license?: string;
  pushed_at?: string;
  latest_release?: string;
  release_url?: string;
  is_dependency: boolean;
  is_fork?: boolean;
  local_version?: string;
  has_update?: boolean;
  stars_history?: [string, number][];   // 最近 12 次快照（旧→新）
  history_count?: number;
}
interface Category { key: string; label: string }
interface Detail { ok: number; skipped: boolean; error?: string; min_stars?: number }
interface RateBucket { limit: number; remaining: number; reset: number }
interface Stats {
  total: number;
  counts?: Record<string, number>;
  categories: Category[];
  details?: Record<string, Detail>;
  last_refresh_at?: string | null;
  last_error?: string;
  rate_limited?: boolean;
  last_rate_limited?: boolean;
  rate_limited_until?: string;
  next_refresh_at?: string;
  cooldown_until?: string;
  refresh_days?: number;
  manual_cooldown_min?: number;
  quota?: { ok?: boolean; search?: RateBucket; core?: RateBucket; at?: string; error?: string };
  min_stars?: number;
  has_token?: boolean;
}

const fmtStars = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));
const formatNum = (n: number) => Number(n || 0).toLocaleString('en-US');

/** 每页 6 条 = 仪表盘卡片两行高度，翻页不改变卡片高度 */
const PAGE_SIZE = 6;

export const TechRadarCard: React.FC = () => {
  const { message } = AntApp.useApp();
  const [items, setItems] = React.useState<RadarItem[]>([]);
  const [stats, setStats] = React.useState<Stats | null>(null);
  const [tab, setTab] = React.useState('');
  const [page, setPage] = React.useState(1);
  const [loading, setLoading] = React.useState(false);
  const [refreshing, setRefreshing] = React.useState(false);

  const load = React.useCallback(async (category = tab) => {
    setLoading(true);
    try {
      const { data } = await axiosInstance.get('/system/tech-radar', {
        params: { category, limit: 60 },
      });
      setItems(data?.items || []);
      setStats(data?.stats || null);
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [tab]);

  React.useEffect(() => {
    // 仅在切换分类时回到第 1 页；普通重取（刷新/重复请求）不得打断用户正在看的页
    setPage(1);
    void load(tab); /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [tab]);

  const refresh = async () => {
    setRefreshing(true);
    try {
      const { data } = await axiosInstance.post('/system/tech-radar/refresh', null, { params: { force: true }, timeout: 120000 });
      // 后端会因「限流退避 / 手动冷却 / 3 天缓存」跳过抓取，这里如实告知，不假装已刷新
      if (data?.skipped) {
        message.info(data.hint || tf('暂不刷新（冷却中）'));
      } else if (data?.ok) {
        message.success(`${tf('已刷新')}${data?.counts?.total != null ? ` · ${tf('共')} ${data.counts.total} ${tf('个仓库')}` : ''}`);
      } else {
        message.warning(data?.errors?.[0] || tf('抓取失败'));
      }
      await load(tab);
    } finally { setRefreshing(false); }
  };

  const cat = stats?.categories || [];
  const detail = tab ? stats?.details?.[tab] : undefined;
  // 每页 6 条（2 列 × 3 行），避免卡片随条目数变高；用左右按钮翻页看其余仓库
  const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const safePage = Math.min(page, pages);
  // 数据变少（刷新后条数下降）时把页码收回有效范围
  React.useEffect(() => {
    if (page > pages) setPage(pages);
  }, [page, pages]);
  const shown = items.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);
  const lastAt = stats?.last_refresh_at ? dayjs(stats.last_refresh_at).fromNow() : '尚未抓取';
  const now = dayjs();
  // 限流退避 / 手动冷却：两者任一未过期就不该再打 GitHub（后端也会拦）
  const backoffUntil = stats?.rate_limited_until && dayjs(stats.rate_limited_until).isAfter(now)
    ? stats.rate_limited_until : '';
  const cooldownUntil = stats?.cooldown_until && dayjs(stats.cooldown_until).isAfter(now)
    ? stats.cooldown_until : '';
  const blocked = !!backoffUntil || !!cooldownUntil;
  const refreshTip = backoffUntil
    ? `${tf('GitHub 限流，暂停抓取至')} ${dayjs(backoffUntil).format('MM-DD HH:mm')}`
    : cooldownUntil
      ? `${tf('手动刷新')} ${stats?.manual_cooldown_min ?? 30} ${tf('分钟内仅一次，下次可刷')} ${dayjs(cooldownUntil).format('MM-DD HH:mm')}`
      : `${tf('从 GitHub 重新抓取；默认每')} ${stats?.refresh_days ?? 3} ${tf('天自动刷新一次，手动刷新有冷却')}`;

  const emptyHint = () => {
    if (detail?.skipped) return '配额不足/限流，本次未抓取；到点后会自动补抓，不必手动刷';
    if (detail?.error) return `抓取失败：${detail.error}`;
    if (tab && detail && (detail.min_stars ?? 10000) === 0) return '已按星标排序展示（该方向星标普遍偏低，暂无热门仓库）';
    return '暂无 ≥1 万★ 的仓库';
  };

  const itemNode = (it: RadarItem) => (
    <a
      key={it.repo_full_name}
      href={it.html_url}
      target="_blank"
      rel="noreferrer"
      style={{
        display: 'block', border: '1px solid #f0f0f0', borderRadius: 8, padding: '6px 8px',
        color: 'inherit', background: '#fff', transition: 'border-color .15s',
      }}
      onMouseEnter={(e) => { e.currentTarget.style.borderColor = '#c7d2fe'; }}
      onMouseLeave={(e) => { e.currentTarget.style.borderColor = '#f0f0f0'; }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
        {it.owner_avatar
          ? <img src={it.owner_avatar} alt="" width={18} height={18} style={{ borderRadius: 4, flex: 'none' }} />
          : <GithubOutlined style={{ color: '#8c8c8c' }} />}
        <Text strong style={{ fontSize: 12.5, flex: 1, minWidth: 0 }} ellipsis={{ tooltip: it.repo_full_name }}>
          {it.repo_full_name}
        </Text>
        <Tooltip title={`fork ${formatNum(it.forks)}`}>
          <span data-fork-count style={{ flex: 'none', fontSize: 11, color: '#8c8c8c', display: 'inline-flex', alignItems: 'center', gap: 2 }}>
            <ForkOutlined /> {fmtStars(it.forks || 0)}
          </span>
        </Tooltip>
        <Tag color="gold" style={{ marginInlineEnd: 0, fontSize: 11 }}>
          <StarFilled /> {fmtStars(it.stars)}
        </Tag>
      </div>
      <div style={{
        fontSize: 11.5, color: '#8c8c8c', marginTop: 2, display: '-webkit-box',
        WebkitLineClamp: 1, WebkitBoxOrient: 'vertical', overflow: 'hidden', minHeight: 18,
      }}>
        {it.description || '（无描述）'}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4, flexWrap: 'wrap', fontSize: 11, color: '#bfbfbf' }}>
        <span>{it.pushed_at ? `${tf('更新于')} ${dayjs(it.pushed_at).format('MM-DD')}` : ''}</span>
        {it.language && <span>· {it.language}</span>}
        {it.is_dependency && (
          <Tag color="blue" style={{ marginInlineEnd: 0, fontSize: 10 }}>
            {tf('依赖')} {it.local_version ? `本地 ${it.local_version}` : ''}
            {it.latest_release ? ` · 上游 ${it.latest_release}` : ''}
          </Tag>
        )}
        {it.has_update && <Tag color="red" style={{ marginInlineEnd: 0, fontSize: 10 }}>{tf('有更新')}</Tag>}
        {it.is_fork && <Tag style={{ marginInlineEnd: 0, fontSize: 10 }}>fork</Tag>}
        {/* ★ 2026-11-22 星标趋势：历史快照累加后（≥2 次）画迷你折线；不足 2 次如实标次数 */}
        {it.stars_history && it.stars_history.length >= 2 && (() => {
          const pts = it.stars_history.slice(-12);
          const vals = pts.map((p) => p[1]);
          const min = Math.min(...vals), max = Math.max(...vals);
          const W = 64, H = 15;
          const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${(i / (pts.length - 1)) * W},${H - ((p[1] - min) / (max - min || 1)) * H}`).join(' ');
          const delta = vals[vals.length - 1] - vals[0];
          return (
            <Tooltip title={`${tf('历史')} ${it.history_count} ${tf('次')} · ${pts[0][0]} → ${pts[pts.length - 1][0]}`}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, flex: 'none' }}>
                <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
                  <path d={d} fill="none" stroke={delta >= 0 ? '#52c41a' : '#ff4d4f'} strokeWidth="1.2" strokeLinejoin="round" />
                </svg>
                <span style={{ color: delta >= 0 ? '#52c41a' : '#ff4d4f', fontSize: 10 }}>{delta >= 0 ? '+' : ''}{delta}</span>
              </span>
            </Tooltip>
          );
        })()}
        {it.history_count != null && it.history_count > 0 && (!it.stars_history || it.stars_history.length < 2) && (
          <Tooltip title={tf('每次抓取累加一条历史，满 2 次后显示星标趋势')}>
            <span style={{ flex: 'none', fontSize: 10, color: '#d9d9d9' }}>{tf('历史')} {it.history_count} {tf('次')}</span>
          </Tooltip>
        )}
        {/* "把地址赋予上"：直接可复制仓库地址，不打断跳转 */}
        <span
          role="button"
          tabIndex={0}
          title={it.html_url}
          onClick={(e) => {
            e.preventDefault(); e.stopPropagation();
            navigator.clipboard?.writeText(it.html_url);
          }}
          style={{ marginLeft: 'auto', color: '#8c8c8c', cursor: 'pointer' }}
        >
          ⧉ {tf('复制地址')}
        </span>
      </div>
    </a>
  );

  return (
    <Card
      data-block="radar"
      size="small"
      style={{ borderTop: '2px solid #6366f1' }}
      styles={{ body: { padding: '6px 12px 12px' } }}
      title={(
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <GithubOutlined style={{ fontSize: 16 }} />
          <span>{tf('开源技术雷达')}</span>
          <Tag color="purple" style={{ marginInlineEnd: 0 }}>3D / 4D</Tag>
        </div>
      )}
      extra={(
        <Tooltip title={refreshTip}>
          <Button size="small" disabled={blocked} icon={refreshing ? <SyncOutlined spin /> : <ReloadOutlined />} loading={refreshing} onClick={refresh}>
            {tf('刷新')}
          </Button>
        </Tooltip>
      )}
    >
      {/* 抓取节奏单独一行，避免标题栏被挤爆（窄屏卡片里文字会被裁掉） */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 11, color: '#8c8c8c', marginBottom: 2 }}>
        <span>
          {stats
            ? `${tf('每')} ${stats.refresh_days ?? 3} ${tf('天刷新')} · ${tf('上次')} ${lastAt} · ${tf('共')} ${stats.total} ${tf('个仓库')}`
            : tf('加载中…')}
        </span>
        {backoffUntil && (
          <Tag color="red" style={{ marginInlineEnd: 0 }}>{tf('配额不足/限流，暂停至')} {dayjs(backoffUntil).format('MM-DD HH:mm')}</Tag>
        )}
        {!backoffUntil && stats?.next_refresh_at && dayjs(stats.next_refresh_at).isAfter(now) && (
          <Tooltip title={tf('到点后打开仪表盘会自动抓取一次，无需手动刷新')}>
            <Tag color="blue" style={{ marginInlineEnd: 0 }}>{tf('下次自动抓取')} {dayjs(stats.next_refresh_at).format('MM-DD HH:mm')}</Tag>
          </Tooltip>
        )}
        {/* 配额透明度：抓取前先预检 /rate_limit，剩余不够就等到 reset，不会硬闯 403 */}
        {stats?.quota?.ok && stats.quota.search && (
          <Tooltip title={`GitHub 配额（预检 ${stats.quota.at || '—'}）· 搜索 ${stats.quota.search.remaining}/${stats.quota.search.limit} · core ${stats.quota.core?.remaining ?? '—'}/${stats.quota.core?.limit ?? '—'}`}>
            <Text type="secondary" style={{ fontSize: 11, cursor: 'help' }}>
              {tf('配额')} {stats.quota.search.remaining}/{stats.quota.search.limit}
            </Text>
          </Tooltip>
        )}
      </div>
      <Tabs
        size="small"
        activeKey={tab}
        onChange={(k) => setTab(k)}
        items={[{
          key: '',
          label: <span>{tf('全部')} <Text type="secondary" style={{ fontSize: 11 }}>{stats?.total ?? 0}</Text></span>,
        }, ...cat.map((c) => ({
          key: c.key,
          label: (
            <span>
              {tf(c.label)}
              <Text type="secondary" style={{ fontSize: 11, marginInlineStart: 4 }}>
                {stats?.counts?.[c.key] ?? 0}
              </Text>
            </span>
          ),
        }))]}
      />

      {detail?.skipped && items.length > 0 && (
        <div style={{ fontSize: 11, color: '#d46b08', margin: '-4px 0 8px' }}>
          {tf('本次抓取被 GitHub 限流，当前展示的是上次结果')}
        </div>
      )}
      {tab && (stats?.details?.[tab]?.min_stars ?? 10000) < 10000 && (
        <div style={{ fontSize: 11, color: '#d46b08', margin: '-4px 0 8px' }}>
          {tf('该方向处于早期，星标普遍偏低：已按星标排序全量展示（不套用 1 万★ 门槛）')}
        </div>
      )}

      {loading && items.length === 0 ? (
        <div style={{ padding: '24px 0', textAlign: 'center' }}><Spin /></div>
      ) : items.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={<span style={{ fontSize: 12 }}>{emptyHint()}</span>} />
      ) : (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 280px), 1fr))', gap: 6 }}>
            {shown.map(itemNode)}
          </div>
          <div
            data-block="radar-pager"
            style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}
          >
            <Button
              size="small"
              data-pager="prev"
              disabled={safePage <= 1}
              onClick={() => setPage(Math.max(1, safePage - 1))}
            >
              <LeftOutlined /> {tf('上一页')}
            </Button>
            <Tooltip title={`${tf('共')} ${items.length} ${tf('个')}`}>
              <Text type="secondary" style={{ fontSize: 11, flex: 1, textAlign: 'center', cursor: 'default' }}>
                {safePage} / {pages}
              </Text>
            </Tooltip>
            <Button
              size="small"
              data-pager="next"
              disabled={safePage >= pages}
              onClick={() => setPage(Math.min(pages, safePage + 1))}
            >
              {tf('下一页')} <RightOutlined />
            </Button>
          </div>
          {stats?.last_error && items.length === 0 && (
            <div style={{ fontSize: 11, color: '#bfbfbf' }}>{tf('最近错误')}：{stats.last_error}</div>
          )}
        </>
      )}
      <div
        title={tf('数据源：GitHub Search API（只读）。星标数/更新时间以抓取时刻为准，点击条目直达仓库。为避免被 GitHub 限流，默认 3 天刷新一次，手动刷新 30 分钟冷却。')}
        style={{ fontSize: 11, color: '#bfbfbf', marginTop: 6, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
      >
        {tf('数据源：GitHub Search API（只读）。星标数/更新时间以抓取时刻为准，点击条目直达仓库。')}
        <span> {tf('为避免被限流：3 天抓一次 + 手动 30 分钟冷却 + 抓取前预检配额（不够就等到重置，不硬闯 403）。')}</span>
        {!stats?.has_token && <span> {tf('配置 GITHUB_TOKEN 提高配额。')}</span>}
      </div>
    </Card>
  );
};

export default TechRadarCard;
