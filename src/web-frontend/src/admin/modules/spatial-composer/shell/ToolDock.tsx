/**
 * 底部工具胶囊：移动 / 旋转 / 缩放 · 3D⇄2D · 摆正镜头
 * —— 设计依据：OK编辑器核心设计 §3.5（悬浮在时间轴上方、居中）
 *
 * ★ 工具与画布的关系：移动/旋转/缩放 都是「选择工具 + TransformControls 模式」，
 *   不是三套独立拾取逻辑 —— 复用 SceneCanvas 的 transformMode，零分叉。
 */
import { Ic } from './icons';
import type { CanvasTool, TransformMode } from '../../scene-composer/components/toolbar/toolRegistry';
import { tf } from '@/i18n/dict';

interface Props {
  mode: TransformMode;
  onMode: (m: TransformMode) => void;
  view: '3d' | '2d';
  onView: (v: '3d' | '2d') => void;
  onResetCamera: () => void;
  /** 俯瞰（锁定顶视）：调航点/摆位时从正上方看，退出即还原机位 */
  topView: boolean;
  onToggleTopView: () => void;
  /** 巡航编辑：打开后可直接在画布上点/拖航点（配合俯瞰最顺手） */
  cruiseTool: boolean;
  onToggleCruiseTool: () => void;
  /** 交互预览：开启后点画布里的面板会执行它配置的点击动作 */
  interactMode: boolean;
  onToggleInteract: () => void;
  /** ★ 上下文化：场景无航点 → 不显示「巡航编辑」（死模式）；无动作面板 → 不显示「交互预览」 */
  showCruise: boolean;
  showInteract: boolean;
}

const TOOLS: Array<{ key: TransformMode; icon: 'move' | 'rot' | 'scale'; label: string; hot: string }> = [
  { key: 'translate', icon: 'move', label: tf('移动'), hot: 'W' },
  { key: 'rotate', icon: 'rot', label: tf('旋转'), hot: 'E' },
  { key: 'scale', icon: 'scale', label: tf('缩放'), hot: 'R' },
];

export function ToolDock({ mode, onMode, view, onView, onResetCamera, topView, onToggleTopView, cruiseTool, onToggleCruiseTool, interactMode, onToggleInteract, showCruise, showInteract }: Props) {
  return (
    <div className="sp-dock" role="toolbar" aria-label={tf('画布工具')}>
      {TOOLS.map((t) => (
        <button
          key={t.key}
          type="button"
          className="sp-tool"
          aria-pressed={mode === t.key}
          aria-label={`${t.label} (${t.hot})`}
          onClick={() => onMode(t.key)}
        >
          <Ic name={t.icon} size={18} />
          <span className="sp-tool__tip">{t.label} ({t.hot})</span>
        </button>
      ))}

      <span className="sp-dock__div" />

      {/* 巡航编辑：画布上点/拖航点（只在真有航点时出现；配合「俯瞰」摆机位最准） */}
      {showCruise && (
        <>
          <button
            type="button"
            className="sp-tool"
            aria-pressed={cruiseTool}
            aria-label={tf('巡航编辑（点/拖航点）') + ' (T)'}
            onClick={onToggleCruiseTool}
          >
            <Ic name="pin" size={18} />
            <span className="sp-tool__tip">{cruiseTool ? tf('退出巡航编辑') + ' (T)' : tf('巡航编辑（点/拖航点）') + ' (T)'}</span>
          </button>

          <span className="sp-dock__div" />
        </>
      )}

      <div className="sp-switch" role="group" aria-label={tf('视图模式')}>
        <button type="button" aria-pressed={view === '3d'} title={tf('3D 空间视图（环绕/摆放）')} onClick={() => onView('3d')}>3D</button>
        <button type="button" aria-pressed={view === '2d'} title={tf('2D 浏览器模式：放大网页面板，直接点按钮/填数据')} onClick={() => onView('2d')}>2D</button>
      </div>

      <span className="sp-dock__div" />

      <button
        type="button"
        className="sp-tool"
        aria-pressed={topView}
        aria-label={tf('俯瞰（顶视，再点还原） (O)')}
        onClick={onToggleTopView}
      >
        <Ic name="eye" size={18} />
        <span className="sp-tool__tip">{topView ? tf('退出俯瞰 (O)') : tf('俯瞰（顶视） (O)')}</span>
      </button>

      <button type="button" className="sp-tool" aria-label={tf('摆正镜头')} onClick={onResetCamera}>
        <Ic name="target" size={18} />
        <span className="sp-tool__tip">{tf('摆正镜头')}</span>
      </button>

      {showInteract && (
        <>
          <span className="sp-dock__div" />

          {/* 交互预览：空间里"点得动"的那一层（关闭时点击只选中，避免配参数误触） */}
          <button
            type="button"
            className="sp-tool"
            aria-pressed={interactMode}
            aria-label={tf('交互预览') + ' (K)'}
            onClick={onToggleInteract}
          >
            <Ic name="hand" size={18} />
            <span className="sp-tool__tip">{interactMode ? tf('退出交互预览') + ' (K)' : tf('交互预览（点面板触发动作）') + ' (K)'}</span>
          </button>
        </>
      )}
    </div>
  );
}

/** 供页面把「选择工具」与「变换模式」合成一份状态时复用 */
export function toolForMode(): CanvasTool {
  return 'select';
}
