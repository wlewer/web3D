/**
 * ScreenLayoutOverlay —— 屏幕布局编辑覆盖层（设计稿 §6）
 *
 * ★ 用开源库替代自研（D3）：
 *   · **react-moveable**：8 角拖拽/缩放/旋转 + 吸附参考线（对标参考图里选中组件的控制点）
 *   · **react-selecto**：框选多选（Ctrl/⌘ + 拖拽触发，避免抢走 3D 相机的拖拽）
 *
 * ★ 边界（D1 铁律）：只有 `screenMode==='hud'` 的屏幕空间标注可自由拖拽；
 *   3D 锚定类（pin/measure/shape/rect/hazard）位置由 3D 拾取决定，只能「重拾 + 数值微调」。
 *
 * 落库：拖拽过程实时写 hudX/hudY（不压栈），松手写一次 `updateAnnotationUndo`（可撤销）。
 *
 * @date 2026-09-14
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import Moveable from 'react-moveable';
import Selecto from 'react-selecto';
import { useEditorStore } from '@/components/3d/annotations/editor/editorStore';
import type { ExtendedAnnotation } from '@/components/3d/annotations/editor/editorTypes';
import { useAlertStore } from '../alert/alertStore';
import { useShallow } from 'zustand/react/shallow';

const DEFAULT_W = 260;
const DEFAULT_H = 150;

export const ScreenLayoutOverlay: React.FC = () => {
  const { annotations, selectedIds, setSelectedIds, editing, isZh } = useEditorStore(useShallow((s) => ({
    annotations: s.annotations, selectedIds: s.selectedIds, setSelectedIds: s.setSelectedIds,
    editing: s.editing, isZh: s.isZh,
  })));

  const containerRef = useRef<HTMLDivElement>(null);
  const boxRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const [target, setTarget] = useState<HTMLDivElement | null>(null);

  /** ★ 告警态（数据越阈值）：HUD 卡进入告警样式（设计稿 §6） */
  const alerts = useAlertStore((s) => s.alerts);

  const huds = useMemo(() => annotations.filter((a) => a.screenMode === 'hud'), [annotations]);
  const selectedHud = useMemo(
    () => huds.find((a) => selectedIds.has(a.id) && selectedIds.size === 1) || null,
    [huds, selectedIds],
  );

  /** 选中变化 → 切换 Moveable 的 target（只对 HUD 卡生效） */
  useEffect(() => {
    setTarget(selectedHud ? boxRefs.current[selectedHud.id] || null : null);
  }, [selectedHud]);

  const patch = (id: string, p: Partial<ExtendedAnnotation>) => useEditorStore.getState().updateAnnotation(id, p);
  const commit = (id: string, p: Partial<ExtendedAnnotation>, key: string) =>
    useEditorStore.getState().updateAnnotationUndo(id, p, key);

  if (huds.length === 0) return null;

  return (
    <div ref={containerRef} className="aev2-overlay">
      {huds.map((ann) => {
        const x = ann.hudX ?? 24;
        const y = ann.hudY ?? 24;
        const w = ann.hudW ?? DEFAULT_W;
        const h = ann.hudH ?? DEFAULT_H;
        const selected = selectedIds.has(ann.id);
        return (
          <div
            key={ann.id}
            ref={(el) => { boxRefs.current[ann.id] = el; }}
            data-ann-id={ann.id}
            className={`aev2-hudbox${selected ? ' is-selected' : ''}${alerts[ann.id] ? ' is-alert' : ''}`}
            style={{
              left: x, top: y, width: w, height: h,
              transform: `rotate(${ann.roll || 0}deg)`,
              pointerEvents: editing ? 'auto' : 'none',
            }}
            onPointerDown={(e) => {
              e.stopPropagation();
              if (!editing) return;
              setSelectedIds(new Set([ann.id]));
            }}
          >
            <div className="aev2-hudbox__bar">{ann.title || (isZh ? '屏幕卡' : 'Screen')}</div>
            <div className="aev2-hudbox__body">
              {isZh ? '屏幕空间看板（可拖拽/缩放）' : 'HUD screen (draggable)'}
            </div>
          </div>
        );
      })}

      {/* 8 角拖拽/缩放/旋转：由开源 Moveable 提供（不自研） */}
      {editing && selectedHud && target && (
        <Moveable
          target={target}
          container={containerRef.current}
          draggable
          resizable
          rotatable
          keepRatio={false}
          throttleDrag={0}
          throttleResize={0}
          snappable
          snapThreshold={6}
          elementGuidelines={Object.values(boxRefs.current).filter((el): el is HTMLDivElement => !!el && el !== target)}
          /* 拖拽：写屏幕偏移 */
          onDrag={({ left, top }) => {
            patch(selectedHud.id, { hudX: Math.round(Math.max(0, left)), hudY: Math.round(Math.max(0, top)) });
          }}
          onDragEnd={({ lastEvent }) => {
            if (!lastEvent) return;
            commit(selectedHud.id, { hudX: Math.round(Math.max(0, lastEvent.left)), hudY: Math.round(Math.max(0, lastEvent.top)) }, 'hud-pos');
          }}
          /* 缩放：写宽高 */
          onResize={({ width, height, drag }) => {
            patch(selectedHud.id, {
              hudW: Math.round(Math.max(80, width)),
              hudH: Math.round(Math.max(48, height)),
              hudX: Math.round(Math.max(0, drag.left)),
              hudY: Math.round(Math.max(0, drag.top)),
            });
          }}
          onResizeEnd={({ lastEvent }) => {
            if (!lastEvent) return;
            commit(selectedHud.id, {
              hudW: Math.round(Math.max(80, lastEvent.width)),
              hudH: Math.round(Math.max(48, lastEvent.height)),
              hudX: Math.round(Math.max(0, lastEvent.drag.left)),
              hudY: Math.round(Math.max(0, lastEvent.drag.top)),
            }, 'hud-size');
          }}
          /* 旋转：写 roll */
          onRotate={({ rotation }) => patch(selectedHud.id, { roll: Math.round(rotation) })}
          onRotateEnd={({ lastEvent }) => lastEvent && commit(selectedHud.id, { roll: Math.round(lastEvent.rotation) }, 'hud-roll')}
        />
      )}

      {/* 框选多选：仅 Ctrl/⌘ + 拖拽触发，避免抢走 3D 相机拖拽（边界说明见文件头） */}
      {editing && (
        <Selecto
          dragContainer={containerRef.current || undefined}
          selectableTargets={['.aev2-hudbox']}
          hitRate={0}
          selectByClick={false}
          selectFromInside={false}
          toggleContinueSelect={['shift']}
          dragCondition={(e) => {
            const ev = (e as any)?.inputEvent as React.PointerEvent | undefined;
            return !!ev && (ev.ctrlKey || ev.metaKey);
          }}
          onSelect={(e) => {
            const ids = e.selected
              .map((el) => (el as HTMLElement).dataset?.annId || '')
              .filter(Boolean);
            if (ids.length > 0 || e.isDragStartEnd) {
              setSelectedIds(new Set(ids));
            }
          }}
        />
      )}
    </div>
  );
};
