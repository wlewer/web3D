/**
 * 变更闸门独立页（2026-12-09 从 dev-knowledge 拆分）
 * ------------------------------------------------------------------
 * 拆分原因：dev-knowledge 是 dev 与 dev-one 作者共改热区（页面文件双方演进导致
 * 7 文件合并冲突），而变更闸门的数据真源（.change-gate/ 本地文件 + CLI 关闭/复核）
 * 本就属于维护者工作流。拆为独立菜单后：
 *   - DevKnowledgePage.tsx（经验闭环/模型履历）→ 归作者维护
 *   - ChangeGatePage.tsx / ChangeGatePanel.tsx（变更闸门）→ 归维护者维护
 *   - 双方不再改同一页面文件，冲突热区消除
 * 真源约定不变：本地 .change-gate/ 文件为准，后台只读投影。
 */
import { ChangeGatePanel } from './ChangeGatePanel';

export function ChangeGatePage() {
  return (
    <div className="devkb-page">
      {/* ★ 2026-12-09：移除页头标题栏（左侧菜单已有「变更闸门」标题，重复占一整行）；
          真源说明由 UnifiedTable toolbar 内联。样式兜底：面板用到的 devkb-page 间距规则。 */}
      <style>{`.devkb-page{display:flex;flex-direction:column;gap:10px;min-width:0}`}</style>
      <ChangeGatePanel />
    </div>
  );
}

export default ChangeGatePage;
