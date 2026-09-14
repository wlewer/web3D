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
import { Alert, Drawer, Empty, Input, Spin } from 'antd';
import { fetchModels } from '../api';
import { formatBadgeOf } from '../format';
import type { ModelRef } from '../types';

interface Props {
  open: boolean;
  title: string;
  /** true = 只要高斯族；默认 false（全格式可混用） */
  onlySplat?: boolean;
  /**
   * ★ true = 只列「空间底模」候选（分类为建筑/场景/自然，或源文件 ≥100MB）。
   * 判定口径唯一定义在 ../format.ts `isSpaceBaseModel` —— 落库实测校准，勿在此另立标准。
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
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [keyword, setKeyword] = useState('');

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoading(true);
    fetchModels({ onlySplat, pageSize: 500, spaceOnly })
      .then((models) => {
        if (!alive) return;
        setList(models);
        setError(
          models.length === 0
            ? spaceOnly
              ? '模型库里还没有可用的空间底模（需「建筑/场景/自然」分类，或源文件 ≥100MB 的大型扫描模型）'
              : onlySplat
                ? '模型库里没有可嵌入的高斯模型（sog / splat / spz / ply / 流式）'
                : '模型库里没有可渲染的模型（高斯：sog/splat/spz/ply；网格：glb/gltf/stl/obj）'
            : null,
        );
      })
      .catch((e) => alive && setError(e?.message || '模型库加载失败'))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [open, onlySplat, spaceOnly]);

  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((m) => m.name.toLowerCase().includes(kw) || m.format.includes(kw));
  }, [list, keyword]);

  return (
    <Drawer title={title} open={open} onClose={onClose} width={560} destroyOnClose>
      <Input.Search
        placeholder="搜索模型名 / 格式"
        allowClear
        value={keyword}
        onChange={(e) => setKeyword(e.target.value)}
        style={{ marginBottom: 12 }}
      />
      {error && <Alert type="info" showIcon message={error} style={{ marginBottom: 12 }} />}
      <Spin spinning={loading}>
        {filtered.length === 0 && !loading ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有匹配的模型" />
        ) : (
          <div className="sc-picker__grid">
            {filtered.map((m) => {
              const fileName = m.url.split('/').pop() ?? '';
              const size = humanSize(m.fileSize);
              // 流式（json+webp / meta.json）单独标记：让运营一眼分辨「渐进加载」的模型
              const kind = m.streaming ? `流式 · ${fileName}` : fileName;
              return (
                <button
                  key={m.modelId}
                  type="button"
                  className="sc-picker__card"
                  title={`${m.name} · ${formatBadgeOf(m)}${size ? ` · ${size}` : ''}${m.streaming ? ' · 流式(json+webp)' : ''} · ${fileName}`}
                  onClick={() => {
                    onPick(m);
                    onClose();
                  }}
                >
                  <div className="sc-picker__thumb">
                    {m.thumbnail ? (
                      <img src={m.thumbnail} alt="" loading="lazy" />
                    ) : (
                      <span className="sc-picker__ph">{formatBadgeOf(m)}</span>
                    )}
                    <span className="sc-picker__badge">{formatBadgeOf(m)}</span>
                    {m.streaming && <span className="sc-picker__badge sc-picker__badge--stream">流式</span>}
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
            })}
          </div>
        )}
      </Spin>
    </Drawer>
  );
}

