/**
 * cardRegistry —— kind → 纯渲染组件（悬浮层唯一的内容出口）
 * ============================================================================
 * ★ 三方同源契约（任一处漏改的症状是「编辑器能选、展厅不显示」，静默降级最难查）：
 *     ① 前端 `scene-composer/types.ts` 的 `SceneCardKind`
 *     ② 本文件的 `CARD_REGISTRY` 键集
 *     ③ 后端 `backend/app/services/scene_manifest.py` 的 `_CARD_KINDS`
 *   ①↔② 由下面的 `KIND_CONTRACT` 常量在**编译期**钉死（并集多一项即类型报错），
 *   ③ 已逐字比对：`("gauge","sop","reminder","alert","text","entity","table","kpi")`
 *   与 `SceneCardKind` 完全一致（2026-11-07 核对，含 MAX_CARDS=240 / 每实例 24 /
 *   rows 200 / tabs 4 / steps 12 / columns 8 的上限也一致）。
 *
 * ★ 卡片组件是**纯呈现**：props 进、JSX 出，不取数、不碰 store。
 *   活帧由宿主注进 `OverlaySpec.frame`，编辑器侧给的是示意值 ——
 *   这样「编辑器里好看、展厅里错位」这类两端各画一遍的老病就没法长出来。
 * @date 2026-11-07
 */
import type { CSSProperties, ReactElement } from 'react';
import { layoutCssVars } from '@/showroom/panelLayout';
import type {
  SceneCardKind,
  SceneCardContent,
  SceneCardRowState,
} from '@/admin/modules/scene-composer/types';
import type { OverlayKind, OverlaySpec } from './types';
import { AlertCard } from './cards/AlertCard';
import { EntityCard } from './cards/EntityCard';
import { GaugeCard } from './cards/GaugeCard';
import { KpiCard } from './cards/KpiCard';
import { ReminderCard } from './cards/ReminderCard';
import { SopCard } from './cards/SopCard';
import { TableCard } from './cards/TableCard';
import { TextCard } from './cards/TextCard';
import { tf } from '@/i18n/dict';

/** 显示槽位（值从 frame 按 label 取；与面板 binding.fields 同语义） */
export interface OverlayCardField {
  label: string;
  unit?: string;
}

/** 卡片静态载荷（放进 `OverlaySpec.state`；kind 专属内容都在 content 里） */
export interface OverlayCardState {
  title?: string;
  text?: string;
  unit?: string;
  /** ★ 2026-11-10 自定义版式令牌（来自模板库/场景卡片；缺省 = 历史样式） */
  layout?: import('@/showroom/panelLayout').PanelLayout;
  fields?: OverlayCardField[];
  content?: SceneCardContent;
  /** 右上角状态胶囊：编辑器给「编辑态」，展厅给「实时 / 演示数据 / 数据已过期」（M3 注入） */
  badge?: string;
}

export interface OverlayCardProps {
  state: OverlayCardState;
  frame?: Record<string, unknown> | null;
}

export interface OverlayCardDef {
  /** 只画卡体，外壳（角标括号 / 标题条 / tabindex）由本文件的 CardShell 统一给 */
  render: (props: OverlayCardProps) => ReactElement;
  defaultSizePx: { w: number; h: number };
  /** 折叠态高度（避让用；0 = 不允许折叠） */
  collapsedHPx: number;
  defaultPriority: number;
}

/** 编译期穷尽检查：`SceneCardKind` 增减成员时这里必须一起改，否则 tsc 直接报错 */
const KIND_CONTRACT: Record<SceneCardKind, true> = {
  gauge: true,
  sop: true,
  reminder: true,
  alert: true,
  text: true,
  entity: true,
  table: true,
  kpi: true,
};

/** 状态胶囊四色文案（异常分级思路参照 ISO 14224，列名语义参照 GB/T 37693-2019） */
export const ROW_STATE_LABEL: Record<SceneCardRowState, string> = {
  normal: '正常',
  warn: '注意',
  fault: '异常',
  done: '已处理',
};
/** 页签 id 命中这四个值时按行状态过滤（模型还没有「行→页签」键，见 TableCard 注释） */
export const ROW_STATE_KEYS: readonly SceneCardRowState[] = ['normal', 'warn', 'fault', 'done'];

const KIND_LABEL_CN: Record<OverlayKind, string> = {
  gauge: '仪表读数',
  sop: '维修作业指导',
  reminder: '知识提醒',
  alert: '警示',
  text: tf('文字说明'),
  entity: '设备属性',
  table: '点检项次表',
  kpi: '指标卡',
};

export const CARD_REGISTRY: Record<OverlayKind, OverlayCardDef> = {
  gauge: {
    render: (p) => <GaugeCard {...p} />,
    defaultSizePx: { w: 88, h: 88 },
    // ★ 圆牌本身就是最小形态：折叠成标题条反而看不清读数，直接给 0（避让时走 faded）
    collapsedHPx: 0,
    defaultPriority: 30,
  },
  sop: {
    render: (p) => <SopCard {...p} />,
    defaultSizePx: { w: 320, h: 268 },
    collapsedHPx: 36,
    defaultPriority: 55,
  },
  reminder: {
    render: (p) => <ReminderCard {...p} />,
    defaultSizePx: { w: 260, h: 128 },
    collapsedHPx: 36,
    defaultPriority: 45,
  },
  alert: {
    render: (p) => <AlertCard {...p} />,
    defaultSizePx: { w: 260, h: 128 },
    collapsedHPx: 36,
    defaultPriority: 80,
  },
  text: {
    render: (p) => <TextCard {...p} />,
    defaultSizePx: { w: 240, h: 104 },
    collapsedHPx: 32,
    defaultPriority: 40,
  },
  entity: {
    render: (p) => <EntityCard {...p} />,
    defaultSizePx: { w: 260, h: 168 },
    collapsedHPx: 36,
    defaultPriority: 50,
  },
  table: {
    render: (p) => <TableCard {...p} />,
    defaultSizePx: { w: 372, h: 248 },
    collapsedHPx: 40,
    defaultPriority: 70,
  },
  kpi: {
    render: (p) => <KpiCard {...p} />,
    defaultSizePx: { w: 244, h: 132 },
    collapsedHPx: 36,
    defaultPriority: 60,
  },
};

export const CARD_KINDS: readonly OverlayKind[] = Object.keys(CARD_REGISTRY) as OverlayKind[];

/**
 * dev 断言：注册表与 kind 联合对不上就当场喊出来。
 * 编译期已经拦住了 ①↔②，这里拦的是**运行时数据**里冒出未知 kind（旧快照 / 后端先加 kind）。
 */
if (import.meta.env.DEV) {
  const missing = (Object.keys(KIND_CONTRACT) as OverlayKind[]).filter((k) => !CARD_REGISTRY[k]);
  if (missing.length) console.error('[overlay] cardRegistry 缺 kind：', missing.join(', '));
}

// ── 取值工具（卡片共用一份，不在各卡里各写一遍格式化）────────────────────────

/** 数字读数：整数原样、小数保留 2 位（表格数字靠 twin-num 对齐） */
export function formatCardNumber(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

/** 帧值 → 显示串（取不到给「—」而不是 0：0 是数据，— 才是没有数据） */
export function formatCardValue(raw: unknown, unit?: string): string {
  if (raw === null || raw === undefined || raw === '') return '—';
  const num = typeof raw === 'number' ? raw : Number(raw);
  const body = Number.isFinite(num) ? formatCardNumber(num) : String(raw);
  return unit ? `${body}${unit}` : body;
}

/** 显示槽位 → 值行（首个为主读数，其余为副行，与贴片 kpi 同构） */
export function resolveValues(state: OverlayCardState, frame?: Record<string, unknown> | null) {
  return (state.fields ?? []).map((f) => ({
    label: f.label,
    value: formatCardValue(frame?.[f.label], f.unit),
  }));
}

/** 圆牌读数：首个绑定槽位的数值（编辑器无帧 → num=null，显示「—」而不是 0） */
export function gaugeReading(state: OverlayCardState, frame?: Record<string, unknown> | null) {
  const first = (state.fields ?? [])[0];
  const raw = first ? frame?.[first.label] : undefined;
  const num = typeof raw === 'number' ? raw : Number(raw);
  const unit = state.unit ?? first?.unit ?? '';
  return {
    num: Number.isFinite(num) && raw !== null && raw !== undefined && raw !== '' ? num : null,
    text: Number.isFinite(num) && raw !== null && raw !== undefined && raw !== '' ? formatCardNumber(num) : '—',
    unit,
  };
}

/**
 * 卡片外壳：切角深蓝底 + 1px 青边 + 角标括号 + 标题条（参考帧 37/110/214 的共同形态）。
 * ★ tabindex + aria-label 在这里统一给：3D 贴片面板零键盘通路是审查项 #14，
 *   DOM 层正是补上这条的那一路。
 */
function CardShell({
  kind,
  state,
  children,
}: {
  kind: OverlayKind;
  state: OverlayCardState;
  children: ReactElement;
}) {
  const title = state.title || KIND_LABEL_CN[kind];
  return (
    <div
      className={`ov-card ov-card--${kind}${state.layout ? ' ov-card--themed' : ''}`}
      data-rows={state.layout?.rowStyle ?? 'kv'}
      style={state.layout ? (layoutCssVars(state.layout) as CSSProperties) : undefined}
      tabIndex={0}
      role="group"
      aria-label={`${KIND_LABEL_CN[kind]}：${title}`}
    >
      <div className="ov-card__head">
        <span className="ov-card__title" title={title}>{title}</span>
        {state.badge ? <span className="ov-pill">{state.badge}</span> : null}
      </div>
      <div className="ov-card__body">{children}</div>
    </div>
  );
}

/** 宿主唯一调用点：spec → 外壳 + kind 内容 */
export function renderOverlayCard(spec: OverlaySpec): ReactElement {
  // ★ 网页面板（component='web'）：直接 iframe —— 这是"空间里操控浏览器"的唯一正解，
  //   面板里的按钮/列表/删除都能真点。不用 CardShell 包边（网页自带排版，包边会挤压视口）。
  if (spec.webUrl) {
    return (
      <div className="ov-web">
        <iframe
          className="ov-web__frame"
          src={spec.webUrl}
          title={(spec.state as OverlayCardState | undefined)?.title || '网页面板'}
          // 允许脚本/同源/表单/弹窗：网页要能跑自己的交互；跨站被 X-Frame-Options 拒绝时由站点决定
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
          referrerPolicy="no-referrer"
          loading="lazy"
        />
        <a className="ov-web__open" href={spec.webUrl} target="_blank" rel="noreferrer" title={tf('在新窗口打开')}>↗</a>
      </div>
    );
  }
  const state = (spec.state ?? {}) as OverlayCardState;
  const props: OverlayCardProps = { state, frame: spec.frame ?? null };
  return <CardShell kind={spec.kind} state={state}>{CARD_REGISTRY[spec.kind].render(props)}</CardShell>;
}
