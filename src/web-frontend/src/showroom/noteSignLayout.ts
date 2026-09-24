/**
 * 标注展签「布局内核」（A+B 混合）——纯数学，无 THREE / Canvas 依赖（便于单测）
 * ============================================================================
 * 设计定稿（2026-09-21，用户选定 A+B 混合 / 多场景适用）：
 *   · **立柱展签（A）**：锚点 → 细杆（落地）→ 展签卡；适合落地 / 落桌商品
 *   · **引线悬浮（B）**：锚点 → 引线 → 悬浮卡；适合挂墙 / 悬空商品
 *   · **自动（默认）**：锚点离地 ≤ POLE_MAX_ANCHOR_H_M 走立柱，否则走引线
 *     —— 判据只用「离地高度」，不依赖表面法线：3DGS 商品无三角面、拿不到稳定法线，
 *        存一份不可靠的法线进文档反而制造新的漂移源。
 *
 * 命名纪律：scene / instance / hotspot（编号热点）/ note（子标注）沿用编排器口径；
 * 「展签」= note 的 3D 呈现，不新增数据实体。
 *
 * 单位：米 / 度（与 SceneManifest v3 一致）。
 * @date 2026-09-21
 */

/** 展签形态（可存库；auto = 按摆放自动选） */
export type NoteSignStyle = 'auto' | 'pole' | 'leader';
/** 历史样式值（2026-09-21 前的存档/已发布快照仍可能出现） */
export type LegacyNoteSignStyle = 'pin' | 'bubble' | 'label';
/** 解析后的实际形态 */
export type NoteSignMode = 'pole' | 'leader';
/** 展签字号档（小 / 中 / 大）→ 卡片世界尺寸 */
export type NoteSignFont = 's' | 'm' | 'l';

/** 卡片设计分辨率（@2x 渲染：2m 距离可读；与 panelSurfaceRenderer 同族） */
export const NOTE_CARD_DESIGN = { w: 480, h: 300 } as const;
/** 徽章设计分辨率（方形画布，玻璃方牌 + 外发光；144 给金边/高光留足像素） */
export const NOTE_BADGE_DESIGN = 144;

/** 卡片世界宽度（米）按字号档（历史档位，仅作旧数据兜底） */
const CARD_W_BY_FONT: Record<NoteSignFont, number> = { s: 0.32, m: 0.4, l: 0.5 };
/** 徽章世界直径（米）按字号档（历史档位，仅作旧数据兜底） */
const BADGE_D_BY_FONT: Record<NoteSignFont, number> = { s: 0.1, m: 0.12, l: 0.15 };

/**
 * ★ 展签大小改为**直接输数值**（2026-09-21 用户反馈：小/中/大档位没意义）：
 *   「大小」= 徽章直径（米），直接输入；卡片宽按设计定稿比例联动（0.12 ↔ 0.40）。
 *   历史文档仍可能带 font 档 → 作为兜底，新文档一律写 badgeSize。
 *   ★ 域放宽（同日二次反馈：0.1 在微缩场景仍偏大）：[0.01, 0.60] ——
 *     实测茶馆=±0.5m 微缩，徽章 0.02~0.04 才是那边的"正常牌"，禁止按人类尺度钳下限。
 */
export const BADGE_D_DEFAULT_M = 0.12;
export const BADGE_D_MIN_M = 0.01;
export const BADGE_D_MAX_M = 0.6;
/** 卡片宽 / 徽章直径 锁定比例（0.12→0.40、0.15→0.50，与设计原型一致） */
const CARD_W_PER_BADGE_D = 10 / 3;

/** 大小归一：非法 / 越域 → null（调用方回退档位兜底） */
export function normalizeBadgeSize(v: unknown): number | null {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return null;
  if (n < BADGE_D_MIN_M || n > BADGE_D_MAX_M) return null;
  return round3(n);
}

/** 徽章直径解析（单一真源）：显式数值优先 → 历史字号档兜底 */
export function resolveNoteSignBadgeDiameter(badgeSize: unknown, font: unknown): number {
  const n = normalizeBadgeSize(badgeSize);
  if (n !== null) return n;
  return BADGE_D_BY_FONT[normalizeNoteSignFont(font)];
}

/**
 * ★ 自动徽章直径（2026-09-22 用户定稿「标注比例应随商品大小」）：
 *   按商品**世界包围盒最长边 × 12%** 推导（0.6m 汉堡 → 0.072m 徽章；2m 花瓶 → 0.24m），
 *   钳 [0.05, 1.2]；商品缺尺寸信息（包围盒退化）→ null（调用方回退 font 档兜底）。
 *   商品缩放/换模后由调用方重算 → 徽章/卡片自动跟随，杜绝「太大太小不协调」。
 */
export function autoBadgeDiameter(productMaxDim: unknown): number | null {
  const n = typeof productMaxDim === 'number' ? productMaxDim : Number(productMaxDim);
  if (!Number.isFinite(n) || n <= 0) return null;
  return round3(Math.min(1.2, Math.max(0.05, n * 0.12)));
}

/** ★ 徽章有效直径解析（新单一真源）：显式 badgeSize（自定义）优先 → 商品自动 → 历史字号档兜底 */
export function effectiveBadgeDiameter(badgeSize: unknown, productMaxDim: unknown, font: unknown): number {
  if (badgeSize == null) {
    const auto = autoBadgeDiameter(productMaxDim);
    if (auto !== null) return auto;
  }
  return resolveNoteSignBadgeDiameter(badgeSize, font);
}

/** 卡片尺寸随徽章等比（锁定设计定稿比例）并钳到合理域（下限跟随微缩场景放开） */
export function noteSignCardSizeForBadge(badgeD: number): { w: number; h: number } {
  const w = Math.min(1.2, Math.max(0.06, badgeD * CARD_W_PER_BADGE_D));
  return { w: round3(w), h: round3(w * (NOTE_CARD_DESIGN.h / NOTE_CARD_DESIGN.w)) };
}

/** 立柱模式：锚点离地超过该高度就不再立柱（改成引线，避免出现 2m 高的怪杆） */
export const POLE_MAX_ANCHOR_H_M = 1.8;
/**
 * ★ 卡片中心相对锚点的水平偏出 = **卡片宽 × 系数**（2026-09-23 用户反馈「有些指引长度太过于夸张」）：
 *   原为绝对值 0.34/0.4m —— 小商品（自动徽章后卡片可能仅 0.2m 宽）或微缩场景里，
 *   0.4m 的间隙比卡片本身还长，引线像天线。改比例制：基准尺寸（0.4m 卡）下与旧值一致，
 *   小卡自动收紧、大卡自动拉开，任何商品比例都协调。
 */
const CARD_OFFSET_H_PER_CARD_W = { pole: 0.85, leader: 1.0 } as const;
/** 引线模式卡片相对锚点的抬高 = 卡片高 × 系数（比例制，同理） */
const CARD_OFFSET_V_PER_CARD_H = { leader: 0.24 } as const;
/** 立柱模式卡片中心高度的钳制区间（相对地面） */
const CARD_Y_MIN_M = 0.7;
const CARD_Y_MAX_M = 1.5;
/** 立柱模式卡片中心相对锚点的抬升（米，未钳制时） */
const CARD_Y_LIFT_M = 0.18;
/** 徽章沿偏出方向的微小外移（米）：避免与商品表面 z-fighting */
const BADGE_LIFT_M = 0.045;
/** 立柱 / 引线杆半径（米） */
export const POLE_RADIUS_M = 0.008;
export const LEADER_RADIUS_M = 0.0035;

/**
 * 样式归一（含历史值）：
 *   新值原样返回；pin（图钉）→ pole；bubble（气泡）→ leader；label（标签）→ auto。
 *   为什么需要：编排草稿与**已发布快照**里都可能有旧值，渲染层必须容错而不是当脏数据丢弃。
 */
export function normalizeNoteSignStyle(v: unknown): NoteSignStyle {
  if (v === 'auto' || v === 'pole' || v === 'leader') return v;
  if (v === 'pin') return 'pole';
  if (v === 'bubble') return 'leader';
  return 'auto';
}

/** 字号归一（非法值按「中」） */
export function normalizeNoteSignFont(v: unknown): NoteSignFont {
  return v === 's' || v === 'm' || v === 'l' ? v : 'm';
}

/** 卡片世界尺寸（米）：宽按字号档（历史兜底路径），高按设计比例 */
export function noteSignCardSize(font?: unknown): { w: number; h: number } {
  const w = CARD_W_BY_FONT[normalizeNoteSignFont(font)];
  const h = w * (NOTE_CARD_DESIGN.h / NOTE_CARD_DESIGN.w);
  return { w: round3(w), h: round3(h) };
}

/** 徽章世界直径（米）：历史字号档兜底路径 */
export function noteSignBadgeDiameter(font?: unknown): number {
  return BADGE_D_BY_FONT[normalizeNoteSignFont(font)];
}

/**
 * 形态解析：显式样式优先；auto 按「锚点离地高度」判定。
 * anchorY / floorY 用同一坐标系（世界 y 与标定地面）。
 */
export function resolveNoteSignMode(style: unknown, anchorY: number, floorY: number): NoteSignMode {
  const s = normalizeNoteSignStyle(style);
  if (s === 'pole' || s === 'leader') return s;
  return anchorY - floorY <= POLE_MAX_ANCHOR_H_M ? 'pole' : 'leader';
}

/**
 * 卡片水平偏出方向（单位向量，xz）——由「参考点 → 锚点」决定：
 * 锚点在商品侧面时自然朝外偏，不会被商品挡住。
 * 退化（锚点几乎在参考点正上方）时兜底 +X：任意但确定，且不会每帧抖动。
 */
export function horizontalDirFrom(
  anchor: readonly [number, number, number],
  ref: readonly [number, number, number],
): [number, number] {
  const dx = anchor[0] - ref[0];
  const dz = anchor[2] - ref[2];
  const len = Math.hypot(dx, dz);
  if (!Number.isFinite(len) || len < 1e-3) return [1, 0];
  return [dx / len, dz / len];
}

export interface NoteSignLayout {
  mode: NoteSignMode;
  /** 卡片中心（世界坐标） */
  cardCenter: [number, number, number];
  /** 徽章中心（锚点沿 dirH 微外移） */
  badgeCenter: [number, number, number];
  /** 立柱（pole 模式）：轴心 xz + 底 / 顶 y；leader 模式为 null */
  pole: { x: number; z: number; y0: number; y1: number } | null;
  /** 引线：锚点 → 卡片朝向锚点一侧的边缘中点（贴边点） */
  leader: { from: [number, number, number]; to: [number, number, number] };
}

export interface NoteSignLayoutInput {
  /** 锚点世界坐标 */
  anchor: [number, number, number];
  /** 卡片水平偏出方向（单位向量 xz） */
  dirH: [number, number];
  mode: NoteSignMode;
  /** 卡片世界尺寸（米） */
  cardW: number;
  cardH: number;
  /** 标定地面（世界 y） */
  floorY: number;
}

/**
 * 展签排布：给定锚点 / 方向 / 形态 / 卡片尺寸 / 地面 → 全部世界坐标。
 * 单一真源：渲染器只做「把数按此摆上去」，不在别处再写一份公式。
 */
export function noteSignLayout(input: NoteSignLayoutInput): NoteSignLayout {
  const { anchor, dirH, mode, cardW, cardH, floorY } = input;
  const [ax, ay, az] = anchor;
  const [dx, dz] = dirH;
  const offH = cardW * CARD_OFFSET_H_PER_CARD_W[mode];          // ★ 比例制（见常量注释）
  const lift = mode === 'leader' ? cardH * CARD_OFFSET_V_PER_CARD_H.leader : CARD_Y_LIFT_M;
  const cardY = mode === 'pole'
    ? clamp(ay + lift, floorY + CARD_Y_MIN_M, floorY + CARD_Y_MAX_M)
    : ay + lift;
  const cardCenter: [number, number, number] = [ax + dx * offH, cardY, az + dz * offH];
  const badgeCenter: [number, number, number] = [ax + dx * BADGE_LIFT_M, ay, az + dz * BADGE_LIFT_M];
  // ★ 引线终点 = 卡片**底边**靠锚点一侧（2026-09-23）：原为侧边中点，视觉上是"长线插卡"；
  //   改底边后线更短、贴卡片下缘，读感接近参考设计的"指针尾"。立柱模式的接点同用此点（水平偏出）。
  const edge: [number, number, number] = mode === 'leader'
    ? [cardCenter[0] - dx * (cardW * 0.32), cardY - cardH / 2 + 0.01, cardCenter[2] - dz * (cardW * 0.32)]
    : [cardCenter[0] - dx * (cardW / 2), cardY, cardCenter[2] - dz * (cardW / 2)];
  const pole = mode === 'pole'
    ? {
      x: cardCenter[0],
      z: cardCenter[2],
      y0: floorY,
      // 杆顶留 1.5cm 缝：与卡片下缘留缝，避免杆顶穿进卡片纹理
      y1: Math.max(floorY + 0.02, cardY - cardH / 2 - 0.015),
    }
    : null;
  return {
    mode,
    cardCenter: [round3(cardCenter[0]), round3(cardCenter[1]), round3(cardCenter[2])],
    badgeCenter: [round3(badgeCenter[0]), round3(badgeCenter[1]), round3(badgeCenter[2])],
    pole: pole ? { x: round3(pole.x), z: round3(pole.z), y0: round3(pole.y0), y1: round3(pole.y1) } : null,
    leader: { from: [round3(ax), round3(ay), round3(az)], to: [round3(edge[0]), round3(edge[1]), round3(edge[2])] },
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function round3(v: number): number {
  return Number.isFinite(v) ? Number(v.toFixed(3)) : 0;
}
