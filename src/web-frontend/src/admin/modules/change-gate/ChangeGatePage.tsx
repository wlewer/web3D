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
import { Typography } from 'antd';

const { Text } = Typography;

export function ChangeGatePage() {
  return (
    <div className="devkb-page">
      <style>{`
        .devkb-page{display:flex;flex-direction:column;gap:10px;min-width:0}
        .devkb-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 10px;background:#fff;border:1px solid #edf0f5;border-radius:10px}
      `}</style>
      <div className="devkb-toolbar">
        <Typography.Title level={4} style={{ margin: 0, fontSize: 16, lineHeight: '22px' }}>变更闸门</Typography.Title>
        <span style={{ flex: 1 }} />
        <Text type="secondary">本地文件为真源；后台只读投影，关闭/复核仍由 CLI 完成</Text>
      </div>
      <ChangeGatePanel />
    </div>
  );
}

export default ChangeGatePage;
