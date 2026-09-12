/**
 * twinEventBus - 数字孪生「3D ↔ 2D 联动」类型化事件总线（S3-1）
 *
 * ★ 为什么放在 core（而不是 annotations/ 下）：
 *   看板模块（admin/modules/dashboard-templates）也要订阅这些事件，
 *   若总线归属 3D 标注目录，就会形成 **admin → annotations 反向耦合**
 *   （违反既定铁律）。故本模块自包含、放在中立层，两侧平等引用。
 *
 * 事件契约：
 *   - `ENTITY_SELECT`  3D 实体/标注被选中 → 2D 看板立即刷新（下钻）
 *   - `PANEL_FOCUS`    2D 图表被点击 → 3D 相机飞向对应实体
 *   - `METRIC_ALERT`   指标越阈值 → 3D/2D 同步告警态
 *
 * @date 2026-09-11（S3 联动）
 */

type Handler<T> = (payload: T) => void;

/** 孪生实体引用（3D 标注 ↔ 业务实体 的桥） */
export interface TwinEntityRef {
  /** 标注 id（3D 侧唯一标识） */
  annotationId?: string;
  /** 业务实体 id（TwinEntity / 设备编号等） */
  entityId?: string;
  /** 展示名（可选，便于提示与排障） */
  label?: string;
}

/** 指标越阈值告警载荷 */
export interface TwinMetricAlert extends TwinEntityRef {
  /** 指标名（如 env.temperature 或槽位名） */
  metric: string;
  /** 当前值 */
  value: number;
  /** 阈值 */
  threshold: number;
  level?: 'warning' | 'critical';
}

export const TWIN_EVENTS = {
  /** 3D 侧选中实体 */
  ENTITY_SELECT: 'twin:entity-select',
  /** 2D 侧请求定位 3D */
  PANEL_FOCUS: 'twin:panel-focus',
  /** 指标告警 */
  METRIC_ALERT: 'twin:metric-alert',
} as const;

class TwinEventBus {
  private handlers = new Map<string, Set<Handler<never>>>();

  /** 订阅事件，返回取消订阅函数 */
  on<T>(event: string, cb: Handler<T>): () => void {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set());
    this.handlers.get(event)!.add(cb as Handler<never>);
    return () => {
      this.handlers.get(event)?.delete(cb as Handler<never>);
    };
  }

  /** 派发事件（单个处理器异常被捕获，不影响其他订阅者） */
  emit<T>(event: string, payload: T): void {
    const set = this.handlers.get(event);
    if (!set || set.size === 0) return;
    set.forEach((cb) => {
      try {
        (cb as Handler<T>)(payload);
      } catch (err) {
        console.warn(`[twinEventBus] handler error for "${event}":`, err);
      }
    });
  }

  /** 清空订阅（测试 / 卸载用） */
  clear(): void {
    this.handlers.clear();
  }
}

/** 单例 */
export const twinEventBus = new TwinEventBus();

/* ============ 3D → 2D ============ */

export function emitEntitySelect(ref: TwinEntityRef): void {
  twinEventBus.emit(TWIN_EVENTS.ENTITY_SELECT, ref);
}

/** 订阅「实体被选中」，返回取消订阅函数 */
export function onEntitySelect(cb: (ref: TwinEntityRef) => void): () => void {
  return twinEventBus.on<TwinEntityRef>(TWIN_EVENTS.ENTITY_SELECT, cb);
}

/* ============ 2D → 3D ============ */

export function emitPanelFocus(ref: TwinEntityRef): void {
  twinEventBus.emit(TWIN_EVENTS.PANEL_FOCUS, ref);
}

/** 订阅「面板请求定位 3D」，返回取消订阅函数 */
export function onPanelFocus(cb: (ref: TwinEntityRef) => void): () => void {
  return twinEventBus.on<TwinEntityRef>(TWIN_EVENTS.PANEL_FOCUS, cb);
}

/* ============ 告警 ============ */

export function emitMetricAlert(alert: TwinMetricAlert): void {
  twinEventBus.emit(TWIN_EVENTS.METRIC_ALERT, alert);
}

/** 订阅「指标告警」，返回取消订阅函数 */
export function onMetricAlert(cb: (alert: TwinMetricAlert) => void): () => void {
  return twinEventBus.on<TwinMetricAlert>(TWIN_EVENTS.METRIC_ALERT, cb);
}

/** 清空全部订阅（测试用） */
export function clearTwinEventBus(): void {
  twinEventBus.clear();
}
