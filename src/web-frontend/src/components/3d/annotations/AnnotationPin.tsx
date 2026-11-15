/**
 * AnnotationPin - 热点标注Pin组件
 *
 * 功能：在3D模型表面显示可点击的圆点标记
 * - 支持编号/图标/自定义颜色
 * - 激活态 / 悬停态 / 编辑态
 * - ★ 位置由 Layer 的 rAF 原生 DOM 更新（innerRef），React 不参与每帧渲染
 * - ★ 选中态交互（8 角缩放 + 三点菜单）由共享组件 AnnotationCardChrome 提供（媒体卡/屏幕卡统一）
 *
 * @version 1.2.0
 */
import React from 'react';
import type { ModelAnnotation } from './types/ModelAnnotationTypes';
import { getT } from '../../../i18n';
import { AnnotationCardChrome } from './renderers/AnnotationCardChrome';
import { useEditorStore } from './editor/editorStore';
import type { CardMenuActions } from './cardMenuRegistry';

export interface AnnotationPinProps {
  annotation: ModelAnnotation;
  index: number;            // 编号（从1开始）
  active: boolean;          // 是否激活
  editable: boolean;        // 是否编辑模式
  pinSize?: number;
  showNumbers?: boolean;
  defaultColor?: string;
  /** ★ 原生DOM引用：由 Layer 每帧直接更新 transform/opacity */
  innerRef?: (el: HTMLDivElement | null) => void;
  onClick?: (e: React.MouseEvent, ann: ModelAnnotation) => void;
  onDelete?: (e: React.MouseEvent, ann: ModelAnnotation) => void;
  /** ★ 媒体标注 8 角点选择框拖拽缩放（转交 AnnotationCardChrome） */
  onResizeMedia?: (w: number, h: number) => void;
  onResizeStart?: () => void;
  onResizeEnd?: () => void;
  /** ★ C：媒体卡整体拖拽移动（pointer 事件三件套：down/move/up，靠 setPointerCapture 锁 pointer） */
  onMoveStart?: (annId: string, startPos: [number, number, number]) => void;
  onMoveDelta?: (annId: string, startPos: [number, number, number], dx: number, dy: number) => void;
  onMoveEnd?: (annId: string) => void;
}

export const AnnotationPin: React.FC<AnnotationPinProps> = ({
  annotation,
  index,
  active,
  editable,
  pinSize = 28,
  showNumbers = true,
  defaultColor = '#ff4757',
  innerRef,
  onClick,
  onDelete,
  onResizeMedia,
  onResizeStart,
  onResizeEnd,
  onMoveStart,
  onMoveDelta,
  onMoveEnd,
}) => {
  const color = annotation.color || defaultColor;
  const size = active ? pinSize + 6 : pinSize;
  const hasMedia = !!annotation.media?.dataUrl;
  // ★ 保存 pin DOM（读 Layer 设置的 --ann-scale 距离缩放因子，拖拽时换算基础尺寸）
  const pinDomRef = React.useRef<HTMLDivElement | null>(null);
  // ★ 媒体卡整体拖拽状态（不存 React state，避免每帧重渲染）
  const dragRef = React.useRef<{ annId: string; sx: number; sy: number; startPos: [number, number, number] } | null>(null);
  /**
   * ★ 本次 pointerdown 是否真的产生了拖拽位移。
   *   用途有二：
   *   1) 没位移就不调 onMoveEnd → 不会往撤销栈里压一条「什么都没变」的废记录；
   *   2) 有位移就吞掉紧随其后的 click → 否则拖完松手，onClick 会把「点已选中项」判成
   *      取消选中（selectedId === ann.id → null），表现为「一拖就掉选中、8 角消失」。
   *   ⚠ 必须「一次性消费 + 超时兜底」：若在元素外松手，浏览器不会补发 click，
   *     标志会残留到下一次单击并把那次点击也吞掉（表现为"点不动了"）。
   */
  const movedRef = React.useRef(false);
  const movedTimerRef = React.useRef(0);
  const lastMoveTsRef = React.useRef(0);
  const armMovedSuppression = React.useCallback(() => {
    movedRef.current = true;
    window.clearTimeout(movedTimerRef.current);
    movedTimerRef.current = window.setTimeout(() => { movedRef.current = false; }, 400);
  }, []);
  const consumeMovedSuppression = React.useCallback(() => {
    if (!movedRef.current) return false;
    movedRef.current = false;
    window.clearTimeout(movedTimerRef.current);
    return true;
  }, []);
  React.useEffect(() => () => window.clearTimeout(movedTimerRef.current), []);
  // ★ 菜单注入（AnnotationPin 不在 schema→renderer 链，import store 不闭环）
  const isZh = useEditorStore((s) => s.isZh);
  const actions: CardMenuActions = {
    duplicateSelected: () => useEditorStore.getState().duplicateSelected(),
    focusAnnotation: (a) => useEditorStore.getState().focusAnnotation(a),
    requestRightTab: (t) => useEditorStore.getState().requestRightTab(t),
    // ★ 走带 undo 版本：卡片菜单的「隐藏」等操作可被 Ctrl+Z 回退
    updateAnnotation: (id, p) => useEditorStore.getState().updateAnnotationUndo(id, p),
    deleteAnnotation: (id) => useEditorStore.getState().deleteAnnotation(id),
  };

  return (
    <div
      ref={(el) => { pinDomRef.current = el; innerRef?.(el); }}
      className={`ann-pin ${hasMedia ? 'ann-pin-media' : ''} ${active ? 'ann-pin-active' : ''}`}
      style={{
        width: hasMedia ? (annotation.mediaWidth ?? 40) : size,
        height: hasMedia ? (annotation.mediaHeight ?? 40) : size,
        ['--ann-pin-color' as any]: color,
        position: 'absolute',
        left: 0,
        top: 0,
        opacity: 0, // 初始隐藏，由 rAF 设置
        cursor: (hasMedia || editable) && active ? 'move' : undefined,
      }}
      onClick={(e) => {
        e.stopPropagation();
        // ★ 刚拖完：吞掉这次 click，保住选中态（否则"点已选中项=取消选中"会把 8 角收掉）
        if (consumeMovedSuppression()) return;
        onClick?.(e, annotation);
      }}
      onPointerDown={(e) => {
        // ★ 媒体卡/普通 Pin 整体拖拽移动（编辑模式选中即拖）
        //   8 角/菜单由 AnnotationCardChrome 的原生事件 stopPropagation 阻断，不会进入这里
        if ((hasMedia || editable) && active && onMoveStart && !(annotation as any).locked) {
          e.stopPropagation();
          e.preventDefault();
          try { (e.currentTarget as Element).setPointerCapture(e.pointerId); } catch { /* ignore */ }
          dragRef.current = {
            annId: annotation.id,
            sx: e.clientX,
            sy: e.clientY,
            startPos: [annotation.position[0], annotation.position[1], annotation.position[2]],
          };
          movedRef.current = false;
          onMoveStart(annotation.id, dragRef.current.startPos);
        }
      }}
      onPointerMove={(e) => {
        const drag = dragRef.current;
        if (!drag) return;
        // 3px 死区：按下后的抖动不算拖拽
        if (!movedRef.current
          && Math.abs(e.clientX - drag.sx) + Math.abs(e.clientY - drag.sy) < 3) return;
        if (!movedRef.current) armMovedSuppression();
        const now = performance.now();
        if (now - lastMoveTsRef.current < 16) return; // rAF 节流
        lastMoveTsRef.current = now;
        onMoveDelta?.(drag.annId, drag.startPos, e.clientX - drag.sx, e.clientY - drag.sy);
      }}
      onPointerUp={(e) => {
        if (dragRef.current) {
          try { (e.currentTarget as Element).releasePointerCapture(e.pointerId); } catch { /* ignore */ }
          // ★ 只有真拖动过才提交 undo，避免「点一下就多一条撤销记录」
          if (movedRef.current) onMoveEnd?.(dragRef.current.annId);
          dragRef.current = null;
        }
      }}
      title={annotation.title}
      role="button"
      aria-label={annotation.title}
    >
      {hasMedia ? (
        <>
          {/* ★ 海报/logo：前端 DOM 覆盖层渲染真实图片/视频 */}
          <div className="ann-pin-media-el">
            {annotation.media!.type === 'image'
              ? (
                <img
                  className="ann-pin-media-img"
                  src={annotation.media!.dataUrl}
                  alt={annotation.title}
                  draggable={false}
                />
              )
              : (
                <video
                  className="ann-pin-media-video"
                  src={annotation.media!.dataUrl}
                  muted
                  loop
                  playsInline
                />
              )}
            <div className="ann-pin-media-hover" />
          </div>
          <span className="ann-pin-num">{index}</span>
        </>
      ) : showNumbers && !annotation.icon ? (
        <span className="ann-pin-num">{index}</span>
      ) : annotation.icon ? (
        <span className="ann-pin-icon">{annotation.icon}</span>
      ) : null}

      {/* ★ 选中媒体标注 → 共享交互层（8 角缩放 + 三点菜单），媒体卡用 world 换算（除 --ann-scale） */}
      {active && hasMedia && (
        <AnnotationCardChrome
          ann={annotation}
          active={active}
          editable={editable}
          isZh={isZh}
          actions={actions}
          getSize={() => ({ w: annotation.mediaWidth ?? 40, h: annotation.mediaHeight ?? 40 })}
          onResizeStart={onResizeStart}
          onResize={(w, h) => onResizeMedia?.(w, h)}
          onResizeEnd={onResizeEnd}
          scaleMode="world"
          scaleContainerRef={pinDomRef}
          minW={16}
          minH={16}
        />
      )}

      {/* 编辑模式的删除按钮 */}
      {editable && active && onDelete && (
        <button
          className="ann-pin-delete"
          onClick={(e) => { e.stopPropagation(); onDelete(e, annotation); }}
          aria-label={getT().annotationEditor.deleteAnnotation}
        >
          ×
        </button>
      )}

      <style>{`
        .ann-pin {
          border-radius: 50%;
          background: radial-gradient(circle at 30% 30%, var(--ann-pin-color), color-mix(in srgb, var(--ann-pin-color) 60%, #000));
          border: 2px solid rgba(255,255,255,0.9);
          box-shadow: 0 0 12px color-mix(in srgb, var(--ann-pin-color) 60%, transparent), 0 2px 8px rgba(0,0,0,0.4);
          display: flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
          z-index: 20;
          transition: width 0.2s ease, height 0.2s ease, opacity 0.3s ease;
          will-change: transform, opacity;
          animation: ann-pin-pulse 2.4s ease-in-out infinite;
        }
        /* ★ 媒体标注（logo/海报贴附模型表面）：无白边/无阴影/无圆角 */
        .ann-pin-media {
          border-radius: 0;
          background: transparent;
          border: none;
          box-shadow: none;
          animation: none;
          transition: width 0.2s ease, height 0.2s ease, opacity 0.3s ease;
          overflow: visible;
        }
        .ann-pin-media .ann-pin-media-el {
          width: 100%;
          height: 100%;
          display: block;
          pointer-events: none;
          user-select: none;
          transform-origin: center center;
          will-change: transform;
          overflow: visible;
        }
        .ann-pin-media-img, .ann-pin-media-video {
          width: 100%;
          height: 100%;
          object-fit: contain;
          display: block;
          border-radius: 2px;
          pointer-events: none;
          user-select: none;
          transform-origin: center center;
          will-change: transform;
        }
        .ann-pin-media:hover { border: 1px solid rgba(255,255,255,0.55); }
        .ann-pin-media-hover { position: absolute; inset: 0; border: 1px dashed rgba(255,255,255,0); pointer-events: none; user-select: none; }
        .ann-pin-media:hover .ann-pin-media-hover { border-color: rgba(255,255,255,0.45); }
        .ann-pin-active .ann-pin-media-hover { border: 1px dashed rgba(59,130,246,0.5); }
        .ann-pin-media .ann-pin-num {
          position: absolute;
          bottom: -8px;
          right: -8px;
          min-width: 18px;
          height: 18px;
          border-radius: 9px;
          background: var(--ann-pin-color);
          font-size: 11px;
          line-height: 18px;
          text-align: center;
          padding: 0 4px;
          box-shadow: 0 1px 4px rgba(0,0,0,0.5);
        }
        @keyframes ann-pin-pulse {
          0%, 100% { box-shadow: 0 0 8px color-mix(in srgb, var(--ann-pin-color) 50%, transparent), 0 2px 8px rgba(0,0,0,0.4); }
          50% { box-shadow: 0 0 20px color-mix(in srgb, var(--ann-pin-color) 80%, transparent), 0 2px 8px rgba(0,0,0,0.4); }
        }
        .ann-pin-num {
          font-size: 13px;
          font-weight: 700;
          color: #fff;
          text-shadow: 0 1px 2px rgba(0,0,0,0.6);
          user-select: none;
          pointer-events: none;
        }
        .ann-pin-icon {
          font-size: 15px;
          line-height: 1;
          user-select: none;
          pointer-events: none;
        }
        .ann-pin-active { z-index: 30; border-color: #fff; }
        .ann-pin-delete {
          position: absolute;
          top: -6px;
          right: -6px;
          width: 18px;
          height: 18px;
          border-radius: 50%;
          background: #ff4757;
          color: #fff;
          border: 1px solid #fff;
          font-size: 12px;
          line-height: 1;
          cursor: pointer;
          display: flex;
          align-items: center;
          justify-content: center;
          z-index: 40;
        }
        .ann-pin-delete:hover { background: #d63031; }
      `}</style>
    </div>
  );
};

export default AnnotationPin;
