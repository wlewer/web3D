import React, { useEffect, useMemo, useState, useRef } from 'react';
import { Spin, Alert, theme } from 'antd';
import type { TwinModelSource, TwinLayer, TwinCameraState } from '../types/twin.types';
import { usePlayCanvasApp } from '../hooks/usePlayCanvasApp';
import { useSplatLoader } from '../hooks/useSplatLoader';
import { useSplatScene } from '../hooks/useSplatScene';
import { useCameraSync } from '../hooks/useCameraSync';
import { calcDataTableAabb, computeInitialCamera, mergeAabbs } from '../utils/boundingBox';
import { Vec3 } from 'playcanvas';

export interface TwinPlayCanvasProps {
  models?: TwinModelSource[];
  layers?: TwinLayer[];
  /** 初始相机状态 */
  initialCamera?: TwinCameraState;
  /** 是否启用与父窗口的 postMessage 相机同步 */
  cameraSync?: 'outbound' | 'inbound' | 'bidirectional';
  /** 相机变化回调 */
  onCameraUpdate?: (state: TwinCameraState) => void;
  /** 模型加载完成回调 */
  onLoad?: () => void;
}

/**
 * 数字联动进程内 PlayCanvas 画布
 * 不再使用 iframe，而是直接在前端进程内渲染 PLY/SOG splat，实现单一世界坐标
 */
export const TwinPlayCanvas: React.FC<TwinPlayCanvasProps> = ({
  models = [],
  initialCamera,
  cameraSync = 'outbound',
  onCameraUpdate,
  onLoad,
}) => {
  const { token } = theme.useToken();
  const [globalError, setGlobalError] = useState<string | null>(null);
  const cameraSetRef = useRef(false);

  const { containerRef, state, error: appError, setCamera } = usePlayCanvasApp();
  const { loadingIds, errors, results, loadModel, cancel } = useSplatLoader();
  const onLoadRef = useRef(onLoad);
  onLoadRef.current = onLoad;

  const buffers = useMemo(() => {
    const map = new Map<string, ArrayBuffer>();
    results.forEach((r, id) => map.set(id, r.plyBuffer));
    return map;
  }, [results]);

  // 稳定的模型列表 key：只有 id/url/format 变化才重新触发加载
  const modelsKey = useMemo(
    () =>
      models
        .map(m => `${m.id}:${m.url}:${m.format}`)
        .sort()
        .join('|'),
    [models]
  );

  // 初始加载所有模型
  useEffect(() => {
    let mounted = true;
    (async () => {
      for (const model of models) {
        if (!mounted) return;
        await loadModel(model);
      }
      if (mounted) onLoadRef.current?.();
    })();
    // 关键：不要在 cleanup 里 cancel()，否则每次 React 重渲染都会 abort 正在进行的 fetch。
    // 组件真正卸载时的 cancel 由下面独立的 effect 负责。
    return () => {
      mounted = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelsKey, loadModel]);

  // 组件卸载时统一取消所有未完成的请求
  useEffect(() => {
    return () => cancel();
  }, [cancel]);

  // 所有模型首次加载完成后，计算合并包围盒并设置相机
  useEffect(() => {
    if (!state.cameraEntity || !results.size || cameraSetRef.current) return;

    const aabbs = Array.from(results.values())
      .map(r => calcDataTableAabb(r.dataTable))
      .filter(Boolean) as NonNullable<ReturnType<typeof calcDataTableAabb>>[];

    const merged = mergeAabbs(aabbs);
    if (merged) {
      const { position, target, up } = computeInitialCamera(merged);
      if (initialCamera) {
        setCamera(
          new Vec3(...initialCamera.position),
          new Vec3(...initialCamera.target),
          new Vec3(...initialCamera.up)
        );
      } else {
        setCamera(new Vec3(...position), new Vec3(...target), new Vec3(...up));
      }
      cameraSetRef.current = true;
    }
  }, [results, state.cameraEntity, setCamera, initialCamera]);

  // 相机同步
  useCameraSync({
    app: state.app,
    cameraEntity: state.cameraEntity,
    direction: cameraSync,
    onCameraUpdate,
  });

  // 监听加载错误
  useEffect(() => {
    if (errors.size > 0) {
      const first = Array.from(errors.entries())[0];
      setGlobalError(`模型 ${first[0]} 加载失败: ${first[1]}`);
    } else {
      setGlobalError(null);
    }
  }, [errors]);

  useSplatScene({
    app: state.app,
    root: state.root,
    models,
    buffers,
  });

  const isLoading = loadingIds.length > 0;

  return (
    <div
      ref={containerRef}
      style={{
        width: '100%',
        height: '100%',
        position: 'relative',
        background: token.colorBgLayout,
        overflow: 'hidden',
      }}
    >
      {isLoading && (
        <div
          style={{
            position: 'absolute',
            top: '50%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            zIndex: 10,
            textAlign: 'center',
          }}
        >
          <Spin tip={`加载模型 ${loadingIds.join(', ')}...`} />
        </div>
      )}
      {globalError && (
        <div style={{ position: 'absolute', top: 16, left: 16, right: 16, zIndex: 11 }}>
          <Alert message={globalError} type="error" showIcon />
        </div>
      )}
      {appError && (
        <div style={{ position: 'absolute', top: 16, left: 16, right: 16, zIndex: 11 }}>
          <Alert
            message="3D 引擎初始化失败"
            description={appError}
            type="error"
            showIcon
          />
        </div>
      )}
    </div>
  );
};
