/**
 * 空间装配台 · 内联图标（零依赖，统一 16px 描边风格）
 * 单独成文件的原因：多个面板共用，避免每个文件各画一遍导致粗细/尺寸漂移。
 */
import React from 'react';

const P = {
  plus: 'M12 5v14M5 12h14',
  undo: 'M9 14L4 9l5-5M4 9h9a6 6 0 010 12H8',
  redo: 'M15 14l5-5-5-5M20 9h-9a6 6 0 000 12h5',
  play: 'M7 4l13 8-13 8z',
  stop: 'M6 6h12v12H6z',
  upload: 'M12 16V4M7 9l5-5 5 5M4 15v4a1 1 0 001 1h14a1 1 0 001-1v-4',
  gear: 'M12 15a3 3 0 100-6 3 3 0 000 6zM19 12a7 7 0 00-.1-1.2l2-1.5-2-3.4-2.3 1a7 7 0 00-2-1.2L14.2 3h-4l-.4 2.7c-.7.3-1.4.7-2 1.2l-2.3-1-2 3.4 2 1.5A7 7 0 005.4 12c0 .4 0 .8.1 1.2l-2 1.5 2 3.4 2.3-1c.6.5 1.3.9 2 1.2l.4 2.7h4l.4-2.7c.7-.3 1.4-.7 2-1.2l2.3 1 2-3.4-2-1.5c.1-.4.1-.8.1-1.2z',
  eye: 'M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12zM12 15a3 3 0 100-6 3 3 0 000 6z',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  lock: 'M6 11h12v9H6zM9 11V8a3 3 0 016 0v3',
  close: 'M6 6l12 12M18 6L6 18',
  chevL: 'M15 5l-7 7 7 7',
  chevR: 'M9 5l7 7-7 7',
  chevD: 'M6 9l6 6 6-6',
  move: 'M12 3v18M3 12h18M12 3l-2.5 2.5M12 3l2.5 2.5M12 21l-2.5-2.5M12 21l2.5-2.5M3 12l2.5-2.5M3 12l2.5 2.5M21 12l-2.5-2.5M21 12l-2.5 2.5',
  rot: 'M21 12a9 9 0 11-3.4-7M21 4v5h-5',
  scale: 'M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7',
  ruler: 'M4 15L15 4l5 5L9 20zM8 11l1.6 1.6M11 8l1.6 1.6M14 5l1.6 1.6',
  /* 卡片操作条：编辑内容 / 复制 */
  edit: 'M4 20h4L20 8l-4-4L4 16v4zM14 6l4 4',
  copy: 'M9 9h11v11H9zM4 15V4h11',
  target: 'M12 4v3M12 17v3M4 12h3M17 12h3M12 15a3 3 0 100-6 3 3 0 000 6z',
  pin: 'M12 21s6-6.4 6-11a6 6 0 10-12 0c0 4.6 6 11 6 11zM12 12a2 2 0 100-4 2 2 0 000 4z',
  key: 'M12 3v18M6 9h12v9H6z',
  prev: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  zoomIn: 'M12 5v14M5 12h14',
  zoomOut: 'M5 12h14',
  /* 交互预览（手型）：空间里"可以点"的那一层 */
  hand: 'M9 11V5.5a1.5 1.5 0 013 0V11M12 11V4.5a1.5 1.5 0 013 0V11M15 11V6.5a1.5 1.5 0 013 0V14a7 7 0 01-7 7h-1a6 6 0 01-6-6v-3.5a1.5 1.5 0 013 0V13',
  /* —— 列表行类型图标：让「模型实例 / 展签点位 / 媒体面板」一眼可分（左栏不拥挤的关键） —— */
  box: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9',
  image: 'M3 5h18v14H3zM3 15l5-5 4 4 3-3 6 6',
  video: 'M3 6h13v12H3zM16 10l5-3v10l-5-3z',
  sign: 'M4 5h16v9H4zM9 14v6M7 20h4',
  /* 展签 = 标签牌（吊牌：孔 + 尖角）；标签卡 = 屏上信息卡（边框 + 两行字）——两者图标必须不同 */
  tag: 'M3 12l9-9h8v8l-9 9zM16.5 7.5h.01',
  idcard: 'M3 6h18v12H3zM7 15h3M7 11.5h6M14 15h3',
  chart: 'M4 19V9M10 19V5M16 19v-7M21 19H3',
  maximize: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  minimize: 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5',
  layers: 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5',
} as const;

export type IconName = keyof typeof P;

export function Ic({ name, size = 16, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ display: 'block', flex: 'none' }}
    >
      <path d={P[name]} />
    </svg>
  );
}

/** 供 button 直接使用的图标按钮（title 走原生提示，避免额外 Tooltip 层） */
export function IconBtn({
  name,
  label,
  onClick,
  disabled,
  tone,
  size = 22,
}: {
  name: IconName;
  label: string;
  onClick?: (e: React.MouseEvent) => void;
  disabled?: boolean;
  tone?: 'danger';
  size?: number;
}) {
  return (
    <button
      type="button"
      className={`sp-mini${tone === 'danger' ? ' sp-mini--danger' : ''}`}
      title={label}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      style={{ width: size, height: size }}
    >
      <Ic name={name} size={14} />
    </button>
  );
}
