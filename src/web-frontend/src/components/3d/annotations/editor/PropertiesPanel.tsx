/**
 * PropertiesPanel - 「属性」Tab 面板（第 14 轮重构：5 组折叠式布局）
 *
 * ★ 选中标注时：按 5 组分类显示可编辑字段（内容/可见性/外观/范围LOD/层级绑定）
 * ★ 未选中时：显示全局工具默认设置 + 背景/装饰设置（历史行为兜底）
 */
import React, { useState } from 'react';
import { useEditorStore } from './editorStore';
import { ToolSettingsPanel } from './ToolSettingsPanel';
import { BackgroundSettingsPanel } from './BackgroundSettingsPanel';
import { FieldRenderer } from '../FieldRenderer';
import type { ToolType } from './editorTypes';
import { getAnnotationType, BASE_PROPERTY_GROUPS, BASE_BINDING_FIELDS, type PropertyGroup } from '../annotationTypeSchema';
import { BindingConfigPanel } from './BindingConfigPanel';
import { DatasetConfigPanel } from './DatasetConfigPanel';
import { PositionEditor, NormalPresets, ScreenModeSwitcher } from './PositionEditor';

/** ★ 属性分组：Phase 1 起由 AnnotationTypeSchema.propertyGroups 驱动（插件化），缺省回退 BASE_PROPERTY_GROUPS */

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
  // ★ 性能：细粒度订阅——只订阅「选中 id」与「选中标注引用」，其它标注变化不触发本面板重渲染
  //   （原 useShallow 订阅整个 annotations 数组，拖拽/列表增删会连带整面板重渲染 → 卡）
  const selectedId = useEditorStore((s) => (s.selectedIds.size ? s.selectedIds.values().next().value : null));
  const selected = useEditorStore((s) => (selectedId ? s.annotations.find((a) => a.id === selectedId) : undefined));
  // ★ 属性面板的字段修改走「带 undo」版本（时间窗合并，连续输入只压一条撤销记录）
  const updateAnnotationUndo = useEditorStore((s) => s.updateAnnotationUndo);
  const isZh = useEditorStore((s) => s.isZh);
  const openEditModal = useEditorStore((s) => s.openEditModal);
  const setActiveTool = useEditorStore((s) => s.setActiveTool);
  const startPick = useEditorStore((s) => s.startPick);
  // ★ 折叠状态：默认只展开"内容"组
  const [openMap, setOpenMap] = useState<Record<string, boolean>>({ content: true });
  const isOpen = (gid: string) => openMap[gid] ?? (gid === 'content');
  // ★ 三 Tab：样式 / 数据 / 高级（对齐 DataEase，简洁不花哨）
  const [subTab, setSubTab] = useState<'style' | 'data' | 'adv'>('style');
  const toggleGroup = (gid: string) => setOpenMap((m) => ({ ...m, [gid]: !isOpen(gid) }));

  if (!selected) {
    return (
      <div className="aeed-properties">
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
  // ★ Phase 1：属性分组由 AnnotationTypeSchema.propertyGroups 驱动，缺省回退 BASE_PROPERTY_GROUPS
  const schema = getAnnotationType(typeKey);
  const groups: PropertyGroup[] = schema?.propertyGroups?.length ? schema.propertyGroups : BASE_PROPERTY_GROUPS;

  // ★ 字段直接写到标注顶级（Layer/AnnotationLayer 直接读 ann.alwaysVisible/minDist 等）
  //   兼容旧数据：同时清掉对应 propertyValues[key]（避免老字段被误覆盖）
  const handleFieldChange = (key: string, v: any) => {
    const pv = (selected as any).propertyValues || {};
    const { [key]: _omit, ...rest } = pv;
    updateAnnotationUndo(
      selected.id,
      { [key]: v, propertyValues: Object.keys(rest).length > 0 ? rest : undefined } as any,
      key,
    );
  };

  return (
    <div className="aeed-properties">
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

      {/* ★ 三 Tab：样式 / 数据 / 高级（对齐 DataEase，简洁不花哨） */}
      <div className="aeed-prop-subtabs">
        {([['style', isZh ? '样式' : 'Style'], ['data', isZh ? '数据' : 'Data'], ['adv', isZh ? '高级' : 'Advanced']] as ['style' | 'data' | 'adv', string][]).map(([id, label]) => (
          <button key={id} className={`aeed-prop-subtab ${subTab === id ? 'on' : ''}`} onClick={() => setSubTab(id)}>{label}</button>
        ))}
      </div>

      {(() => {
        const renderGroup = (group: PropertyGroup) => (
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
                <FieldRenderer key={f.key} field={f} value={values[f.key]} isZh={isZh} onChange={(v) => handleFieldChange(f.key, v)} />
              ))
            )}
          </PropGroup>
        );
        const STYLE_IDS = ['content', 'visibility', 'appearance'];
        const ADV_IDS = ['lod', 'hierarchy'];
        return (
          <>
            {subTab === 'style' && groups.filter((g) => STYLE_IDS.includes(g.id)).map(renderGroup)}
            {subTab === 'data' && (
              (schema?.bindingFields ?? BASE_BINDING_FIELDS).length > 0 ? (
                <PropGroup id="data" icon="📊" title={isZh ? '数据绑定' : 'Data Binding'} open={isOpen('data')} onToggle={() => toggleGroup('data')}>
                  <DatasetConfigPanel key={selected.id} ann={selected} isZh={isZh} onBindingChange={(binding) => updateAnnotationUndo(selected.id, { binding }, 'binding')} />
                  <div style={{ marginTop: 8, fontSize: 11, color: 'rgba(214,236,255,0.6)', borderTop: '1px solid rgba(120,160,255,0.15)', paddingTop: 8 }}>
                    {isZh ? '高级：数据源 / 字段映射' : 'Advanced: source / field map'}
                  </div>
                  <BindingConfigPanel key={selected.id} ann={selected} bindingFields={schema?.bindingFields ?? BASE_BINDING_FIELDS} isZh={isZh} onBindingChange={(binding) => updateAnnotationUndo(selected.id, { binding }, 'binding')} />
                </PropGroup>
              ) : (
                <div className="aeed-empty">{isZh ? '未选择标注或无可绑定字段' : 'No bindable fields'}</div>
              )
            )}
            {subTab === 'adv' && (
              <>
                {/* ★ 位置参数（x/y/z + 法线）：精确放置不依赖鼠标 */}
                <div style={{ margin: '8px 12px 0' }}><PositionEditor ann={selected} isZh={isZh} /></div>
                {/* ★ 朝向快捷预设（从原独立「高级」Tab 合并而来，消除冗余） */}
                <div style={{ margin: '0 12px' }}><NormalPresets ann={selected} isZh={isZh} /></div>
                {/* ★ 看板坐标模式（hud ⇄ world）：切换时自动做坐标换算，
                      避免「切到 world 看板消失 / 切回 hud 位置乱跳」 */}
                {selected.type === 'screen' && <ScreenModeSwitcher ann={selected} isZh={isZh} />}
                {groups.filter((g) => ADV_IDS.includes(g.id)).map(renderGroup)}
                <PropGroup id="global" icon="⚙️" title={isZh ? '工具默认样式（全局）' : 'Global tool defaults'} open={isOpen('global')} onToggle={() => toggleGroup('global')}>
                  <ToolSettingsPanel />
                  <BackgroundSettingsPanel />
                </PropGroup>
              </>
            )}
          </>
        );
      })()}
    </div>
  );
};

