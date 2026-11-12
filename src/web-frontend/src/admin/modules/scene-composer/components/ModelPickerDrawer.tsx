/**
 * ModelPickerDrawer —— 从模型库挑选「空间底模 / 商品模型」
 *
 * 数据源：模型库 /models（规格 §2 盘点：模型上传与元数据已具备，可直接复用）。
 *
 * 【全格式】默认不再限制格式：高斯族（sog/splat/spz/ply/流式）与网格族
 * （glb/gltf/stl/obj）都能渲染——挂载点按族分流，详见 ../format.ts。
 * 若确有场景只需要高斯，可显式传 `onlySplat`。
 *
 * 【双列海报网格】2026-09-13 用户反馈：单列列表"看着太浪费空间" → 改双列卡片
 * （缩略图 + 名称 + 格式徽标），一眼能认出模型。
 *
 * @date 2026-09-11（双列改版 2026-09-13）
 */
import { useEffect, useMemo, useState } from 'react';
import { Alert, Drawer, Empty, Input, Modal, Spin } from 'antd';
import { ExclamationCircleOutlined } from '@ant-design/icons';
import { fetchModels } from '../api';
import { formatBadgeOf, isSpaceBaseModel, isSpaceCategory } from '../format';
import type { ModelRef } from '../types';
import { tf } from '@/i18n/dict';

interface Props {
  open: boolean;
  title: string;
  /** true = 只要高斯族；默认 false（全格式可混用） */
  onlySplat?: boolean;
  /**
   * ★ true = 只列「空间底模」候选（分类为建筑/场景/自然，或源文件 ≥100MB）。
   * 判定口径唯一定义在 ../format.ts `isSpaceBaseModel` —— 落库实测校准，勿在此另立标准。
   * ★ 2026-10-01 补：关键词命中了「被空间条件滤掉」的模型时不再静默隐藏——
   *   以警示样式列出并需确认后强制选用（2026国庆 分类 art 被静默滤掉的实测教训）。
   */
  spaceOnly?: boolean;
  onClose: () => void;
  onPick: (model: ModelRef) => void;
}

/** 文件大小 → 人类可读（供底模候选卡片判断「是不是大场景」） */
function humanSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  const mb = bytes / 1048576;
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

/** 格式徽标：直接显示实际格式大写（SOG/SPZ/PLY/GLB…），与左栏卡片同源 formatBadgeOf */

export function ModelPickerDrawer({ open, title, onlySplat = false, spaceOnly = false, onClose, onPick }: Props) {
  const [list, setList] = useState<ModelRef[]>([]);
  /** spaceOnly=true 时的「未满足空间条件」备选集（仅关键词命中时以警示样式露出） */
  const [rest, setRest] = useState<ModelRef[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [keyword, setKeyword] = useState('');
  /**
   * ★ 格式筛选（2026-10-28 编辑器闭环实测新增）：
   *   实测模型库 200+ 条，双列网格一屏只见 6 张，选一个商品要在长列表里盲翻或先想好名字再搜。
   *   补一排格式筹码（带计数），「我要挑个 GLB 小模型」这类意图一键可达。
   *   'all' = 不过滤（保持既有行为，默认态与改动前完全一致）。
   */
  const [fmt, setFmt] = useState<string>('all');

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoading(true);
    fetchModels({ onlySplat, pageSize: 500 })
      .then((models) => {
        if (!alive) return;
        if (spaceOnly) {
          // 与 fetchModels({spaceOnly}) 同一判定真源（isSpaceBaseModel），但保留被滤掉的部分：
          // 关键词搜索命中它们时以警示卡片露出，避免「搜名字搜不到、不知道被什么过滤了」。
          const ok = models
            .filter(isSpaceBaseModel)
            .sort((a, b) => Number(isSpaceCategory(b)) - Number(isSpaceCategory(a)) || (b.fileSize ?? 0) - (a.fileSize ?? 0));
          const okIds = new Set(ok.map((m) => m.modelId));
          setList(ok);
          setRest(models.filter((m) => !okIds.has(m.modelId)));
          setError(
            ok.length === 0
              ? '模型库里还没有符合「空间底模」条件的模型（分类 = 场景/建筑/自然，或文件 ≥100MB）。可按关键词搜索非空间模型并确认后强制使用。'
              : null,
          );
        } else {
          setList(models);
          setRest([]);
          setError(
            models.length === 0
              ? onlySplat
                ? '模型库里没有可嵌入的高斯模型（sog / splat / spz / ply / 流式）'
                : '模型库里没有可渲染的模型（高斯：sog/splat/spz/ply；网格：glb/gltf/stl/obj）'
              : null,
          );
        }
      })
      .catch((e) => alive && setError(e?.message || '模型库加载失败'))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [open, onlySplat, spaceOnly]);

  const kw = keyword.trim().toLowerCase();
  const matchKw = (m: ModelRef) => !kw || m.name.toLowerCase().includes(kw) || m.format.includes(kw);
  /** 格式筹码：按当前候选集实际出现的格式动态生成（带计数），不写死格式清单 */
  const badges = useMemo(() => {
    const map = new Map<string, number>();
    list.forEach((m) => {
      const b = formatBadgeOf(m);
      map.set(b, (map.get(b) ?? 0) + 1);
    });
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  }, [list]);
   
  const filtered = useMemo(
    () => list.filter((m) => matchKw(m) && (fmt === 'all' || formatBadgeOf(m) === fmt)),
    [list, kw, fmt],
  );
  const restFiltered = useMemo(
    () => (spaceOnly && kw ? rest.filter(matchKw) : []),
    [rest, kw, spaceOnly],   // eslint-disable-line react-hooks/exhaustive-deps
  );

  /** 每次打开抽屉重置筛选（避免上次挑 GLB 的筛选状态残留，下次打开「怎么只剩几个」） */
  useEffect(() => {
    if (open) setFmt('all');
  }, [open]);

  /** 非空间模型强制用作底模：明确告知代价后再放行（软护栏，不是硬禁） */
  const confirmPickNonSpace = (m: ModelRef) => {
    Modal.confirm({
      title: `「${m.name}」未标记为空间类模型`,
      content: `分类 ${m.category || '未分类'} · ${humanSize(m.fileSize) || '体积未知'}。空间底模建议用「场景/建筑/自然」分类或 ≥100MB 的大场景——用它当底模可能导致取景/比例不合适。仍要用作空间底模吗？`,
      okText: tf('仍要用作底模'),
      cancelText: tf('取消'),
      onOk: () => {
        onPick(m);
        onClose();
      },
    });
  };

  /** 卡片渲染工厂：rest=true = 非空间候选（半透明 + 确认后选用）；false = 合格候选直接选用 */
  const renderCard = (rest: boolean) => (m: ModelRef) => {
    const fileName = m.url.split('/').pop() ?? '';
    const size = humanSize(m.fileSize);
    const kind = m.streaming ? `流式 · ${fileName}` : fileName;
    return (
      <button
        key={m.modelId}
        type="button"
        className="sc-picker__card"
        style={rest ? { opacity: 0.75 } : undefined}
        title={rest
          ? `⚠️ 非空间类（${m.category || '未分类'}${size ? ` · ${size}` : ''}）——点击确认后强制用作底模`
          : `${m.name} · ${formatBadgeOf(m)}${size ? ` · ${size}` : ''}${m.streaming ? ' · 流式(json+webp)' : ''} · ${fileName}`}
        onClick={() => (rest ? confirmPickNonSpace(m) : (onPick(m), onClose()))}
      >
        <div className="sc-picker__thumb">
          {m.thumbnail ? (
            <img src={m.thumbnail} alt="" loading="lazy" />
          ) : (
            <span className="sc-picker__ph">{formatBadgeOf(m)}</span>
          )}
          <span className="sc-picker__badge">{formatBadgeOf(m)}</span>
          {(rest || m.streaming) && (
            <span className="sc-picker__badge sc-picker__badge--stream">{rest ? '非空间类' : '流式'}</span>
          )}
        </div>
        <div className="sc-picker__meta">
          <div className="sc-picker__name">{m.name}</div>
          <div className="sc-picker__file">
            {size ? `${size} · ` : ''}
            {kind}
          </div>
        </div>
      </button>
    );
  };

  return (
    <Drawer title={title} open={open} onClose={onClose} width={560} destroyOnHidden>
      <Input.Search
        placeholder={tf('搜索模型名 / 格式')}
        allowClear
        value={keyword}
        onChange={(e) => setKeyword(e.target.value)}
        style={{ marginBottom: 12 }}
      />
      {/* 格式筹码：模型库 200+ 条时「按格式缩小范围」比盲翻有效得多 */}
      {badges.length > 1 && (
        <div className="sc-picker__chips">
          <button
            type="button"
            className={`sc-picker__chip${fmt === 'all' ? ' is-on' : ''}`}
            onClick={() => setFmt('all')}
          >
            全部 <span className="sc-picker__chipn">{list.length}</span>
          </button>
          {badges.map(([b, n]) => (
            <button
              key={b}
              type="button"
              className={`sc-picker__chip${fmt === b ? ' is-on' : ''}`}
              onClick={() => setFmt(b)}
            >
              {b} <span className="sc-picker__chipn">{n}</span>
            </button>
          ))}
        </div>
      )}
      {error && <Alert type="info" showIcon message={error} style={{ marginBottom: 12 }} />}
      <Spin spinning={loading}>
        {restFiltered.length > 0 && (
          <Alert
            type="warning"
            showIcon
            icon={<ExclamationCircleOutlined />}
            style={{ marginBottom: 12 }}
            message={`有 ${restFiltered.length} 个模型匹配「${kw}」，但不满足空间底模条件`}
            description={tf('条件：分类为 场景/建筑/自然，或文件 ≥100MB。如确需使用，请点击下方卡片确认（建议先在模型库把分类改对）。')}
          />
        )}
        {filtered.length === 0 && restFiltered.length === 0 && !loading ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={tf('没有匹配的模型')} />
        ) : (
          <>
            {/* 合格候选（空间类）：直接选用 */}
            {filtered.length > 0 && (
              <div className="sc-picker__grid">
                {filtered.map(renderCard(false))}
              </div>
            )}
            {/* 非空间但关键词命中：警示 + 确认后强制选用（2026-10-01 起始终可见，不再静默隐藏） */}
            {restFiltered.length > 0 && (
              <div className="sc-picker__grid">
                {restFiltered.map(renderCard(true))}
              </div>
            )}
          </>
        )}
      </Spin>
    </Drawer>
  );
}

