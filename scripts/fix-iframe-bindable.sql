-- 一次性修复脚本：把 render_engines 表中 iframe 类引擎的 is_bindable 默认为 1
-- 适用：早期迁移遗漏 / 手动建库导致 iframe 默认 0、菜单下拉不出引擎
-- 执行方式（在项目根目录）：
--   sqlite3 backend/web3d.db < scripts/fix-iframe-bindable.sql
-- 或用 Python:
--   python -c "import sqlite3; c=sqlite3.connect('backend/web3d.db'); c.execute(\"UPDATE render_engines SET is_bindable=1 WHERE engine_kind='iframe' AND is_bindable=0\"); print('rows:', c.total_changes); c.commit()"
--
-- ⚠️ 不动 spark / threepipe / aholo 等 npm 包引擎（这些默认 0 是产品设计：编辑器/工具类不出现在菜单下拉框）

UPDATE render_engines
SET is_bindable = 1
WHERE engine_kind = 'iframe' AND is_bindable = 0;

-- 校验
SELECT engine_key, version, engine_kind, is_bindable
FROM render_engines
ORDER BY engine_kind, is_bindable DESC, engine_key;