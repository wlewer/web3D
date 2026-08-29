/**
 * AnnotationCardChrome - 标注卡通用「选中态交互层」（媒体卡 / 屏幕卡共用，杜绝多组件）
 *
 * 与用户参考图一致的能力：
 * - 8 角白色圆点手柄：拖拽缩放（角点等比、Shift 自由、边点单方向）
 * - 右侧单个蓝色「三点」触发器 → 弹出菜单（菜单项由 cardMenuRegistry 插件化提供）
 *
 * ★ 关键设计
 * - 全部内联 style：不依赖 <style> 子节点注入（彻底避免 CSS 丢失/串扰）
 * - 8 角拖拽走原生 PointerEvent + 容器事件委托 + 原生 stopPropagation
 *   根除 React 委托把 pointerdown 再分发给父级「整体移动」handler 的串扰
 * - 与移动解耦：本组件只处理缩放与菜单；移动拖拽由调用方绑定
 * - scaleMode：'screen' = 1:1 屏幕像素；'world' = 除 --ann-scale（媒体卡贴墙）
 * - 菜单：安装内置 6 项 (installBuiltInCardMenu)；外部可用 registerCardMenu 扩展
 *
 * @version 1.1.0
 */
import React, { useRef, useState, useEffect, useMemo } from 'react';
import { installBuiltInCardMenu, getCardMenuItems, type CardMenuContext, type CardMenuActions } from '../cardMenuRegistry';

// ★ 循环依赖铁律：本组件禁止 import editorStore（运行时值）。isZh 与 actions 由调用方注入
//   （screenRenderer / AnnotationPin 从 ctx.store 门面组装），否则 schema→renderer→store 成环。

const HANDLE_DIRS = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;

export interface AnnotationCardChromeProps {
  ann: any;
  active: boolean;
  editable: boolean;
  getSize: () => { w: number; h: number };
  onResizeStart?: () => void;
  onResize: (w: number, h: number) => void;
  onResizeEnd?: () => void;
  scaleMode?: 'screen' | 'world';
  scaleContainerRef?: { current: HTMLElement | null };
  minW?: number;
  minH?: number;
  showHandles?: boolean;
  showMenu?: boolean;
  /** 语言（菜单文案） */
  isZh: boolean;
  /** 菜单 store actions（由调用方从 ctx.store 门面注入） */
  actions: CardMenuActions;
  /** 额外菜单 action（如 HudScreenCard 注入 toggleFullscreen） */
  menuExtras?: Record<string, () => void>;
}

const handleBase: React.CSSProperties = {
  position: 'absolute',
  width: 18,
  height: 18,
  background: '#fff',
  border: '2px solid #3b82f6',
  borderRadius: '50%',
  boxShadow: '0 1px 4px rgba(0,0,0,0.5)',
  zIndex: 45,
  pointerEvents: 'auto',
  touchAction: 'none',
  boxSizing: 'border-box',
};
const DIR_STYLE: Record<string, React.CSSProperties> = {
  nw: { top: -9, left: -9, cursor: 'nwse-resize' },
  n: { top: -9, left: '50%', marginLeft: -9, cursor: 'ns-resize' },
  ne: { top: -9, right: -9, cursor: 'nesw-resize' },
  e: { top: '50%', right: -9, marginTop: -9, cursor: 'ew-resize' },
  se: { bottom: -9, right: -9, cursor: 'nwse-resize' },
  s: { bottom: -9, left: '50%', marginLeft: -9, cursor: 'ns-resize' },
  sw: { bottom: -9, left: -9, cursor: 'nesw-resize' },
  w: { top: '50%', left: -9, marginTop: -9, cursor: 'ew-resize' },
};
const menuItemBase: React.CSSProperties = {
  padding: '8px 14px',
  color: '#d6ecff',
  fontSize: 12,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  display: 'flex',
  alignItems: 'center',
  gap: 8,
};

export const AnnotationCardChrome: React.FC<AnnotationCardChromeProps> = ({
  ann, active, editable, getSize,
  onResizeStart, onResize, onResizeEnd,
  scaleMode = 'screen', scaleContainerRef,
  minW = 16, minH = 16,
  showHandles = true, showMenu = true,
  isZh, actions, menuExtras,
}) => {
  const handlesRef = useRef<HTMLDivElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const dragRef = useRef<{ sx: number; sy: number; w0: number; h0: number; rafId: number; pw: number; ph: number } | null>(null);

  // ★ 惰性安装内置菜单（组件首次渲染时执行一次，避免模块加载期副作用）
  const installedRef = useRef(false);
  if (!installedRef.current) {
    installedRef.current = true;
    installBuiltInCardMenu();
  }

  // ★ 菜单上下文：每次渲染重建（廉价闭包）
  const menuCtx: CardMenuContext = useMemo(
    () => ({ ann, isZh, setMenuOpen, extras: menuExtras, actions }),
    [ann, isZh, actions, menuExtras],
  );
  const menuItems = active && editable ? getCardMenuItems(menuCtx) : [];

  // ★ 菜单自动关闭：取消选中 / 点外面
  useEffect(() => { if (!active) setMenuOpen(false); }, [active]);
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && t.closest && (t.closest('.ann-card-menu') || t.closest('.ann-card-trigger'))) return;
      setMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown, true);
    return () => window.removeEventListener('mousedown', onDown, true);
  }, [menuOpen]);

  // ★ 8 角拖拽：原生事件委托（ref 持最新逻辑，避免闭包过期）
  const startResizeRef = useRef<(e: PointerEvent, dir: string) => void>(() => {});
  startResizeRef.current = (e: PointerEvent, dir: string) => {
    e.stopPropagation();
    e.preventDefault();
    const base = getSize();
    // ★ 反向校准：用容器实际渲染尺寸（`--ann-card-rw/-rh` CSS var，由 rAF 在 commit 后写入），
    //   而非 ann 字段 — 避免「rAF 已按新 w 投影 → onResize 又按旧 w 算」造成回弹/飘逸
    const containerEl = handlesRef.current?.parentElement || null;
    const cssRw = containerEl ? parseFloat(containerEl.style.getPropertyValue('--ann-card-rw')) : NaN;
    const cssRh = containerEl ? parseFloat(containerEl.style.getPropertyValue('--ann-card-rh')) : NaN;
    const w0Base = Number.isFinite(cssRw) && cssRw > 0 ? cssRw : (base.w || minW);
    const h0Base = Number.isFinite(cssRh) && cssRh > 0 ? cssRh : (base.h || minH);
    const w0 = Math.max(minW, w0Base);
    const h0 = Math.max(minH, h0Base);
    const aspect = h0 > 0 ? w0 / h0 : 1;
    // ★ 拖拽期间锁住"自身在画布中的位置"：加 data-resizing 标志，rAF 跳过此实例的 transform/scale 重写
    if (containerEl) containerEl.setAttribute('data-resizing', '1');
    const d = dragRef.current = { sx: e.clientX, sy: e.clientY, w0, h0, rafId: 0, pw: w0, ph: h0 };
    onResizeStart?.();
    const onMove = (ev: PointerEvent) => {
      // 实时屏→设计坐标换算（scaleMode='world' 需除以 --ann-scale）
      const scale = scaleMode === 'world'
        ? (scaleContainerRef?.current ? (parseFloat(scaleContainerRef.current.style.getPropertyValue('--ann-scale')) || 1) : 1)
        : 1;
      const dx = (ev.clientX - d.sx) / scale;
      const dy = (ev.clientY - d.sy) / scale;
      let w = d.w0;
      let h = d.h0;
      if (dir.includes('e')) w = d.w0 + dx;
      if (dir.includes('w')) w = d.w0 - dx;
      if (dir.includes('s')) h = d.h0 + dy;
      if (dir.includes('n')) h = d.h0 - dy;
      // ★ 专业工具行为（对照 Figma/PS/Sketch）：默认按 Shift 才"自由缩放"（不锁纵横比）；
      //   角点默认**仍按对侧轴锁定**（以锚定对侧角为支点），边点独立。彻底消除"动一下就乱跳"的体验。
      const isShift = (ev as any).getModifierState ? (ev as any).getModifierState('Shift') === true : (ev as any).shiftKey === true;
      const isCorner = dir === 'nw' || dir === 'ne' || dir === 'se' || dir === 'sw';
      if (isCorner) {
        // 对侧轴锁定：东/西角以 h 维持 h0；南/北角以 w 维持 w0（按 aspect）
        if (dir === 'se' || dir === 'ne') h = h0 + (dir === 'se' ? dy : -dy) * 0; // se/ne：保持 h（已由 n 方向）
        // 更通用：对侧角固定 — nw 的对角是 se
        // 简化策略：角点拖拽 = 仅主方向 + aspect 同步（不依赖对角反算，避免抖动）
        if (!isShift) {
          if (dir === 'se') { w = d.w0 + dx; h = w / aspect; }
          else if (dir === 'ne') { w = d.w0 + dx; h = w / aspect; }
          else if (dir === 'sw') { w = d.w0 - dx; h = w / aspect; }
          else if (dir === 'nw') { w = d.w0 - dx; h = w / aspect; }
        }
      }
      // 最小尺寸保护（含「拖到另一侧」反转钳制）
      if (w < minW) w = minW;
      if (h < minH) h = minH;
      d.pw = w; d.ph = h;
      // ★ 高频但不过度：rAF 每帧最多一次写入（避免 React 同步风暴）
      if (!d.rafId) d.rafId = requestAnimationFrame(() => { d.rafId = 0; onResize(d.pw, d.ph); });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (d.rafId) { cancelAnimationFrame(d.rafId); d.rafId = 0; }
      // 拖拽结束：清 data-resizing 锁，rAF 恢复 transform/scale 改写
      if (containerEl) containerEl.removeAttribute('data-resizing');
      onResize(d.pw, d.ph);
      onResizeEnd?.();
      dragRef.current = null;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  // ★ 原生 pointerdown 委托到 handles 容器
  useEffect(() => {
    const container = handlesRef.current;
    if (!container || !active || !editable) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (ann.locked) return; // ★ 锁定标注禁止缩放
      const handle = target.closest('[data-card-dir]') as HTMLElement | null;
      if (!handle || !container.contains(handle)) return;
      const dir = handle.getAttribute('data-card-dir');
      if (!dir) return;
      startResizeRef.current(e, dir);
    };
    container.addEventListener('pointerdown', onDown);
    return () => container.removeEventListener('pointerdown', onDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, editable]);

  // ★ world 模式下读取 --ann-scale，对 8 角做反向缩放（保持手柄屏幕恒定尺寸可点击）
  const worldScale = scaleMode === 'world'
    ? (scaleContainerRef?.current ? (parseFloat(scaleContainerRef.current.style.getPropertyValue('--ann-scale')) || 1) : 1)
    : 1;
  const invScale = worldScale > 0.001 ? Math.min(4, 1 / worldScale) : 1;

  if (!active) return null;

  return (
    <>
      {showHandles && editable && (
        <div
          ref={handlesRef}
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: 44,
            // ★ 反向缩放：卡片被 --ann-scale 压缩时，8 角放大回来 → 屏幕恒定 18px 可点击
            ...(scaleMode === 'world' && invScale !== 1 ? { transform: `scale(${invScale})`, transformOrigin: 'center center' } : {}),
          }}
          data-no-action-log
        >
          {HANDLE_DIRS.map((dir) => (
            <div key={dir} data-card-dir={dir} data-no-action-log style={{ ...handleBase, ...DIR_STYLE[dir] }} />
          ))}
        </div>
      )}
      {showMenu && editable && (
        <div
          className="ann-card-trigger"
          style={{
            position: 'absolute',
            right: -42,
            top: '50%',
            transform: `translateY(-50%)${scaleMode === 'world' && invScale !== 1 ? ` scale(${invScale})` : ''}`,
            transformOrigin: 'center center',
            zIndex: 60,
          }}
          onPointerDown={(e) => e.stopPropagation()}
          data-no-action-log
        >
          <button
            type="button"
            style={{ width: 30, height: 30, background: '#3b82f6', color: '#fff', border: 'none', borderRadius: 5, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', padding: 0, boxShadow: '0 2px 8px rgba(0,0,0,0.55)' }}
            title={isZh ? '更多操作' : 'More actions'}
            aria-label="more"
            onClick={(e) => { e.stopPropagation(); setMenuOpen((v) => !v); }}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
              <circle cx="4" cy="8" r="1.4" /><circle cx="8" cy="8" r="1.4" /><circle cx="12" cy="8" r="1.4" />
            </svg>
          </button>
          {menuOpen && menuItems.length > 0 && (
            <div
              className="ann-card-menu"
              style={{ position: 'absolute', right: 'calc(100% + 6px)', top: '50%', transform: 'translateY(-50%)', background: '#1a2030', border: '1px solid rgba(64,158,255,0.4)', borderRadius: 6, padding: '4px 0', minWidth: 150, zIndex: 70, boxShadow: '0 4px 16px rgba(0,0,0,0.55)' }}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              {menuItems.map((it) => {
                const label = isZh ? it.labelZh : it.labelEn;
                return (
                  <div
                    key={it.key}
                    style={{ ...menuItemBase, color: it.danger ? '#ff6b6b' : menuItemBase.color }}
                    onClick={() => { it.action(menuCtx); }}
                    onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.background = it.danger ? 'rgba(255,107,107,0.15)' : 'rgba(64,158,255,0.18)'; }}
                    onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.background = 'transparent'; }}
                  >
                    {it.icon}{label}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </>
  );
};

export default AnnotationCardChrome;
