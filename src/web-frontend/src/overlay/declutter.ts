/**
 * declutter —— 屏幕空间避让（纯函数，可单测，不碰 DOM）
 * ============================================================================
 * 参考帧里一条辊道旁能同时挂几十个圆牌 + 几张卡；用户轨道一转，卡片就会互相叠成一团。
 * "谁先占位、谁折叠、谁淡出、谁消失"必须有确定规则 —— 这不是新问题，地图行业二十年前
 * 就把它做成了标准词汇，本文件**照抄那套语义**（不自造概念，后来的人不用重新学）：
 *
 *   Mapbox/MapLibre symbol 图层
 *     `symbol-sort-key`          → priority（越大越先占位）
 *     `text/icon-allow-overlap`  → allowOverlap（可叠在别人身上，但自己仍占位）
 *     `text/icon-ignore-placement` → ignorePlacement（自己不占位、也不因别人而藏）
 *     `text/icon-padding`        → paddingPx（盒外扩的最小间距）
 *   OpenLayers
 *     `declutter` + `priority` + `overflow`
 *
 * 档位语义（与参考帧观感对齐）：
 *   expanded  完整显示
 *   collapsed 只留标题行（圆牌类永不折叠 —— 它本来就只有 88px）
 *   faded     降到 0.35（还在，但不抢注意力）
 *   hidden    display:none（保留节点，避免反复挂载造成布局抖动）
 *
 * ★ 为什么"首个冲突折叠、后续淡出"而不是一律隐藏：
 *   一律隐藏会让用户觉得"卡片时有时无"（= 坏了）；一律淡出又压不住密度。
 *   折叠保留可点标题，是参考帧"信息就近呈现"在拥挤时的正确退让。
 *
 * @date 2026-11-07
 */
import type { OverlayTier2 } from './types';

export interface DeclutterBox {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  priority: number;
  /** 相机距离（米）：同优先级时近的赢 */
  distM: number;
  allowOverlap: boolean;
  ignorePlacement: boolean;
  paddingPx: number;
  /** 折叠态高度；0 = 该元素不允许折叠（会直接进 faded） */
  collapsedHPx: number;
}

export interface DeclutterOptions {
  /** 同屏最多完整展开几个（缺省 6） */
  maxExpanded?: number;
  /** 视口占用率上限（0-1），超过后剩余项直接 hidden（缺省 0.22） */
  maxOccupancy?: number;
  /** 关掉避让（作者要"全都要看见"时用） */
  disabled?: boolean;
}

export const DEFAULT_MAX_EXPANDED = 6;
export const DEFAULT_MAX_OCCUPANCY = 0.22;

interface Placed {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** AABB 相交（含 padding 外扩） */
function hits(a: Placed, b: Placed): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/**
 * 计算每个元素的避让档位。
 * ★ 返回 Map 而不是数组：调用方按 id 取档，顺序无关（内核按相机键缓存结果）。
 */
export function declutter(
  boxes: DeclutterBox[],
  viewport: { width: number; height: number },
  opts: DeclutterOptions = {},
): Map<string, OverlayTier2> {
  const maxExpanded = opts.maxExpanded ?? DEFAULT_MAX_EXPANDED;
  const maxOccupancy = opts.maxOccupancy ?? DEFAULT_MAX_OCCUPANCY;
  const out = new Map<string, OverlayTier2>();
  if (boxes.length === 0) return out;

  // 关避让：全部展开（用户明确要"一个都别藏"）
  if (opts.disabled) {
    for (const b of boxes) out.set(b.id, 'expanded');
    return out;
  }

  // 优先级降序 → 同优先级近者先（照 Mapbox symbol-sort-key + 距离兜底）
  const order = [...boxes].sort((a, b) => (b.priority - a.priority) || (a.distM - b.distM));
  const viewportArea = Math.max(1, viewport.width * viewport.height);
  const placed: Placed[] = [];
  let expandedCount = 0;
  let occupiedArea = 0;

  for (const b of order) {
    // ignorePlacement：既不占位，也不会因碰撞被降级（图例、水印、必达告警走这条）
    if (b.ignorePlacement) {
      out.set(b.id, 'expanded');
      continue;
    }

    const full: Placed = { x: b.x - b.paddingPx, y: b.y - b.paddingPx, w: b.w + b.paddingPx * 2, h: b.h + b.paddingPx * 2 };
    const collide = (box: Placed) => placed.some((p) => hits(box, p));
    const collided = collide(full);

    // allowOverlap 的元素：可以叠在别人身上，但自己照常占位（后续元素要避开它）
    if (!collided || b.allowOverlap) {
      const nextArea = occupiedArea + full.w * full.h;
      // 数量闸 + 面积闸。★ 面积闸必须放过"第一个"：一张 600×400 的卡本身就超过
      //   视口 22%，若闸口不留余地，结果不是"少显示几张"而是"一张都不显示"（实测踩过）。
      if (expandedCount >= maxExpanded || (expandedCount > 0 && nextArea > viewportArea * maxOccupancy)) {
        out.set(b.id, 'hidden');
        continue;
      }
      placed.push(full);
      occupiedArea = nextArea;
      expandedCount += 1;
      out.set(b.id, 'expanded');
      continue;
    }

    // 冲突 → 折叠（只留标题条）。
    // ★ 折叠的**目的不是让自己躲开冲突**（同位置的标题条必然还压在原盒上），
    //   而是把占用面积从 h 降到 collapsedHPx，让后面的元素还有地方展开。
    //   原实现要求折叠盒"不再与已放置盒相交"，结果折叠档几乎永不触发 ——
    //   等价于"冲突即淡出"，把参考帧那种"拥挤但仍在场"的观感丢掉了。
    if (b.collapsedHPx > 0) {
      const slim: Placed = { x: b.x - b.paddingPx, y: b.y - b.paddingPx, w: b.w + b.paddingPx * 2, h: b.collapsedHPx + b.paddingPx * 2 };
      placed.push(slim);
      occupiedArea += slim.w * slim.h;
      out.set(b.id, 'collapsed');
      continue;
    }
    // 没有折叠形态的元素（圆牌本身就是最小形态）→ 淡出
    out.set(b.id, 'faded');
  }
  return out;
}
