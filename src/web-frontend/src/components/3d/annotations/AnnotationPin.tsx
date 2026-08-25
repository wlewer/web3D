/**
 * AnnotationPin - 热点标注Pin组件
 *
 * 功能：在3D模型表面显示可点击的圆点标记
 * - 支持编号/图标/自定义颜色
 * - 激活态 / 悬停态 / 编辑态
 * - ★ 位置由 Layer 的 rAF 原生 DOM 更新（innerRef），React 不参与每帧渲染
 * - 呼吸动画
 *
 * @version 1.1.0
 */
import React from 'react';
import type { ModelAnnotation } from './types/ModelAnnotationTypes';
import { getT } from '../../../i18n';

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
  /** ★ G：媒体标注 8 角点选择框拖拽缩放 */
  onResizeMedia?: (w: number, h: number) => void;
  onResizeStart?: () => void;
  onResizeEnd?: () => void;
  /** ★ C：媒体卡整体拖拽移动（pointer 事件三件套：down/move/up，靠 setPointerCapture 锁 pointer） */
  onMoveStart?: (annId: string, startPos: [number, number, number]) => void;
  onMoveDelta?: (annId: string, startPos: [number, number, number], dx: number, dy: number) => void;
  onMoveEnd?: (annId: string) => void;
}

/** 8 控制柄方向（4 角 + 4 边中点） */
const HANDLE_DIRS = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;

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
  // ★ media 渲染：有图片/视频时，Pin 变成真实内容卡（logo/海报贴附模型表面）
  const hasMedia = !!annotation.media?.dataUrl;
  // ★ G：保存 pin DOM（读 Layer 设置的 --ann-scale 距离缩放因子，拖拽时换算基础尺寸）
  const pinDomRef = React.useRef<HTMLDivElement | null>(null);
  // ★ C：媒体卡整体拖拽状态（不存 React state，避免每帧重渲染；用 ref 存 start/sx/sy）
  const dragRef = React.useRef<{ annId: string; sx: number; sy: number; startPos: [number, number, number] } | null>(null);
  const lastMoveTsRef = React.useRef(0);

  // ★ G：8 角点拖拽缩放（角点默认保持长宽比，Shift 自由；边点单方向）
  // ★ 性能优化 v2：rAF 节流同步 store（每帧最多一次 onResizeMedia → updateAnnotation）。
  //   Layer rAF 读新 ann.mediaWidth/mediaHeight 自然更新 DOM 尺寸（单一写入者），
  //   彻底避免 "React 渲染 vs rAF 覆盖 width" 双写入冲突导致的"乱跑"。
  const handleResizeDown = (dir: string) => (e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const el = pinDomRef.current;
    if (!el) return;
    // ★ Pointer Capture：把后续 pointer 事件锁定到控制柄，鼠标移出控制柄
    //   （落到 iframe/overlay pointer-events:none 区域）也能持续收到 move/up
    const nativeTarget = (e.nativeEvent as any).target as Element | null;
    try { nativeTarget?.setPointerCapture?.(e.pointerId); } catch { /* 个别环境不支持 */ }
    const scale = parseFloat(el.style.getPropertyValue('--ann-scale')) || 1;
    const startW = annotation.mediaWidth ?? 40;
    const startH = annotation.mediaHeight ?? 40;
    const aspect = startH > 0 ? startW / startH : 1;
    const sx = e.clientX;
    const sy = e.clientY;
    let pendingW = startW;
    let pendingH = startH;
    let rafId = 0;
    const scheduleSync = () => {
      if (rafId) return; // 已在帧队列中
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        onResizeMedia?.(pendingW, pendingH);
      });
    };
    onResizeStart?.();

    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - sx) / scale;
      const dy = (ev.clientY - sy) / scale;
      let w = startW;
      let h = startH;
      if (dir.includes('e')) w = startW + dx;
      if (dir.includes('w')) w = startW - dx;
      if (dir.includes('s')) h = startH + dy;
      if (dir.includes('n')) h = startH - dy;
      // ★ 角点（nw/ne/se/sw）默认等比；按 Shift 自由缩放
      //   双保险读 shift 状态：getModifierState + shiftKey
      const isShift = (ev as any).getModifierState ? (ev as any).getModifierState('Shift') === true : (ev as any).shiftKey === true;
      const isCorner = dir === 'nw' || dir === 'ne' || dir === 'se' || dir === 'sw';
      if (isCorner && !isShift) {
        const lead = (dir.includes('e') || dir.includes('w')) ? w : h;
        w = lead;
        h = lead / aspect;
      }
      w = Math.max(16, Math.round(w));
      h = Math.max(16, Math.round(h));
      pendingW = w;
      pendingH = h;
      scheduleSync();
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (rafId) cancelAnimationFrame(rafId);
      // 松手最终同步一次 + undo
      onResizeMedia?.(pendingW, pendingH);
      onResizeEnd?.();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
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
        cursor: hasMedia && active ? 'move' : undefined, // ★ C：媒体卡 hover 显示 move 光标
      }}
      onClick={(e) => { e.stopPropagation(); onClick?.(e, annotation); }}
      onPointerDown={(e) => {
        // ★ C：媒体卡上（非控制柄）mousedown 启动整体拖拽
        //   控制柄由 handleResizeDown stopPropagation 拦截
        if (hasMedia && active && onMoveStart) {
          e.stopPropagation();
          e.preventDefault();
          try { (e.currentTarget as Element).setPointerCapture(e.pointerId); } catch { /* ignore */ }
          dragRef.current = {
            annId: annotation.id,
            sx: e.clientX,
            sy: e.clientY,
            startPos: [annotation.position[0], annotation.position[1], annotation.position[2]],
          };
          onMoveStart(annotation.id, dragRef.current.startPos);
        }
      }}
      onPointerMove={(e) => {
        // ★ C：媒体卡拖拽中 → 算屏幕 delta，调 onMoveDelta（EditorCanvas 算 newPosition）
        const drag = dragRef.current;
        if (!drag) return;
        const now = performance.now();
        if (now - lastMoveTsRef.current < 16) return; // rAF 节流
        lastMoveTsRef.current = now;
        onMoveDelta?.(drag.annId, drag.startPos, e.clientX - drag.sx, e.clientY - drag.sy);
      }}
      onPointerUp={(e) => {
        // ★ C：拖拽结束 → 释放 pointer + 通知 EditorCanvas
        if (dragRef.current) {
          try { (e.currentTarget as Element).releasePointerCapture(e.pointerId); } catch { /* ignore */ }
          onMoveEnd?.(dragRef.current.annId);
          dragRef.current = null;
        }
      }}
      title={annotation.title}
      role="button"
      aria-label={annotation.title}
    >
      {hasMedia ? (
        <>
          {/* ★ 真实贴墙：图片/视频由 viewer26 3D mesh 渲染，DOM 只留透明交互层（hover 淡边框提示可交互） */}
          <div className="ann-pin-media-el ann-pin-media-ghost" />
          <span className="ann-pin-num">{index}</span>
        </>
      ) : showNumbers && !annotation.icon ? (
        <span className="ann-pin-num">{index}</span>
      ) : annotation.icon ? (
        <span className="ann-pin-icon">{annotation.icon}</span>
      ) : null}

      {/* ★ G：选中媒体标注 → 8 角点选择框（拖拽调整 logo/海报大小） */}
      {active && hasMedia && (
        <div className="ann-pin-handles" data-no-action-log>
          {HANDLE_DIRS.map((dir) => (
            <div
              key={dir}
              className={`ann-pin-handle ann-pin-handle-${dir}`}
              onPointerDown={handleResizeDown(dir)}
              onDoubleClick={(ev) => ev.stopPropagation()}
              data-no-action-log
            />
          ))}
        </div>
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
        /* ★ 媒体标注（logo/海报贴附模型表面）：无白边/无阴影/无圆角——像直接喷绘在表面（参考墙面字体） */
        .ann-pin-media {
          border-radius: 0;
          background: transparent;
          border: none;
          box-shadow: none;
          animation: none;
          transition: width 0.2s ease, height 0.2s ease, opacity 0.3s ease;
          /* ★ E2：媒体元素自身按墙面法线倾斜（rotateX/rotateY 由 Layer rAF 每帧设置） */
          /* ★ G：不裁切子元素（8 角点控制柄需外扩可见） */
          overflow: visible;
        }
        .ann-pin-media .ann-pin-media-el {
          width: 100%;
          height: 100%;
          object-fit: cover;
          display: block;
          pointer-events: none;
          user-select: none;
          /* ★ 贴墙倾斜：绕自身中心旋转，法线朝相机时角度为 0（正面），转到侧面时贴合墙面透视 */
          transform-origin: center center;
          will-change: transform;
        }
        .ann-pin-media:hover { border: 1px solid rgba(255,255,255,0.55); }
        /* ★ 真实贴墙：DOM 透明交互层（3D mesh 渲染真实贴图），hover 时淡边框提示可交互/可拖拽 */
        .ann-pin-media-ghost { background: transparent; border: 1px dashed rgba(255,255,255,0); pointer-events: none; user-select: none; }
        .ann-pin-media:hover .ann-pin-media-ghost { border-color: rgba(255,255,255,0.45); }
        .ann-pin-active .ann-pin-media-ghost { border: 1px dashed rgba(59,130,246,0.5); }
        /* 媒体标注的序号角标（小角标显示在第几个） */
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
        /* ★ G：8 角点选择框控制柄（选中媒体标注时显示，拖拽调整 logo/海报大小） */
        .ann-pin-handles { position: absolute; inset: 0; z-index: 44; }
        .ann-pin-handle {
          position: absolute;
          width: 9px;
          height: 9px;
          background: #3b82f6;
          border: 1.5px solid #fff;
          border-radius: 2px;
          box-shadow: 0 1px 4px rgba(0,0,0,0.55);
          z-index: 45;
          pointer-events: auto;
          touch-action: none;
        }
        .ann-pin-handle-nw { top: -5px; left: -5px; cursor: nwse-resize; }
        .ann-pin-handle-n  { top: -5px; left: 50%; margin-left: -5px; cursor: ns-resize; }
        .ann-pin-handle-ne { top: -5px; right: -5px; cursor: nesw-resize; }
        .ann-pin-handle-e  { top: 50%; right: -5px; margin-top: -5px; cursor: ew-resize; }
        .ann-pin-handle-se { bottom: -5px; right: -5px; cursor: nwse-resize; }
        .ann-pin-handle-s  { bottom: -5px; left: 50%; margin-left: -5px; cursor: ns-resize; }
        .ann-pin-handle-sw { bottom: -5px; left: -5px; cursor: nesw-resize; }
        .ann-pin-handle-w  { top: 50%; left: -5px; margin-top: -5px; cursor: ew-resize; }
        .ann-pin-handle:hover { background: #60a5fa; transform: scale(1.25); }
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
        .ann-pin-active {
          z-index: 30;
          border-color: #fff;
        }
        .ann-pin:hover {
          transform: translate(-50%, -50%) scale(1.15);
        }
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
