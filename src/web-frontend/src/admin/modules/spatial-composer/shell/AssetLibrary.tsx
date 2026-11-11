/**
 * 组件库：海报 / 视频 / 面板 / 展签 / 标签卡 五页签
 * —— 设计依据：OK编辑器核心设计 §3.2 下半部分（点卡片 → 在 3D 场景中生成实例）
 *
 * ★ 资产来源单一真源：
 *   「面板」页签直接吃后台大屏模板库 `DASHBOARD_TEMPLATES`（已接入 10 套，外部数据已打通），
 *   海报缩略图走 `templatePosterUrl`（后端 /app 静态挂载），不另存一份清单。
 *   「海报 / 视频 / 展签」页签是**成套模板包**登记（版式 + 默认尺寸 + 数据通道），
 *   落位逻辑下一步接画布点选，届时与面板走同一条 materialize 通道。
 */
import { useEffect, useMemo, useState } from 'react';
import { message } from 'antd';
import {
  DASHBOARD_TEMPLATES,
  templatePosterUrl,
  type DashboardTemplate,
} from '../../dashboard-templates/dashboardTemplates';
import { listPacks, type TemplatePack } from '../../dashboard-templates/templatePacksApi';
import type { PanelLayout } from '@/showroom/panelLayout';
import { Ic } from './icons';
import { tf } from '@/i18n/dict';

export type LibKind = 'poster' | 'video' | 'panel' | 'sign' | 'card';

export interface LibItem {
  key: string;
  kind: LibKind;
  name: string;
  sub: string;
  thumb?: string;
  /** 大屏模板才有的原始记录 */
  tpl?: DashboardTemplate;
  /**
   * 落位后的默认尺寸（米）。★ 必须由模板包给，不能让画布内核用自己的兜底
   * （内核兜底是"底模最长边×12%、上限 0.66m"——在 30m 大佛寺场景里海报只有 0.66m，像贴纸）。
   */
  size?: { w: number; h: number };
  /** 后台维护的资源地址：海报=图片、视频=视频直链（落位后写进 panel.binding.resource） */
  assetUrl?: string;
  /** 展签正文母版（落位后写进 panel.text） */
  text?: string;
  /** 视频声音策略 */
  audioMode?: 'near' | 'muted' | 'always';
  /** 海报「点击跳转」→ 落位后写 panel.interaction.openUrl */
  link?: string;
  /** 展签参数行 → 落位后合并为 panel.text（无数据槽位时显示静态参数） */
  rows?: Array<{ k: string; v: string }>;
  /** 展签数据槽位 → 落位后预填 panel.binding.fields（作者只需在右栏选数据源即可出实时读数） */
  slots?: Array<{ label: string; path: string; unit?: string }>;
  /** 展签「默认开启解读播放」→ 落位后写 panel.autoRead（缺省=开） */
  autoNarrate?: boolean;
  /** 标签卡（屏幕空间浮层卡）的卡片类型，落位后按预设写入 */
  cardKind?: 'entity' | 'text' | 'kpi' | 'reminder' | 'alert';
  /** 标签卡像素尺寸（不随距离缩放） */
  sizePx?: { w: number; h: number };
  /** ★ 自定义版式令牌（模板库 extra.layout；缺省 = 历史样式） */
  layout?: PanelLayout;
  /** 来源：后台模板库 / 编辑器内置兜底 */
  from?: 'server' | 'builtin';
}

const SIGN_PACKS: LibItem[] = [
  { key: 'sign-plate', kind: 'sign', name: '设备参数铭牌', sub: 'sign 面板 · 190×116px', size: { w: 0.6, h: 0.36 } },
  { key: 'sign-card', kind: 'sign', name: '商品讲解卡', sub: 'sign 面板 · 210×96px', size: { w: 0.6, h: 0.28 } },
  { key: 'sign-safety', kind: 'sign', name: '安全告知牌', sub: 'alert 卡片 · 176×104px', size: { w: 0.55, h: 0.32 } },
  // ★ 2026-11-09 案例模板（与后台 seed 同步；离线兜底也能落出参数行）
  { key: 'sign-plot', kind: 'sign', name: '地块标签卡（球场）', sub: '编号 · 规格 · 状态', size: { w: 0.9, h: 0.52 },
    rows: [{ k: '编号', v: '9-2 号场' }, { k: '规格', v: '8v8 / 9v9' }, { k: '状态', v: '开放' }] },
  { key: 'sign-field', kind: 'sign', name: '场地区域卡（天然场）', sub: '名称 · 用途 · 时段', size: { w: 0.9, h: 0.52 },
    rows: [{ k: '名称', v: '3 号天然场' }, { k: '用途', v: '训练 / 比赛' }, { k: '时段', v: '06:00–22:00' }] },
  { key: 'sign-device', kind: 'sign', name: '设备状态卡', sub: '设备 · 状态 · 负责人', size: { w: 0.8, h: 0.46 },
    rows: [{ k: '设备', v: '3# 泵' }, { k: '状态', v: '运行中' }, { k: '负责人', v: '李明' }] },
  { key: 'sign-patrol', kind: 'sign', name: '巡检点位卡', sub: '点位 · 频次 · 上次巡检', size: { w: 0.8, h: 0.46 },
    rows: [{ k: '点位', v: 'A2 配电柜' }, { k: '频次', v: '每班 1 次' }, { k: '上次', v: '2026-11-09 08:20' }] },
];
/**
 * 标签卡（屏幕空间浮层卡）案例模板
 * ★ 参考「地块标签卡」：卡面是标题 + 2~3 行参数，卡片与锚点之间由 OverlayLayer 统一画
 *   L 形虚线引线（几何在 overlay/leaderPath.ts，单测覆盖）。落位走画布内核 drop-card，
 *   随后由壳把 title / content.rows / sizePx 写进卡片（预设只在这里维护一份）。
 */
const CARD_PACKS: LibItem[] = [
  { key: 'card-plot', kind: 'card', name: '地块标签卡', sub: '编号 · 规格 · 状态', cardKind: 'entity', sizePx: { w: 240, h: 104 },
    rows: [{ k: '编号', v: '9-2 号场' }, { k: '规格', v: '8v8 / 9v9' }, { k: '状态', v: '开放' }] },
  { key: 'card-field', kind: 'card', name: '场地区域卡', sub: '名称 · 用途 · 时段', cardKind: 'entity', sizePx: { w: 240, h: 104 },
    rows: [{ k: '名称', v: '3 号天然场' }, { k: '用途', v: '训练 / 比赛' }, { k: '时段', v: '06:00–22:00' }] },
  { key: 'card-device', kind: 'card', name: '设备状态卡', sub: '设备 · 状态 · 负责人', cardKind: 'entity', sizePx: { w: 220, h: 96 },
    rows: [{ k: '设备', v: '3# 泵' }, { k: '状态', v: '运行中' }, { k: '负责人', v: '李明' }] },
  { key: 'card-patrol', kind: 'card', name: '巡检点位卡', sub: '点位 · 频次 · 上次', cardKind: 'entity', sizePx: { w: 220, h: 96 },
    rows: [{ k: '点位', v: 'A2 配电柜' }, { k: '频次', v: '每班 1 次' }, { k: '上次', v: '08:20' }] },
  { key: 'card-exhibit', kind: 'card', name: '展品说明卡', sub: '展品 · 年代 · 材质', cardKind: 'entity', sizePx: { w: 240, h: 104 },
    rows: [{ k: '展品', v: '青瓷梅瓶' }, { k: '年代', v: '南宋' }, { k: '材质', v: '龙泉窑青瓷' }] },
  { key: 'card-notice', kind: 'card', name: '安全提示卡', sub: '警示 · 正文可改', cardKind: 'alert', sizePx: { w: 240, h: 96 },
    text: tf('请勿靠近运转设备') },
];

const POSTER_PACKS: LibItem[] = [  { key: 'poster-main', kind: 'poster', name: '产品主视觉', sub: 'image 面板 · 2.0×2.8m', size: { w: 2.0, h: 2.8 } },
  { key: 'poster-flow', kind: 'poster', name: '工艺流程图', sub: 'image 面板 · 3.8×2.4m', size: { w: 3.8, h: 2.4 } },
  { key: 'poster-shot', kind: 'poster', name: '拍照海报位', sub: '复用实例 posterImage', size: { w: 2.0, h: 2.8 } },
];
const VIDEO_PACKS: LibItem[] = [
  { key: 'video-intro', kind: 'video', name: '商品介绍视频', sub: 'video 面板 · 近场出声', size: { w: 3.2, h: 1.8 } },
  { key: 'video-loop', kind: 'video', name: '循环宣传片', sub: 'video 面板 · 静音合规', size: { w: 4.8, h: 2.7 } },
];

/**
 * 五个页签与后台「模板库」一一对应（海报/视频/面板=大屏/展签/标签卡）。
 * ★ 2026-11-10（用户：五个按钮别浪费空间、一栏图标；且展签与标签卡图标不能一样）：
 *   改为一栏图标按钮；两者共用一个"sign"图标会让人误以为是一类东西 —— 实际完全不同：
 *     · 展签 sign  = 3D 空间里的**实体标牌**（米制贴片、可被墙遮挡，落位走 drop-panel）
 *     · 标签卡 card = **屏幕空间浮层卡**（像素尺寸、不随距离缩放、带 L 形引线，落位走 drop-card）
 *   因此后台也始终是「展签」「标签卡」两个独立页签、两份清单。
 */
const TABS: Array<{ id: LibKind; label: string; icon: 'image' | 'video' | 'chart' | 'tag' | 'idcard'; desc: string }> = [
  { id: 'poster', label: tf('海报'), icon: 'image', desc: '图片面板（米制贴片）' },
  { id: 'video', label: tf('视频'), icon: 'video', desc: '视频面板（近场/静音/始终出声）' },
  { id: 'panel', label: tf('面板'), icon: 'chart', desc: '大屏模板（iframe / 纹理承载）' },
  { id: 'sign', label: tf('展签'), icon: 'tag', desc: '实体标牌：米制贴片，可被墙遮挡' },
  { id: 'card', label: tf('标签卡'), icon: 'idcard', desc: '屏幕浮层卡：像素尺寸 + L 形引线' },
];

/** 与后台「模板库」页签名对齐，用于底部来源提示 */
const TAB_CN: Record<LibKind, string> = { poster: '海报', video: '视频', panel: '大屏模板', sign: '展签', card: '标签卡' };

interface Props {
  /** 当前已选中的模板（由页面持有，画布落位时消费） */
  pendingKey: string | null;
  onPick: (item: LibItem) => void;
}

export function AssetLibrary({ pendingKey, onPick }: Props) {
  const [tab, setTab] = useState<LibKind>('poster');
  /** 分区可折叠：与「空间与模型 / 标注与面板 / 空间坐标」同级同交互 */
  const [open, setOpen] = useState(true);

  /**
   * ★ 后台模板库（同源）：海报/视频/展签 优先读 `template-packs`，
   *   拿到空/失败才回落到内置包 —— 保证「后端没起也能继续摆」，且后台改完即时生效。
   */
  const [remote, setRemote] = useState<Partial<Record<LibKind, LibItem[]>>>({});
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [ps, vs, ss, cs] = await Promise.all([
          listPacks('poster', true), listPacks('video', true), listPacks('sign', true), listPacks('card', true),
        ]);
        if (!alive) return;
        const map = (rows: TemplatePack[], kind: LibKind): LibItem[] => rows.map((r) => ({
          key: r.id,
          kind,
          name: r.name,
          sub: `${r.desc || '模板包'} · ${r.size.w}×${r.size.h}m`,
          thumb: r.thumbUrl || (kind === 'video' ? undefined : r.assetUrl || undefined),
          size: r.size,
          assetUrl: r.assetUrl,
          text: r.text,
          audioMode: r.audioMode,
          link: typeof r.extra?.link === 'string' ? r.extra.link : undefined,
          rows: Array.isArray(r.extra?.rows) ? (r.extra.rows as Array<{ k: string; v: string }>) : undefined,
          // ★ 展签「默认开启解读播放」：模板未写该字段 = 开（新语义），显式 false 才关
          autoNarrate: r.extra?.autoNarrate !== false,
          slots: Array.isArray(r.extra?.slots)
            ? (r.extra.slots as Array<{ label: string; path: string; unit?: string }>)
            : undefined,
          // ★ 标签卡专属（2026-11-10 打通）：卡类型 / 像素尺寸 / 版式令牌
          cardKind: typeof r.extra?.cardKind === 'string' ? (r.extra.cardKind as LibItem['cardKind']) : undefined,
          sizePx: (r.extra?.sizePx && typeof r.extra.sizePx === 'object')
            ? { w: Number((r.extra.sizePx as { w?: unknown }).w) || 240, h: Number((r.extra.sizePx as { h?: unknown }).h) || 104 }
            : undefined,
          layout: (r.extra?.layout && typeof r.extra.layout === 'object')
            ? (r.extra.layout as PanelLayout)
            : undefined,
          from: 'server',
        }));
        setRemote({ poster: map(ps, 'poster'), video: map(vs, 'video'), sign: map(ss, 'sign'), card: map(cs, 'card') });
      } catch {
        // 静默回落内置包：模板库是"锦上添花"，不能因为它挂了就让人无法编辑
      }
    })();
    return () => { alive = false; };
  }, []);

  const panels = useMemo<LibItem[]>(
    () => DASHBOARD_TEMPLATES.map((t) => ({
      key: t.id,
      kind: 'panel' as LibKind,
      name: t.name,
      sub: `${t.category} · 数据已连通`,
      thumb: templatePosterUrl(t),
      tpl: t,
      /** 大屏默认按 16:9 视频墙给（4.0 × 2.25 m），落位后可在右栏改 */
      size: { w: 4.0, h: 2.25 },
    })),
    [],
  );

  const builtinOf = (k: LibKind) =>
    k === 'poster' ? POSTER_PACKS
      : k === 'video' ? VIDEO_PACKS
        : k === 'card' ? CARD_PACKS
          : SIGN_PACKS;

  const items = tab === 'panel'
    ? panels
    : (remote[tab]?.length ? remote[tab]! : builtinOf(tab));

  /** 当前页签是否已在用后台清单（用于底部一行提示，避免"以为改了没生效"） */
  const usingServer = tab === 'panel' ? true : !!remote[tab]?.length;

  /** 页签计数：面板=内置大屏模板数；其余=后台清单（未拉到时按内置兜底数） */
  const countOf = (k: LibKind) =>
    k === 'panel' ? panels.length : (remote[k]?.length ?? builtinOf(k).length);

  return (
    <section className="sp-sec" id="sp-sec-lib" style={{ borderBottom: 0 }}>
      <div
        className="sp-sec__hd"
        role="button"
        tabIndex={0}
        data-collapsed={open ? '0' : '1'}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => { if (e.key === 'Enter') setOpen((v) => !v); }}
      >
        <span className="sp-sec__ico"><Ic name="plus" size={13} /></span>
        组件库
        <span className="sp-sec__n">{items.length} 件</span>
        <span className="sp-sec__arr">▼</span>
      </div>

      <div className="sp-lib" hidden={!open}>
        <div className="sp-tabs sp-tabs--icons" role="tablist" aria-label={tf('组件库分类')}>
          {TABS.map((t) => {
            const n = countOf(t.id);
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                className="sp-tab sp-tab--icon"
                aria-pressed={tab === t.id}
                aria-label={`${t.label}（${n} 件）· ${t.desc}`}
                title={`${t.label} · ${n} 件 — ${t.desc}`}
                onClick={() => setTab(t.id)}
              >
                <Ic name={t.icon} size={15} />
                <span className="sp-tab__lb">{t.label}</span>
                <span className="sp-tab__n">{n}</span>
              </button>
            );
          })}
        </div>

        <div className="sp-lib__grid">
          {items.map((it) => (
            <button
              key={it.key}
              type="button"
              className="sp-card"
              aria-pressed={pendingKey === it.key}
              title={`${it.name} · ${it.sub}`}
              onClick={() => {
                onPick(it);
                if (it.kind === 'panel') {
                  message.info(`已选「${it.name}」：点画布落位（大屏以面板引用承载，外部数据沿用原通道）`);
                } else if (it.kind === 'card') {
                  message.info(`已选「${it.name}」：点画布落位（标签卡带 L 形引线，落位后在右栏改文字）`);
                } else {
                  message.info(`已选「${it.name}」：点画布落位`);
                }
              }}
            >
              <span
                className="sp-card__thumb"
                style={it.thumb ? { backgroundImage: `url('${it.thumb}')` } : undefined}
              >
                {!it.thumb && <Ic name={it.kind === 'video' ? 'play' : it.kind === 'card' ? 'idcard' : it.kind === 'sign' ? 'tag' : 'eye'} size={18} />}
                {it.tpl && <span className="sp-card__badge">{it.tpl.id}</span>}
              </span>
              <span className="sp-card__t">{it.name}</span>
              <span className="sp-card__s">{it.sub}</span>
            </button>
          ))}
        </div>
        <p className="sp-lib__src">
          {tab === 'card'
            ? (usingServer
              ? `清单来自后台「模板库 → 标签卡」（${items.length} 个，改完刷新本页即生效）· 落位后带 L 形引线`
              : `内置案例标签卡（${items.length} 个）· 落位后自动带 L 形引线，右栏可改标题与参数行`)
            : usingServer
              ? `清单来自后台「模板库 → ${TAB_CN[tab]}」页签（改完刷新本页即生效）`
              : `后台模板库暂不可用，正在使用内置兜底模板包（${items.length} 个）`}
        </p>
      </div>
    </section>
  );
}
