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
}) => {
  const color = annotation.color || defaultColor;
  const size = active ? pinSize + 6 : pinSize;

  return (
    <div
      ref={innerRef}
      className={`ann-pin ${active ? 'ann-pin-active' : ''}`}
      style={{
        width: size,
        height: size,
        ['--ann-pin-color' as any]: color,
        position: 'absolute',
        left: 0,
        top: 0,
        opacity: 0, // 初始隐藏，由 rAF 设置
      }}
      onClick={(e) => { e.stopPropagation(); onClick?.(e, annotation); }}
      title={annotation.title}
      role="button"
      aria-label={annotation.title}
    >
      {showNumbers && !annotation.icon ? (
        <span className="ann-pin-num">{index}</span>
      ) : annotation.icon ? (
        <span className="ann-pin-icon">{annotation.icon}</span>
      ) : null}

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
