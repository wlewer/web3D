/**
 * ProductPanel —— 前台展厅右栏「商品详情」
 *
 * 规格：docs/02-设计文档/3DGS空间展厅-三栏联动交互设计-v2.0.md §2/§11
 *   ① 基本信息（字段-值表，specs 网格）② 商品简介 ③ 「N 处标注」列表
 *   （右栏实时 3D 模型视口为下一增量，本版以缩略图占位）
 *
 * @date 2026-09-12
 */
import { Empty } from 'antd';
import type { ManifestProduct } from './manifestClient';
import './showroom.css';

interface Props {
  product: ManifestProduct | null;
  /** 该商品在筛选后列表中的全局序号（01…N，衬线大字） */
  seqLabel?: string;
}

export function ProductPanel({ product, seqLabel }: Props) {
  if (!product) {
    return (
      <aside className="sr-right">
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            <span className="sr-right__hint">
              点击场景中的编号热点
              <br />
              或左栏卡片，查看商品详情
            </span>
          }
        />
      </aside>
    );
  }

  const info = product.info || {};
  const specs = (info.specs || []).filter(([, v]) => !!v);
  const notes = product.notes || [];

  return (
    <aside className="sr-right">
      <header className="sr-right__head">
        <span className="sr-right__seq">{seqLabel}</span>
        <div className="sr-right__title-wrap">
          <h2 className="sr-right__title">{product.alias}</h2>
          {info.tagline && <p className="sr-right__tagline">{info.tagline}</p>}
        </div>
      </header>

      {product.model.thumbnail && (
        <div className="sr-right__thumb">
          <img src={product.model.thumbnail} alt={product.alias} loading="lazy" />
        </div>
      )}

      {specs.length > 0 && (
        <dl className="sr-right__specs">
          {specs.map(([k, v]) => (
            <div key={k} className="sr-right__spec-row">
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      )}

      {info.price && <p className="sr-right__price">{info.price}</p>}

      {info.summary && (
        <section className="sr-right__summary">
          <h3>商品简介</h3>
          <p>{info.summary}</p>
        </section>
      )}

      {notes.length > 0 && (
        <section className="sr-right__notes">
          <h3>
            标注 <em>{notes.length}</em> 处
          </h3>
          <ul>
            {notes.map((n, i) => (
              <li key={n.id || i}>{n.title}</li>
            ))}
          </ul>
        </section>
      )}

      {info.category && <span className="sr-right__cat">{info.category}</span>}
    </aside>
  );
}
