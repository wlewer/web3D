/**
 * EditorCanvas - 标注编辑器中央画布（F5 独立布局块，接 context）
 *
 * ★ A 路线2（引擎无关标注层）：
 *   - 模型渲染：viewer26 iframe（components/annotation/AnnotationLayer，forwardRef 暴露 iframe）。
 *   - 标注渲染：引擎无关 AnnotationLayer（components/3d/annotations/AnnotationLayer，34KB 核心层），
 *     经 IframeAnnotationViewerHandle 桥接 viewer26 每帧 camera:state 矩阵，投影渲染 Pin/Popup。
 *   - 标注渲染与具体引擎解耦：SPZ/SOG/GLB/splat 复用同一套层，零改底层。
 *   - 空白点击穿透到 iframe（pointerEvents:none），由 editorStore 的 pick 模式拾取；
 *     Pin 自身可点（AnnotationPin 内 pointer-events:auto）触发 select/edit。
 *
 * @date 2026-08-24（S1 重写 → A 路线2 引擎无关层）
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { AnnotationLayer as Viewer26Iframe } from '../../../annotation';
import { AnnotationLayer as EngineAnnotationLayer } from '../AnnotationLayer';
import { createIframeAnnotationViewerHandle } from '../IframeAnnotationViewerHandle';
import { TwinBigScreen } from './TwinBigScreen';
import { useEditorStore } from './editorStore';
import { useShallow } from 'zustand/react/shallow';
import { useToast } from './ToastProvider';

/** viewer26 引擎就绪超时阈值（ms）：超时视为加载失败，上屏提示避免空白画布（补 D2 遗漏 #6） */
const VIEWER_READY_TIMEOUT = 10000;

export const EditorCanvas: React.FC = () => {
  const {
    isZh, currentModel, editing, refreshKey, engineReady,
    annotations, selectedIds, showBigScreen, setSelectedIds, openEditModal, deleteAnnotation, focusAnnotation,
    updateAnnotation, pushUndo, addHudScreen,
    placingMode, activeTool,
  } = useEditorStore(useShallow((s) => ({
    isZh: s.isZh, currentModel: s.currentModel, editing: s.editing, refreshKey: s.refreshKey,
    engineReady: s.engineReady,
    annotations: s.annotations, selectedIds: s.selectedIds, showBigScreen: s.showBigScreen,
    setSelectedIds: s.setSelectedIds, openEditModal: s.openEditModal, deleteAnnotation: s.deleteAnnotation,
    focusAnnotation: s.focusAnnotation, updateAnnotation: s.updateAnnotation, pushUndo: s.pushUndo, addHudScreen: s.addHudScreen,
    placingMode: s.placingMode, activeTool: s.activeTool,
  })));
  const toast = useToast();
  const [viewerFailed, setViewerFailed] = useState(false);
  const [showDebug, setShowDebug] = useState(false); // ★ 调试面板显隐开关（默认关，避免客户界面暴露调试信息；点左下角"🔍 调试"可开）
  const warnedRef = useRef(false);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const handleRef = useRef<ReturnType<typeof createIframeAnnotationViewerHandle> | null>(null);
  // ★ G：媒体角点拖拽前的标注快照（用于拖拽结束 pushUndo）
  const resizeSnapshotRef = useRef<ReturnType<typeof annotations.slice> | null>(null);
  // ★ C：媒体卡整体拖拽前快照（用于拖拽结束 pushUndo）
  const moveSnapshotRef = useRef<ReturnType<typeof annotations.slice> | null>(null);
  // ★ 拖拽起点的标注坐标（矩形/几何类以它为基准做增量平移，避免逐帧累积漂移）
  const moveStartPosRef = useRef<[number, number, number] | null>(null);
  // ★ 拖拽开始时的几何快照：rect 的 corners / measure·shape 的 points。
  //   这两类标注的渲染不读 position（矩形框由 corners 投影，量测线由 points 投影），
  //   只改 position 会出现「圆点跑了、框/线原地不动」的视觉失效（第 22 轮修复的 P0）。
  const moveGeomRef = useRef<{
    corners: [number, number, number][] | null;
    points: [number, number, number][] | null;
  } | null>(null);
  // ★ 稳定 onGetViewer 引用：否则 camera:state 每帧触发 setPickDebug 重渲染，onGetViewer 每次都是新箭头函数，
  //   导致引擎无关标注层的 rAF effect 依赖变化而反复 cancel/restart，投影循环无法稳定持续（Pin 不随相机更新）。
  const getViewer = useCallback(() => handleRef.current, []);
  // ★ 临时调试态：暴露坐标桥接健康度与最后一次拾取投影位置，便于定位"空间感/坐标系不准"问题
  const [pickDebug, setPickDebug] = useState<{
    local: [number, number, number] | null;
    projected: { x: number; y: number; z: number } | null;
    hoverLocal: [number, number, number] | null;
    hoverProjected: { x: number; y: number; z: number } | null;
    hoverScreen: { x: number; y: number } | null;
    cameraReady: boolean;
    modelWorldReady: boolean;
    readyReceived: boolean;
    pickActive: boolean;
    lastMsgType: string;
    receivedAt: number;
    handleCamPos: [number, number, number] | null;
    handleMvi: [number, number, number] | null;
  }>({
    local: null, projected: null, hoverLocal: null, hoverProjected: null, hoverScreen: null,
    cameraReady: false, modelWorldReady: false, readyReceived: false, pickActive: false, lastMsgType: '-', receivedAt: 0, handleCamPos: null, handleMvi: null,
  });
  // 用 ref 持有最新 annotations（避免依赖 useEditorStore.getState，保证 focus 反查位置实时）
  const annotationsRef = useRef(annotations);
  annotationsRef.current = annotations;

  /**
   * ★ 每帧按「当前相机」重算屏幕位移 → 世界位移的换算系数。
   *   此前在 pointerdown 时快照一次，注释里也自认「假设用户拖拽期间不旋转相机」——
   *   一旦拖拽中途转相机，right/up 过期，标注就朝错误方向飞。改为每次 delta 实时重算，
   *   代价只是每帧几次向量运算，可忽略。
   */
  const computeMoveBasis = useCallback((startPos: [number, number, number]) => {
    const handle = handleRef.current;
    if (!handle) return null;
    const cam = handle.getCamera() as THREE.PerspectiveCamera;
    const model = handle.getModel();
    const size = handle.getSize();
    if (!cam || !model || !size.height) return null;
    const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
    const worldPos = new THREE.Vector3(startPos[0], startPos[1], startPos[2]).applyMatrix4(model.matrixWorld);
    const distance = Math.max(0.1, cam.position.distanceTo(worldPos));
    const fovRad = ((cam.fov || 50) * Math.PI) / 180;
    const pixelsPerUnit = size.height / (2 * Math.tan(fovRad / 2) * distance);
    const modelScale = (model.scale && Math.max(model.scale.x, model.scale.y, model.scale.z)) || 1;
    return { right, up, pixelsPerUnit: Math.max(1e-6, pixelsPerUnit), modelScale };
  }, []);

  // ★ A 路线2：创建 iframe(viewer26) 标注句柄，桥接相机矩阵给引擎无关 AnnotationLayer
  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    const handle = createIframeAnnotationViewerHandle({
      iframe,
      getAnnotations: () => annotationsRef.current.map((a) => ({ id: a.id, position: a.position })),
    });
    handleRef.current = handle;
    return () => { handle.destroy(); handleRef.current = null; };
  }, [currentModel?.id, refreshKey]);

  // ★ 调试监听：跟踪 camera:state 桥接健康度 + 最后一次 pick:result 的投影位置
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const d = e.data;
      if (!d || typeof d !== 'object') return;
      const type = typeof d.type === 'string' ? d.type : '-';
      setPickDebug((prev) => ({ ...prev, lastMsgType: type }));
      if (d.type === 'viewer:ready') {
        setPickDebug((prev) => ({ ...prev, readyReceived: true }));
      }
      if (d.type === 'pick:enabled') {
        setPickDebug((prev) => ({ ...prev, pickActive: true }));
      }
      if (d.type === 'pick:disabled') {
        setPickDebug((prev) => ({ ...prev, pickActive: false }));
      }
      if (d.type === 'camera:state') {
        setPickDebug((prev) => ({
          ...prev,
          cameraReady: Array.isArray(d.view) && d.view.length === 16,
          modelWorldReady: Array.isArray(d.modelWorld) && d.modelWorld.length === 16,
        }));
      }
      // ★ 桥接健康度：把 handle 的 three 假相机 position/matrixWorldInverse 显示在调试面板
      if (d.type === 'camera:state' && handleRef.current?.getCamera) {
        const cam = handleRef.current.getCamera();
        if (cam) {
          const cp = cam.position;
          const mvi = cam.matrixWorldInverse.elements;
          setPickDebug((prev) => ({
            ...prev,
            handleCamPos: cp ? [cp.x, cp.y, cp.z] : null,
            handleMvi: mvi && mvi.length === 16 ? [mvi[12], mvi[13], mvi[14]] : null,
          }));
        }
      }
      if (d.type === 'pick:hover') {
        const pos: [number, number, number] | null =
          Array.isArray(d.position) && d.position.length === 3
            ? [d.position[0], d.position[1], d.position[2]]
            : null;
        let projected: { x: number; y: number; z: number } | null = null;
        if (pos && handleRef.current?.projectLocalPoint) {
          projected = handleRef.current.projectLocalPoint(pos);
        }
        // ★ F：蓝色准星直接跟随鼠标像素坐标（不依赖拾取点投影，避免模型边缘"乱跑"）
        const screen: { x: number; y: number } | null =
          Array.isArray(d.screen) && d.screen.length === 2
            ? { x: d.screen[0], y: d.screen[1] }
            : null;
        setPickDebug((prev) => ({ ...prev, hoverLocal: pos, hoverProjected: projected, hoverScreen: screen }));
      }
      if (d.type === 'pick:result') {
        const pos: [number, number, number] | null =
          Array.isArray(d.position) && d.position.length === 3
            ? [d.position[0], d.position[1], d.position[2]]
            : null;
        let projected: { x: number; y: number; z: number } | null = null;
        if (pos && handleRef.current?.projectLocalPoint) {
          projected = handleRef.current.projectLocalPoint(pos);
        }
        setPickDebug((prev) => ({ ...prev, local: pos, projected, receivedAt: Date.now() }));
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);

  // ★ 引擎就绪超时检测：viewer26 起不来时用户只见空白，这里在超时后上屏提示
  useEffect(() => {
    if (!currentModel || engineReady) {
      setViewerFailed(false);
      warnedRef.current = false;
      return;
    }
    const t = window.setTimeout(() => {
      if (!warnedRef.current) {
        warnedRef.current = true;
        toast.error(
          isZh ? '3D 引擎加载失败，请检查模型地址或网络' : '3D engine failed to load. Check the model URL or network',
        );
      }
      setViewerFailed(true);
    }, VIEWER_READY_TIMEOUT);
    return () => window.clearTimeout(t);
  }, [currentModel, engineReady, isZh, toast]);

  const modelUrl = currentModel?.stream_url || currentModel?.model_url || '';
  const isStreaming = !!(currentModel?.has_streaming || currentModel?.stream_url);

  return (
    <div
      className="aeed-canvas"
      // ★ 拖放目标：从数据看板拖入单块/大屏 → 在落点创建 HUD 可编辑看板卡（8角+全屏）
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        try {
          const raw = e.dataTransfer.getData('application/json');
          if (!raw) return;
          const d = JSON.parse(raw);
          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
          addHudScreen(
            { screenType: d.type, screenLayoutId: d.screenLayoutId, screenTemplateId: d.screenTemplateId, datasetId: d.datasetId, title: d.title },
            { x: Math.max(6, e.clientX - rect.left - 100), y: Math.max(6, e.clientY - rect.top - 20) },
          );
        } catch { /* 忽略 */ }
      }}
    >
      {currentModel ? (
        <>
          <Viewer26Iframe
            ref={iframeRef}
            modelId={currentModel.id}
            modelUrl={modelUrl}
            isStreaming={isStreaming}
            editing={editing}
            refreshKey={refreshKey}
            className="ann-v2-viewer"
            // ★ 传模型已保存的镜头，修复"打开是一团"（否则引擎 auto-fit 缩成一团）
            customCamera={currentModel.camera_params || undefined}
          />
          {/* ★ 引擎无关标注层叠加（pointerEvents:none 让空白点击穿透到 iframe 拾取；Pin 自身可点） */}
          <div className="aeed-ann-overlay" style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
            <EngineAnnotationLayer
              annotations={annotations}
              onGetViewer={getViewer}
              editable={editing}
              // ★ J：启用全局遮挡检测；per-annotation alwaysVisible=true 可穿透
              enableOcclusion
              enableBackfaceCull
              maxDisplayDistance={0}
              pinSize={28}
              pinColor="#3b82f6"
              showNumbers
              onSelect={(a) => { setSelectedIds(new Set([a.id])); focusAnnotation(a); }}
              onEdit={(a) => openEditModal(a as Parameters<typeof openEditModal>[0])}
              onDelete={(a) => deleteAnnotation(a.id)}
              // ★ G：媒体角点拖拽缩放 → updateAnnotation（实时）+ undo 快照（拖拽结束）
              onResizeMedia={(id, w, h) => updateAnnotation(id, { mediaWidth: w, mediaHeight: h } as any)}
              onResizeStart={() => { resizeSnapshotRef.current = annotations.slice(); }}
              onResizeEnd={() => { if (resizeSnapshotRef.current) { pushUndo(resizeSnapshotRef.current); resizeSnapshotRef.current = null; } }}
              // ★ 世界坐标大屏缩放：start 前存 undo 快照，resize 实时更新 width/height（设计像素，投影时按透视收缩）
              onResizeStartScreen={() => { moveSnapshotRef.current = annotations.slice(); }}
              onResizeScreen={(id, w, h) => updateAnnotation(id, { width: w, height: h } as any)}
              onResizeEndScreen={() => { if (moveSnapshotRef.current) { pushUndo(moveSnapshotRef.current); moveSnapshotRef.current = null; } }}
              // ★ C：媒体卡整体拖拽（屏幕 dx/dy → 局部 delta → updateAnnotation position）
              onMoveStart={(id, startPos) => {
                moveSnapshotRef.current = annotations.slice();
                moveStartPosRef.current = [startPos[0], startPos[1], startPos[2]];
                // ★ 几何快照：rect(corners) / measure·shape(points) 必须与 position 一起平移
                const a = annotationsRef.current.find((x) => x.id === id) as any;
                const clone = (arr: any) =>
                  Array.isArray(arr) ? arr.map((p: any) => [p[0], p[1], p[2]] as [number, number, number]) : null;
                moveGeomRef.current = { corners: clone(a?.corners), points: clone(a?.points) };
              }}
              onMoveDelta={(id, startPos, dx, dy) => {
                const sp = moveStartPosRef.current ?? startPos;
                const c = computeMoveBasis(sp);
                if (!c) return;
                // worldDelta = right * (dx/ppu) + up * (-dy/ppu)  ← 屏幕方向
                const wd = new THREE.Vector3()
                  .copy(c.right).multiplyScalar(dx / c.pixelsPerUnit)
                  .add(new THREE.Vector3().copy(c.up).multiplyScalar(-dy / c.pixelsPerUnit));
                // ★ 第 12 轮修复：splat 模型局部 ≈ 世界方向（viewer26 拾取与渲染都在 world space），
                //   直接 worldDelta + startPos，方向与鼠标同步；模型有缩放时除以 modelScale
                const k = 1 / c.modelScale;
                const d: [number, number, number] = [wd.x * k, wd.y * k, wd.z * k];
                const newPos: [number, number, number] = [sp[0] + d[0], sp[1] + d[1], sp[2] + d[2]];
                const patch: Record<string, unknown> = { position: newPos };
                const g = moveGeomRef.current;
                // ★ rect：框体由 corners 投影，不同步平移就会出现「圆点跑、红框不动」
                if (g?.corners?.length) {
                  patch.corners = g.corners.map((p) => [p[0] + d[0], p[1] + d[1], p[2] + d[2]]);
                }
                // ★ measure / shape：线与多边形由 points 投影，同理整体平移
                if (g?.points?.length) {
                  patch.points = g.points.map((p) => [p[0] + d[0], p[1] + d[1], p[2] + d[2]]);
                }
                updateAnnotation(id, patch as any);
              }}
              onMoveEnd={() => {
                if (moveSnapshotRef.current) {
                  pushUndo(moveSnapshotRef.current);
                  moveSnapshotRef.current = null;
                }
                moveStartPosRef.current = null;
                moveGeomRef.current = null;
              }}
            />
          </div>
          {/* ★ 调试面板（日志看板）：右下角，不挡中央模型。点击 ✕ 关闭，点底部"🔍 调试"可重新打开 */}
          {currentModel && showDebug && (
            <div
              style={{
                position: 'absolute', bottom: 8, right: 8, zIndex: 30,
                background: 'rgba(15,17,23,0.92)', color: '#cdd6e8',
                padding: '8px 10px', borderRadius: 6, border: '1px solid rgba(59,130,246,0.35)',
                fontSize: 11, lineHeight: 1.5, pointerEvents: 'auto', maxWidth: 240, maxHeight: '40vh', overflow: 'auto',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
              }}
            >
              <div style={{ color: '#7ea6ff', marginBottom: 4, fontWeight: 600, display: 'flex', justifyContent: 'space-between' }}>
                <span>{isZh ? '投影调试' : 'Projection Debug'}</span>
                <button
                  style={{ border: '1px solid rgba(255,107,107,0.5)', background: 'rgba(255,107,107,0.15)', color: '#ff6b6b', cursor: 'pointer', fontSize: 14, padding: '0 6px', height: 20, lineHeight: '18px', borderRadius: 3, fontWeight: 700 }}
                  onClick={() => setShowDebug(false)}
                  aria-label={isZh ? '关闭调试面板' : 'Close debug panel'}
                  title={isZh ? '关闭调试面板（默认关闭，需手动开启）' : 'Close debug panel (off by default)'}
                >✕</button>
              </div>
              <div>ready: {pickDebug.readyReceived ? '✓' : '…'} / cam: {pickDebug.cameraReady ? '✓' : '…'} / modelWorld: {pickDebug.modelWorldReady ? '✓' : '…'}</div>
              <div>pick: {pickDebug.pickActive ? 'ON（点击放置标注，拖拽仍可控相机）' : 'OFF（可自由操控相机）'}</div>
              <div>last msg: {pickDebug.lastMsgType}</div>
              <div>hover local: {pickDebug.hoverLocal?.map((v) => v.toFixed(2)).join(', ') ?? '-'}</div>
              <div>last local: {pickDebug.local?.map((v) => v.toFixed(2)).join(', ') ?? '-'}</div>
              <div>last screen: {pickDebug.projected ? `${pickDebug.projected.x.toFixed(1)}, ${pickDebug.projected.y.toFixed(1)}` : '-'}</div>
              <div>handle cam: {pickDebug.handleCamPos ? pickDebug.handleCamPos.map((v) => v.toFixed(0)).join(', ') : '-'}</div>
              <div>handle mvi: {pickDebug.handleMvi ? pickDebug.handleMvi.map((v) => v.toFixed(0)).join(', ') : '-'}</div>
              <div style={{ color: 'rgba(205,214,232,0.5)', marginTop: 4 }}>
                {isZh ? '数值为模型局部坐标；蓝色圈=鼠标位置' : 'Model-local coords; blue ring = cursor'}
              </div>
            </div>
          )}
          {currentModel && !showDebug && (
            <button
              style={{
                position: 'absolute', bottom: 8, right: 8, zIndex: 30,
                background: 'rgba(15,17,23,0.85)', color: '#7ea6ff', border: '1px solid rgba(59,130,246,0.35)',
                fontSize: 11, padding: '3px 8px', borderRadius: 4, cursor: 'pointer',
              }}
              onClick={() => setShowDebug(true)}
            >{isZh ? '🔍 调试' : '🔍 Debug'}</button>
          )}
          {/* ★ hover 准星（蓝色圈，跟随鼠标）：用鼠标像素坐标渲染，鼠标移出模型也不乱跑；拾取数值在调试面板 */}
          {pickDebug.hoverScreen && (
            <div
              style={{
                position: 'absolute',
                left: pickDebug.hoverScreen.x - 10,
                top: pickDebug.hoverScreen.y - 10,
                width: 20, height: 20,
                border: '2px solid #3b82f6',
                borderRadius: '50%',
                pointerEvents: 'none', zIndex: 26,
              }}
            />
          )}
        </>
      ) : (
        <div className="aeed-empty">
          <span style={{ fontSize: 40 }}>📦</span>
          <span>{isZh ? '请选择一个模型开始标注' : 'Select a model to start annotating'}</span>
        </div>
      )}
      {viewerFailed && (
        <div className="aeed-canvas-error" role="alert">
          <span style={{ fontSize: 40 }}>⚠️</span>
          <span>
            {isZh ? '3D 引擎加载失败，请检查模型地址或网络' : '3D engine failed to load. Check the model URL or network'}
          </span>
        </div>
      )}
      {placingMode && activeTool === 'pin' && (
        <div
          className="aeed-pick-hint"
          style={{
            position: 'absolute', left: '50%', top: 16, transform: 'translateX(-50%)',
            zIndex: 20, pointerEvents: 'none',
            background: 'rgba(15,17,23,0.92)', color: '#cdd6e8',
            padding: '8px 14px', borderRadius: 8,
            border: '1px solid rgba(59,130,246,0.6)', fontSize: 13,
            display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2,
            boxShadow: '0 4px 16px rgba(0,0,0,0.45)',
          }}
        >
          <span>📍 {isZh ? '点击模型表面放置标注点' : 'Click model surface to place pin'}</span>
          <span style={{ fontSize: 11, opacity: 0.6 }}>{isZh ? '按 Esc 取消' : 'Esc to cancel'}</span>
        </div>
      )}
      {/* ★ 数字孪生大屏 HUD（山海鲸式场景覆盖层）：面板绝对定位、可拖/缩放，数据驱动 */}
      {showBigScreen && (
        <TwinBigScreen binding={annotations.find((a) => selectedIds.has(a.id))?.binding} isZh={isZh} />
      )}
    </div>
  );
};