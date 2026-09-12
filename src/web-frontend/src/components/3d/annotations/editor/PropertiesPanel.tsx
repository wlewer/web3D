/**
 * PropertiesPanel - 「属性」Tab 面板
 *
 * ★ 信息架构（规范 v1.1 §2.2）：四个**语义各自单一**的子页
 *   [ 内容 ] 这个对象"说什么"  → 标题 / 副标题 / 描述 / 富文本 / 媒体
 *   [ 样式 ] 这个对象"长什么样" → 通用外观（颜色/尺寸/透明度/动画）+ 类型专属外观
 *   [ 数据 ] 这个对象"绑什么"   → 仅**支持绑定**的类型显示（违 L11 即缺陷）
 *   [ 高级 ] 这个对象"怎么定位" → 位置 / 法线 / 坐标模式 / LOD / 层级 / 可见 / 锁定
 *
 * ★ P0-3 修复（对照规范 §2.1 的语义错位 E1–E4）：
 *   - **E3/E4（最严重）**：「工具默认样式(全局)」与「背景设置」原先被塞进**选中标注的
 *     「高级」**里，且在"未选中"与"选中→高级"**两处各出现一次**——用户以为在改当前标注，
 *     实际改的是"以后新建标注的默认值"。现**整体移出属性面板** → 顶栏「⚙ 设置」抽屉。
 *   - **E1/E2**：「内容」「可见性与锁定」不再混在"样式"里 → 内容归「内容」，可见/锁定归「高级」。
 *   - **E7/L11**：「数据」Tab 不再对不支持绑定的类型展示数据源配置（绑了也没效果）。
 *   - **§5.6**：折叠组头改为 `<button>`，键盘可达（原 `div onClick` 不可聚焦）。
 *
 * @date 2026-09-11（P0-3 · 信息架构归位）
 */
import React, { useState } from 'react';
import { useEditorStore } from './editorStore';
import { FieldRenderer } from '../FieldRenderer';
import type { ToolType } from './editorTypes';
import { getAnnotationType, BASE_PROPERTY_GROUPS, BASE_BINDING_FIELDS, type PropertyGroup } from '../annotationTypeSchema';
import { BindingConfigPanel } from './BindingConfigPanel';
import { DatasetConfigPanel } from './DatasetConfigPanel';
import { PositionEditor, NormalPresets, ScreenModeSwitcher } from './PositionEditor';

/** 四个子页（语义各自单一，规范 §2.2） */
type SubTab = 'content' | 'style' | 'data' | 'adv';

/**
 * 支持数据绑定的标注类型（L11：不支持的类型**不显示**数据配置）。
 * 目前仅「数据屏」有渲染器真正消费 `ann.binding`（P1-1 会打通 REST/WS 取数）。
 */
const BINDING_TYPES: string[] = ['screen'];

/**
 * 折叠组子组件（▶/▼ + icon + 标题）
 *
 * ★ P0-8 修复：删除原右侧的 `⋮` 按钮——它 `title="more"` 但 `onClick` 只有
 *   `stopPropagation()`，**点了完全没有行为**（既无菜单也无回调），属规范 §2 禁止项
 *   「可见但 onClick 为空」。规范给出二选一（真实菜单 / 删除按钮），此处选**删除**：
 *   组内字段已全部直接可见可编辑，没有需要折叠进菜单的次要操作。
 * ★ 同时按 §5.6 让组头可键盘触发（原 `<div onClick>` 无 role/tabIndex，键盘不可达）。
 */
const PropGroup: React.FC<{
  id: string; icon: string; title: string; open: boolean; onToggle: () => void; children: React.ReactNode;
}> = ({ icon, title, open, onToggle, children }) => (
  <div className={`aeed-prop-group ${open ? 'aeed-prop-group-open' : ''}`}>
    <button
      type="button"
      className="aeed-prop-group-head"
      onClick={onToggle}
      aria-expanded={open}
      title={title}
      style={{
        width: '100%', background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left',
        // ★ 组头由 <div> 改为 <button> 后，浏览器默认字体与周围不一致 → 显式继承
        fontFamily: 'inherit', fontSize: 'inherit', color: 'inherit', padding: 0,
      }}
    >
      <span className="aeed-prop-group-arrow">{open ? '▼' : '▶'}</span>
      <span className="aeed-prop-group-icon">{icon}</span>
      <span className="aeed-prop-group-title">{title}</span>
    </button>
    {open && <div className="aeed-prop-group-body">{children}</div>}
  </div>
);

export const PropertiesPanel: React.FC = () => {
  // ★ 性能：细粒度订阅——只订阅「选中 id」与「选中标注引用」，其它标注变化不触发本面板重渲染
  const selectedId = useEditorStore((s) => (s.selectedIds.size ? s.selectedIds.values().next().value : null));
  const selected = useEditorStore((s) => (selectedId ? s.annotations.find((a) => a.id === selectedId) : undefined));
  // ★ 属性面板的字段修改走「带 undo」版本（时间窗合并，连续输入只压一条撤销记录）
  const updateAnnotationUndo = useEditorStore((s) => s.updateAnnotationUndo);
  const isZh = useEditorStore((s) => s.isZh);
  const openEditModal = useEditorStore((s) => s.openEditModal);
  const setActiveTool = useEditorStore((s) => s.setActiveTool);
  const startPick = useEditorStore((s) => s.startPick);
  const setShowSettings = useEditorStore((s) => s.setShowSettings);
  // ★ 折叠状态：默认只展开"内容"组
  const [openMap, setOpenMap] = useState<Record<string, boolean>>({ content: true });
  const isOpen = (gid: string) => openMap[gid] ?? (gid === 'content');
  // ★ 四子页：内容 / 样式 / 数据 / 高级（规范 §2.2）
  const [subTab, setSubTab] = useState<SubTab>('content');
  const toggleGroup = (gid: string) => setOpenMap((m) => ({ ...m, [gid]: !isOpen(gid) }));

  if (!selected) {
    return (
      <div className="aeed-properties">
        {/* ★ 空态重设计（2026-09-11）：原为「裸 emoji + 一行字 + 按钮 + 两段大段旁白」，
            观感廉价且旁白占满面板。改为：发光图标 + 主/次行动 + 四类属性导览 chip，
            长说明一律收进 Tooltip（对齐用户偏好「标题短、长解释走悬浮提示」）。 */}
        <div className="aeed-empty-state">
          <div className="aeed-empty-orb">📍</div>
          <div className="aeed-empty-title">{isZh ? '还没有标注' : 'No annotations yet'}</div>
          <div className="aeed-empty-desc">
            {isZh ? '在模型表面点击即可放置标注点' : 'Click the model surface to drop a pin'}
          </div>
          <div className="aeed-empty-actions">
            <button
              className="aeed-btn aeed-btn-primary"
              onClick={() => { setActiveTool('pin'); startPick(); }}
            >
              📍 {isZh ? '放置标注点' : 'Place a pin'}
            </button>
            {/* ★ P0-3 保留语义：「工具默认样式 / 背景」是**编辑器偏好**（作用于以后新建的标注），
                与"选中的对象"无关，仍归属顶栏「⚙ 设置」抽屉；此处只给一个短入口 + Tooltip 说明。 */}
            <button
              className="aeed-btn"
              onClick={() => setShowSettings(true)}
              title={isZh ? '新建标注的默认样式、背景与装饰' : 'Defaults for newly created annotations'}
            >
              ⚙ {isZh ? '默认样式' : 'Defaults'}
            </button>
          </div>
          <div className="aeed-empty-guide">
            {([
              ['📝', '内容', 'Content', '选中标注后按「内容 / 样式 / 数据 / 高级」四类编辑：标题 / 副标题 / 描述 / 富文本 / 媒体', 'Edit in Content / Style / Data / Advanced: title / subtitle / description / rich text / media'],
              ['🎨', '样式', 'Style', '颜色 / 尺寸 / 透明度 / 动画 + 类型专属外观', 'Color / size / opacity / animation + type-specific look'],
              ['📊', '数据', 'Data', '仅「数据屏」可绑定数据源', 'Only “Screen” can bind a datasource'],
              ['🎯', '高级', 'Advanced', '位置 / 法线 / 坐标模式 / LOD / 层级 / 可见 / 锁定', 'Position / normal / coord mode / LOD / level / visible / locked'],
            ] as [string, string, string, string, string][]).map(([icon, zhLabel, enLabel, tipZh, tipEn]) => (
              <span key={zhLabel} className="aeed-empty-chip" title={isZh ? tipZh : tipEn}>
                <em>{icon}</em>{isZh ? zhLabel : enLabel}
              </span>
            ))}
          </div>
        </div>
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

      {/* ★ 四子页（规范 §2.2）：一个 Tab 只装一种语义 */}
      <div className="aeed-prop-subtabs">
        {([
          ['content', '📝', isZh ? '内容' : 'Content'],
          ['style', '🎨', isZh ? '样式' : 'Style'],
          ['data', '📊', isZh ? '数据' : 'Data'],
          ['adv', '🎯', isZh ? '高级' : 'Advanced'],
        ] as [SubTab, string, string][]).map(([id, icon, label]) => (
          <button key={id} className={`aeed-prop-subtab ${subTab === id ? 'on' : ''}`} onClick={() => setSubTab(id)}>
            <span className="aeed-prop-subtab-ico">{icon}</span>{label}
          </button>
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

        // ★ 语义归属（P0-3）：内容 / 样式 / 高级
        const CONTENT_IDS = ['content'];
        const STYLE_IDS = ['appearance'];
        // 「可见性与行为」「范围 LOD」「层级」都属"这个对象受什么约束/怎么定位" → 高级
        const ADV_IDS = ['visibility', 'lod', 'hierarchy'];

        return (
          <>
            {subTab === 'content' && groups.filter((g) => CONTENT_IDS.includes(g.id)).map(renderGroup)}

            {subTab === 'style' && groups.filter((g) => STYLE_IDS.includes(g.id)).map(renderGroup)}

            {subTab === 'data' && (
              BINDING_TYPES.includes(typeKey) ? (
                <PropGroup id="data" icon="📊" title={isZh ? '数据绑定' : 'Data Binding'} open={isOpen('data')} onToggle={() => toggleGroup('data')}>
                  <DatasetConfigPanel key={selected.id} ann={selected} isZh={isZh} onBindingChange={(binding) => updateAnnotationUndo(selected.id, { binding }, 'binding')} />
                  <div style={{ marginTop: 8, fontSize: 11, color: 'rgba(214,236,255,0.6)', borderTop: '1px solid rgba(120,160,255,0.15)', paddingTop: 8 }}>
                    {isZh ? '高级：数据源 / 字段映射' : 'Advanced: source / field map'}
                  </div>
                  <BindingConfigPanel key={selected.id} ann={selected} bindingFields={schema?.bindingFields ?? BASE_BINDING_FIELDS} isZh={isZh} onBindingChange={(binding) => updateAnnotationUndo(selected.id, { binding }, 'binding')} />
                </PropGroup>
              ) : (
                /* ★ L11：不支持绑定的类型**不显示**数据配置（避免"绑了没效果"的假功能）。
                   ★ 评审定案：`hazard.alertAbove`（告警阈值联动）当前**无消费方**，已在规范
                   §12.2 标注为「暂缓实现」——此处明确告知，而不是静默隐藏一个"应该有"的字段。 */
                <div className="aeed-prop-hint" style={{ margin: '10px 12px' }}>
                  {typeKey === 'hazard'
                    ? (isZh
                      ? '「危险」的告警阈值联动暂未实现（规范 §12.2 标记为暂缓）：目前只有「数据屏」可以绑定数据源。'
                      : 'Hazard alert-threshold binding is not implemented yet (deferred per spec §12.2). Only “Screen” can bind a datasource.')
                    : (isZh
                      ? '该类型不支持数据绑定：目前只有「数据屏」可以绑定数据源。'
                      : 'This type does not support data binding: only “Screen” can bind a datasource.')}
                </div>
              )
            )}

            {subTab === 'adv' && (
              <>
                {/* ★ 位置参数（x/y/z + 法线）：精确放置不依赖鼠标 */}
                <div style={{ margin: '8px 12px 0' }}><PositionEditor ann={selected} isZh={isZh} /></div>
                {/* ★ 朝向快捷预设 */}
                <div style={{ margin: '0 12px' }}><NormalPresets ann={selected} isZh={isZh} /></div>
                {/* ★ 看板坐标模式（hud ⇄ world）：切换时自动做坐标换算 */}
                {selected.type === 'screen' && <ScreenModeSwitcher ann={selected} isZh={isZh} />}
                {groups.filter((g) => ADV_IDS.includes(g.id)).map(renderGroup)}
              </>
            )}
          </>
        );
      })()}
    </div>
  );
};
