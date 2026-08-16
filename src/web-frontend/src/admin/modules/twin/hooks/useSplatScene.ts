/**
 * 场景 splat 实体管理 hook
 * 负责把加载后的 PLY buffer 喂给 PlayCanvas GSplat 组件，并管理可见性/变换
 */
import { useEffect, useRef, useCallback } from 'react';
import { Application, Entity, Vec3, Quat } from 'playcanvas';
import type { TwinModelSource, TwinTransform } from '../types/twin.types';

export interface LoadedModel {
  id: string;
  buffer: ArrayBuffer;
  entity: Entity | null;
}

interface UseSplatSceneOptions {
  app: Application | null;
  root: Entity | null;
  models: TwinModelSource[];
  buffers: Map<string, ArrayBuffer>;
  onEntityReady?: (id: string, entity: Entity, aabbCenter: Vec3) => void;
}

function applyTransform(entity: Entity, transform?: TwinTransform) {
  if (!transform) return;
  const [px, py, pz] = transform.position;
  const [rx, ry, rz, rw] = transform.rotation;
  const [sx, sy, sz] = transform.scale;
  entity.setPosition(px, py, pz);
  entity.setRotation(new Quat(rx, ry, rz, rw));
  entity.setLocalScale(sx, sy, sz);
}

export function useSplatScene(options: UseSplatSceneOptions) {
  const { app, root, models, buffers, onEntityReady } = options;
  const entitiesRef = useRef<Map<string, Entity>>(new Map());

  const loadModelIntoScene = useCallback((model: TwinModelSource, buffer: ArrayBuffer) => {
    if (!app || !root) return;

    // 移除旧实体
    const existing = entitiesRef.current.get(model.id);
    if (existing) {
      existing.destroy();
      entitiesRef.current.delete(model.id);
    }

    const blob = new Blob([buffer], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const filename = `model-${model.id}.ply`;

    app.assets.loadFromUrlAndFilename(url, filename, 'gsplat', (err, asset) => {
      URL.revokeObjectURL(url);
      if (err || !asset) {
        console.error(`[useSplatScene] 加载 ${model.id} 失败`, err);
        return;
      }

      const entity = new Entity(model.name);
      entity.addComponent('gsplat', { asset } as any);
      applyTransform(entity, model.transform);
      entity.enabled = model.visible;
      root.addChild(entity);

      entitiesRef.current.set(model.id, entity);

      // 估算包围盒中心（从 asset resource 读取）
      const resource = (asset as any).resource;
      const aabbCenter = new Vec3(0, 0, 0);
      if (resource?.aabb?.center) {
        aabbCenter.copy(resource.aabb.center);
      }
      onEntityReady?.(model.id, entity, aabbCenter);
    });
  }, [app, root, onEntityReady]);

  // 模型列表/buffer 变化时同步实体
  useEffect(() => {
    if (!app || !root) return;

    models.forEach(model => {
      const buffer = buffers.get(model.id);
      const entity = entitiesRef.current.get(model.id);

      if (!buffer) return;
      if (!entity) {
        loadModelIntoScene(model, buffer);
        return;
      }

      // 可见性与变换同步
      entity.enabled = model.visible;
      applyTransform(entity, model.transform);
    });

    // 清理已不在 models 列表中的实体
    entitiesRef.current.forEach((entity, id) => {
      if (!models.some(m => m.id === id)) {
        entity.destroy();
        entitiesRef.current.delete(id);
      }
    });
  }, [app, root, models, buffers, loadModelIntoScene]);

  useEffect(() => {
    return () => {
      entitiesRef.current.forEach(entity => entity.destroy());
      entitiesRef.current.clear();
    };
  }, []);
}
