/**
 * 姿态桥接（poseBridge）—— 编辑器侧读取
 *
 * 用途：后台「模型列表 → 姿态校正」把官方 SuperSplat 编辑器当摆正工作台，管理员用官方
 * rotate/move gizmo 扶正外部帧（知天下等 Z-up）模型后，由本页**同源直读**最终姿态并一键
 * 回填到 `metadata_json.renderConfig.modelTransform`，取代「调好 → 抄三个数字 → 贴进页签」。
 *
 * 为什么读 entity 而不是 pivot/面板（SuperSplat v3.7.0 实测结论）：
 *   - 引擎侧落点就是 `entity.setLocalEulerAngles(度)`（viewer26 mods/m12-entry.js:35-57），
 *     读同一个东西才不会「编辑器看着正、引擎里歪」。
 *   - pivot 在用过 orient 工具后 ≠ entity（`splat.hasLocalFrame`），面板显示的只是 pivot。
 *   - 欧拉角必须用 PlayCanvas 自己的 `Quat.getEulerAngles()`：它与 setFromEulerAngles 同序，
 *     实测 round-trip 无损；手写四元数→欧拉会得到另一组数值（本次开发就踩过）。
 *
 * v3 已失效、不要再用的读法（实测）：
 *   - `entity.localEulerAngles`（懒 getter：真值 180° 时返回 0）
 *   - `app.root.findComponents('gsplat')`（'gsplat' 是 Asset 类型，恒返回 0）
 *   - 变换面板 DOM（v3 结构变化，取不到值）
 */
import type { PoseDeg } from '@/admin/modules/model/api/modelTransform';

type Vec3Like = { x: number; y: number; z: number };

interface SplatElementLike {
  entity: {
    getLocalPosition: () => Vec3Like;
    getLocalRotation: () => { getEulerAngles: () => Vec3Like };
    getLocalScale: () => Vec3Like;
  };
  hasLocalFrame?: boolean;
}

interface SceneLike {
  events: {
    invoke: (name: string) => unknown;
    on: (name: string, cb: () => void) => unknown;
    off?: (name: string, cb: () => void) => unknown;
  };
  getElementsByType: (type: string) => SplatElementLike[];
}

interface EditorLike {
  on?: (name: string, cb: () => void) => unknown;
}

export interface PoseSource {
  scene: SceneLike;
  editor: EditorLike | null;
  version: string;
}

export interface PoseRead {
  pose: PoseDeg;
  /** 有子点被选中：gizmo 会把变换烘进 instance/transformPalette，entity 不再代表整模型姿态 ⇒ 必须禁止回填 */
  subSelection: boolean;
  /** 用过 orient 工具：pivot 与 entity 不同源（本桥接以 entity 为准，需提示） */
  localFrame: boolean;
  /** 场景内 splat 图层数：>1 时无法判定该回填哪一个 */
  layerCount: number;
}

const num = (v: number): number => (Number.isFinite(v) ? Math.round(v * 1000) / 1000 : 0);

/**
 * 探测父页能否操作编辑器。任一步失败都只返回 {ok:false, reason}，
 * 调用方据此退回手填路径 —— 绝不抛错打断编辑器本身加载。
 */
export const detectPoseSource = (win: Window | null | undefined):
  { ok: true; source: PoseSource } | { ok: false; reason: string } => {
  if (!win) return { ok: false, reason: 'iframe 尚未就绪' };
  let scene: SceneLike | undefined;
  let editor: EditorLike | undefined;
  try {
    scene = (win as { scene?: SceneLike }).scene;
    editor = (win as { editor?: EditorLike }).editor ?? undefined;
  } catch {
    return { ok: false, reason: '无法访问 iframe（跨源或被 sandbox 阻断）' };
  }
  if (!scene || typeof scene.getElementsByType !== 'function' || !scene.events?.invoke) {
    return { ok: false, reason: '当前编辑器未暴露 window.scene（官方改版？），自动回填不可用，请沿用手动填写' };
  }
  let version = '';
  try {
    const doc = (win as Window & { document?: Document }).document;
    version = (doc?.documentElement.textContent || '').match(/SUPERSPLAT v([\d.]+)/i)?.[1] ?? '';
  } catch { /* 版本号取不到不影响读数 */ }
  return { ok: true, source: { scene, editor: editor ?? null, version } };
};

/** 读当前整模型姿态（entity local TRS）+ 三项守卫状态 */
export const readPose = (source: PoseSource): PoseRead | { error: string } => {
  try {
    const els = source.scene.getElementsByType('splat') || [];
    if (els.length === 0) return { error: '场景里还没有 splat 图层（模型尚未加载完成）' };
    const el = els[els.length - 1];
    const p = el.entity.getLocalPosition();
    const e = el.entity.getLocalRotation().getEulerAngles();
    const s = el.entity.getLocalScale();
    let subSelection = false;
    try { subSelection = source.scene.events.invoke('selection.splats') === true; } catch { /* 无此命令时按未选中处理 */ }
    return {
      pose: {
        rotation: [num(e.x), num(e.y), num(e.z)],
        position: [num(p.x), num(p.y), num(p.z)],
        scale: num(s.x),
      },
      subSelection,
      localFrame: el.hasLocalFrame === true,
      layerCount: els.length,
    };
  } catch (err) {
    return { error: `读取姿态失败：${String(err).slice(0, 120)}` };
  }
};

/**
 * 监听姿态变化：pivot.ended（面板落值）+ splat.moved（entity 落值）+ editor documentChanged。
 * 三个都挂：单个事件名在官方改版后变化时，悬浮条不至于僵死。
 */
export const subscribePoseChanges = (source: PoseSource, cb: () => void): (() => void) => {
  const offs: Array<() => void> = [];
  for (const ev of ['pivot.ended', 'splat.moved']) {
    try {
      source.scene.events.on(ev, cb);
      offs.push(() => { try { source.scene.events.off?.(ev, cb); } catch { /* 忽略 */ } });
    } catch { /* 事件不存在则跳过 */ }
  }
  try {
    if (typeof source.editor?.on === 'function') source.editor.on('documentChanged', cb);
  } catch { /* 可选能力 */ }
  return () => offs.forEach((f) => f());
};

/** 两个姿态是否等价（度 0.01 / 米 0.001 / 缩放 0.001） */
export const poseEquals = (a: PoseDeg, b: PoseDeg): boolean => {
  const near = (x: number, y: number, t: number) => Math.abs(x - y) <= t;
  return a.rotation.every((v, i) => near(v, b.rotation[i], 0.01))
    && a.position.every((v, i) => near(v, b.position[i], 0.001))
    && near(a.scale, b.scale, 0.001);
};
