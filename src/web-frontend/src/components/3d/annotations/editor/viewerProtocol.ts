/**
 * viewerProtocol - viewer26 iframe 通信协议（类型契约）
 *
 * ★ 消除 `postToEngine(msg: any)` 的无类型风险：所有进出消息集中定义联合类型。
 * ★ 新增消息：只需在此扩展联合类型 + viewer26 侧实现，前端零散 `any`。
 */
import type { ExtendedAnnotation } from './editorTypes';

export type Vec3 = [number, number, number];

/** 前端 → viewer26 引擎（postToEngine 发送）。
 *  坐标约定（统一为「模型局部坐标」，2026-08-24 落地）：
 *  - annotation[].position 为模型局部坐标，viewer26 渲染时内部 localToWorld；
 *  - 全链路局部坐标 → 标注跟随模型变换、跨渲染器（iframe / DOM 覆盖层）一致。 */
export type ViewerInMsg =
  | { type: 'annotation:sync'; annotations: ExtendedAnnotation[] }
  | { type: 'pick'; enable?: boolean; once?: boolean }
  | { type: 'focus'; position: Vec3; duration?: number }
  | { type: 'background'; mode: 'color'; color: string }
  // ★ angle 可选：引擎若不认识该字段会整体忽略，属向后兼容扩展。
  //   打通数据链路的意义在于——将来引擎支持渐变方向时无需再改前端协议。
  | { type: 'background'; mode: 'gradient'; gradient: { from: string; to: string; angle?: number } }
  | { type: 'background'; mode: 'image'; imageUrl: string }
  | { type: 'background'; mode: 'skybox'; skyboxUrl: string }
  | {
      type: 'decoration';
      action: 'fog';
      enabled: boolean;
      fogStart: number;
      fogEnd: number;
      fogColor: string;
    }
  | { type: 'decoration'; action: 'light'; intensity: number }
  // ★ 媒体标注贴墙（真实 3D 平面渲染）
  | {
      type: 'media:upsert';
      annId: string;
      dataUrl: string;
      position: Vec3;
      normal?: Vec3 | null;
      width: number;
      height: number;
      mediaType?: string;
    }
  | { type: 'media:remove'; annId: string };

/** viewer26 → 前端（window message 接收）。
 *  pick:result.position 为「模型局部坐标」（viewer26 拾取时已 worldToLocal），
 *  前端可直接作为 ModelAnnotation.position 存储。 */
export type ViewerOutMsg =
  | { type: 'viewer:ready' }
  | { type: 'pick:result'; position: Vec3; normal?: Vec3 | null }
  | { type: 'pick:hover'; position: Vec3 | null; normal?: Vec3 | null; screen?: [number, number] }
  | { type: 'pick:error'; message?: string }
  | { type: 'pick:done' }
  | { type: 'camera:state'; view: number[]; proj: number[]; camPos: Vec3; modelWorld: number[] | null };

/** 收窄：判断 unknown 是否为合法出消息 */
export function isViewerOutMsg(d: unknown): d is ViewerOutMsg {
  if (!d || typeof d !== 'object') return false;
  const t = (d as { type?: unknown }).type;
  return t === 'viewer:ready' || t === 'pick:result' || t === 'pick:hover' || t === 'pick:error' || t === 'pick:done' || t === 'camera:state';
}
