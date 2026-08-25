/**
 * PropertiesPanel - 「属性」Tab 面板（第 14 轮重构：5 组折叠式布局）
 *
 * ★ 选中标注时：按 5 组分类显示可编辑字段（内容/可见性/外观/范围LOD/层级绑定）
 * ★ 未选中时：显示全局工具默认设置 + 背景/装饰设置（历史行为兜底）
 */
import React, { useState } from 'react';
import { useEditorStore } from './editorStore';
import { useShallow } from 'zustand/react/shallow';
import { ToolSettingsPanel } from './ToolSettingsPanel';
import { BackgroundSettingsPanel } from './BackgroundSettingsPanel';
import { FieldRenderer, type FieldDef } from '../FieldRenderer';
import type { ToolType } from './editorTypes';

/** ★ 5 组属性分类（参考截图 3/4 的折叠式设计） */
const PROP_GROUPS: { id: string; icon: string; titleZh: string; titleEn: string; defaultOpen: boolean; fields: FieldDef[] }[] = [
  {
    id: 'content', icon: '📝', titleZh: '内容', titleEn: 'Content', defaultOpen: true,
    fields: [
      { key: 'title', type: 'text', labelZh: '标题', labelEn: 'Title' },
      { key: 'subtitle', type: 'text', labelZh: '副标题', labelEn: 'Subtitle' },
      { key: 'description', type: 'text', labelZh: '描述', labelEn: 'Description' },
    ],
  },
  {
    id: 'visibility', icon: '👁', titleZh: '可见性与行为', titleEn: 'Visibility & Behavior', defaultOpen: false,
    fields: [
      { key: 'visible', type: 'toggle', labelZh: '可见', labelEn: 'Visible', defaultValue: true },
      { key: 'locked', type: 'toggle', labelZh: '锁定', labelEn: 'Locked', defaultValue: false },
      { key: 'alwaysVisible', type: 'toggle', labelZh: '始终显示（穿透墙体）', labelEn: 'Always Visible (X-Ray)', defaultValue: false },
    ],
  },
  {
    id: 'appearance', icon: '🎨', titleZh: '外观', titleEn: 'Appearance', defaultOpen: false,
    fields: [
      { key: 'color', type: 'color', labelZh: '颜色', labelEn: 'Color' },
      { key: 'size', type: 'number', labelZh: '大小', labelEn: 'Size', min: 8, max: 64, step: 1, unit: 'px' },
      { key: 'opacity', type: 'number', labelZh: '不透明度', labelEn: 'Opacity', min: 0.1, max: 1, step: 0.05 },
      { key: 'animation', type: 'select', labelZh: '动画', labelEn: 'Animation', options: [
        { value: 'none', labelZh: '无', labelEn: 'None' },
        { value: 'pulse', labelZh: '脉冲', labelEn: 'Pulse' },
        { value: 'breathe', labelZh: '呼吸', labelEn: 'Breathe' },
        { value: 'flash', labelZh: '闪烁', labelEn: 'Flash' },
      ] },
    ],
  },
  {
    id: 'lod', icon: '📏', titleZh: '范围 LOD', titleEn: 'Range LOD', defaultOpen: false,
    fields: [
      { key: 'minDist', type: 'number', labelZh: '最小距离', labelEn: 'Min Distance', min: 0, step: 0.1 },
      { key: 'maxDist', type: 'number', labelZh: '最大距离', labelEn: 'Max Distance', min: 0, step: 1 },
    ],
  },
  {
    id: 'hierarchy', icon: '🏷', titleZh: '层级与绑定', titleEn: 'Hierarchy & Binding', defaultOpen: false,
    fields: [
      { key: 'level', type: 'number', labelZh: '层级', labelEn: 'Level', min: 0, max: 5, step: 1 },
      { key: 'parentId', type: 'text', labelZh: '父级 ID', labelEn: 'Parent ID' },
    ],
  },
];

/** 折叠组子组件（▶/▼ + icon + 标题） */
const PropGroup: React.FC<{
  id: string; icon: string; title: string; open: boolean; onToggle: () => void; children: React.ReactNode;
}> = ({ icon, title, open, onToggle, children }) => (
  <div className={`aeed-prop-group ${open ? 'aeed-prop-group-open' : ''}`}>
    <div className="aeed-prop-group-head" onClick={onToggle}>
      <span className="aeed-prop-group-arrow">{open ? '▼' : '▶'}</span>
      <span className="aeed-prop-group-icon">{icon}</span>
      <span className="aeed-prop-group-title">{title}</span>
      <button className="aeed-prop-group-more" title="more" onClick={(e) => e.stopPropagation()}>⋮</button>
    </div>
    {open && <div className="aeed-prop-group-body">{children}</div>}
  </div>
);

export const PropertiesPanel: React.FC = () => {
  const { annotations, selectedIds, updateAnnotation, isZh, openEditModal, setActiveTool, startPick } = useEditorStore(useShallow((s) => ({
    annotations: s.annotations, selectedIds: s.selectedIds, updateAnnotation: s.updateAnnotation,
    isZh: s.isZh, openEditModal: s.openEditModal, setActiveTool: s.setActiveTool, startPick: s.startPick,
  })));
  const selected = annotations.find((a) => selectedIds.has(a.id));
  // ★ 折叠状态：默认只展开"内容"组
  const [openMap, setOpenMap] = useState<Record<string, boolean>>({ content: true });
  // ★ ☰ 顶部一键展开/折叠所有组
  const [allExpanded, setAllExpanded] = useState(false);
  const allGroupIds = ['content', 'visibility', 'appearance', 'lod', 'hierarchy', 'global'];
  const toggleAll = () => {
    if (allExpanded) {
      setOpenMap({ content: true }); // 折叠到默认状态
      setAllExpanded(false);
    } else {
      const open: Record<string, boolean> = {};
      allGroupIds.forEach((id) => { open[id] = true; });
      setOpenMap(open);
      setAllExpanded(true);
    }
  };
  const isOpen = (gid: string) => openMap[gid] ?? (gid === 'content');
  const toggleGroup = (gid: string) => setOpenMap((m) => ({ ...m, [gid]: !isOpen(gid) }));

  // ★ 顶部 ☰ 工具条（始终显示）
  const toolbar = (
    <div className="aeed-prop-toolbar">
      <button className="aeed-prop-toolbar-btn" onClick={toggleAll} title={allExpanded ? (isZh ? '全部折叠' : 'Collapse all') : (isZh ? '全部展开' : 'Expand all')}>
        {allExpanded ? '⊟' : '☰'}
      </button>
    </div>
  );

  if (!selected) {
    return (
      <div className="aeed-properties">
        {toolbar}
        <div className="aeed-prop-empty">
          <span style={{ fontSize: 28 }}>📍</span>
          <div>{isZh ? '还没有标注' : 'No annotations yet'}</div>
          <button
            className="aeed-btn aeed-btn-primary"
            style={{ marginTop: 8 }}
            onClick={() => { setActiveTool('pin'); startPick(); }}
          >
            ＋ {isZh ? '添加第一个标注' : 'Add first pin'}
          </button>
        </div>
        <div className="aeed-prop-hint" style={{ marginTop: 8 }}>
          {isZh
            ? '选中标注后，按内容/可见性/外观/范围LOD/层级绑定 5 组显示。下方为新建标注的默认样式。'
            : 'After selecting an annotation, its properties show here grouped into 5 sections.'}
        </div>
        <PropGroup id="global" icon="⚙️" title={isZh ? '工具默认样式（全局）' : 'Global tool defaults'} open={isOpen('global')} onToggle={() => toggleGroup('global')}>
          <ToolSettingsPanel />
          <BackgroundSettingsPanel />
        </PropGroup>
      </div>
    );
  }

  // 合并 propertyValues（兼容旧数据：历史字段可能写在 propertyValues）
  const values: Record<string, any> = { ...selected, ...(selected as any).propertyValues };
  const typeKey = (selected.type || 'pin') as ToolType;

  // ★ 字段直接写到标注顶级（Layer/AnnotationLayer 直接读 ann.alwaysVisible/minDist 等）
  //   兼容旧数据：同时清掉对应 propertyValues[key]（避免老字段被误覆盖）
  const handleFieldChange = (key: string, v: any) => {
    const pv = (selected as any).propertyValues || {};
    const { [key]: _omit, ...rest } = pv;
    updateAnnotation(selected.id, { [key]: v, propertyValues: Object.keys(rest).length > 0 ? rest : undefined } as any);
  };

  return (
    <div className="aeed-properties">
      {toolbar}
      <div className="aeed-prop-head">
        <span className="aeed-prop-badge" style={{ background: selected.color || '#3b82f6' }}>
          {selected.icon || '🏷️'}
        </span>
        <div className="aeed-prop-meta">
          <div className="aeed-prop-title">{selected.title || (isZh ? '未命名' : 'Untitled')}</div>
          <div className="aeed-prop-sub">#{selected.number} · {typeKey} · {selected.status || 'todo'}</div>
        </div>
        <button className="aeed-btn-s" title={isZh ? '编辑内容' : 'Edit content'} onClick={() => openEditModal(selected)}>✏️</button>
      </div>

      {/* ★ 5 组折叠属性（参考截图 3/4 的 ▶/▼ 折叠风格 + ☰ 顶部一键展开/折叠） */}
      {PROP_GROUPS.map((group) => (
        <PropGroup key={group.id} id={group.id} icon={group.icon} title={isZh ? group.titleZh : group.titleEn} open={isOpen(group.id)} onToggle={() => toggleGroup(group.id)}>
          {group.id === 'content' && selected.media?.dataUrl && (
            <div className="aeed-prop-media">
              {selected.media.type === 'video' ? (
                <video src={selected.media.dataUrl} muted loop playsInline controls className="aeed-prop-media-el" />
              ) : (
                <img src={selected.media.dataUrl} alt={selected.title || 'media'} className="aeed-prop-media-el" />
              )}
              <div className="aeed-prop-media-meta">
                {isZh ? '已附加媒体' : 'Media attached'} · {selected.media.type}
                {selected.media.width ? ` · ${selected.media.width}×${selected.media.height ?? '?'}` : ''}
              </div>
            </div>
          )}
          {/* ★ 第 8 轮：可见性组 3 个 toggle 一行横排（节省垂直空间） */}
          {group.id === 'visibility' ? (
            <div className="aeed-toggles-row">
              {group.fields.map((f) => {
                const checked = !!values[f.key];
                return (
                  <label key={f.key} className={`aeed-toggle-pill ${checked ? 'on' : ''}`}>
                    <input type="checkbox" checked={checked} onChange={(e) => handleFieldChange(f.key, e.target.checked)} />
                    <span>{isZh ? f.labelZh : f.labelEn}</span>
                  </label>
                );
              })}
            </div>
          ) : (
            group.fields.map((f) => (
              <FieldRenderer
                key={f.key}
                field={f}
                value={values[f.key]}
                isZh={isZh}
                onChange={(v) => handleFieldChange(f.key, v)}
              />
            ))
          )}
        </PropGroup>
      ))}

      {/* ★ 工具默认样式（全局）+ 背景设置 → 折叠组默认折叠（解决属性面板内容过长无法滚动看到） */}
      <PropGroup id="global" icon="⚙️" title={isZh ? '工具默认样式（全局）' : 'Global tool defaults'} open={isOpen('global')} onToggle={() => toggleGroup('global')}>
        <ToolSettingsPanel />
        <BackgroundSettingsPanel />
      </PropGroup>
    </div>
  );
};

