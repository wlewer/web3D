/**
 * 模板库 · 分型编辑器（按行业规范）
 * ==========================================================================
 * ★ 为什么必须分型（2026-11-09 用户反馈：四类共用一套表单「没有意义」）：
 *   这四类模板的**内容模型本质不同**，塞进同一张表单的结果就是每类都填不全：
 *     · 海报 = 版式（竖/横/方）+ 主视觉 + 主副标题 + 行动按钮
 *     · 视频 = 源类型（点播/直播/本地）+ 播放策略（声音/循环/自动）+ 封面
 *     · 展签 = 牌面变体（铭牌/讲解/安全）+ 参数行列表 + 强调色 + 数据槽位
 *     · 大屏 = 入口页 + 分辨率档 + 承载方式（iframe/纹理）
 *   所以：`variant` 定子类型，`extra` 装该类专属字段；**表单与预览都按 kind 渲染**。
 *
 * ★ 预览必须是"真的"：海报用图片、视频用 poster/video、大屏用 iframe 缩略、展签用
 *   **厂内 drawSignPanel 同款绘制**（与 3D 里那块牌一模一样），否则预览与上屏两张皮。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Input, InputNumber, Segmented, Select, Switch, Tag, Tooltip, Upload, message, Button } from 'antd';
import { PlusOutlined, DeleteOutlined, UploadOutlined, LinkOutlined, PlayCircleFilled, PauseCircleFilled } from '@ant-design/icons';
import { drawSignPanel } from '@/showroom/panelSurfaceRenderer';
import { layoutCssVars, sanitizePanelLayout, LAYOUT_PRESETS, type PanelLayout } from '@/showroom/panelLayout';
import { uploadNoteVideo } from '@/admin/modules/scene-composer/api';
import type { PackKind, TemplatePackInput } from './templatePacksApi';
import { tf } from '@/i18n/dict';

/** 展签参数行 */
export interface SignRow { k: string; v: string }

/**
 * ★ 同一时刻只允许一个预览在播：列表里逐张点播放时，前一条自动暂停，
 *   否则多个视频同时出声（用户毫无预期）。模块级单例，组件卸载无副作用。
 */
let activePreviewVideo: HTMLVideoElement | null = null;

/** 视频来源（本地文件 / 外部链接，第一个为主用） */
export interface VideoSource { type: 'local' | 'link'; url: string; name?: string }

/** 取 extra 的强类型视图（不信任后端脏值） */
export function extraOf(d: TemplatePackInput): Record<string, unknown> {
  return (d.extra ?? {}) as Record<string, unknown>;
}
const str = (v: unknown, fb = '') => (typeof v === 'string' ? v : fb);
export const signRows = (d: TemplatePackInput): SignRow[] => {
  const rows = extraOf(d).rows;
  return Array.isArray(rows) ? rows.map((r) => ({ k: String((r as SignRow)?.k ?? ''), v: String((r as SignRow)?.v ?? '') })) : [];
};

/** 展签「默认开启解读播放」：缺省 = 开（模板新语义），显式 false 才关 */
export const signAutoNarrate = (d: TemplatePackInput): boolean => extraOf(d).autoNarrate !== false;

/** 标签卡：卡类型（缺省实体卡） */
export const cardKindOf = (d: TemplatePackInput): string => {
  const k = str(extraOf(d).cardKind, d.variant || 'entity');
  return ['entity', 'text', 'kpi', 'reminder', 'alert'].includes(k) ? k : 'entity';
};
/** 标签卡：像素尺寸（屏幕空间，不随距离缩放） */
export const cardSizePxOf = (d: TemplatePackInput): { w: number; h: number } => {
  const raw = extraOf(d).sizePx as { w?: unknown; h?: unknown } | undefined;
  const w = Number(raw?.w), h = Number(raw?.h);
  return {
    w: Number.isFinite(w) ? Math.max(80, Math.min(800, Math.round(w))) : 240,
    h: Number.isFinite(h) ? Math.max(48, Math.min(400, Math.round(h))) : 104,
  };
};
/** 版式令牌（白名单收敛；缺省 = undefined = 历史样式） */
export const layoutOf = (d: TemplatePackInput): PanelLayout | undefined => sanitizePanelLayout(extraOf(d).layout);

/**
 * 视频来源列表（兼容旧数据）：`extra.sources` 为真源，第一个是主用；
 * 没有列表时用旧的单地址 `assetUrl` 回退成一条（变体 local ⇒ 本地，其余 ⇒ 链接）。
 */
export const videoSources = (d: TemplatePackInput): VideoSource[] => {
  const arr = extraOf(d).sources;
  // ★ 编辑中的空行必须保留（否则「添加链接」刚加的一行会被"过滤空串"立刻吞掉 = 点了没反应）
  const list = Array.isArray(arr)
    ? arr.map((r) => {
      const it = (r ?? {}) as Record<string, unknown>;
      return {
        type: (it.type === 'local' ? 'local' : 'link') as 'local' | 'link',
        url: String(it.url ?? ''),
        ...(it.name ? { name: String(it.name) } : {}),
      };
    })
    : [];
  if (list.length) return list;
  return d.assetUrl ? [{ type: d.variant === 'local' ? 'local' : 'link', url: d.assetUrl }] : [];
};

/** 把第 i 条移到首位（= 主用） */
function afterPrimary(list: VideoSource[], i: number): VideoSource[] {
  if (i <= 0) return list;
  return [list[i], ...list.filter((_, j) => j !== i)];
}

export const VARIANTS: Record<PackKind, Array<{ value: string; label: string }>> = {
  poster: [
    { value: 'portrait', label: tf('竖版 3:4') },
    { value: 'landscape', label: tf('横版 16:9') },
    { value: 'square', label: tf('方版 1:1') },
  ],
  video: [
    { value: 'vod', label: tf('点播文件') },
    { value: 'live', label: tf('直播 / HLS') },
    { value: 'local', label: tf('本地文件') },
  ],
  sign: [
    { value: 'plate', label: tf('设备铭牌') },
    { value: 'card', label: tf('商品讲解卡') },
    { value: 'safety', label: tf('安全告知牌') },
  ],
  screen: [
    { value: 'fhd', label: '1920×1080' },
    { value: 'qhd', label: '2560×1440' },
  ],
  card: [
    // ★ 标签刻意短：五种类型必须一栏放下（"实体信息卡"会被截成"实体…"）
    { value: 'entity', label: tf('实体卡') },
    { value: 'text', label: tf('文本卡') },
    { value: 'kpi', label: tf('指标卡') },
    { value: 'reminder', label: tf('提醒卡') },
    { value: 'alert', label: tf('警示卡') },
  ],
};

export const VARIANT_LABEL = (kind: PackKind, v: string) =>
  VARIANTS[kind].find((x) => x.value === v)?.label ?? v;

/** 版式/分辨率 → 落位默认尺寸（米）。★ 由模板包定，别让画布内核拿"最长边 12%"兜底 */
export function sizeOfVariant(kind: PackKind, variant: string): { w: number; h: number } {
  if (kind === 'poster') {
    if (variant === 'landscape') return { w: 3.8, h: 2.14 };
    if (variant === 'square') return { w: 2.2, h: 2.2 };
    return { w: 2.1, h: 2.8 };
  }
  if (kind === 'video') return { w: 3.2, h: 1.8 };
  if (kind === 'sign') {
    if (variant === 'card') return { w: 0.62, h: 0.3 };
    if (variant === 'safety') return { w: 0.55, h: 0.34 };
    return { w: 0.6, h: 0.36 };
  }
  // 标签卡以 sizePx 为准；米制 size 只作通用校验/避让兜底
  if (kind === 'card') return { w: 0.24, h: 0.104 };
  return variant === 'qhd' ? { w: 5.33, h: 3.0 } : { w: 4.0, h: 2.25 };
}

/** 分型"案例样板"：切换卡类型/牌面变体/视频类型/版式时，预览立刻换成对应案例（仅预览，不写数据） */
export function variantSample(kind: PackKind, variant: string): { accent: string; bg: string; rows?: SignRow[]; text?: string } {
  const NL = String.fromCharCode(10);
  if (kind === 'card') {
    const k = variant || 'entity';
    if (k === 'text') return { accent: '#64748b', bg: '#111827', text: tf('在这里写一段说明文字，标题即名片名。') };
    if (k === 'kpi') return { accent: '#06b6d4', bg: '#0b1a24', rows: [{ k: '今日产量', v: '1,284' }, { k: '达成率', v: '96.2%' }] };
    if (k === 'reminder') return { accent: '#f59e0b', bg: '#1c1608', text: tf('请按计划完成今日点检并拍照留档。') };
    if (k === 'alert') return { accent: '#ef4444', bg: '#1f0d0d', text: tf('高温危险，禁止靠近运转设备！') };
    return { accent: '#3b82f6', bg: '#0f1b2d', rows: [{ k: '设备', v: '3# 泵' }, { k: '状态', v: '运行中' }, { k: '负责人', v: '李明' }] };
  }
  if (kind === 'sign') {
    if (variant === 'card') return { accent: '#22d3ee', bg: '#0c1a22', text: ['卖点一：高精度青瓷工艺', '卖点二：一物一码可溯源', '售价：¥ 12,800'].join(NL) };
    if (variant === 'safety') return { accent: '#ef4444', bg: '#1d0f0f', text: ['风险等级：高', '防护要求：停机挂牌', '注意安全，请勿靠近运行设备'].join(NL) };
    return { accent: '#ffcf7d', bg: '#0b1220', text: ['设备型号：YRS-2500', '额定功率：450 kW', '投运日期：2019-06'].join(NL) };
  }
  if (kind === 'video') {
    if (variant === 'live') return { accent: '#f26a1b', bg: '#160d08' };
    if (variant === 'local') return { accent: '#8b5cf6', bg: '#130d1f' };
    return { accent: '#3b82f6', bg: '#0a1220' };
  }
  return { accent: '#3b82f6', bg: '#0a1220' };
}

export function PackPreview({ kind, draft, height = 120, fill = false }: { kind: PackKind; draft: TemplatePackInput; height?: number; fill?: boolean }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const rows = signRows(draft);
  /**
   * ★ 2026-11-10（用户：视频列表/抽屉里的视频没法点，要一个播放按钮）：
   *   预览区的 <video> 是 muted 静帧（避免自动出声），**必须由用户手势触发播放**。
   *   这里加"点击画面/播放按钮 → play()/pause()"，音频策略沿用模板的 audioMode
   *   （静音模板始终静音；近场/始终出声在用户点击后出声 —— 有手势就不违反浏览器策略）。
   */
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      if (activePreviewVideo && activePreviewVideo !== v) activePreviewVideo.pause();
      activePreviewVideo = v;
      v.muted = draft.audioMode === 'muted';
      void Promise.resolve(v.play()).catch(() => message.warning(tf('浏览器拦截了播放，请再点一次')));
    } else {
      v.pause();
      if (activePreviewVideo === v) activePreviewVideo = null;
    }
  };

  useEffect(() => {
    if (kind !== 'sign' || !ref.current) return;
    const canvas = ref.current;
    canvas.width = 480; canvas.height = 300;
    const values = (rows.length ? rows : [{ k: '参数', v: '—' }])
      .slice(0, 5)
      .map((r) => ({ label: r.k || '参数', value: r.v || '—' }));
    try {
      drawSignPanel(
        canvas.getContext('2d')!,
        { designW: 480, designH: 300, spec: {
          title: draft.name || '展签',
          text: draft.text || (signRows(draft).filter((r) => r.k).length ? '' : variantSample('sign', draft.variant).text || ''),
          layout: (() => {
            const L = layoutOf(draft);
            const smp = variantSample('sign', draft.variant);
            return { ...L, ...(L?.accent ? {} : { accent: smp.accent }), ...(L?.bg ? {} : { bg: smp.bg }) };
          })(),
        } } as never,
        { values } as never,
      );
    } catch { /* 预览失败不影响保存 */ }
  }, [kind, draft.variant, draft.name, draft.text, JSON.stringify(layoutOf(draft) ?? null), rows.map((r) => `${r.k}|${r.v}`).join(';')]);

  const box = (child: ReactNode, bg = '#0c1017') => (
    <div className={fill ? 'tpl-cover' : undefined}
      style={fill ? { borderRadius: 0 } : { height, borderRadius: 8, overflow: 'hidden', background: bg, position: 'relative' }}>
      {fill ? <div className="tpl-cover__bg" style={{ background: bg }} /> : null}
      {child}
    </div>
  );

  if (kind === 'poster') {
    const Lp = sanitizePanelLayout(layoutOf(draft));
    return box(
      <>
        {draft.assetUrl
          ? <img src={draft.assetUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
          : (
            <div className={`tpl-poster-sk`} data-variant={draft.variant || 'portrait'}>
              <div className="tpl-poster-sk__frame">
                <div className="tpl-poster-sk__t">{draft.name || '海报标题'}</div>
                <div className="tpl-poster-sk__l" />
                <div className="tpl-poster-sk__l is-short" />
              </div>
              <span className="tpl-poster-sk__tag">{VARIANTS.poster.find((v) => v.value === (draft.variant || 'portrait'))?.label}</span>
            </div>
          )}
        {Lp && (Lp.showTitle !== false || Lp.footer) && (
          <div className={`tpl-poster-cap${Lp.align === 'center' ? ' is-center' : ''}`} style={layoutCssVars(Lp)}>
            {Lp.showTitle !== false && <b>{draft.name || '海报标题'}</b>}
            {Lp.footer && <span>{Lp.footer}</span>}
          </div>
        )}
      </>,
      '#0a0e15',
    );
  }
  if (kind === 'video') {
    const live = draft.variant === 'live';
    // 有视频源且非直播 ⇒ 可点播；直播(HLS)需 hls.js，不在列表里起播（避免"点了没反应"）
    const playable = !!draft.assetUrl && !live;
    /* ★ 2026-11-09（用户：列表卡片要"视频画面帧当海报"）：
       没有封面图时直接用 <video> 显示真实首帧（muted+playsInline，preload=metadata，
       loadedmetadata 后跳到 ~1/3 处避开黑场）——不再显示"已设视频源（无封面）"的空白块。
       ★ 2026-11-10：封面图只在**未播放**时当 poster；点播放后由视频接管画面。 */
    return box(
      <>
        {!draft.assetUrl && draft.thumbUrl ? (
          <img src={draft.thumbUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
        ) : draft.assetUrl ? (
          <video
            ref={videoRef}
            className="tpl-cover__video"
            src={draft.assetUrl}
            poster={draft.thumbUrl || undefined}
            muted={draft.audioMode === 'muted' || !playing}
            playsInline
            loop
            preload="metadata"
            onLoadedMetadata={(e) => {
              if (playing) return;
              const v = e.currentTarget;
              try { v.currentTime = Math.min(1.2, Math.max(0.1, (v.duration || 3) / 3)); } catch { /* 老内核忽略 */ }
            }}
            onPlay={(e) => { activePreviewVideo = e.currentTarget; setPlaying(true); }}
            onPause={(e) => {
              if (activePreviewVideo === e.currentTarget) activePreviewVideo = null;
              setPlaying(false);
            }}
            onClick={(e) => { e.stopPropagation(); if (playable) togglePlay(); }}
            style={{ cursor: playable ? 'pointer' : 'default' }}
          />
        ) : (
          <div className="tpl-cover__ph" style={{ color: variantSample('video', draft.variant).accent }}>
            <span style={{ fontSize: 22, opacity: .8 }}>{live ? '◉' : '🎬'}</span>
            {live ? '直播源待填写（HLS）' : draft.variant === 'local' ? '本地视频待上传' : '点播视频待添加'}
          </div>
        )}
        {playable && (
          <button
            type="button"
            className={`tpl-cover__play${playing ? ' is-playing' : ''}`}
            aria-label={playing ? '暂停' : '播放'}
            title={playing ? '暂停' : '播放预览'}
            onClick={(e) => { e.stopPropagation(); togglePlay(); }}
          >
            {playing ? <PauseCircleFilled /> : <PlayCircleFilled />}
          </button>
        )}
        <span style={{
          position: 'absolute', left: 10, top: 10, padding: '1px 7px', borderRadius: 6, fontSize: 10,
          background: live ? 'rgba(242,106,27,.92)' : 'rgba(0,0,0,.55)', color: '#fff', letterSpacing: .5, zIndex: 2,
        }}>{live ? 'LIVE' : draft.variant === 'local' ? '本地' : 'VOD'}</span>
      </>,
      '#05080d',
    );
  }
  if (kind === 'screen') {
    return box(
      draft.assetUrl
        ? <iframe src={draft.assetUrl} title={tf('预览')} style={{ border: 0, pointerEvents: 'none', transform: 'scale(.5)', transformOrigin: '0 0', width: '200%', height: '200%' }} />
        : <div className="tpl-cover__ph"><span style={{ fontSize: 22, opacity: .6 }}>▦</span>{tf('未设置入口页')}</div>,
      '#05080d',
    );
  }
  if (kind === 'card') {
    // ★ 标签卡：屏幕空间浮层卡（DOM）。版式令牌与 .ov-card 同一套 CSS 变量 —— 预览与 3D 浮层同源。
    const savedRows = signRows(draft).filter((r) => r.k).slice(0, 4);
    const sample = variantSample('card', cardKindOf(draft));
    const rowsC = savedRows.length ? savedRows : (sample.rows ?? []);
    const textC = draft.text || (savedRows.length ? '' : (sample.text ?? ''));
    const L = layoutOf(draft);
    const themed = { ...L } as Record<string, unknown>;
    if (!L?.accent) themed.accent = sample.accent;
    if (!L?.bg) themed.bg = sample.bg;
    const kindLb = VARIANTS.card.find((v) => v.value === cardKindOf(draft))?.label ?? '标签卡';
    return box(
      <div className="tpl-mini-card" data-variant={cardKindOf(draft)} data-rows={(layoutOf(draft)?.rowStyle) ?? 'kv'} style={{ ...layoutCssVars(themed as never), aspectRatio: `${cardSizePxOf(draft).w} / ${cardSizePxOf(draft).h}` }}>
        <div className="tpl-mini-card__hd">
          <span className="tpl-mini-card__t">{draft.name || '标签卡'}</span>
          <span className="tpl-mini-card__k">{kindLb}</span>
        </div>
        <div className="tpl-mini-card__bd">
          {rowsC.map((r, i) => (
            <div className="tpl-mini-card__row" key={i}><span>{r.k}</span><b>{r.v || '—'}</b></div>
          ))}
          {!rowsC.length && <div className="tpl-mini-card__tx">{textC || '正文可改'}</div>}
        </div>
      </div>,
      '#0b1120',
    );
  }
  // sign：真实牌面绘制（与 3D 上屏同一函数）
  return box(<canvas ref={ref} style={{ width: '100%', height: '100%', objectFit: 'contain' }} />, '#0b1120');
}

/* ========================================================================== */
/* 版式设计器（展签 / 标签卡共用）：预设 + 强调色/底色/字色 + 圆角/对齐/显示项  */
/* ========================================================================== */
export function LayoutField({
  draft,
  patch,
  hint,
}: {
  draft: TemplatePackInput;
  patch: (p: Partial<TemplatePackInput>) => void;
  hint?: string;
}) {
  const ex = extraOf(draft);
  const L = layoutOf(draft) ?? {};
  const set = (p: Partial<PanelLayout>) => {
    const next = sanitizePanelLayout({ ...L, ...p });
    const extra = { ...ex };
    if (next) extra.layout = next; else delete extra.layout;
    patch({ extra });
  };
  const pickColor = (key: 'accent' | 'bg' | 'fg', val: string) => set({ [key]: val } as Partial<PanelLayout>);
  const hex = (v: string | undefined, dft: string) => (/^#([0-9a-fA-F]{6})$/.test(v ?? '') ? v! : dft);
  const swatch = (key: 'accent' | 'bg' | 'fg', label: string, dft: string) => {
    const v = hex(L[key], dft);
    return (
      <label className="tpl-swatch" title={`${label} ${v}`}>
        <input type="color" value={v} onChange={(e) => pickColor(key, e.target.value)} aria-label={label} />
        <i style={{ background: v }} />
        <span className="tpl-swatch__k">{label}</span>
        <span className="tpl-swatch__v">{v.toUpperCase()}</span>
      </label>
    );
  };
  const toggle = (key: 'showTitle' | 'showRows' | 'showText', label: string) => (
    <button
      type="button"
      className="tpl-toggle"
      aria-pressed={L[key] !== false}
      onClick={() => set({ [key]: L[key] === false } as Partial<PanelLayout>)}
    >
      {label}
    </button>
  );

  return (
    <div className="tpl-field tpl-layout-field" data-form-tab="layout" style={{ gridColumn: '1 / -1' }}>
      <div className="tpl-layout-field__hd">
        <div className="tpl-field__label" style={{ margin: 0 }}>{tf('版式设计（配色 / 形状 / 显示项）')}</div>
        <button type="button" className="tpl-layout__reset" onClick={() => patch({ extra: { ...ex, layout: undefined } })}>
          {tf('恢复默认')}
        </button>
      </div>

      <div className="tpl-layout">
        {/* ① 预设 */}
        <div className="tpl-layout__sec">
          <span className="tpl-layout__cap">{tf('预设')}</span>
          <div className="tpl-layout__chips">
            {(Object.keys(LAYOUT_PRESETS) as Array<keyof typeof LAYOUT_PRESETS>).map((k) => (
              <button
                key={k}
                type="button"
                className="tpl-chip"
                aria-pressed={(L.preset ?? 'standard') === k}
                onClick={() => set({ ...LAYOUT_PRESETS[k].layout, preset: k as PanelLayout['preset'] })}
              >
                {LAYOUT_PRESETS[k].label}
              </button>
            ))}
          </div>
        </div>

        {/* ② 配色 */}
        <div className="tpl-layout__sec">
          <span className="tpl-layout__cap">{tf('配色')}</span>
          <div className="tpl-swatches">
            {swatch('accent', tf('强调色'), '#ffcf7d')}
            {swatch('bg', tf('底色'), '#0b1220')}
            {swatch('fg', tf('字色'), '#e6edf8')}
          </div>
        </div>

        {/* ③ 形状与排版 */}
        <div className="tpl-layout__sec">
          <span className="tpl-layout__cap">{tf('形状与排版')}</span>
          <div className="tpl-grid2">
            <div className="tpl-opt">
              <span className="tpl-opt__lb">{tf('圆角')}</span>
              <InputNumber size="small" min={0} max={40} value={L.radius ?? 20} onChange={(v) => set({ radius: Number(v) })} suffix="px" style={{ width: '100%' }} />
            </div>
            <div className="tpl-opt">
              <span className="tpl-opt__lb">{tf('标题字号倍数')}</span>
              <InputNumber size="small" min={0.8} max={1.4} step={0.05} value={L.titleScale ?? 1} onChange={(v) => set({ titleScale: Number(v) })} suffix="×" style={{ width: '100%' }} />
            </div>
            <div className="tpl-opt">
              <span className="tpl-opt__lb">{tf('对齐')}</span>
              <Segmented block size="small" value={L.align ?? 'left'} options={[{ value: 'left', label: tf('左对齐') }, { value: 'center', label: tf('居中') }]} onChange={(v) => set({ align: v as 'left' | 'center' })} />
            </div>
            <div className="tpl-opt">
              <span className="tpl-opt__lb">{tf('参数行')}</span>
              <Segmented block size="small" value={L.rowStyle ?? 'kv'}
                options={[{ value: 'kv', label: tf('左右') }, { value: 'stack', label: tf('上下') }]}
                onChange={(v) => set({ rowStyle: v as 'kv' | 'stack' })} />
            </div>
          </div>
        </div>

        {/* ④ 显示项 */}
        <div className="tpl-layout__sec">
          <span className="tpl-layout__cap">{tf('显示内容')}</span>
          <div className="tpl-layout__chips">
            {toggle('showTitle', tf('标题'))}
            {toggle('showRows', tf('参数行'))}
            {toggle('showText', tf('正文'))}
            <button type="button" className="tpl-toggle" aria-pressed={L.divider === true} onClick={() => set({ divider: L.divider !== true })}>
              {tf('分隔线')}
            </button>
          </div>
        </div>

        {/* ⑤ 页脚 */}
        <div className="tpl-layout__sec">
          <span className="tpl-layout__cap">{tf('页脚')}</span>
          <Input size="small" value={L.footer ?? ''} placeholder={tf('留空 = 不显示（最多 40 字）')} maxLength={40} onChange={(e) => set({ footer: e.target.value })} />
        </div>
      </div>
      <div className="tpl-field__hint">{hint ?? '预设只是起点；改色/圆角/对齐/显示项都会写进版式令牌，编辑器 3D 贴片与展厅渲染同一份（不写 HTML/CSS，无 XSS 面）。'}</div>
    </div>
  );
}

/* ---------------- 表单单字段（模块级！） ----------------
 * ★ 2026-11-10 修「正文输一个字就失去焦点」：Field 之前定义在 PackForm 内部，
 *   每次 setState 都生成新的组件类型 → React 卸载重挂整棵子树，输入框每敲一个字就丢焦点。
 *   提到模块级后组件类型稳定，输入连续。 */
function Field({ label, children, hint, wide, group }: { label: string; children: ReactNode; hint?: string; wide?: boolean; group?: 'basic' | 'content' | 'layout' }) {
  return (
    <div className="tpl-field" data-form-tab={group ?? 'basic'} style={wide ? { gridColumn: '1 / -1' } : undefined}>
      <div className="tpl-field__label">{label}</div>
      {children}
      {hint && <div className="tpl-field__hint">{hint}</div>}
    </div>
  );
}

/* ========================================================================== */
/* 表单：按 kind 渲染各自规范                                                 */
/* ========================================================================== */
export function PackForm({
  kind,
  draft,
  patch,
  formTab = 'basic',
}: {
  kind: PackKind;
  draft: TemplatePackInput;
  patch: (p: Partial<TemplatePackInput>) => void;
  /** 抽屉页签：基本 / 内容 / 版式（同一表单按组显隐，切页签不丢输入） */
  formTab?: 'basic' | 'content' | 'layout';
}) {
  const ex = extraOf(draft);
  const patchExtra = (p: Record<string, unknown>) => patch({ extra: { ...ex, ...p } });

  /**
   * 视频来源写盘：列表原样存 extra.sources（保留编辑中的空行），
   * assetUrl 取**第一条非空**（落位/预览/展厅只认它）。
   */
  const applySources = (list: VideoSource[]) => {
    const rows = list.map((s) => ({ ...s, url: s.url.trim() }));
    const primary = rows.find((s) => s.url)?.url ?? '';
    patch({ extra: { ...ex, sources: rows }, assetUrl: primary });
  };

  /** 表单字段：宽字段（参数行/正文/来源列表…）横跨两列 */
  return (
    <div className="tpl-form" data-form-tab={formTab}>
      {/* ① 子类型（四类各不相同） */}
      <Field label={kind === 'poster' ? '版式' : kind === 'video' ? '视频类型' : kind === 'sign' ? '牌面变体' : kind === 'card' ? '卡类型' : '分辨率档'}
        hint={kind === 'sign' ? '变体决定默认尺寸与文案骨架（铭牌=参数行 / 讲解=卖点 / 安全=警示）' : '决定落位默认尺寸，可在每套里微调'}>
        <Segmented
          block
          value={draft.variant || VARIANTS[kind][0].value}
          options={VARIANTS[kind]}
          onChange={(v) => {
            const variant = v as string;
            patch({ variant, size: sizeOfVariant(kind, variant) });
            // ★ 标签卡：卡类型同时写 extra.cardKind（列表/预览/落位都以它为准），切换即换案例
            if (kind === 'card') patchExtra({ cardKind: variant });
          }}
        />
      </Field>

      {/* ② 名称 + 一句话说明（四类共用，但话术不同） */}
      <Field label={kind === 'sign' ? '牌面标题' : kind === 'screen' ? '大屏名称' : '模板名称'}>
        <Input value={draft.name} maxLength={60} onChange={(e) => patch({ name: e.target.value })} />
      </Field>

      {/* ③ 各自的内容模型 */}
      {kind === 'poster' && (
        <>
          <Field wide group="content" label={tf('主视觉图（JPG/PNG）')} hint="建议与版式同比例；会按 contain 铺满贴片">
            <Input value={draft.assetUrl} placeholder={tf('https://… 或 /app/…')} onChange={(e) => patch({ assetUrl: e.target.value })} />
          </Field>
          <Field group="content" label={tf('副标题 / 说明')}>
            <Input value={draft.desc} maxLength={140} onChange={(e) => patch({ desc: e.target.value })} />
          </Field>
          <Field group="content" label={tf('点击跳转（可选）')} hint="落位后在 3D 里点这张海报会打开该页面（写进面板交互，不是摆样子）">
            <Input value={str(ex.link)} placeholder="https://…" onChange={(e) => patchExtra({ link: e.target.value })} />
          </Field>
          <LayoutField draft={draft} patch={patch} hint="海报版式令牌控制「标题条 / 页脚 / 强调色 / 对齐」，3D 贴片会把标题叠在主视觉上（不配置则只显示原图）。" />
        </>
      )}

      {kind === 'video' && (
        <>
          {/* ★ 2026-11-09 来源列表（用户：本地与链接都支持、要列表）：
              第一个是「主用」→ 同步写回 assetUrl（落位/预览/展厅都只认它，旧数据零变化）。
              本地文件走站内 /app 地址（同源最稳、不受防盗链影响）；链接支持 mp4/webm 与 HLS。 */}
          <Field
            wide
            group="content"
            label={tf('视频来源（本地与链接都支持，第一条为主用）')}
            hint={draft.variant === 'live'
              ? '直播源建议直接填 HLS(.m3u8) 链接；编辑器已内置 hls.js 按需加载'
              : '本地文件上传后得到站内地址（同源、最稳）；外链支持 mp4/webm 直链'}
          >
            {(videoSources(draft).length ? videoSources(draft) : []).map((s, i, arr) => (
              <div key={i} className="tpl-src-row">
                <Select
                  size="small"
                  value={s.type}
                  style={{ width: 106 }}
                  options={[{ value: 'local', label: tf('本地文件') }, { value: 'link', label: tf('外部链接') }]}
                  onChange={(type) => {
                    // ★ 只改这一条的来源类型，**不要**顺带把它提到第一位：
                    //   旧写法调了 afterPrimary ⇒ 给第 2 条改类型会把"主用"悄悄换掉，
                    //   用户保存后落位/预览用的视频就变了（真实逻辑 bug）。
                    const list = [...arr]; list[i] = { ...list[i], type: type as 'local' | 'link' };
                    applySources(list);
                  }}
                />
                <Input
                  size="small"
                  style={{ flex: 1 }}
                  value={s.url}
                  placeholder={s.type === 'local' ? '/app/scene-notes/xxx.mp4（用右侧上传）' : 'https://…/intro.mp4'}
                  onChange={(e) => {
                    const list = [...arr]; list[i] = { ...list[i], url: e.target.value };
                    applySources(list);
                  }}
                />
                {i === 0 ? (
                  <Tag color="blue" className="tpl-src-row__primary">{tf('主用')}</Tag>
                ) : (
                  <Tooltip title={tf('设为主用（落位/预览使用这条）')}>
                    <Button
                      size="small"
                      className="tpl-src-row__primary"
                      onClick={() => applySources(afterPrimary(arr, i))}
                    >
                      设为主用
                    </Button>
                  </Tooltip>
                )}
                <Button
                  size="small"
                  danger
                  type="text"
                  icon={<DeleteOutlined />}
                  aria-label={tf('删除这条来源')}
                  onClick={() => applySources(arr.filter((_, j) => j !== i))}
                />
              </div>
            ))}
            <div className="tpl-src-acts">
              <Button size="small" icon={<LinkOutlined />} onClick={() => applySources([...videoSources(draft), { type: 'link', url: '' }])}>
                添加链接
              </Button>
              <Upload
                accept="video/*"
                showUploadList={false}
                beforeUpload={async (file) => {
                  try {
                    const url = await uploadNoteVideo(file as File);
                    applySources([...videoSources(draft), { type: 'local', url, name: file.name }]);
                    message.success(tf('本地视频已上传，已加入来源列表'));
                  } catch (err) {
                    message.error(`上传失败：${err instanceof Error ? err.message : tf('未知错误')}`);
                  }
                  return false; // 走自有上传，不用 antd 的默认请求
                }}
              >
                <Button size="small" icon={<UploadOutlined />}>{tf('上传本地视频')}</Button>
              </Upload>
            </div>
            {videoSources(draft).length === 0 && (
              <div style={{ fontSize: 12, color: '#7f8ba3', marginTop: 6 }}>{tf('还没有来源：可上传本地视频或添加一条链接')}</div>
            )}
          </Field>
          <Field group="content" label={tf('封面图（可选，列表与加载期展示）')}>
            <Input value={draft.thumbUrl} placeholder="https://…/cover.jpg" onChange={(e) => patch({ thumbUrl: e.target.value })} />
          </Field>
          <Field group="content" label={tf('声音策略')} hint="循环与静音起播由渲染层固定（防播完定格 / 浏览器自动播放策略），这里只选声音">
            <Segmented
              value={draft.audioMode}
              options={[{ value: 'near', label: tf('近场出声') }, { value: 'muted', label: tf('静音') }, { value: 'always', label: tf('始终出声') }]}
              onChange={(v) => patch({ audioMode: v as 'near' | 'muted' | 'always' })}
            />
          </Field>
        </>
      )}

      {kind === 'sign' && (
        <>
          <Field wide group="content" label={tf('参数行（铭牌/讲解的核心：一行一个 K-V）')} hint="落位后显示为「左键值右」，与 3D 牌面一致">
            {(signRows(draft).length ? signRows(draft) : [{ k: '', v: '' }]).map((r, i) => (
              <div key={i} style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
                <Input style={{ flex: 1 }} placeholder={tf('名称（如 轴承温度）')} value={r.k}
                  onChange={(e) => {
                    const rows = [...signRows(draft)]; rows[i] = { ...rows[i], k: e.target.value };
                    patchExtra({ rows });
                  }} />
                <Input style={{ flex: 1 }} placeholder="值 / 数据槽位（如 62.4 或 {{温度}}）" value={r.v}
                  onChange={(e) => {
                    const rows = [...signRows(draft)]; rows[i] = { ...rows[i], v: e.target.value };
                    patchExtra({ rows });
                  }} />
                <Button
                  size="small"
                  danger
                  type="text"
                  icon={<DeleteOutlined />}
                  aria-label={tf('删除这一行')}
                  onClick={() => {
                    const rows = signRows(draft).filter((_, j) => j !== i);
                    patchExtra({ rows });
                  }}
                />
              </div>
            ))}
            <Button size="small" type="dashed" icon={<PlusOutlined />} onClick={() => patchExtra({ rows: [...signRows(draft), { k: '', v: '' }] })}>
              加一行
            </Button>
          </Field>
          <Field wide group="content" label={tf('正文 / 说明（可选，参数行下方）')}>
            <Input.TextArea value={draft.text} autoSize={{ minRows: 2, maxRows: 5 }}
              onChange={(e) => patch({ text: e.target.value })} />
          </Field>
          <Field
            group="content"
            label={tf('默认开启解读播放')}
            hint="落位后的展签自动带「自动讲解」：展厅里点一下展签即朗读（标题 → 参数行 → 正文），发布时自动合成语音文件。★ 受浏览器自动播放策略约束，不会无人点击就出声——点击展签本身就是手势"
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <Switch checked={signAutoNarrate(draft)} onChange={(v) => patchExtra({ autoNarrate: v })} />
              <span style={{ fontSize: 12, color: '#7f8ba3' }}>
                {signAutoNarrate(draft) ? '开启（推荐）· 点击展签即讲解' : '关闭 · 只显示文字'}
              </span>
            </div>
          </Field>
          <LayoutField draft={draft} patch={patch} />
          <Field wide group="content" label={tf('数据槽位（配了才显示实时读数）')} hint="展厅/发布后按刷新间隔轮询取数；编辑器内显示占位">
            {(Array.isArray(ex.slots) ? (ex.slots as Array<{ label: string; path: string; unit?: string }>) : []).map((s, i, arr) => (
              <div key={i} style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
                <Input style={{ flex: 1 }} placeholder={tf('槽位名')} value={s.label} onChange={(e) => {
                  const slots = [...arr]; slots[i] = { ...slots[i], label: e.target.value }; patchExtra({ slots });
                }} />
                <Input style={{ flex: 1.4 }} placeholder={tf('JSON 路径（env.temperature 或 $.temp）')} value={s.path} onChange={(e) => {
                  const slots = [...arr]; slots[i] = { ...slots[i], path: e.target.value }; patchExtra({ slots });
                }} />
                <Input style={{ width: 64 }} placeholder={tf('单位')} value={s.unit ?? ''} onChange={(e) => {
                  const slots = [...arr]; slots[i] = { ...slots[i], unit: e.target.value }; patchExtra({ slots });
                }} />
                <Button
                  size="small"
                  danger
                  type="text"
                  icon={<DeleteOutlined />}
                  aria-label={tf('删除这个槽位')}
                  onClick={() => patchExtra({ slots: arr.filter((_, j) => j !== i) })}
                />
              </div>
            ))}
            <Button size="small" type="dashed" icon={<PlusOutlined />} onClick={() => patchExtra({
              slots: [...(Array.isArray(ex.slots) ? ex.slots as unknown[] : []), { label: '', path: '', unit: '' }],
            })}>{tf('加槽位')}</Button>
          </Field>
        </>
      )}

      {kind === 'card' && (
        <>
          <Field group="content" label={tf('像素尺寸（屏幕空间）')} hint="不随距离缩放；与 3D 浮层卡同一尺寸口径（80~800 × 48~400）">
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <InputNumber min={80} max={800} step={10} value={cardSizePxOf(draft).w} addonBefore="宽"
                onChange={(v) => patchExtra({ sizePx: { ...cardSizePxOf(draft), w: Number(v) || 240 } })} />
              <InputNumber min={48} max={400} step={8} value={cardSizePxOf(draft).h} addonBefore="高"
                onChange={(v) => patchExtra({ sizePx: { ...cardSizePxOf(draft), h: Number(v) || 104 } })} />
              <span style={{ fontSize: 12, color: '#8a94a6' }}>px</span>
            </div>
          </Field>
          <Field wide group="content" label={tf('参数行（实体/指标卡的核心：一行一个 K-V）')} hint="落位后写入卡片内容行（左键值右）">
            {(signRows(draft).length ? signRows(draft) : [{ k: '', v: '' }]).map((r, i) => (
              <div key={i} style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
                <Input style={{ flex: 1 }} placeholder={tf('名称（如 状态）')} value={r.k}
                  onChange={(e) => {
                    const rows = [...signRows(draft)]; rows[i] = { ...rows[i], k: e.target.value };
                    patchExtra({ rows });
                  }} />
                <Input style={{ flex: 1 }} placeholder="值 / 数据槽位（如 运行中 或 {{状态}}）" value={r.v}
                  onChange={(e) => {
                    const rows = [...signRows(draft)]; rows[i] = { ...rows[i], v: e.target.value };
                    patchExtra({ rows });
                  }} />
                <Button size="small" danger type="text" icon={<DeleteOutlined />} aria-label={tf('删除这一行')}
                  onClick={() => patchExtra({ rows: signRows(draft).filter((_, j) => j !== i) })} />
              </div>
            ))}
            <Button size="small" type="dashed" icon={<PlusOutlined />} onClick={() => patchExtra({ rows: [...signRows(draft), { k: '', v: '' }] })}>{tf('加一行')}</Button>
          </Field>
          <Field wide group="content" label={tf('正文（文本 / 提醒 / 警示卡）')}>
            <Input.TextArea value={draft.text} autoSize={{ minRows: 2, maxRows: 4 }} onChange={(e) => patch({ text: e.target.value })} />
          </Field>
          <LayoutField draft={draft} patch={patch} hint="标签卡版式令牌直接映射到浮层卡 CSS 变量（底色/强调色/圆角/对齐/显示项），预览与 3D 浮层同源。" />
        </>
      )}

      {kind === 'screen' && (
        <>
          <Field wide group="content" label={tf('入口页（index.html 或其上级目录）')} hint="必须是可内嵌的同源页面；外部站点若设 X-Frame-Options 会被浏览器拒绝">
            <Input value={draft.assetUrl} placeholder="/app/dashboard-templates/xxx/index.html" onChange={(e) => patch({ assetUrl: e.target.value })} />
          </Field>
          <Field group="content" label={tf('承载方式')} hint="iframe = 可交互（面板内按钮可点）；纹理 = 可被墙体遮挡、可进截图">
            <Segmented
              value={str(ex.mode, 'iframe')}
              options={[{ value: 'iframe', label: tf('iframe（可交互）') }, { value: 'texture', label: tf('纹理（可遮挡）') }]}
              onChange={(v) => patchExtra({ mode: v })}
            />
          </Field>
          <Field group="content" label={tf('封面图（可选，用于列表缩略）')}>
            <Input value={draft.thumbUrl} placeholder="https://…/poster.jpg" onChange={(e) => patch({ thumbUrl: e.target.value })} />
          </Field>
        </>
      )}

      {/* ④ 尺寸（按类给不同步进与提示） */}
      <Field label={tf('落位默认尺寸（米）')} hint={kind === 'poster' ? '按版式自动给建议，可微调' : kind === 'sign' ? '铭牌类通常 0.3~0.7m' : '大屏按真实视频墙给'}>
        <div style={{ display: 'flex', gap: 8 }}>
          <InputNumber min={0.05} max={200} step={0.05} value={draft.size.w} addonBefore="宽"
            onChange={(v) => patch({ size: { ...draft.size, w: Number(v) || 1 } })} />
          <InputNumber min={0.05} max={200} step={0.05} value={draft.size.h} addonBefore="高"
            onChange={(v) => patch({ size: { ...draft.size, h: Number(v) || 1 } })} />
          <Tooltip title={tf('按当前变体的标准比例重置')}>
            <Button size="small" onClick={() => patch({ size: sizeOfVariant(kind, draft.variant || VARIANTS[kind][0].value) })}>{tf('标准比例')}</Button>
          </Tooltip>
        </div>
      </Field>

      {/* ⑤ 通用 */}
      <Field label={tf('启用 / 排序')}>
        <div style={{ display: 'flex', gap: 16, alignItems: 'center' }}>
          <Switch checked={draft.enabled} onChange={(v) => patch({ enabled: v })} />
          <InputNumber min={0} max={9999} value={draft.sort} onChange={(v) => patch({ sort: Number(v) || 0 })} style={{ width: 100 }} />
        </div>
      </Field>
    </div>
  );
}

/** 列表卡片上的一行"规格摘要"（每类读法不同） */
export function packSummary(kind: PackKind, d: TemplatePackInput): ReactNode {
  const v = VARIANT_LABEL(kind, d.variant || VARIANTS[kind][0].value);
  if (kind === 'sign') {
    const n = signRows(d).filter((r) => r.k).length;
    return <><Tag>{v}</Tag><Tag>{n} 行参数</Tag><Tag>{d.size.w}×{d.size.h} m</Tag>
      <Tag color={signAutoNarrate(d) ? 'green' : undefined}>{signAutoNarrate(d) ? '自动讲解' : '无讲解'}</Tag></>;
  }
  if (kind === 'video') {
    const src = videoSources(d).filter((s) => s.url);
    const locals = src.filter((s) => s.type === 'local').length;
    const links = src.length - locals;
    return <><Tag color={d.variant === 'live' ? 'orange' : 'blue'}>{v}</Tag>
      <Tag color="cyan">{src.length} 个来源</Tag>
      {locals > 0 && <Tag>本地 {locals}</Tag>}
      {links > 0 && <Tag>链接 {links}</Tag>}
      <Tag>{d.audioMode === 'muted' ? '静音' : d.audioMode === 'always' ? '出声' : '近场'}</Tag>
      </>;
  }
  if (kind === 'poster') {
    return <><Tag>{v}</Tag><Tag>{d.size.w}×{d.size.h} m</Tag>{str(extraOf(d).link) && <Tag color="geekblue">{tf('可跳转')}</Tag>}</>;
  }
  if (kind === 'card') {
    const px = cardSizePxOf(d);
    const n = signRows(d).filter((r) => r.k).length;
    return <><Tag color="purple">{tf('标签卡')}</Tag><Tag>{px.w}×{px.h} px</Tag>{n > 0 && <Tag>{n} 行</Tag>}{extraOf(d).layout ? <Tag color="green">{tf('自定义版式')}</Tag> : null}</>;
  }
  const ex = extraOf(d);
  return <><Tag color="purple">{v}</Tag><Tag>{str(ex.mode, 'iframe') === 'iframe' ? '可交互' : '可遮挡'}</Tag></>;
}
