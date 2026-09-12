/**
 * ModelPickerDrawer —— 从模型库挑选「空间底模 / 商品模型」
 *
 * 数据源：模型库 /models（规格 §2 盘点：模型上传与元数据已具备，可直接复用）。
 *
 * 【全格式】默认不再限制格式：高斯族（sog/splat/spz/ply/流式）与网格族
 * （glb/gltf/stl/obj）都能渲染——挂载点按族分流，详见 ../format.ts。
 * 若确有场景只需要高斯，可显式传 `onlySplat`。
 *
 * @date 2026-09-11
 */
import { useEffect, useMemo, useState } from 'react';
import { Alert, Drawer, Empty, Input, List, Spin, Tag } from 'antd';
import { fetchModels } from '../api';
import { formatLabel } from '../format';
import type { ModelRef } from '../types';

interface Props {
  open: boolean;
  title: string;
  /** true = 只要高斯族；默认 false（全格式可混用） */
  onlySplat?: boolean;
  onClose: () => void;
  onPick: (model: ModelRef) => void;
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
    <Drawer title={title} open={open} onClose={onClose} width={520} destroyOnClose>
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
          <List
            size="small"
            dataSource={filtered}
            renderItem={(m) => (
              <List.Item
                key={m.modelId}
                style={{ cursor: 'pointer' }}
                onClick={() => {
                  onPick(m);
                  onClose();
                }}
              >
                <List.Item.Meta
                  avatar={
                    m.thumbnail ? (
                      <img
                        src={m.thumbnail}
                        alt=""
                        style={{ width: 48, height: 48, objectFit: 'cover', borderRadius: 6 }}
                      />
                    ) : (
                      <div className="sc-picker__ph">{m.format.slice(0, 3).toUpperCase()}</div>
                    )
                  }
                  title={m.name}
                  description={
                    <span>
                      <Tag color={m.streaming ? 'purple' : 'blue'}>
                        {formatLabel(m.streaming ? 'streaming' : m.format)}
                      </Tag>
                      <span style={{ fontSize: 12, color: '#8c8c8c' }}>{m.url.split('/').pop()}</span>
                    </span>
                  }
                />
              </List.Item>
            )}
          />
        )}
      </Spin>
    </Drawer>
  );
}
