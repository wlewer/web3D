/**
 * 模型姿态存储契约（唯一真源）
 *
 * 库内字段：`metadata_json.renderConfig.modelTransform = { rotation:[**弧度**], position, scale }`
 * UI 口径：度（「变换参数」页签、编辑器姿态悬浮条）
 *
 * 两处写入方共用本模块，避免精度/单位分叉：
 *   - 模型列表「编辑 → 变换参数」页签（手填）
 *   - 编辑器「姿态校正」悬浮条（摆正后一键回填）
 *
 * 弧度是历史既定契约：引擎侧 `entity.setLocalEulerAngles(弧度 × 180/π)` 消费
 * （backend/static/supersplat-viewer26/mods/m12-entry.js:35-57）。
 * 2026-09-23 曾因「存弧度当度用」导致「后台设 X180° 界面无变化」，故换算集中在本模块。
 */
import { modelApi } from './index';

export interface PoseDeg {
  rotation: [number, number, number];
  position: [number, number, number];
  scale: number;
}

export interface ModelTransformStored {
  rotation: [number, number, number];
  position: [number, number, number];
  scale: number;
}

/** 度 → 弧度，保留 4 位小数（与历史 toRad 逐字同口径） */
const degToRad = (deg: number): number => Math.round((deg * Math.PI / 180) * 10000) / 10000;
/** 弧度 → 度，保留 3 位小数（显示用） */
const radToDeg = (rad: number): number => Math.round((rad * 180 / Math.PI) * 1000) / 1000;

export const poseToStored = (p: PoseDeg): ModelTransformStored => ({
  rotation: [degToRad(p.rotation[0]), degToRad(p.rotation[1]), degToRad(p.rotation[2])],
  position: [p.position[0], p.position[1], p.position[2]],
  scale: p.scale,
});

export const storedToPose = (t: Partial<ModelTransformStored> | null | undefined): PoseDeg | null => {
  if (!t || !Array.isArray(t.rotation) || t.rotation.length < 3) return null;
  const pos = Array.isArray(t.position) && t.position.length >= 3 ? t.position : [0, 0, 0];
  return {
    rotation: [radToDeg(t.rotation[0]), radToDeg(t.rotation[1]), radToDeg(t.rotation[2])],
    position: [Number(pos[0]) || 0, Number(pos[1]) || 0, Number(pos[2]) || 0],
    scale: typeof t.scale === 'number' ? t.scale : 1,
  };
};

/**
 * 引擎兜底基线：库里没有 modelTransform 时，viewer26 硬套 Z 轴 180° 转正
 * （m12-entry.js:56）。编辑器导入后的 entity 初值实测同样是 (0,0,180) ⇒ 两边基线一致。
 * 因此「开启变换但填 0,0,0」＝主动放弃基线，只对本就正立的模型成立。
 */
export const ENGINE_BASELINE: PoseDeg = { rotation: [0, 0, 180], position: [0, 0, 0], scale: 1 };

/** 从模型记录里取已存姿态（兼容 metadataJson / metadata 双键与字符串 JSON） */
export const readStoredPose = (record: unknown): PoseDeg | null => {
  const r = record as { metadataJson?: unknown; metadata?: unknown };
  let meta: Record<string, unknown> | null = null;
  for (const raw of [r?.metadataJson, r?.metadata]) {
    if (!raw) continue;
    if (typeof raw === 'string') { try { meta = JSON.parse(raw) as Record<string, unknown>; } catch { meta = null; } } else { meta = raw as Record<string, unknown>; }
    break;
  }
  const rc = (meta?.renderConfig ?? null) as { modelTransform?: Partial<ModelTransformStored> } | null;
  return storedToPose(rc?.modelTransform);
};

/**
 * 只写姿态、不动其它字段：GET 完整 metadata_json → 合并 renderConfig.modelTransform → PUT。
 *
 * 后端 update 走 `model_dump(exclude_unset=True)`，未携带的列不会被清空；
 * 但 metadata_json 是**整列覆盖**，所以必须先 GET 再合并（列表接口不返回该字段）。
 */
export const applyModelTransform = async (id: string, pose: PoseDeg): Promise<void> => {
  const res = await modelApi.getById(id);
  const full = res.data as { metadataJson?: Record<string, unknown> };
  const meta: Record<string, unknown> = { ...(full.metadataJson || {}) };
  const rc: Record<string, unknown> = { ...((meta.renderConfig as Record<string, unknown>) || {}) };
  rc.modelTransform = poseToStored(pose);
  meta.renderConfig = rc;
  // ★★ 姿态变更会使【已有碰撞体】作废：碰撞是把 modelTransform(旋转/位移/缩放)烘焙进世界系算出的，
  //   姿态一改，旧碰撞的地面/墙体就会与画面错位（"能站但不在真实地面"）。这里如实标记过期，
  //   避免旧产物仍显示"达标"造成假绿；用户点「重建碰撞体」后会按新姿态重算对齐。
  const col = meta.collision as Record<string, unknown> | undefined;
  if (col && col.has_collision) {
    col.walk_ok = false;
    col.needs_rebuild = true;
    col.stale_reason = '模型姿态(modelTransform)已变更，旧碰撞体需重建以对齐地面/朝向';
    col.walk_issues = [col.stale_reason];
    col.reaudited_at = new Date().toISOString().slice(0, 10) + '(姿态变更·标记过期)';
  }
  await modelApi.update(id, { metadata_json: meta } as Parameters<typeof modelApi.update>[1]);
};
