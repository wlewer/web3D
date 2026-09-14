/**
 * useCanvasWorkspace —— 画板工作区编排（规格 §14.2 / §14.3）
 *
 * 职责边界（与 useSceneSession 严格分离）：
 *   · useSceneSession 管「文档存续」：切换 / 新建 / 删除 / 发布（含切换前 flush）；
 *   · 本 hook 管「工作区编排」：槽位（≤3）、URL `?scene=` 同步、localStorage 兜底、
 *     与场景列表对账。**不碰文档内容**（store 的事）。
 *
 * 单一真源（§14.2）：
 *   · 画板内容 → 服务端（永不本地分叉）
 *   · 激活画板 → URL query（首选，刷新/分享天然正确）+ 槽位顺序（localStorage，界面偏好）
 *   · 槽位失效 → 每次 scenes 变化后对账剔除（不留死槽）
 *
 * ★ 工作区不变量（2026-09-13 审查修复）：
 *   **激活画板必须始终在槽位中**。否则会出现「文档在编辑、标签栏却没有对应 tab」的
 *   失联状态（关掉最后一个画板就会触发）。三道保障：
 *     ① closeCanvas 关闭激活项时必有替代（右邻 → 左邻 → 库中其它画板），否则**拒绝关闭**；
 *     ② 切换失败时把刚移出的槽位**恢复**回来（不变量兜底）；
 *     ③ 对账时若激活项有效却不在槽位 → 补回（防其它路径造成失联）。
 *
 * 语义纪律（§14.3）：
 *   · **关闭**（closeCanvas）＝ 移出工作区，**不删数据**；返回 false = 被拒绝；
 *   · **删除**（removeCanvas）＝ 软删场景（调用方先过"删除决策表"再调，本层不弹窗）；
 *     删除**成功后才移槽位**（失败保持原状，避免"画板已消失、数据却还在"的错位）。
 *
 * @date 2026-09-13
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SceneSummary } from '../api';

/** 工作区槽位上限（用户约束：最多 3 个画板并列） */
export const MAX_CANVAS_SLOTS = 3;

const SLOTS_KEY = 'web3d:composer:canvas-slots';

/** 读槽位（localStorage 不可用/脏数据 → 空数组降级；★ 去重：重复 id 会让 tab key 重复） */
function readSlotIds(): string[] {
  try {
    const raw = localStorage.getItem(SLOTS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const ids = parsed.filter((x): x is string => typeof x === 'string');
    return [...new Set(ids)].slice(0, MAX_CANVAS_SLOTS);
  } catch {
    return [];
  }
}

/** 写槽位（失败静默：隐私模式等不阻断编辑） */
function writeSlotIds(ids: string[]): void {
  try {
    localStorage.setItem(SLOTS_KEY, JSON.stringify(ids.slice(0, MAX_CANVAS_SLOTS)));
  } catch {
    /* 降级：仅本次会话有效 */
  }
}

/** 数组内容相同？（避免无谓 setState → 无谓重渲染） */
function sameIds(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** 从 URL 读激活画板 id（供接线层作为首屏 preferredSceneId） */
export function readSceneIdFromUrl(): string | null {
  try {
    return new URLSearchParams(window.location.search).get('scene');
  } catch {
    return null;
  }
}

export interface CanvasWorkspaceDeps {
  /** 库中场景列表（服务端真源） */
  scenes: SceneSummary[];
  /** 当前激活画板 id（= store.sceneId） */
  sceneId: string | null;
  /** 切换画板；返回是否成功载入（false = 不存在/无权/被更新的切换取代） */
  switchScene: (id: string) => Promise<boolean>;
  newScene: (name?: string) => Promise<string | null>;
  /** 软删画板；preferNext = 删除激活项后优先载入的画板；返回是否删除成功 */
  deleteScene: (id: string, preferNext?: string) => Promise<boolean>;
}

export interface CanvasWorkspaceApi {
  /** 工作区槽位（≤3，按槽位顺序；已剔除失效项） */
  slots: SceneSummary[];
  /** 库中不在槽位的其余场景（供「全部画板」下拉换入） */
  others: SceneSummary[];
  activeId: string | null;
  /** 槽位是否已满（UI 据此禁用「＋」） */
  full: boolean;
  /** 打开画板：已在槽位→切换；未满→入槽位并切换；已满/切换失败→false */
  openCanvas: (id: string) => Promise<boolean>;
  /**
   * 关闭画板：仅移出工作区（不删数据）。
   * 关闭激活项时顺位激活替代画板（右邻 → 左邻 → 库中其它画板）；
   * 库中已无其它画板可换入时**拒绝关闭**并返回 false（不变量：工作区至少留一个画板）。
   */
  closeCanvas: (id: string) => boolean;
  /** 删除画板：软删场景（调用方负责"删除决策表"提示）；删除成功后移出槽位；返回是否删除成功 */
  removeCanvas: (id: string) => Promise<boolean>;
  /** 新建画板并激活并入槽位；返回新画板 id（失败/已满 → null） */
  createCanvas: (name?: string) => Promise<string | null>;
}

export function useCanvasWorkspace(deps: CanvasWorkspaceDeps): CanvasWorkspaceApi {
  const depsRef = useRef(deps);
  depsRef.current = deps;

  const [slotIds, setSlotIds] = useState<string[]>(() => readSlotIds());
  /** ★ 槽位快照 ref：供稳定回调读取最新值（避免依赖 slotIds 导致回调身份频繁变化） */
  const slotIdsRef = useRef(slotIds);
  slotIdsRef.current = slotIds;

  // ── 对账：剔除失效槽位 + 保障「激活画板在槽位」不变量 + 全空重播种 ──
  // ★ 豁免当前激活项：新建画板后 `refreshList` 尚未返回时，新 id 还不在 scenes 里，
  //   若无豁免会被当"失效"剔除 → tab 闪现即消失（真实隐患，2026-09-13 测试暴露）。
  useEffect(() => {
    const { scenes, sceneId } = depsRef.current;
    if (scenes.length === 0) return;
    const valid = new Set(scenes.map((s) => s.id));
    setSlotIds((prev) => {
      let next = prev.filter((id) => valid.has(id) || id === sceneId);
      // 不变量兜底：激活项有效却不在槽位（切换失败 / 被外部删除）→ 补回，防"有文档无 tab"
      if (sceneId && valid.has(sceneId) && !next.includes(sceneId) && next.length < MAX_CANVAS_SLOTS) {
        next = [...next, sceneId];
      }
      if (next.length > 0) return sameIds(next, prev) ? prev : next;
      const seed = sceneId && valid.has(sceneId) ? sceneId : scenes[0].id;
      return [seed];
    });
  }, [deps.scenes, deps.sceneId]);

  // ── 持久化槽位（含顺序）──
  useEffect(() => {
    writeSlotIds(slotIds);
  }, [slotIds]);

  // ── URL 同步：激活画板写入 ?scene=（刷新/分享/新标签页恢复的第一真源）──
  useEffect(() => {
    if (!deps.sceneId) return;
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.get('scene') !== deps.sceneId) {
        url.searchParams.set('scene', deps.sceneId);
        window.history.replaceState(null, '', url.toString());
      }
    } catch {
      /* URL API 不可用时跳过（不影响编辑） */
    }
  }, [deps.sceneId]);

  /**
   * 槽位 id → 场景对象（保持名称/统计实时，不缓存副本）。
   * ★ 激活项在 scenes 中暂缺（刚新建、列表未刷新）时给最小占位，避免 tab 消失。
   */
  const slots = useMemo(() => {
    const byId = new Map(deps.scenes.map((s) => [s.id, s]));
    return slotIds
      .map((id) => {
        const hit = byId.get(id);
        if (hit) return hit;
        return id === deps.sceneId
          ? { id, name: '新画板', status: 'draft', version: 0, instanceCount: 0, hotspotCount: 0 }
          : undefined;
      })
      .filter((s): s is SceneSummary => !!s);
  }, [slotIds, deps.scenes, deps.sceneId]);

  const others = useMemo(() => {
    const inSlots = new Set(slotIds);
    return deps.scenes.filter((s) => !inSlots.has(s.id));
  }, [deps.scenes, slotIds]);

  const full = slotIds.length >= MAX_CANVAS_SLOTS;

  const openCanvas = useCallback(async (id: string): Promise<boolean> => {
    const { switchScene } = depsRef.current;
    const cur = slotIdsRef.current;
    if (!id) return false;
    // 已满且不含该画板 → 拒绝（UI 也会提示，此处为防御）
    if (!cur.includes(id) && cur.length >= MAX_CANVAS_SLOTS) return false;
    if (!cur.includes(id)) {
      setSlotIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    }
    return await switchScene(id);
  }, []);

  /**
   * 关闭画板（仅移出工作区）。
   * ★ 关闭激活项必须留下"下一个可编辑的画板"：右邻 → 左邻 → 库中其它画板；
   *   都没有（库里只剩这一个）→ 返回 false 拒绝关闭，避免工作区变空（不变量）。
   */
  const closeCanvas = useCallback((id: string): boolean => {
    const { sceneId, switchScene, scenes } = depsRef.current;
    const cur = slotIdsRef.current;
    const idx = cur.indexOf(id);
    if (idx < 0) return false;
    const isActive = id === sceneId;
    const neighbor = cur[idx + 1] ?? cur[idx - 1] ?? null;
    const replacement = isActive
      ? neighbor ?? scenes.find((s) => !cur.includes(s.id) && s.id !== id)?.id ?? null
      : null;
    if (isActive && !replacement) return false; // 库中再无其它画板 → 拒绝关闭（由 UI 提示）
    // 退化防护：关闭后工作区将变空且无替代（如 sceneId 尚未就绪）→ 同样拒绝
    if (!replacement && cur.length <= 1) return false;

    setSlotIds((prev) => {
      const rest = prev.filter((x) => x !== id);
      return replacement && !rest.includes(replacement) ? [...rest, replacement] : rest;
    });
    if (isActive && replacement) {
      // ★ 切换失败（场景不存在/网络异常）→ 恢复槽位，保证不变量不被破坏
      void switchScene(replacement).then((ok) => {
        if (!ok) {
          setSlotIds((prev) => (prev.includes(id) ? prev : [id, ...prev].slice(0, MAX_CANVAS_SLOTS)));
        }
      });
    }
    return true;
  }, []);

  const removeCanvas = useCallback(async (id: string): Promise<boolean> => {
    const { deleteScene } = depsRef.current;
    const cur = slotIdsRef.current;
    const idx = cur.indexOf(id);
    const neighbor = idx >= 0 ? cur[idx + 1] ?? cur[idx - 1] ?? null : null;
    // ★ 顺序：先删成功、再移槽位。反过来的话删除失败会留下"画板消失但数据还在"的错位。
    //   传 preferNext 给会话层：删激活画板时直接载入邻居，避免"先载列表首项再跳邻居"的双载入。
    const ok = await deleteScene(id, neighbor ?? undefined);
    if (!ok) return false;
    setSlotIds((prev) => prev.filter((x) => x !== id));
    return true;
  }, []);

  const createCanvas = useCallback(async (name?: string): Promise<string | null> => {
    const { newScene } = depsRef.current;
    if (slotIdsRef.current.length >= MAX_CANVAS_SLOTS) return null;
    const id = await newScene(name);
    if (!id) return null;
    setSlotIds((prev) => (prev.includes(id) || prev.length >= MAX_CANVAS_SLOTS ? prev : [...prev, id]));
    return id;
  }, []);

  return { slots, others, activeId: deps.sceneId, full, openCanvas, closeCanvas, removeCanvas, createCanvas };
}
