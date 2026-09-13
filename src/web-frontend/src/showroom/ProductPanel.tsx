/**
 * ProductPanel —— 前台展厅右栏「商品详情」
 *
 * 对标设计稿（outputs/3dgs-showroom-v2.html）右栏结构：
 *   ① 序号 + 标题 + 副标题
 *   ② 商品 3D 实时预览（ProductViewer：LIVE 徽标 + 四视图切换）
 *   ③ 页签「基本信息 / 商品介绍」
 *      - 基本信息：双列规格网格（扫描年份/模型格式/高斯点数/尺寸/坐感·材质/价格）+ 场景标注胶囊
 *      - 商品介绍：简介正文
 *
 * 规格：docs/02-设计文档/3DGS空间展厅-三栏联动交互设计-v2.0.md §2/§11
 *
 * @date 2026-09-12
 */
import { Empty, Tabs } from 'antd';
import type { ManifestProduct } from './manifestClient';
import { ProductViewer } from './ProductViewer';
import './showroom.css';

interface Props {
  product: ManifestProduct | null;
  /** 该商品在筛选后列表中的全局序号（01…N，衬线大字） */
  seqLabel?: string;
  /** 空间底模信息（空态时展示空间介绍） */
  room?: {
    name?: string;
    description?: string;
  } | null;
  /** ★ 右栏收缩态（收起后滑出视野，中间画布占满整行） */
  collapsed?: boolean;
}

export function ProductPanel({ product, seqLabel, room, collapsed }: Props) {
  const rootCls = `sr-right${collapsed ? ' is-collapsed' : ''}`;
  // ★ 空态：优先展示空间介绍（避免右侧空荡荡）
  if (!product) {
    const desc = room?.description;
    if (desc) {
      return (
        <aside className={rootCls}>
          <header className="sr-right__head">
            <div className="sr-right__title-wrap">
              <h2 className="sr-right__title">{room?.name || '空间介绍'}</h2>
            </div>
          </header>
          <section className="sr-right__summary" style={{ padding: '12px 0' }}>
            <p style={{ whiteSpace: 'pre-wrap', lineHeight: 1.8, color: '#555' }}>{desc}</p>
          </section>
          <p className="sr-right__hint" style={{ textAlign: 'center', paddingTop: 20 }}>
            点击场景中的编号热点
            <br />
            或左栏卡片，查看商品详情
          </p>
        </aside>
      );
    }
    return (
      <aside className={rootCls}>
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
  const specs = (info.specs || []).filter(([k, v]) => !!k || !!v);
  const notes = product.notes || [];

  return (
    <aside className={rootCls}>
      <header className="sr-right__head">
        <span className="sr-right__seq">{seqLabel}</span>
        <div className="sr-right__title-wrap">
          <h2 className="sr-right__title">{product.alias}</h2>
          {info.tagline && <p className="sr-right__tagline">{info.tagline}</p>}
        </div>
      </header>

      {/* ★ 商品 3D 实时预览（设计稿核心：右栏也要能转模型 + 全屏独立预览） */}
      <ProductViewer product={product} seqLabel={seqLabel} />

      <Tabs
        size="small"
        className="sr-right__tabs"
        defaultActiveKey="basic"
        items={[
          {
            key: 'basic',
            label: '基本信息',
            children: (
              <>
                <dl className="sr-specs">
                  {specs.map(([k, v], i) => (
                    <div key={`${k}-${i}`} className="sr-specs__cell">
                      <dt>{k}</dt>
                      <dd>{v || '—'}</dd>
                    </div>
                  ))}
                  {specs.length === 0 && (
                    <p className="sr-right__hint">该商品尚未录入规格信息（在编排器「运营信息」页签填写）</p>
                  )}
                </dl>

                {notes.length > 0 && (
                  <section className="sr-notes">
                    <h4>
                      场景标注 <em>{notes.length}</em> 处
                    </h4>
                    <div className="sr-notes__chips">
                      {notes.map((n, i) => (
                        <span key={n.id || i} className="sr-notes__chip">
                          {n.title}
                        </span>
                      ))}
                    </div>
                  </section>
                )}
              </>
            ),
          },
          {
            key: 'intro',
            label: '商品介绍',
            children: (
              <section className="sr-right__summary">
                {info.summary ? (
                  <p>{info.summary}</p>
                ) : (
                  <p className="sr-right__hint">该商品尚未录入介绍（在编排器「运营信息」页签填写）</p>
                )}
                {info.category && <span className="sr-right__cat">{info.category}</span>}
              </section>
            ),
          },
        ]}
      />
    </aside>
  );
}
