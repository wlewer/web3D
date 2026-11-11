/**
 * CommandBus —— AI Agent 底座的"执行层"核心。
 *
 * 设计要点（对应规范 v0.2 原则 1/6/7）：
 *  - 唯一入口：UI 按钮 / AI / 脚本 / MCP 都是平等调用方，统一走 dispatch
 *  - AI 绝不模拟点击，只发命令
 *  - 自带 undo/redo（命令提供 inverse）、审计日志、中间件（Schema 校验/护栏）
 *  - editor-agnostic：不依赖任何具体编辑器，靠 handler 注入能力
 */
import type {
  CommandContext,
  CommandEvent,
  CommandHandler,
  CommandListener,
  CommandResult,
} from './types';

/** 极简 JSON Schema 校验（Phase 1 用；Phase 3 升级 ajv） */
function validateSchema(schema: Record<string, unknown>, payload: any): { ok: boolean; error?: string } {
  const required = (schema.required as string[]) || [];
  const props = (schema.properties as Record<string, any>) || {};
  for (const key of required) {
    if (payload == null || payload[key] === undefined) {
      return { ok: false, error: `缺少必填字段: ${key}` };
    }
  }
  for (const key of Object.keys(payload || {})) {
    // 默认仍从严（防模型幻觉乱塞参数）；工具若明确声明 additionalProperties=true 才放行
    if (!props[key] && schema.additionalProperties !== true) return { ok: false, error: `未知字段: ${key}` };
  }
  return { ok: true };
}

export type WriteConfirmer = (info: { type: string; risk: string; description: string; payload: unknown }) => Promise<boolean> | boolean;

export class CommandBus {
  private handlers = new Map<string, CommandHandler>();
  /** 写操作人工确认闸（由 UI 注入）；未注入时按原行为 */
  private confirmer: WriteConfirmer | null = null;
  /**
   * 宿主能力（createAgentSystem 注入）。
   * ★ 必须放在总线上：AI 走的是 `agent → bus.dispatch(...)`，不经过 system.dispatch 的
   *   包装层；只包 system.dispatch 的话，模型调工具时 ctx.host 永远是 undefined
   *   （实测报「宿主未注入 host 上下文」，模型拿不到任何系统数据）。
   */
  private host: CommandContext['host'];
  private listeners = new Set<CommandListener>();
  private undoStack: Array<() => Promise<void>> = [];
  private redoStack: Array<() => Promise<void>> = [];
  private auditLog: CommandEvent[] = [];

  register(handler: CommandHandler): void {
    this.handlers.set(handler.type, handler);
  }

  listHandlers(): CommandHandler[] {
    return [...this.handlers.values()];
  }

  getHandler(type: string): CommandHandler | undefined {
    return this.handlers.get(type);
  }

  /** 注入宿主能力：之后任何来源（UI / AI / 脚本）的 dispatch 都能拿到 host */
  setHost(host: CommandContext['host']): void {
    this.host = host;
  }

  /**
   * 早期拒绝也要进审计：未知命令 / 参数不合规 / 危险操作未确认
   * 原先这几种直接 return，连计划外的失败在轨迹里都看不到，排查只能靠猜。
   */
  private _reject(type: string, payload: any, result: CommandResult, ctx: CommandContext): CommandResult {
    try {
      const ev: CommandEvent = {
        type, payload, result, timestamp: Date.now(),
        actor: ctx.actor || 'system', risk: result.risk || 'read',
      };
      this.auditLog.push(ev);
      this.listeners.forEach((l) => l(ev));
    } catch {
      /* 审计失败不影响返回 */
    }
    return result;
  }

  /** 注入写操作确认闸（read 不询问；write/destructive 询问） */
  setConfirmer(fn: WriteConfirmer | null): void {
    this.confirmer = fn;
  }

  subscribe(listener: CommandListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async dispatch(
    type: string,
    payload: any,
    ctx: CommandContext = {},
  ): Promise<CommandResult> {
    const handler = this.handlers.get(type);
    if (!handler) {
      return this._reject(type, payload, { ok: false, error: `未知命令: ${type}`, risk: 'read' }, ctx);
    }
    // 0) 宿主能力兜底注入：调用方没带 host 时用总线上的（AI 直接 dispatch 走这条）
    if (this.host && !ctx.host) {
      ctx = { ...ctx, host: this.host };
    }

    // 1) Schema 校验（防幻觉/参数错误）
    const v = validateSchema(handler.inputSchema, payload);
    if (!v.ok) return this._reject(type, payload, { ok: false, error: v.error, risk: handler.risk }, ctx);

    // 2) 危险操作：先问人工确认闸（若注入），再走硬护栏
    //    write 交给工具自身的 dryRun/两步确认，避免"双确认"
    let approvedNow = false;
    if (handler.risk === 'destructive' && this.confirmer && !ctx.confirmed) {
      try {
        approvedNow = await this.confirmer({ type, risk: handler.risk, description: handler.description, payload });
      } catch {
        approvedNow = false;
      }
      if (!approvedNow) {
        const rejected: CommandResult = { ok: false, error: 'USER_REJECTED', risk: handler.risk };
        const ev: CommandEvent = {
          type, payload, result: rejected, timestamp: Date.now(),
          actor: ctx.actor || 'system', risk: handler.risk,
        };
        this.auditLog.push(ev);
        this.listeners.forEach((l) => l(ev));
        return rejected;
      }
    }

    // 2.5) 硬护栏（无 UI 确认闸时，destructive 必须显式 confirmed/dryRun）
    if (handler.risk === 'destructive' && !ctx.confirmed && !ctx.dryRun && !approvedNow) {
      return this._reject(type, payload, { ok: false, error: 'DESTRUCTIVE_REQUIRES_CONFIRM', risk: handler.risk }, ctx);
    }

    // 3) 执行（兜底：handler 抛异常也返回失败结果，不冒泡）
    let result: CommandResult;
    try {
      result = await handler.execute(payload, ctx);
    } catch (e: any) {
      result = { ok: false, error: `命令执行异常: ${e?.message || e}`, risk: handler.risk };
    }
    const event: CommandEvent = {
      type,
      payload,
      result,
      timestamp: Date.now(),
      actor: ctx.actor || 'system',
      risk: handler.risk,
    };
    this.auditLog.push(event);
    this.listeners.forEach((l) => l(event));

    // 4) undo 栈
    if (result.ok && handler.inverse) {
      const inverse = handler.inverse;
      this.undoStack.push(async () => {
        await inverse(payload, ctx);
      });
      this.redoStack = [];
    }

    return result;
  }

  async undo(): Promise<void> {
    const fn = this.undoStack.pop();
    if (fn) {
      await fn();
      this.redoStack.push(fn);
    }
  }

  async redo(): Promise<void> {
    const fn = this.redoStack.pop();
    if (fn) {
      await fn();
      this.undoStack.push(fn);
    }
  }

  getLog(): CommandEvent[] {
    return this.auditLog;
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }
}
