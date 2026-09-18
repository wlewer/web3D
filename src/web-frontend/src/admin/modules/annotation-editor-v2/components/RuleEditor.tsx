/**
 * RuleEditor —— 交互规则编辑器（设计稿 §8，对标参考图 `right-2交互-交互设置.png`）
 *
 * 规则 = 触发（click/hover/select/data:changed）→ 动作序列（聚焦/跳转/开面板/刷新看板卡/改字段）。
 * 落库：写 `ann.rules`（`data` JSON 载荷，后端零迁移）。
 *
 * @date 2026-09-14
 */
import React from 'react';
import { Button, Card, Empty, Input, Select, Space, Tag, Tooltip } from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import type {
  AnnotationEventRule, AnnotationRuleAction, AnnotationRuleTrigger, ExtendedAnnotation,
} from '@/components/3d/annotations/editor/editorTypes';

const TRIGGERS: { value: AnnotationRuleTrigger; labelZh: string; labelEn: string }[] = [
  { value: 'click', labelZh: '点击时', labelEn: 'On click' },
  { value: 'hover', labelZh: '鼠标移入时', labelEn: 'On hover' },
  { value: 'select', labelZh: '被选中时', labelEn: 'On select' },
  { value: 'data:changed', labelZh: '数据变化时', labelEn: 'On data change' },
];

const ACTION_KINDS: { value: AnnotationRuleAction['type']; labelZh: string; labelEn: string }[] = [
  { value: 'focus', labelZh: '相机聚焦本标注', labelEn: 'Focus camera' },
  { value: 'nav', labelZh: '跳转链接', labelEn: 'Navigate' },
  { value: 'show', labelZh: '打开面板', labelEn: 'Show panel' },
  { value: 'refresh', labelZh: '刷新看板卡片', labelEn: 'Refresh card' },
  { value: 'set', labelZh: '设置字段', labelEn: 'Set field' },
];

const actionLabel = (a: AnnotationRuleAction, isZh: boolean) => {
  const meta = ACTION_KINDS.find((x) => x.value === a.type);
  const base = meta ? (isZh ? meta.labelZh : meta.labelEn) : a.type;
  if (a.type === 'nav') return `${base}：${a.url || '—'}`;
  if (a.type === 'show') return `${base}：${a.panelId || '—'}`;
  if (a.type === 'refresh') return `${base}：${a.cardId || '—'}`;
  if (a.type === 'set') return `${base}：${a.key || '—'} = ${a.value || '—'}`;
  return base;
};

interface Props {
  ann: ExtendedAnnotation;
  isZh: boolean;
  disabled?: boolean;
  onChange: (rules: AnnotationEventRule[]) => void;
}

export const RuleEditor: React.FC<Props> = ({ ann, isZh, disabled, onChange }) => {
  const rules = ann.rules || [];

  const update = (next: AnnotationEventRule[]) => onChange(next);

  const addRule = () => {
    const rule: AnnotationEventRule = {
      id: `r-${Date.now().toString(36)}`,
      name: isZh ? `交互 ${rules.length + 1}` : `Rule ${rules.length + 1}`,
      trigger: 'click',
      actions: [{ type: 'focus' }],
    };
    update([...rules, rule]);
  };

  const patchRule = (id: string, patch: Partial<AnnotationEventRule>) =>
    update(rules.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  const addAction = (rule: AnnotationEventRule) => {
    const kind: AnnotationRuleAction['type'] = 'refresh';
    const action: AnnotationRuleAction = kind === 'refresh'
      ? { type: 'refresh', cardId: 'hud.env-monitor' }
      : { type: kind };
    patchRule(rule.id, { actions: [...rule.actions, action] });
  };

  const patchAction = (rule: AnnotationEventRule, idx: number, patch: Partial<AnnotationRuleAction>) =>
    patchRule(rule.id, {
      actions: rule.actions.map((a, i) => (i === idx ? ({ ...a, ...patch } as AnnotationRuleAction) : a)),
    });

  return (
    <div className="aev2-rules">
      <Button type="primary" size="small" block icon={<PlusOutlined />} disabled={disabled} onClick={addRule}>
        {isZh ? '添加交互' : 'Add interaction'}
      </Button>

      {rules.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={<span className="aev2-hint">{isZh ? '暂无交互规则；例如：点击本标注 → 刷新某个看板卡片' : 'No rules yet'}</span>}
        />
      ) : (
        rules.map((rule) => (
          <Card key={rule.id} size="small" className="aev2-rulecard"
            title={<Input size="small" variant="borderless" value={rule.name} disabled={disabled}
              onChange={(e) => patchRule(rule.id, { name: e.target.value })} />}
            extra={
              <Tooltip title={isZh ? '删除规则' : 'Delete'}>
                <Button size="small" type="text" danger icon={<DeleteOutlined />}
                  onClick={() => update(rules.filter((r) => r.id !== rule.id))} />
              </Tooltip>
            }>
            <div className="aev2-rulecard__row">
              <span className="aev2-rulecard__label">{isZh ? '触发' : 'Trigger'}</span>
              <Select
                size="small" style={{ width: 150 }} value={rule.trigger} disabled={disabled}
                options={TRIGGERS.map((t) => ({ value: t.value, label: isZh ? t.labelZh : t.labelEn }))}
                onChange={(v) => patchRule(rule.id, { trigger: v as AnnotationRuleTrigger })}
              />
            </div>

            <div className="aev2-rulecard__section">{isZh ? '动作（依序执行）' : 'Actions'}</div>
            {rule.actions.map((a, i) => (
              <div key={`${rule.id}-${i}`} className="aev2-rulecard__row">
                <Select
                  size="small" style={{ width: 128 }} value={a.type} disabled={disabled}
                  options={ACTION_KINDS.map((k) => ({ value: k.value, label: isZh ? k.labelZh : k.labelEn }))}
                  onChange={(v) => patchAction(rule, i, { type: v } as Partial<AnnotationRuleAction>)}
                />
                {a.type === 'nav' && (
                  <Input size="small" placeholder="https://…" value={a.url} disabled={disabled}
                    onChange={(e) => patchAction(rule, i, { url: e.target.value })} />
                )}
                {a.type === 'show' && (
                  <Input size="small" placeholder="panelId" value={a.panelId} disabled={disabled}
                    onChange={(e) => patchAction(rule, i, { panelId: e.target.value })} />
                )}
                {a.type === 'refresh' && (
                  <Input size="small" placeholder="cardId" value={a.cardId} disabled={disabled}
                    onChange={(e) => patchAction(rule, i, { cardId: e.target.value })} />
                )}
                {a.type === 'set' && (
                  <Space.Compact style={{ width: '100%' }}>
                    <Input size="small" placeholder="key" value={a.key} disabled={disabled}
                      onChange={(e) => patchAction(rule, i, { key: e.target.value })} />
                    <Input size="small" placeholder="value" value={a.value} disabled={disabled}
                      onChange={(e) => patchAction(rule, i, { value: e.target.value })} />
                  </Space.Compact>
                )}
                <Button size="small" type="text" danger icon={<DeleteOutlined />} disabled={disabled}
                  onClick={() => patchRule(rule.id, { actions: rule.actions.filter((_, k) => k !== i) })} />
              </div>
            ))}
            <Button size="small" type="dashed" block icon={<PlusOutlined />} disabled={disabled}
              onClick={() => addAction(rule)}>
              {isZh ? '添加动作' : 'Add action'}
            </Button>
          </Card>
        ))
      )}

      {rules.length > 0 && (
        <div className="aev2-rules__summary">
          <Tag color="blue">{isZh ? `共 ${rules.length} 条规则` : `${rules.length} rules`}</Tag>
          <span className="aev2-hint">
            {isZh ? '展示页（只读）按同一契约执行；示例：' : 'Executed by viewer with same contract; e.g. '}
            {actionLabel({ type: 'refresh', cardId: 'hud.env-monitor' }, isZh)}
          </span>
        </div>
      )}
    </div>
  );
};
