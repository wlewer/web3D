/**
 * diagnostics —— orbit-capture 模块 → 官方统一异常平台的接入层
 * ------------------------------------------------------------------
 * 官方底座：`@/core/errors/errorReporter`（前端运行时异常采集，总控台"全局感知"入口）。
 *   POST /api/v1/system/errors/report → 后端按指纹聚合、脱敏入库 → 巡检面板可见。
 * 本模块纪律：
 *   1. 只 import 官方 reportError，绝不改官方文件、绝不自建上报通道；
 *   2. 上报绝不阻塞业务、绝不抛错（errorReporter 内部已吞错，这里再兜一层）；
 *   3. component 统一 `orbit-capture/<域>`，巡检面板一眼定位到本模块哪个域；
 *   4. 两级分级：
 *      · fail  —— 真故障（模型加载失败 / 采集中断 / 打包失败 / 会话恢复失败），必须进台账；
 *      · soft  —— 预期内的降级（缓存满 / 海报压缩失败 / 恢复走在线兜底），也进台账但
 *                 消息带「降级」标记，说明不影响主链路；靠 errorReporter 60s 指纹去重防刷屏。
 *   5. guard 包装器：把 async 边界的 try/catch 统一成「上报 + 继续抛/吞」两种语义，
 *      避免每个调用点手写重复逻辑。
 */

import { reportError } from '@/core/errors/errorReporter';

/** 模块内功能域（component 字段用，巡检面板按此过滤） */
export type OcArea =
  | 'model-load'    // 模型加载 / 缓存
  | 'capture'       // 3D / 4D 采集主链路
  | 'package'       // ZIP / MP4 打包导出
  | 'session'       // 会话持久化与恢复
  | 'profiles'      // 模型档案库
  | 'viewport'      // 视口 / 渲染 / 红外感应
  | 'picker'        // 模型库选择器
  | 'misc';

const MODULE = 'orbit-capture';

function asError(e: unknown): Error {
  if (e instanceof Error) return e;
  return new Error(typeof e === 'string' ? e : String(e ?? '未知错误'));
}

/** 真故障上报：进运行时异常台账（巡检面板可见） */
export function ocFail(area: OcArea, where: string, err: unknown): void {
  try {
    const e = asError(err);
    // where 前缀进 message，指纹聚合后同域同类错误自然归并
    reportError('error', new Error(`[OC·${area}] ${where}: ${e.message}`), {
      component: `${MODULE}/${area}`,
    });
  } catch {
    /* 上报通道自身绝不影响业务 */
  }
}

/** 预期内降级上报：同样进台账，但消息标注「降级」——排查时能区分"坏了"和"绕过了" */
export function ocSoft(area: OcArea, where: string, err: unknown): void {
  try {
    const e = asError(err);
    reportError('error', new Error(`[OC·${area}] 降级 ${where}: ${e.message}`), {
      component: `${MODULE}/${area}`,
    });
  } catch {
    /* ignore */
  }
}

/**
 * 异步边界守卫：执行 run，失败时上报后把异常继续抛出（调用方已有 message.error 等 UI 反馈时用）。
 */
export async function ocGuardReThrow<T>(area: OcArea, where: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    ocFail(area, where, e);
    throw e;
  }
}

/**
 * 异步边界守卫：执行 run，失败时上报后吞掉、返回 fallback（预期可降级的路径用）。
 */
export async function ocGuardSoft<T>(area: OcArea, where: string, run: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await run();
  } catch (e) {
    ocSoft(area, where, e);
    return fallback;
  }
}
