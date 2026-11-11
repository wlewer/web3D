/**
 * 3D 空间编辑 · 后台内嵌壳（菜单入口）
 * ==========================================================================
 * ★ 2026-11-09 用户反馈：「菜单入口进来不应该直接打开新界面……没层级进来是在 iframe 里内嵌」。
 *   全屏 overlay 会把后台的顶栏/侧栏盖掉，用户失去层级感；这里改成**常规页面 + iframe**：
 *     - 后台布局不变（Header / 侧栏 / 面包屑都还在）；
 *     - 编辑器本体跑在 `/spatial-editor`（独立路由，无后台壳），用 iframe 装进来；
 *     - 查询串透传（?scene=xxx），刷新/回退都保持同一个场景。
 *   为什么不直接把编辑器当普通页渲染：它自己有 fixed 顶栏/时间轴与按需渲染画布，
 *   与后台的滚动容器/主题上下文互相污染；iframe 是唯一"零串写"的隔离方式。
 */
import { useLocation } from 'react-router-dom';
import './styles/embed.css';
import { tf } from '@/i18n/dict';

export function SpatialComposerEmbed() {
  const { search } = useLocation();
  return (
    <div className="sp-embed">
      <iframe
        title={tf('3D 空间编辑')}
        className="sp-embed__frame"
        src={`/spatial-editor${search || ''}`}
        allow="fullscreen; clipboard-write"
      />
    </div>
  );
}
