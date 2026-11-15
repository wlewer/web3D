/**
 * 面板/卡片「版式令牌」（2026-11-10）
 * ==========================================================================
 * 用户诉求：展签 / 标签卡 / 海报 要能**自定义格式布局设计美化**。
 *
 * 开源选型结论（为何不用 GrapesJS / Craft.js）：
 *   · GrapesJS（Web Builder）/ Craft.js（React 拖拽编辑器）能力最强，但都是**整页 HTML 编辑器**：
 *     体积大、要把同一套 DOM 渲染搬到 Canvas 2D / 3D 贴片上才"所见即所得"，
 *     且自由 HTML 会成为 XSS 入口 —— 对"展签/卡片"这种**结构固定的信息牌**属于杀鸡用牛刀。
 *   · 数字标牌/看板类主流做法（Xibo、Grafana Canvas、HA Lovelace）是**声明式 JSON + 白名单样式令牌**：
 *     结构由渲染器固定（标题/参数行/正文/页脚），作者只调配色、圆角、对齐、显示项；
 *     同一份 JSON 可同时喂给 Canvas2D（3D 贴片）与 DOM（浮层卡片），天然一致、零新依赖。
 *   → 本项目采用后者：`PanelLayout` 就是这份声明式令牌（存在 panel.layout / pack.extra.layout）。
 *
 * ★ 缺省（undefined）= 完全保持历史鎏金样式，旧场景/旧模板零变化。
 */

export type PanelLayoutPreset = 'standard' | 'compact' | 'bold' | 'minimal';

export interface PanelLayout {
  /** 预设起点：standard=鎏金标牌（历史样式）/ compact=紧凑 / bold=大标题 / minimal=极简线框 */
  preset?: PanelLayoutPreset;
  /** 强调色（#rgb/#rrggbb）：边线、奖章、数值 */
  accent?: string;
  /** 底色（#rgb/#rrggbb 或 'glass' = 历史渐变玻璃） */
  bg?: string;
  /** 主文字色 */
  fg?: string;
  /** 圆角（设计像素，0~40） */
  radius?: number;
  /** 文本对齐 */
  align?: 'left' | 'center';
  /** 标题字号倍率 0.8~1.4 */
  titleScale?: number;
  showTitle?: boolean;
  showRows?: boolean;
  showText?: boolean;
  /** 页脚文案（空串 = 不显示） */
  footer?: string;
  /** ★ 2026-11-10 扩展：参数行排法（kv=左键值右 / stack=名称上、数值下） */
  rowStyle?: 'kv' | 'stack';
  /** ★ 标题与内容之间是否显示分隔线 */
  divider?: boolean;
}

export const LAYOUT_PRESETS: Record<PanelLayoutPreset, { label: string; layout: Omit<PanelLayout, 'preset'> }> = {
  standard: {
    label: '鎏金标牌（默认）',
    layout: {},
  },
  compact: {
    label: '紧凑',
    layout: { radius: 14, titleScale: 0.92, bg: '#0e1626', accent: '#7cc4ff', footer: '' },
  },
  bold: {
    label: '大标题',
    layout: { radius: 22, titleScale: 1.3, bg: '#111827', accent: '#ffb02e' },
  },
  minimal: {
    label: '极简线框',
    layout: { radius: 6, bg: '#0b1120', accent: '#9aa7bd', fg: '#e5eaf2', footer: '' },
  },
};

const HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

export const isHexColor = (v: unknown): v is string => typeof v === 'string' && HEX_RE.test(v.trim());

/** 收敛任意来源（后端脏值 / URL / 旧模板）的版式；无有效字段 ⇒ undefined（= 历史样式） */
export function sanitizePanelLayout(raw: unknown): PanelLayout | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const s = raw as Record<string, unknown>;
  const out: PanelLayout = {};
  if (s.preset === 'standard' || s.preset === 'compact' || s.preset === 'bold' || s.preset === 'minimal') out.preset = s.preset;
  if (isHexColor(s.accent)) out.accent = s.accent;
  if (isHexColor(s.bg) || s.bg === 'glass') out.bg = s.bg as string;
  if (isHexColor(s.fg)) out.fg = s.fg;
  if (typeof s.radius === 'number' && Number.isFinite(s.radius)) out.radius = Math.max(0, Math.min(40, Math.round(s.radius)));
  if (s.align === 'left' || s.align === 'center') out.align = s.align;
  if (typeof s.titleScale === 'number' && Number.isFinite(s.titleScale)) out.titleScale = Math.max(0.8, Math.min(1.4, s.titleScale));
  if (typeof s.showTitle === 'boolean') out.showTitle = s.showTitle;
  if (typeof s.showRows === 'boolean') out.showRows = s.showRows;
  if (typeof s.showText === 'boolean') out.showText = s.showText;
  if (typeof s.footer === 'string') out.footer = s.footer.slice(0, 40);
  if (s.rowStyle === 'kv' || s.rowStyle === 'stack') out.rowStyle = s.rowStyle;
  if (typeof s.divider === 'boolean') out.divider = s.divider;
  return Object.keys(out).length ? out : undefined;
}

/** 预设 + 自定义合并（自定义优先） */
export function resolveLayout(l?: PanelLayout | null): PanelLayout | undefined {
  if (!l) return undefined;
  const base = l.preset ? LAYOUT_PRESETS[l.preset]?.layout ?? {} : {};
  return sanitizePanelLayout({ ...base, ...l });
}

/* ---------------- 颜色工具（Canvas2D 用：无 CSS color-mix，手算混色） ---------------- */
function hexToRgb(hex: string): [number, number, number] {
  let h = hex.trim().replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function mix(hex: string, target: [number, number, number], t: number): string {
  const [r, g, b] = hexToRgb(hex);
  const m = (a: number, c: number) => Math.round(a + (c - a) * t);
  return `rgb(${m(r, target[0])}, ${m(g, target[1])}, ${m(b, target[2])})`;
}
export const lighten = (hex: string, t: number) => mix(hex, [255, 255, 255], t);
export const darken = (hex: string, t: number) => mix(hex, [0, 0, 0], t);
export const rgba = (hex: string, a: number) => {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${a})`;
};

/** 展签调色板：给定强调色推导出一整套（与历史 SIGN_GOLD 同键） */
export function accentPalette(accent: string) {
  return {
    hi: lighten(accent, 0.45),
    mid: accent,
    lo: rgba(accent, 0.55),
    line: rgba(accent, 0.9),
    med1: lighten(accent, 0.5),
    med2: darken(accent, 0.18),
    ink: darken(accent, 0.78),
  };
}

/** DOM 卡片用：把版式令牌映射成 CSS 变量（浮层卡片与预览共用） */
export function layoutCssVars(l?: PanelLayout | null): Record<string, string> {
  const r = resolveLayout(l);
  if (!r) return {};
  const v: Record<string, string> = {};
  if (r.accent) v['--ov-accent'] = r.accent;
  if (r.bg && r.bg !== 'glass') v['--ov-bg'] = r.bg;
  if (r.fg) v['--ov-fg'] = r.fg;
  if (r.radius != null) v['--ov-radius'] = `${r.radius}px`;
  v['--ov-align'] = r.align ?? 'left';
  return v;
}
