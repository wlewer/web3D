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
import { useEffect, useState } from 'react';
import { Empty, Tabs } from 'antd';
import type { ManifestProduct, ManifestNote } from './manifestClient';
import { resolveModelUrl } from '@/admin/modules/scene-composer/api';
import { AudioGuideButton } from './AudioGuideButton';
import { formatPriceDisplay, formatDimensionDisplay } from '@/admin/modules/scene-composer/types';
import { ProductViewer } from './ProductViewer';
import './showroom.css';
import { tf } from '@/i18n/dict';

interface Props {
  product: ManifestProduct | null;
  /** 该商品在筛选后列表中的全局序号（01…N，衬线大字） */
  seqLabel?: string;
  /** 空间底模信息（空态时展示空间介绍） */
  room?: {
    name?: string;
    description?: string;
    /** ★ P1 语音导览音频（命中才出键） */
    audioUrl?: string | null;
  } | null;
  /**
   * ★ 语音导览总开关（P1）：缺省 true。
   *   后端**仅当作者显式关闭**才下发 `audioGuide.enabled=false`（缺省不下发 = 开启，旧清单零破坏）。
   *   关闭后前台不渲染任何 🔊（含 P0 实时朗读通道）。
   */
  audioGuideEnabled?: boolean;
  /** ★ 右栏收缩态（收起后滑出视野，中间画布占满整行） */
  collapsed?: boolean;
  /** ★ 点击标注卡「在空间中定位」→ 主画布镜头飞到该标注点 */
  onLocateNote?: (note: ManifestNote) => void;
  /**
   * ★ 当前展开的标注 id（受控；2026-09-21）。宿主传入 → 与 3D 展签展开态联动；
   *   不传则沿用面板内部状态（非受控，行为零回归）。
   */
  activeNoteId?: string | null;
  /** ★ 标注展开变化回调（受控时的写入口） */
  onActiveNoteChange?: (id: string | null) => void;
}

export function ProductPanel({
  product,
  seqLabel,
  room,
  collapsed,
  onLocateNote,
  activeNoteId,
  onActiveNoteChange,
  audioGuideEnabled,
}: Props) {
  // ★ 语音导览总开关：缺省开启（undefined 不等于 false）
  const audioOn = audioGuideEnabled !== false;
  // ★ hooks 一律置于早退分支之前（React 规则）
  // ★ 受控 / 非受控双态（2026-09-21）：宿主传入 activeNoteId 时由宿主持有——
  //   展厅要让「右栏标注卡」与「3D 展签展开」联动，状态必须上提，否则两处各存一半。
  const [innerNoteId, setInnerNoteId] = useState<string | null>(null);
  const activeId = activeNoteId !== undefined ? activeNoteId : innerNoteId;
  const setActiveNoteId = (id: string | null) => {
    if (onActiveNoteChange) onActiveNoteChange(id);
    else setInnerNoteId(id);
  };
  // 切换商品时收起标注卡（非受控态；受控态由宿主按「当前商品是否含该标注」自愈）
  useEffect(() => {
    setInnerNoteId(null);
     
  }, [product?.productKey]);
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
            {/* ★ 语音导览（设计 §3.1）：有空间介绍即自动出现 🔊，零录入 */}
            {audioOn && (
              <div className="sr-right__audio">
                <AudioGuideButton text={desc} audioUrl={room?.audioUrl ?? null} label={tf('空间讲解')} />
              </div>
            )}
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
  // ★ B3（T-06/S-04）：尺寸/价格改由**结构化字段**派生 —— 规格行里手填的
  //   「尺寸/价格」是第二份真相，结构化值存在时以它为准并滤掉旧行。
  //   formatDimensionDisplay 对旧 string 有兜底透传，历史已发布清单不丢内容。
  const dimText = formatDimensionDisplay(info.dimension);
  const priceText = formatPriceDisplay(info.price);
  const specs = (info.specs || [])
    .filter(([k, v]) => !!k || !!v)
    .filter(([k]) => !(dimText && (k === '尺寸' || k === '规格尺寸')) && !(priceText && (k === '价格' || k === '售价')));
  if (dimText) specs.unshift(['尺寸', dimText]);
  if (priceText) specs.unshift(['价格', priceText]);
  const notes = product.notes || [];
  const activeNote = notes.find((n) => n.id === activeId) ?? null;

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
            label: tf('基本信息'),
            children: (
              <>
                <dl className="sr-specs">
                  {specs.map(([k, v], i) => (
                    <div key={`${k}-${i}`} className="sr-specs__cell">
                      <dt>{k || '—'}</dt>
                      <dd>{v || '—'}</dd>
                    </div>
                  ))}
                  {specs.length === 0 && (
                    <p className="sr-right__hint">{tf('该商品尚未录入规格信息（在编排器「运营信息」页签填写）')}</p>
                  )}
                </dl>

                {notes.length > 0 && (
                  <section className="sr-notes">
                    <h4>
                      场景标注 <em>{notes.length}</em> 处
                    </h4>
                    <div className="sr-notes__chips">
                      {notes.map((n, i) => (
                        <button
                          key={n.id || i}
                          type="button"
                          className={`sr-notes__chip${activeId === n.id ? ' is-active' : ''}`}
                          onClick={() => setActiveNoteId(activeId === n.id ? null : n.id)}
                        >
                          {n.title}
                        </button>
                      ))}
                    </div>

                    {/* ★ 标注内容卡（点击胶囊展开）：标题+正文+图+空间定位。
                        description/imageUrl 后台未录入时用演示占位——先看效果再决定是否上线字段 */}
                    {activeNote && (
                      <article className="sr-note-card">
                        <header className="sr-note-card__head">
                          <span className="sr-note-card__no">{String(notes.indexOf(activeNote) + 1).padStart(2, '0')}</span>
                          <h5>{activeNote.title}</h5>
                        </header>
                        {/* ★ 语音导览（设计 §3.1）：标注有正文即自动出现 🔊 */}
                        {audioOn && activeNote.description && (
                          <div className="sr-note-card__audio">
                            <AudioGuideButton
                              text={[activeNote.title, activeNote.description]}
                              audioUrl={activeNote.audioUrl ?? null}
                              label={tf('讲解')}
                            />
                          </div>
                        )}
                        <div className="sr-note-card__media">
                          {activeNote.imageUrl ? (
                            <img src={resolveModelUrl(activeNote.imageUrl)} alt={activeNote.title} loading="lazy" />
                          ) : (
                            <span className="sr-note-card__ph" aria-hidden>
                              标注配图（后台可录入）
                            </span>
                          )}
                        </div>
                        <p className={`sr-note-card__desc${activeNote.description ? '' : ' is-demo'}`}>
                          {activeNote.description ||
                            `「${activeNote.title}」的细节讲解内容。上线「标注正文/配图」字段后，此处将展示运营为该标注撰写的介绍（支持图文），观众点开即可了解这个部位的看点。`}
                        </p>
                        <button
                          type="button"
                          className="sr-note-card__locate"
                          onClick={() => onLocateNote?.(activeNote)}
                        >
                          ⟡ 在空间中定位此标注
                        </button>
                      </article>
                    )}
                  </section>
                )}
              </>
            ),
          },
          {
            key: 'intro',
            label: tf('商品介绍'),
            children: (
              <section className="sr-right__summary">
                {/* ★ 语音导览（设计 §3.1）：有介绍/tagline 即自动出现 🔊，零录入。
                    朗读内容 = 「别名。tagline。介绍」；P1 后端下发 audioUrl 后自动改走文件播放。 */}
                {(audioOn && (info.summary || info.tagline)) && (
                  <div className="sr-right__audio">
                    <AudioGuideButton
                      text={[product.alias, info.tagline, info.summary]}
                      audioUrl={product.audioUrl ?? null}
                      label={tf('讲解')}
                    />
                  </div>
                )}
                {info.summary ? (
                  <p>{info.summary}</p>
                ) : (
                  <p className="sr-right__hint">{tf('该商品尚未录入介绍（在编排器「运营信息」页签填写）')}</p>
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
