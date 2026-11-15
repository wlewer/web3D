/**
 * ToolSettingsPanel - 「新建标注的默认样式」面板
 *
 * ★ P0-3 归位：从属性面板「选中标注 → 高级」移到顶栏「⚙ 设置」抽屉
 *   （它是**编辑器偏好**，作用于"以后新建的标注"，与"选中的对象"无关）。
 *
 * ★ 本次修复的 3 个逻辑缺陷（评审 + 规范 v1.1 §2.2 / L1 / L2 / L4 / L7）：
 *  1. **空区块**：原实现按 `activeTool` 取 `TOOL_SETTINGS[activeTool]`，无该项时
 *     `return null` → 抽屉里留下「只有标题、正文空白」的区块（可见但无内容）。
 *     现改为**显式选择目标类型**，且类型列表恒非空 → 不会再出现空区块。
 *  2. **与 activeTool 耦合**：原实现让用户"必须先回画布切到那个工具"才能改它的默认值
 *     （改不到想改的工具）。现与 `activeTool` **完全解耦**，用下拉直接选类型。
 *  3. **★ 改了不生效（最实质）**：原实现读写 `TOOL_SETTINGS`（`toolConfig.ts` 的**第二真源**），
 *     其字段键是 `fontSize`/`unit`/`bg` 等**别名**，需靠 `apply` 映射到标注字段；
 *     而 `apply` **全项目从未被调用** → 写进 `toolDefaults` 的值与
 *     `resolveTypeDefaults()`（按**裸键**合并 `schema.defaults`）**对不上** → 默认样式形同虚设。
 *     现**以 `annotationTypeSchema` 为唯一真源**：类型来自 `listAnnotationTypes()`，
 *     可编辑字段来自该类型 schema 的 propertyGroups，键与标注字段**同名** →
 *     写入 `toolDefaults[type]` 后由 `resolveTypeDefaults` 直接消费，**端到端生效**。
 *
 * @date 2026-09-11（P0-3 归位 + P0-5 双轨收口）
 */
import React, { useState } from 'react';
import { FieldRenderer } from '../FieldRenderer';
import { useEditorStore } from './editorStore';
import { useShallow } from 'zustand/react/shallow';
import { listAnnotationTypes, getAnnotationType, BASE_PROPERTY_GROUPS, type PropertyGroup } from '../annotationTypeSchema';

export const ToolSettingsPanel: React.FC = () => {
  const { isZh, toolDefaults, setToolDefaults } = useEditorStore(useShallow((s) => ({
    isZh: s.isZh, toolDefaults: s.toolDefaults, setToolDefaults: s.setToolDefaults,
  })));

  // ★ 类型列表取自 schema 真源（不再读 TOOL_SETTINGS）
  const types = listAnnotationTypes();
  const [targetType, setTargetType] = useState<string>(() => types[0]?.type ?? 'pin');

  // 类型集合变化时兜底（避免 targetType 指向已移除的类型 → 空白）
  const current = getAnnotationType(targetType) ?? types[0];
  const resolvedType = current?.type ?? 'pin';
  const schema = getAnnotationType(resolvedType);
  const groups: PropertyGroup[] = schema?.propertyGroups?.length ? schema.propertyGroups : BASE_PROPERTY_GROUPS;
  /**
   * 「新建默认样式」不包含 `content` 组：标题/副标题/描述由创建逻辑生成
   * （`annotationDefaultTitle`），让用户在这里设"默认标题"没有意义且会造成困惑。
   */
  const editableGroups = groups.filter((g) => g.id !== 'content');
  const defaults = toolDefaults[resolvedType] || {};

  const setField = (key: string, v: unknown) =>
    setToolDefaults((prev) => ({
      ...prev,
      [resolvedType]: { ...prev[resolvedType], [key]: v },
    }));

  const headerStyle: React.CSSProperties = {
    display: 'flex', alignItems: 'center', gap: 6, margin: '6px 0 4px',
    fontSize: 11, color: 'rgba(214,236,255,0.6)',
  };
  const selectStyle: React.CSSProperties = {
    width: '100%', padding: '5px 8px', borderRadius: 6, fontSize: 12,
    background: 'rgba(255,255,255,0.06)', color: 'var(--text,#e6e9f2)',
    border: '1px solid var(--border,rgba(255,255,255,0.12))', outline: 'none',
  };

  return (
    <div className="aeed-tool-settings">
      {/* ★ 目标类型选择器：与 activeTool 解耦，解决"改不到想改的工具" */}
      <div style={headerStyle}>
        <span>{isZh ? '配置哪个类型的默认值' : 'Defaults for type'}</span>
      </div>
      <select
        style={selectStyle}
        value={resolvedType}
        onChange={(e) => setTargetType(e.target.value)}
        aria-label={isZh ? '选择标注类型' : 'Select annotation type'}
      >
        {types.map((t) => (
          <option key={t.type} value={t.type}>
            {t.tool.icon} {isZh ? t.tool.labelZh : t.tool.labelEn}
          </option>
        ))}
      </select>

      <div className="aeed-tool-settings-body" style={{ marginTop: 8 }}>
        {editableGroups.length === 0 ? (
          /* 理论上不会走到（schema 缺省回退 BASE_PROPERTY_GROUPS），保留兜底避免空区块 */
          <div style={headerStyle}>{isZh ? '该类型暂无可配置的默认值' : 'No configurable defaults'}</div>
        ) : (
          editableGroups.map((g) => (
            <div key={g.id}>
              <div style={{ ...headerStyle, marginTop: 10 }}>
                <span>{g.icon}</span>
                <span>{isZh ? g.titleZh : g.titleEn}</span>
              </div>
              {g.fields.map((f) => (
                <FieldRenderer
                  key={f.key}
                  field={f}
                  value={defaults[f.key] ?? schema?.defaults?.[f.key]}
                  isZh={isZh}
                  onChange={(v) => setField(f.key, v)}
                />
              ))}
            </div>
          ))
        )}
      </div>

      {/* ★ §3.3：重置属破坏性操作，需二次确认 */}
      <button
        type="button"
        style={{ ...selectStyle, marginTop: 10, cursor: 'pointer' }}
        onClick={() => {
          const label = schema ? (isZh ? schema.tool.labelZh : schema.tool.labelEn) : resolvedType;
          const ok = window.confirm(
            isZh
              ? `将把「${label}」的新建默认样式恢复为系统默认值，是否继续？`
              : `Reset "${label}" defaults to system values?`,
          );
          if (!ok) return;
          setToolDefaults((prev) => ({ ...prev, [resolvedType]: {} }));
        }}
      >
        ↺ {isZh ? '恢复该类型默认值' : 'Reset to system defaults'}
      </button>
    </div>
  );
};

export default ToolSettingsPanel;
