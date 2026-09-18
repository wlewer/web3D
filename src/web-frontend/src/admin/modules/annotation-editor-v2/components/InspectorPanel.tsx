/**
 * InspectorPanel —— 重构版右栏属性面板（设计稿 §4）
 *
 * ★ 纠偏要点（旧 PropertiesPanel 的问题）：
 *   1) Tab 按**用户意图**分：样式 / 交互 / 数据 / 高级（旧为 内容/样式/数据/高级，按字段来源分）
 *   2) 分组由 `schema.propertyGroups` 驱动（保留既有机制），**新增 Tab 级归并**：
 *      内容+外观 → 样式；可见性+LOD+层级 → 高级；数据/交互为新增面板
 *   3) **字段级条件显隐**：`disabledWhen/visibleWhen`（旧 FieldDef 无此能力 ⇒ 联动规则无处落地）
 *   4) 新增「空间」组：位置 XYZ 只读 + 「重新拾取」+ roll + HUD 屏幕几何（屏幕布局用 Moveable 拖）
 *
 * @date 2026-09-14
 */
import React, { useMemo, useState } from 'react';
import { Alert, Button, Collapse, Empty, InputNumber, Select, Space, Tabs, Tag, Tooltip } from 'antd';
import { AimOutlined } from '@ant-design/icons';
import { useEditorStore } from '@/components/3d/annotations/editor/editorStore';
import { getAnnotationType } from '@/components/3d/annotations/annotationTypeSchema';
import { FieldRenderer, type FieldDef } from '@/components/3d/annotations/FieldRenderer';
import type { ExtendedAnnotation } from '@/components/3d/annotations/editor/editorTypes';
import { RuleEditor } from './RuleEditor';
import { DataWorkspacePanel } from './DataWorkspacePanel';
import { useShallow } from 'zustand/react/shallow';

/* ── Tab → Schema 分组 归并（设计稿 §4.1） ── */
const TAB_OF_GROUP: Record<string, 'style' | 'advanced'> = {
  content: 'style', appearance: 'style', media: 'style', text: 'style',
  visibility: 'advanced', lod: 'advanced', hierarchy: 'advanced',
};

/**
 * 字段级联动规则（落地 `标注编辑器界面交互与按钮逻辑规范` §12.3 的 7 条，键 = `${type}.${fieldKey}`）。
 * 这是旧实现缺失的能力：字段之间不会互相禁用/隐藏。
 */
interface FieldRule {
  disabledWhen?: (a: ExtendedAnnotation) => boolean;
  visibleWhen?: (a: ExtendedAnnotation) => boolean;
  reasonZh?: string;
  reasonEn?: string;
}

const FIELD_RULES: Record<string, FieldRule> = {
  'measure.decimals': {
    disabledWhen: (a) => a.showValue === false,
    reasonZh: '已关闭「显示数值」', reasonEn: 'Value display is off',
  },
  'measure.showPoints': {
    disabledWhen: (a) => a.showValue === false,
    reasonZh: '已关闭「显示数值」', reasonEn: 'Value display is off',
  },
  'shape.fillOpacity': {
    disabledWhen: (a) => !a.fill,
    reasonZh: '未设置填充色', reasonEn: 'No fill color',
  },
  'rect.fillOpacity': {
    disabledWhen: (a) => !a.fill,
    reasonZh: '未设置填充色', reasonEn: 'No fill color',
  },
  'shape.strokeWidth': {
    disabledWhen: (a) => a.decorBorder === 'none',
    reasonZh: '边框样式为「无」', reasonEn: 'Border style is none',
  },
  'rect.strokeWidth': {
    disabledWhen: (a) => a.decorBorder === 'none',
    reasonZh: '边框样式为「无」', reasonEn: 'Border style is none',
  },
};

/** 空间组：位置只读 + 重锚 + 朝向 + HUD 屏幕几何（设计稿 §4.1 新增分组） */
const SpatialGroup: React.FC<{ ann: ExtendedAnnotation; isZh: boolean; disabled: boolean }> = ({ ann, isZh, disabled }) => {
  const { startRePose, rePosingId, updateAnnotationUndo } = useEditorStore(useShallow((s) => ({
    startRePose: s.startRePose, rePosingId: s.rePosingId, updateAnnotationUndo: s.updateAnnotationUndo,
  })));
  const pos = ann.position || [0, 0, 0];
  const posLabel = pos.map((v) => Number(v).toFixed(3)).join(', ');
  const isHud = ann.screenMode === 'hud';

  const num = (key: keyof ExtendedAnnotation, label: string, opts?: { step?: number }) => (
    <div className="aev2-field" key={String(key)}>
      <span className="aev2-field__label">{label}</span>
      <InputNumber
        size="small" style={{ width: '100%' }} step={opts?.step ?? 0.01} disabled={disabled}
        value={(ann[key] as number | undefined) ?? 0}
        onChange={(v) => updateAnnotationUndo(ann.id, { [key]: v ?? 0 } as Partial<ExtendedAnnotation>, String(key))}
      />
    </div>
  );

  return (
    <>
      <div className="aev2-field">
        <span className="aev2-field__label">{isZh ? '位置 (X, Y, Z)' : 'Position'}</span>
        <Space.Compact style={{ width: '100%' }}>
          <input className="aev2-readonly" readOnly value={posLabel} />
          <Tooltip title={isZh ? '重新拾取：点击模型表面以移动锚点' : 'Re-pick on surface'}>
            <Button size="small" icon={<AimOutlined />} disabled={disabled}
              type={rePosingId === ann.id ? 'primary' : 'default'}
              onClick={() => startRePose(ann.id)}>
              {rePosingId === ann.id ? (isZh ? '点击模型…' : 'Pick…') : (isZh ? '重拾' : 'Re-pick')}
            </Button>
          </Tooltip>
        </Space.Compact>
      </div>
      {num('roll', isZh ? '绕法线旋转 (°)' : 'Roll (°)', { step: 5 })}
      <div className="aev2-field">
        <span className="aev2-field__label">{isZh ? '放置模式' : 'Placement'}</span>
        <Select
          size="small" style={{ width: '100%' }} value={ann.screenMode || 'world'} disabled={disabled}
          options={[
            { value: 'world', label: isZh ? 'world · 3D 世界锚定' : 'world' },
            { value: 'hud', label: isZh ? 'hud · 屏幕空间（可拖拽/缩放）' : 'hud' },
          ]}
          onChange={(v) => updateAnnotationUndo(ann.id, { screenMode: v as 'hud' | 'world' })}
        />
      </div>
      {isHud && (
        <div className="aev2-field">
          <span className="aev2-field__label">{isZh ? '屏幕几何 (X/Y/W/H px)' : 'Screen box'}</span>
          <div className="aev2-grid4">
            {(['hudX', 'hudY', 'hudW', 'hudH'] as const).map((k) => (
              <InputNumber
                key={k} size="small" style={{ width: '100%' }} disabled={disabled}
                value={ann[k] ?? 0}
                onChange={(v) => updateAnnotationUndo(ann.id, { [k]: v ?? 0 }, k)}
              />
            ))}
          </div>
          <div className="aev2-hint">{isZh ? '也可直接在画布上拖拽/缩放（8 角控制点）' : 'Or drag on canvas'}</div>
        </div>
      )}
    </>
  );
};

/** 多选批量面板（简单字段批量改；复杂字段提示单选） */
const BatchPanel: React.FC<{ isZh: boolean }> = ({ isZh }) => {
  const { selectedIds, annotations, batchUpdateAnnotations } = useEditorStore(useShallow((s) => ({
    selectedIds: s.selectedIds, annotations: s.annotations, batchUpdateAnnotations: s.batchUpdateAnnotations,
  })));
  const ids = [...selectedIds];
  const items = annotations.filter((a) => selectedIds.has(a.id));
  const types = Array.from(new Set(items.map((a) => a.type)));

  return (
    <div className="aev2-batch">
      <Alert
        type="info" showIcon
        message={isZh ? `已选中 ${ids.length} 个标注` : `${ids.length} selected`}
        description={
          <span className="aev2-hint">
            {isZh ? '批量修改以下简单属性；类型不同的标注字段不同，复杂字段请单选后编辑' : 'Batch edit simple props'}
            {' '}
            <Tag>{types.join(' / ')}</Tag>
          </span>
        }
      />
      <Space size={6} wrap>
        <Button size="small" onClick={() => batchUpdateAnnotations(ids, { visible: true })}>{isZh ? '显示' : 'Show'}</Button>
        <Button size="small" onClick={() => batchUpdateAnnotations(ids, { visible: false })}>{isZh ? '隐藏' : 'Hide'}</Button>
        <Button size="small" onClick={() => batchUpdateAnnotations(ids, { locked: true })}>{isZh ? '锁定' : 'Lock'}</Button>
        <Button size="small" onClick={() => batchUpdateAnnotations(ids, { locked: false })}>{isZh ? '解锁' : 'Unlock'}</Button>
      </Space>
    </div>
  );
};

export const InspectorPanel: React.FC = () => {
  const { annotations, selectedIds, isZh, editing, updateAnnotationUndo } = useEditorStore(useShallow((s) => ({
    annotations: s.annotations, selectedIds: s.selectedIds, isZh: s.isZh,
    editing: s.editing, updateAnnotationUndo: s.updateAnnotationUndo,
  })));
  /** 默认打开「数据」（数据优先；§5.3） */
  const [tab, setTab] = useState('data');

  const selected = useMemo(() => annotations.filter((a) => selectedIds.has(a.id)), [annotations, selectedIds]);
  const ann = selected.length === 1 ? selected[0] : null;
  const schema = ann ? getAnnotationType(ann.type) : undefined;

  if (selectedIds.size === 0) {
    return (
      <div className="aev2-inspector">
        <div className="aev2-panel__head"><span className="aev2-panel__title">{isZh ? '属性' : 'Inspector'}</span></div>
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={<span className="aev2-hint">{isZh ? '在画布或图层树中选择一个标注以编辑属性' : 'Select an annotation'}</span>}
        />
      </div>
    );
  }
  if (selectedIds.size > 1) {
    return (
      <div className="aev2-inspector">
        <div className="aev2-panel__head"><span className="aev2-panel__title">{isZh ? '批量属性' : 'Batch'}</span></div>
        <BatchPanel isZh={isZh} />
      </div>
    );
  }
  if (!ann) return null;

  /** 渲染一组字段（带条件显隐/禁用） */
  const renderGroup = (group: { id: string; icon: string; titleZh: string; titleEn: string; defaultOpen?: boolean; fields: FieldDef[] }) => {
    const visibleFields = group.fields.filter((f) => {
      const r = FIELD_RULES[`${ann.type}.${f.key}`];
      return !r?.visibleWhen || r.visibleWhen(ann);
    });
    if (visibleFields.length === 0) return null;

    const items = [
      {
        key: group.id,
        label: <span>{group.icon} {isZh ? group.titleZh : group.titleEn}</span>,
        children: (
          <div className="aev2-fields">
            {visibleFields.map((f) => {
              const r = FIELD_RULES[`${ann.type}.${f.key}`];
              const ruleDisabled = !!r?.disabledWhen?.(ann);
              const fieldDisabled = !editing || !!ann.locked || ruleDisabled;
              const reason = ruleDisabled ? (isZh ? r?.reasonZh : r?.reasonEn) : (!editing ? (isZh ? '只读模式' : 'Read-only') : (ann.locked ? (isZh ? '已锁定' : 'Locked') : undefined));
              const node = (
                <FieldRenderer
                  key={f.key}
                  field={f}
                  isZh={isZh}
                  disabled={fieldDisabled}
                  value={(ann as any)[f.key]}
                  onChange={(v) => updateAnnotationUndo(ann.id, { [f.key]: v } as Partial<ExtendedAnnotation>, f.key)}
                />
              );
              return reason ? <Tooltip key={f.key} title={reason}>{node}</Tooltip> : node;
            })}
          </div>
        ),
      },
    ];
    return <Collapse key={group.id} size="small" ghost defaultActiveKey={group.defaultOpen ? [group.id] : []} items={items} />;
  };

  const groups = schema?.propertyGroups || [];
  const styleGroups = groups.filter((g) => TAB_OF_GROUP[g.id] === 'style');
  const advGroups = groups.filter((g) => TAB_OF_GROUP[g.id] === 'advanced');

  return (
    <div className="aev2-inspector">
      <div className="aev2-panel__head">
        <span className="aev2-panel__title">{isZh ? '属性' : 'Inspector'}</span>
        <Space size={4}>
          <Tag>{schema ? (isZh ? schema.tool.labelZh : schema.tool.labelEn) : ann.type}</Tag>
          {ann.locked && <Tag color="red">{isZh ? '已锁定' : 'Locked'}</Tag>}
        </Space>
      </div>

      {!editing && (
        <Alert type="warning" showIcon banner
          message={isZh ? '只读模式：点击顶栏「进入编辑」后可改数据' : 'Read-only: click Edit to modify'} />
      )}

      <Tabs
        size="small" activeKey={tab} onChange={setTab} className="aev2-tabs"
        items={[
          /* ★ 数据优先（设计稿 §2/§5.3）：数据是运营的第一动作，故置于首位并默认打开 */
          {
            key: 'data', label: isZh ? '数据' : 'Data',
            children: (
              <DataWorkspacePanel
                ann={ann} isZh={isZh} disabled={!editing || !!ann.locked}
                onGoInteraction={() => setTab('interaction')}
              />
            ),
          },
          { key: 'style', label: isZh ? '外观' : 'Appearance', children: <div className="aev2-tabbody">{styleGroups.map(renderGroup)}</div> },
          {
            key: 'interaction', label: isZh ? '交互' : 'Interaction',
            children: (
              <RuleEditor ann={ann} isZh={isZh} disabled={!editing || !!ann.locked}
                onChange={(rules) => updateAnnotationUndo(ann.id, { rules })} />
            ),
          },
          {
            key: 'advanced', label: isZh ? '高级' : 'Advanced',
            children: (
              <div className="aev2-tabbody">
                <Collapse size="small" ghost defaultActiveKey={['spatial']}
                  items={[{
                    key: 'spatial',
                    label: <span>🎯 {isZh ? '空间与位置' : 'Spatial'}</span>,
                    children: <div className="aev2-fields"><SpatialGroup ann={ann} isZh={isZh} disabled={!editing || !!ann.locked} /></div>,
                  }]}
                />
                {advGroups.map(renderGroup)}
              </div>
            ),
          },
        ]}
      />
    </div>
  );
};
