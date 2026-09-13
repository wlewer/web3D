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
import { familyOf } from '../format';
import type { ModelRef } from '../types';

interface Props {
  open: boolean;
  title: string;
  /** true = 只要高斯族；默认 false（全格式可混用） */
  onlySplat?: boolean;
  onClose: () => void;
  onPick: (model: ModelRef) => void;
}

/** 格式徽标：高斯族统一「3DGS」，网格族显示大写格式（与左栏底模卡口径一致） */
function badgeOf(model: ModelRef): string {
  return familyOf(model) === 'splat' ? '3DGS' : (model.format || 'MODEL').toUpperCase();
}

export function ModelPickerDrawer({ open, title, onlySplat = false, onClose, onPick }: Props) {
  const [list, setList] = useState<ModelRef[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [keyword, setKeyword] = useState('');

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoading(true);
    fetchModels({ onlySplat, pageSize: 200 })
      .then((models) => {
        if (!alive) return;
        setList(models);
        setError(
          models.length === 0
            ? onlySplat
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
  }, [open, onlySplat]);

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
              return (
                <button
                  key={m.modelId}
                  type="button"
                  className="sc-picker__card"
                  title={`${m.name} · ${badgeOf(m)} · ${fileName}`}
                  onClick={() => {
                    onPick(m);
                    onClose();
                  }}
                >
                  <div className="sc-picker__thumb">
                    {m.thumbnail ? (
                      <img src={m.thumbnail} alt="" loading="lazy" />
                    ) : (
                      <span className="sc-picker__ph">{badgeOf(m)}</span>
                    )}
                    <span className="sc-picker__badge">{badgeOf(m)}</span>
                  </div>
                  <div className="sc-picker__meta">
                    <div className="sc-picker__name">{m.name}</div>
                    <div className="sc-picker__file">{fileName}</div>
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

