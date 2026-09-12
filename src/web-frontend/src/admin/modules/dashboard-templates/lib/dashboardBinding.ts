/**
 * dashboardBinding - 看板数据绑定插件层（数字孪生动态数据核心）
 *
 * ★ 与标注编辑器 binding/（components/3d/annotations/binding）同构，但独立于
 *   annotation 内核——避免 admin 模块反向耦合 3D 标注组件。契约一致、可移植。
 *
 * ★ 插件化：新增一种数据源 = registerDashboardDatasource(plugin)，调用方零改动。
 *   内置 mock（造数）/ rest（共享取数）/ ws（实时推送）。
 *
 * ★ fetch 纪律（本项目 P0）：轮询时每轮新建 AbortController / 中止上一轮进行中的请求 /
 *   组件卸载即中断——杜绝「面板关了还在跑 + 竞态回写」。
 *
 * ★ S3 联动（2026-09-11）：
 *   - `resolveDashboardBinding(..., { force })` → 跳过共享缓存 TTL，立即取新；
 *   - `useDashboardBindingData` 订阅 `onEntitySelect`：3D 选中实体 → 本区块立即强制刷新（下钻）；
 *   - `binding.entityId` 自动作为 `entity_id` 查询参数附加到取数 URL（实体作用域）。
 *
 * @date 2026-08-25（看板插件化 · 数据层）／2026-09-11（S3 联动）
 */
import { useEffect, useState } from 'react';
import type { DashboardBinding } from '../templateAssets';
import { dashboardWsDatasource } from './dashboardWsPlugin';
import { fetchBindingShared } from '../../../../core/data/bindingRestCache';
import { onEntitySelect } from '../../../../core/events/twinEventBus';

/** 解析结果一行：label 来自 binding.fields 的 key，value 为已格式化值 */
export interface DashboardBindingRow {
  label: string;
  value: string;
  raw: unknown;
  /** ★ 是否由「取数失败降级为 mock」产生（前端据此显「演示数据」角标，避免误认为真实数据） */
  fallback?: boolean;
}

/** 数据源 resolve 上下文（tick 供 mock/ws 制造动态变化） */
export interface ResolveContext {
  tick: number;
  live: boolean;
  /** ★ S3：强制刷新（跳过共享缓存 TTL），由「3D 选中实体」触发 */
  force?: boolean;
}

/** 数据源插件契约 */
export interface DashboardDatasource {
  /** 对应 DashboardBinding.source */
  source: DashboardBinding['source'];
  /** 是否支持轮询（决定 useDashboardBindingData 是否起定时器） */
  supportsPolling?: boolean;
  /**
   * 拉取原始数据，返回结构任意（由 resolveDashboardBinding 统一走字段路径解析）。
   * - mock：按 binding.fields 的路径生成嵌套随机对象
   * - rest：共享取数（按 URL 复用 + TTL + 并发去重），支持 AbortSignal 与 force
   * - ws：订阅后返回最近一帧
   */
  resolve(binding: DashboardBinding, ctx: ResolveContext, signal?: AbortSignal): Promise<unknown>;
}

/* ============ 数据源插件注册表（单例） ============ */

const registry = new Map<string, DashboardDatasource>();

export function registerDashboardDatasource(p: DashboardDatasource): void {
  registry.set(p.source, p);
}

export function getDashboardDatasource(source: string): DashboardDatasource | undefined {
  return registry.get(source);
}

/* ============ 字段路径解析（与 annotation resolveJsonPath 同一语义） ============ */

export function resolveJsonPath(obj: unknown, path: string): unknown {
  if (!obj || typeof obj !== 'object' || !path) return undefined;
  const keys = path.split('.').filter(Boolean);
  let cur: unknown = obj;
  for (const k of keys) {
    if (cur && typeof cur === 'object' && k in (cur as Record<string, unknown>)) {
      cur = (cur as Record<string, unknown>)[k];
    } else {
      // 数组索引支持（如 alarms.0.count）
      if (/^\d+$/.test(k) && Array.isArray(cur)) {
        cur = (cur as unknown[])[Number(k)];
      } else {
        return undefined;
      }
    }
  }
  return cur;
}

/* ============ 内置数据源插件 ============ */

/** mock 造数：按 binding.fields 的路径反向构造嵌套对象，再走统一路径解析 */
const mockDatasource: DashboardDatasource = {
  source: 'mock',
  supportsPolling: true,
  async resolve(binding: DashboardBinding, ctx: ResolveContext): Promise<Record<string, unknown>> {
    const out: Record<string, unknown> = {};
    const bucket = Math.floor(ctx.tick / 5000); // 每 5s 换一批数，制造「动态」观感
    Object.entries(binding.fields ?? {}).forEach(([slot, path], idx) => {
      const seed = (bucket * 31 + path.length * 7 + idx) % 100;
      const v = Math.round((seed + (slot.length % 19) * 4.7 + Math.random() * 8) * 10) / 10;
      setByPath(out, path, v);
    });
    return out;
  },
};

/** 用字段路径写嵌套对象（resolve 内的辅助） */
function setByPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const keys = path.split('.').filter(Boolean);
  let cur = target;
  keys.forEach((k, i) => {
    if (i === keys.length - 1) {
      cur[k] = value;
    } else {
      cur[k] = (cur[k] as Record<string, unknown>) || {};
      cur = cur[k] as Record<string, unknown>;
    }
  });
}

/** 统一数据帧信封 `{data, raw, ...}` → 取 `raw`（未映射负载），使字段路径可直接写 `env.temperature` */
function unwrapFrame(payload: unknown): unknown {
  if (payload && typeof payload === 'object' && 'raw' in payload && 'data' in payload) {
    const env = payload as { raw?: unknown; data?: unknown };
    return env.raw ?? env.data;
  }
  return payload;
}

/** 把 `binding.entityId` 附加为 `entity_id` 查询参数（已存在则不覆盖，避免重复拼接） */
function withEntityId(endpoint: string, entityId?: string): string {
  if (!endpoint || !entityId) return endpoint;
  if (/[?&]entity_id=/.test(endpoint)) return endpoint;
  return `${endpoint}${endpoint.includes('?') ? '&' : '?'}entity_id=${encodeURIComponent(entityId)}`;
}

/** rest 数据源：共享取数（支持绑定 /api/v1/dashboard/frames） */
const restDatasource: DashboardDatasource = {
  source: 'rest',
  supportsPolling: true,
  async resolve(binding: DashboardBinding, ctx: ResolveContext, signal?: AbortSignal): Promise<unknown> {
    if (!binding.endpoint) throw new Error('rest binding 缺少 endpoint');
    // ★ 共享取数（按 URL 复用 + TTL + 并发去重）：多区块同 URL 不再重复打后端；
    //   token 由 bindingRestCache 统一附加；signal 仅中止本调用方等待，不打断共享请求
    const url = withEntityId(binding.endpoint, binding.entityId);
    return unwrapFrame(await fetchBindingShared(url, { signal, force: ctx.force }));
  },
};

// 内置数据源注册
registerDashboardDatasource(mockDatasource);
registerDashboardDatasource(restDatasource);
// ★ S1-4：实时数据源（与标注侧同构、代码独立）
registerDashboardDatasource(dashboardWsDatasource);

/* ============ 绑定解析编排：plugin.resolve → 字段路径映射 ============ */

export async function resolveDashboardBinding(
  binding: DashboardBinding | undefined,
  tick: number,
  signal?: AbortSignal,
  opts?: { force?: boolean },
): Promise<DashboardBindingRow[]> {
  if (!binding) return [];
  const plugin = getDashboardDatasource(binding.source) ?? mockDatasource;
  let raw: unknown;
  let fallback = false;
  try {
    raw = await plugin.resolve(binding, { tick, live: true, force: opts?.force }, signal);
  } catch (err) {
    // ★ AbortError（组件卸载/切绑）不视为失败，原样抛出交由上层静默处理
    if ((err as Error)?.name === 'AbortError') throw err;
    // ★ 降级纪律：rest/ws 抛错时回退 mock，保证看板永不白屏
    fallback = true;
    raw = await mockDatasource.resolve(binding, { tick, live: true });
  }
  const fields = binding.fields ?? {};
  return Object.entries(fields).map(([slot, path]) => {
    const v = resolveJsonPath(raw, path);
    return {
      label: slot,
      value: v == null ? '—' : typeof v === 'number' ? String(Math.round(v * 10) / 10) : String(v),
      raw: v,
      fallback,
    };
  });
}

/* ============ 轮询 Hook：绑定存在即订阅刷新（动态看板核心） ============ */

/**
 * 选中/渲染某个带 binding 的看板区块时调用，按 intervalMs 轮询刷新。
 * 无 binding 时返回空；命中 AbortController 纪律，防竞态与泄漏。
 * ★ S3：订阅 3D「实体选中」→ 立即强制刷新（跳过缓存 TTL），实现点 3D 即下钻。
 */
export function useDashboardBindingData(
  binding: DashboardBinding | undefined,
  intervalMs = 5000,
): { rows: DashboardBindingRow[]; loading: boolean } {
  const [rows, setRows] = useState<DashboardBindingRow[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!binding) {
      setRows([]);
      return;
    }
    let alive = true;
    let ac: AbortController | null = null;
    let forceNext = false;

    const tick = async () => {
      ac?.abort(); // 中止上一轮进行中的请求（防竞态）
      ac = new AbortController();
      setLoading(true);
      const force = forceNext;
      forceNext = false;
      try {
        const r = await resolveDashboardBinding(binding, Date.now(), ac.signal, { force });
        if (alive) {
          setRows(r);
          setLoading(false);
        }
      } catch (err) {
        if ((err as Error)?.name !== 'AbortError' && alive) setLoading(false);
      }
    };

    tick();
    const timer = setInterval(tick, intervalMs);
    // ★ S3 联动：3D 选中实体 → 本区块立即强制刷新，无需等下一个轮询周期
    // ★ P0 修复：按 entityId 过滤——本区块若限定了实体且与选中实体不同，则**不刷新**。
    //   否则「点 1 次 3D」会让看板所有绑定区块各强制取数一次（区块数 N 倍放大请求）。
    const off = onEntitySelect((ref) => {
      const scoped = binding.entityId;
      if (scoped && ref.entityId && scoped !== ref.entityId) return;
      forceNext = true;
      void tick();
    });

    return () => {
      alive = false;
      clearInterval(timer);
      ac?.abort(); // 卸载即中断
      off();
    };
  }, [binding, intervalMs]);

  return { rows, loading };
}
