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
import { Button, Card, Empty, Spin, Tabs, Tag, Tooltip, Typography } from 'antd';
import { GithubOutlined, ReloadOutlined, StarFilled, SyncOutlined } from '@ant-design/icons';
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
  local_version?: string;
  has_update?: boolean;
}
interface Category { key: string; label: string }
interface Detail { ok: number; skipped: boolean; error?: string; min_stars?: number }
interface Stats {
  total: number;
  counts?: Record<string, number>;
  categories: Category[];
  details?: Record<string, Detail>;
  last_refresh_at?: string | null;
  last_error?: string;
  rate_limited?: boolean;
  min_stars?: number;
  has_token?: boolean;
}

const fmtStars = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));

export const TechRadarCard: React.FC = () => {
  const [items, setItems] = React.useState<RadarItem[]>([]);
  const [stats, setStats] = React.useState<Stats | null>(null);
  const [tab, setTab] = React.useState('');
  const [loading, setLoading] = React.useState(false);
  const [refreshing, setRefreshing] = React.useState(false);
  const [expanded, setExpanded] = React.useState(false);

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
    } finally { setLoading(false); }
  }, [tab]);

  React.useEffect(() => { void load(tab); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [tab]);

  const refresh = async () => {
    setRefreshing(true);
    try {
      await axiosInstance.post('/system/tech-radar/refresh', null, { params: { force: true }, timeout: 120000 });
      await load(tab);
    } finally { setRefreshing(false); }
  };

  const cat = stats?.categories || [];
  const detail = tab ? stats?.details?.[tab] : undefined;
  const shown = expanded ? items : items.slice(0, 6);
  const lastAt = stats?.last_refresh_at ? dayjs(stats.last_refresh_at).fromNow() : '尚未抓取';

  const emptyHint = () => {
    if (detail?.skipped) return 'GitHub 限流，本次未抓取；稍后点「刷新」重试';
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
        display: 'block', border: '1px solid #f0f0f0', borderRadius: 8, padding: '8px 10px',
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
        <Tag color="gold" style={{ marginInlineEnd: 0, fontSize: 11 }}>
          <StarFilled /> {fmtStars(it.stars)}
        </Tag>
      </div>
      <div style={{
        fontSize: 11.5, color: '#8c8c8c', marginTop: 3, display: '-webkit-box',
        WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', minHeight: 32,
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
      size="small"
      styles={{ body: { padding: '6px 12px 12px' } }}
      title={(
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <GithubOutlined style={{ fontSize: 16 }} />
          <span>{tf('开源技术雷达')}</span>
          <Tag color="purple" style={{ marginInlineEnd: 0 }}>3D / 4D</Tag>
          <Text type="secondary" style={{ fontSize: 11, fontWeight: 400 }}>
            {stats ? `上次抓取 ${lastAt} · 共 ${stats.total} 个仓库` : ''}
            {stats?.has_token === false ? ' · 未配置 GITHUB_TOKEN（限流较低）' : ''}
          </Text>
          {stats?.rate_limited && <Tag color="red" style={{ marginInlineEnd: 0 }}>本次被 GitHub 限流</Tag>}
        </div>
      )}
      extra={(
        <Tooltip title={tf('从 GitHub 重新抓取（默认 30 分钟内复用缓存，这里强制刷新）')}>
          <Button size="small" icon={refreshing ? <SyncOutlined spin /> : <ReloadOutlined />} loading={refreshing} onClick={refresh}>
            {tf('刷新')}
          </Button>
        </Tooltip>
      )}
    >
      <Tabs
        size="small"
        activeKey={tab}
        onChange={(k) => { setTab(k); setExpanded(false); }}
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
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 280px), 1fr))', gap: 8 }}>
            {shown.map(itemNode)}
          </div>
          {items.length > 6 && (
            <div style={{ textAlign: 'center', marginTop: 8 }}>
              <Button type="link" size="small" onClick={() => setExpanded((v) => !v)}>
                {expanded ? tf('收起') : `${tf('展开全部')} ${items.length}`}
              </Button>
            </div>
          )}
          {stats?.last_error && items.length === 0 && (
            <div style={{ fontSize: 11, color: '#bfbfbf' }}>{tf('最近错误')}：{stats.last_error}</div>
          )}
        </>
      )}
      <div style={{ fontSize: 11, color: '#bfbfbf', marginTop: 8 }}>
        {tf('数据源：GitHub Search API（只读）。星标数/更新时间以抓取时刻为准，点击条目直达仓库。')}
        {!stats?.has_token && <span> {tf('配置环境变量 GITHUB_TOKEN 可获得更高配额。')}</span>}
      </div>
    </Card>
  );
};

export default TechRadarCard;
