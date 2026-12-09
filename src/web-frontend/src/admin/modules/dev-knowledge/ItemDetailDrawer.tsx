import { useCallback, useEffect, useState } from 'react';
import dayjs, { type Dayjs } from 'dayjs';
import {
  App as AntApp, Alert, Button, DatePicker, Divider, Drawer, Empty, Form, Input,
  Modal, Progress, Select, Space, Spin, Steps, Tag, Timeline, Typography,
} from 'antd';
import {
  ArrowLeftOutlined, ArrowRightOutlined, CheckCircleOutlined,
  DeleteOutlined, ExperimentOutlined, FileSearchOutlined, LinkOutlined,
  SaveOutlined, SendOutlined,
} from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { devKnowledgeApi } from './api';
import {
  EVIDENCE_KINDS, formatDate, KIND_LABELS, OUTCOME_LABELS, PRIORITY_LABELS,
  RELATION_LABELS, STAGES,
} from './constants';
import type { Activity, DevItem, Kind, Priority, Tag as ProjectTag } from './types';

const { Text, Paragraph } = Typography;

function safeHref(value: string): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? value : undefined;
  } catch { return undefined; }
}

function AttemptModal({ open, onClose, onSaved }: {
  open: boolean; onClose: () => void; onSaved: (body: Record<string, unknown>) => Promise<unknown>;
}) {
  const { message } = AntApp.useApp();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    let values;
    try { values = await form.validateFields(); } catch { return; }
    setSaving(true);
    try { await onSaved(values); form.resetFields(); }
    catch (error) { message.error((error as Error).message); }
    finally { setSaving(false); }
  };
  return (
    <Modal title="记录一次试错" open={open} onCancel={onClose} onOk={submit} confirmLoading={saving} okText="保存试错" width={640}>
      <Alert type="info" showIcon message="失败尝试也要单独留档：写了什么方案、实际结果、为什么排除。" style={{ marginBottom: 14 }} />
      <Form form={form} name="attempt" layout="vertical" preserve={false} initialValues={{ outcome: 'failed' }}>
        <Form.Item name="approach" label="方案与操作" rules={[{ required: true, min: 2, message: '请记录具体尝试' }]}>
          <Input.TextArea rows={4} maxLength={8000} placeholder="采用了什么技术、参数或操作路径" />
        </Form.Item>
        <Form.Item name="outcome" label="结果" rules={[{ required: true }]}>
          <Select options={Object.entries(OUTCOME_LABELS).map(([value, label]) => ({ value, label: label.text }))} />
        </Form.Item>
        <Form.Item name="observation" label="观察与结论">
          <Input.TextArea rows={3} maxLength={8000} placeholder="发生了什么，哪些证据支持这个判断" />
        </Form.Item>
        <Form.Item name="evidence_uri" label="证据位置（可选）">
          <Input maxLength={1000} placeholder="测试报告、日志、复现脚本或截图路径" />
        </Form.Item>
      </Form>
    </Modal>
  );
}

function EvidenceModal({ open, onClose, onSaved }: {
  open: boolean; onClose: () => void; onSaved: (body: Record<string, unknown>) => Promise<unknown>;
}) {
  const { message } = AntApp.useApp();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    let values;
    try { values = await form.validateFields(); } catch { return; }
    setSaving(true);
    try { await onSaved(values); form.resetFields(); }
    catch (error) { message.error((error as Error).message); }
    finally { setSaving(false); }
  };
  return (
    <Modal title="添加验证证据" open={open} onCancel={onClose} onOk={submit} confirmLoading={saving} okText="保存证据" width={640}>
      <Alert type="warning" showIcon message="证据结论必须与原始记录一致；未运行或未打开应标记为 inconclusive，不能标 passed。" style={{ marginBottom: 14 }} />
      <Form form={form} name="evidence" layout="vertical" preserve={false} initialValues={{ kind: 'test', result: 'inconclusive' }}>
        <Form.Item id="evidence_title" name="title" label="证据标题" rules={[{ required: true, min: 2, message: '请输入证据标题' }]}>
          <Input id="evidence_title" maxLength={200} placeholder="例如：HD 530 真机 1080p 渲染基线" />
        </Form.Item>
        <Space size="middle" style={{ display: 'flex' }}>
          <Form.Item id="evidence_kind" name="kind" label="证据类型" rules={[{ required: true }]}>
            <Select id="evidence_kind" style={{ width: 150 }} options={EVIDENCE_KINDS} />
          </Form.Item>
          <Form.Item name="result" label="结论" rules={[{ required: true }]}>
            <Select style={{ width: 180 }} options={[
              { value: 'passed', label: 'passed · 通过' },
              { value: 'failed', label: 'failed · 失败' },
              { value: 'inconclusive', label: 'inconclusive · 未定' },
            ]} />
          </Form.Item>
        </Space>
        <Form.Item name="location" label="证据位置">
          <Input maxLength={1000} placeholder="报告/日志/截图路径，或可访问的 https 链接" />
        </Form.Item>
        <Form.Item id="evidence_summary" name="summary" label="验证方法与读数">
          <Input.TextArea id="evidence_summary" rows={4} maxLength={8000} placeholder="怎么测的、样本、结果、与目标对比" />
        </Form.Item>
      </Form>
    </Modal>
  );
}

function RelationModal({ open, projectId, currentItemId, onClose, onSaved }: {
  open: boolean; projectId: string; currentItemId: string;
  onClose: () => void; onSaved: (body: Record<string, unknown>) => Promise<unknown>;
}) {
  const { message } = AntApp.useApp();
  const [form] = Form.useForm();
  const [targetType, setTargetType] = useState('repo');
  const [itemOptions, setItemOptions] = useState<{ value: string; label: string }[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open || targetType !== 'item') return;
    let active = true;
    void devKnowledgeApi.items({ project_id: projectId, page_size: 200 }).then((data) => {
      if (active) setItemOptions(data.items.filter((row) => row.id !== currentItemId).map((row) => ({
        value: row.id, label: `${row.public_id} · ${row.title}`,
      })));
    }).catch((error) => { if (active) message.error((error as Error).message); });
    return () => { active = false; };
  }, [open, targetType, projectId, currentItemId, message]);

  const submit = async () => {
    let values;
    try { values = await form.validateFields(); } catch { return; }
    setSaving(true);
    try {
      const metadata: Record<string, string> = {};
      if (values.branch_or_version) metadata.branch_or_version = values.branch_or_version;
      if (values.path) metadata.path = values.path;
      if (values.lines) metadata.lines = values.lines;
      const { branch_or_version: _version, path, lines: _lines, ...body } = values;
      await onSaved({ ...body, url: body.url || path || '', metadata });
      form.resetFields(); setTargetType('repo');
    } catch (error) { message.error((error as Error).message); }
    finally { setSaving(false); }
  };
  return (
    <Modal title="关联技术资产" open={open} onCancel={onClose} onOk={submit} confirmLoading={saving} okText="建立关联" width={640}>
      <Alert type="info" showIcon message="关联代码、官方开源仓库、插件、测试或另一条经验；以后可从这条记录直接追溯来源。" style={{ marginBottom: 14 }} />
      <Form form={form} name="relation" layout="vertical" preserve={false} initialValues={{ relation_type: 'uses_plugin', target_type: 'repo' }}>
        <Form.Item id="relation_title" name="title" label="资产名称" rules={[{ required: true, min: 2, message: '请输入资产名称' }]}>
          <Input id="relation_title" maxLength={200} placeholder="例如：Spark Gaussian Splatting Renderer" />
        </Form.Item>
        <Space size="middle" style={{ display: 'flex' }}>
          <Form.Item name="relation_type" label="关联方式" rules={[{ required: true }]}>
            <Select style={{ width: 190 }} options={Object.entries(RELATION_LABELS).map(([value, label]) => ({ value, label: label.text }))} />
          </Form.Item>
          <Form.Item name="target_type" label="资产类型" rules={[{ required: true }]}>
            <Select style={{ width: 170 }} onChange={setTargetType} options={[
              ['repo', '官方开源仓库'], ['plugin', '插件'], ['code', '代码路径'], ['doc', '文档'],
              ['test', '测试'], ['issue', '问题单'], ['external', '外部资源'], ['item', '另一条经验'],
            ].map(([value, label]) => ({ value, label }))} />
          </Form.Item>
        </Space>
        {targetType !== 'item' && <Form.Item name="url" label="链接（代码路径可留空）" rules={targetType === 'code' ? [] : [{ required: true, message: '请填写链接' }]}>
          <Input maxLength={1000} placeholder="https://github.com/... 或报告位置" />
        </Form.Item>}
        {targetType === 'code' && <>
          <Form.Item name="path" label="仓库内代码路径" rules={[{ required: true, message: '请填写代码路径' }]}>
            <Input maxLength={1000} placeholder="src/web-frontend/src/admin/modules/dev-knowledge/DevKnowledgePage.tsx" />
          </Form.Item>
          <Form.Item name="lines" label="行号 / 范围（可选）">
            <Input maxLength={100} placeholder="222-360" />
          </Form.Item>
        </>}
        {targetType === 'item' && (
          <Form.Item name="target_item_id" label="关联经验" rules={[{ required: true, message: '请选择关联经验' }]}>
            <Select showSearch optionFilterProp="label" placeholder="按 KB 编号或标题搜索当前项目经验" options={itemOptions} />
          </Form.Item>
        )}
        <Form.Item name="branch_or_version" label="分支 / 版本 / 提交（可选）">
          <Input maxLength={200} placeholder="固定技术选型对应的版本，避免以后误用" />
        </Form.Item>
      </Form>
    </Modal>
  );
}

const ACTIVITY_LABELS: Record<string, string> = {
  created: '创建经验项', updated: '更新闭环内容', stage_changed: '阶段变更',
  attempt_added: '记录试错', evidence_added: '添加证据', relation_added: '建立关联', comment_added: '发表说明',
  decision_revised: '修订已验证决策', feature_synced: '接入功能闭环',
  feature_manifest_changed: '功能清单版本变更', feature_assets_synced: '补齐功能资产',
};

function ActivityList({ activities }: { activities: Activity[] }) {
  if (!activities.length) return <Empty description="还没有活动记录" image={Empty.PRESENTED_IMAGE_SIMPLE} />;
  return (
    <Timeline
      items={[...activities].reverse().map((activity) => {
        const from = activity.from_stage ? STAGES.find((stage) => stage.id === activity.from_stage)?.name : '';
        const to = activity.to_stage ? STAGES.find((stage) => stage.id === activity.to_stage)?.name : '';
        return {
          key: activity.id,
          color: activity.event_type === 'stage_changed' ? 'green' : 'blue',
          children: (
            <div className="devkb-record">
              <div className="devkb-record-head">
                <Text strong>{ACTIVITY_LABELS[activity.event_type] || activity.event_type}</Text>
                <Text type="secondary">{activity.actor || '系统'} · {formatDate(activity.created_at)}</Text>
              </div>
              {activity.from_stage && <Paragraph>{from} → {to}</Paragraph>}
              {!!activity.detail.note && <Paragraph>说明：{String(activity.detail.note)}</Paragraph>}
              {activity.event_type === 'decision_revised' && <>
                <Paragraph>修订前：{String(activity.detail.before_decision || '（空）')}</Paragraph>
                <Paragraph>修订后：{String(activity.detail.after_decision || '（空）')}</Paragraph>
              </>}
              {!!activity.detail.to_version && <Paragraph>清单版本：{String(activity.detail.from_versions || '')} → {String(activity.detail.to_version)}</Paragraph>}
              {Array.isArray(activity.detail.fields) && <Paragraph>更新字段：{(activity.detail.fields as string[]).join('、')}</Paragraph>}
              {!!activity.detail.title && <Paragraph>{String(activity.detail.title)}</Paragraph>}
              {!!activity.detail.result && <Paragraph>结论：{String(activity.detail.result)}</Paragraph>}
              {!!activity.detail.outcome && <Paragraph>结果：{String(activity.detail.outcome)}</Paragraph>}
            </div>
          ),
        };
      })}
    />
  );
}

export function ItemDetailDrawer({ itemId, open, onClose, onChanged, onDeleted }: {
  itemId: string; open: boolean; onClose: () => void; onChanged: () => void; onDeleted: () => void;
}) {
  const { message, modal } = AntApp.useApp();
  const [item, setItem] = useState<DevItem | null>(null);
  const [tags, setTags] = useState<ProjectTag[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [attemptModal, setAttemptModal] = useState(false);
  const [evidenceModal, setEvidenceModal] = useState(false);
  const [relationModal, setRelationModal] = useState(false);
  const [comment, setComment] = useState('');
  const [commenting, setCommenting] = useState(false);
  const [decisionRevision, setDecisionRevision] = useState<Record<string, unknown> | null>(null);
  const [decisionNote, setDecisionNote] = useState('');
  const [form] = Form.useForm();

  const load = useCallback(async () => {
    if (!itemId) { setItem(null); return; }
    setLoading(true);
    try {
      const row = await devKnowledgeApi.item(itemId);
      setItem(row);
      form.setFieldsValue({ ...row, due_date: row.due_date ? dayjs(row.due_date) : null, tag_ids: row.tags.map((tag) => tag.id) });
      const tagData = await devKnowledgeApi.tags(row.project_id);
      setTags(tagData.tags);
    } catch (error) { message.error((error as Error).message); }
    finally { setLoading(false); }
  }, [itemId, form, message]);

  useEffect(() => {
    if (!open) return;
    void load();
    // itemId 决定抽屉内容，open 只控制是否加载
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, itemId]);

  const refresh = async () => { await load(); onChanged(); };

  const persist = async (values: Record<string, unknown>, changeNote = '') => {
    if (!item) return;
    const dueDate = values.due_date as Dayjs | null | undefined;
    const row = await devKnowledgeApi.updateItem(item.id, {
      ...values, change_note: changeNote, due_date: dueDate?.format('YYYY-MM-DD') || null, expected_version: item.version,
    });
    setItem(row);
    form.setFieldsValue({ ...row, due_date: row.due_date ? dayjs(row.due_date) : null, tag_ids: row.tags.map((tag) => tag.id) });
    message.success('闭环内容已保存');
    onChanged();
  };

  const save = async () => {
    if (!item) return;
    let values;
    try { values = await form.validateFields(); } catch { return; }
    const verified = item.stage === 'verify' || item.stage === 'reuse';
    if (!verified || values.decision === item.decision) {
      setSaving(true);
      try { await persist(values); }
      catch (error) { message.error((error as Error).message); }
      finally { setSaving(false); }
      return;
    }
    setDecisionNote('');
    setDecisionRevision(values);
  };

  const submitDecisionRevision = async () => {
    if (!decisionRevision) return;
    if (!decisionNote.trim()) { message.warning('必须填写决策修订原因'); return; }
    setSaving(true);
    try {
      await persist(decisionRevision, decisionNote.trim());
      setDecisionRevision(null);
      setDecisionNote('');
    } catch (error) { message.error((error as Error).message); }
    finally { setSaving(false); }
  };

  const transition = async (stage: DevItem['stage'], note = '') => {
    if (!item) return;
    try {
      const row = await devKnowledgeApi.transition(item.id, { stage, note, expected_version: item.version });
      setItem(row);
      form.setFieldsValue({ ...row, due_date: row.due_date ? dayjs(row.due_date) : null, tag_ids: row.tags.map((tag) => tag.id) });
      message.success(stage === 'reuse' ? '闭环完成，经验已进入复用库' : `已进入「${STAGES.find((entry) => entry.id === stage)?.name}」`);
      onChanged();
    } catch (error) { message.error((error as Error).message); }
  };

  const moveBackward = () => {
    if (!item) return;
    const index = STAGES.findIndex((stage) => stage.id === item.stage);
    if (index <= 0) return;
    let note = '';
    modal.confirm({
      title: `回退到「${STAGES[index - 1].name}」`,
      content: <Input.TextArea rows={3} placeholder="必须说明回退原因，保留原阶段审计记录" onChange={(event) => { note = event.target.value; }} />,
      okText: '确认回退', cancelText: '取消',
      onOk: async () => {
        if (!note.trim()) { message.warning('回退必须填写原因'); throw new Error('missing note'); }
        await transition(STAGES[index - 1].id, note);
      },
    });
  };

  const remove = () => {
    if (!item) return;
    modal.confirm({
      title: '删除这条经验？', content: '试错、证据、关联和活动会一并删除，且不能从回收站恢复。',
      okText: '确认删除', cancelText: '取消', okButtonProps: { danger: true },
      onOk: async () => { await devKnowledgeApi.deleteItem(item.id); message.success('已删除'); onDeleted(); },
    });
  };

  const submitComment = async () => {
    if (!item || !comment.trim()) return;
    setCommenting(true);
    try { await devKnowledgeApi.addComment(item.id, comment.trim()); setComment(''); await refresh(); }
    catch (error) { message.error((error as Error).message); }
    finally { setCommenting(false); }
  };

  const stageIndex = item ? STAGES.findIndex((stage) => stage.id === item.stage) : 0;
  const kind = item ? KIND_LABELS[item.kind] : null;
  const priority = item ? PRIORITY_LABELS[item.priority] : null;

  return (
    <>
      <Drawer
        className="devkb-detail"
        title="经验闭环详情"
        width={typeof window !== 'undefined' && window.innerWidth < 800 ? '100%' : 760}
        open={open}
        onClose={onClose}
        destroyOnHidden
        extra={item && <Button danger icon={<DeleteOutlined />} onClick={remove}>删除</Button>}
      >
        {loading && !item ? <div style={{ textAlign: 'center', padding: 80 }}><Spin size="large" /></div> : item ? (
          <>
            <div className="devkb-detail-head">
              <div className="devkb-detail-meta">
                <Text type="secondary">{item.public_id}</Text>
                {kind && <Tag color={kind.color}>{kind.text}</Tag>}
                {priority && <Tag color={priority.color}>{priority.text}</Tag>}
                <Text type="secondary">v{item.version} · {formatDate(item.updated_at)} 更新</Text>
              </div>
              <div className="devkb-detail-title">{item.title}</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                <div style={{ flex: 1 }}>
                  <Steps size="small" current={stageIndex} items={STAGES.map((stage) => ({ title: stage.name }))} />
                </div>
                <div style={{ width: 110 }}><Progress percent={item.completion} size="small" /><Text type="secondary" style={{ fontSize: 11 }}>证据完成度 {item.completion}%</Text></div>
              </div>
              <div className="devkb-detail-actions" style={{ marginTop: 12 }}>
                {item.feature_key && <Link to={`/admin/dev-knowledge?project=${encodeURIComponent(item.project_id)}`}>查看项目全部历史经验</Link>}
                {stageIndex > 0 && <Button size="small" icon={<ArrowLeftOutlined />} onClick={moveBackward}>回退并说明原因</Button>}
                {stageIndex < STAGES.length - 1 && (
                  <Button size="small" type="primary" icon={<ArrowRightOutlined />} onClick={() => void transition(STAGES[stageIndex + 1].id)}>
                    推进到{STAGES[stageIndex + 1].name}
                  </Button>
                )}
                {item.stage === 'reuse' && <Tag color="success" icon={<CheckCircleOutlined />}>闭环完成 · 可复用</Tag>}
              </div>
            </div>
            <div className="devkb-detail-content">
              <Form form={form} layout="vertical" initialValues={{ ...item, due_date: item.due_date ? dayjs(item.due_date) : null }}>
                <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
                  <Button type="primary" icon={<SaveOutlined />} loading={saving} onClick={() => void save()}>保存闭环内容</Button>
                  <Text type="secondary" style={{ alignSelf: 'center', fontSize: 12 }}>保存后仍可继续追加试错、证据与关联</Text>
                </div>

                <section className="devkb-section">
                  <h4>一、立项与范围</h4>
                  <Form.Item name="title" label="标题" rules={[{ required: true, min: 2 }]}><Input maxLength={200} /></Form.Item>
                  <Form.Item name="summary" label="摘要"><Input.TextArea rows={2} maxLength={4000} /></Form.Item>
                  <Space size="middle" style={{ display: 'flex' }}>
                    <Form.Item name="kind" label="类型"><Select style={{ width: 145 }} options={(Object.keys(KIND_LABELS) as Kind[]).map((value) => ({ value, label: KIND_LABELS[value].text }))} /></Form.Item>
                    <Form.Item name="priority" label="优先级"><Select style={{ width: 90 }} options={(Object.keys(PRIORITY_LABELS) as Priority[]).map((value) => ({ value, label: PRIORITY_LABELS[value].text }))} /></Form.Item>
                    <Form.Item name="owner" label="负责人"><Input style={{ width: 160 }} maxLength={100} /></Form.Item>
                    <Form.Item name="due_date" label="计划完成"><DatePicker style={{ width: 150 }} /></Form.Item>
                  </Space>
                  <Form.Item name="tag_ids" label="项目标签"><Select mode="multiple" options={tags.map((tag) => ({ value: tag.id, label: tag.name }))} /></Form.Item>
                  <Form.Item name="context" label="背景与目标" rules={[{ required: true, message: '进入试错阶段前必填' }]}><Input.TextArea rows={3} maxLength={8000} /></Form.Item>
                  <Form.Item name="acceptance_criteria" label="验收口径" rules={[{ required: true, message: '进入试错阶段前必填' }]}><Input.TextArea rows={3} maxLength={8000} placeholder="可执行、可复测的完成标准" /></Form.Item>
                </section>

                <Divider />
                <section className="devkb-section">
                  <h4>二、试错与决策</h4>
                  {item.kind === 'postmortem' && <>
                    <Form.Item name="failure_facts" label="失败事实（缺陷复盘必填）"><Input.TextArea rows={3} maxLength={8000} placeholder="实际现象、报错、影响范围；不要只写结论" /></Form.Item>
                    <Form.Item name="root_cause" label="根因（缺陷复盘必填）"><Input.TextArea rows={3} maxLength={8000} /></Form.Item>
                  </>}
                  <Form.Item name="decision" label="最终技术决策"><Input.TextArea rows={4} maxLength={8000} placeholder="选定什么方案，为什么不是其他方案" /></Form.Item>
                  {(item.stage === 'verify' || item.stage === 'reuse') && <Alert type="info" showIcon message="已验证决策不可静默覆盖；修改后将要求填写修订原因并保留前后版本。" style={{ marginBottom: 12 }} />}
                  {item.feature_key && <Tag color="cyan">功能清单：{item.feature_key}</Tag>}
                  <Form.Item name="consequences" label="后果、代价与遗留风险"><Input.TextArea rows={3} maxLength={8000} placeholder="收益、成本、兼容性影响和未解决风险" /></Form.Item>
                </section>

                <Divider />
                <section className="devkb-section">
                  <h4>三、验证与回归</h4>
                  <Form.Item name="verification_plan" label="验证方法"><Input.TextArea rows={3} maxLength={8000} placeholder="正反对照、样本、门禁、环境与预期" /></Form.Item>
                  <Space><Button icon={<ExperimentOutlined />} onClick={() => setAttemptModal(true)}>追加试错</Button><Button icon={<FileSearchOutlined />} onClick={() => setEvidenceModal(true)}>添加验证证据</Button></Space>
                  <div style={{ marginTop: 12 }}>
                    {!item.attempts.length && !item.evidence.length && <Text type="secondary">还没有试错或证据；当前无法通过验证阶段门禁。</Text>}
                    {item.attempts.map((attempt) => (
                      <div className="devkb-record" key={attempt.id}>
                        {/* ★ 防御：非法 outcome（如历史数据自造枚举）不得崩整页详情——fallback 到 default 样式 */}
                        {(() => {
                          const label = OUTCOME_LABELS[attempt.outcome] ?? { text: attempt.outcome || '未知', color: 'default' };
                          return (
                            <div className="devkb-record-head"><Tag color={label.color}>{label.text}</Tag><Text strong>尝试 #{attempt.sequence}</Text><Text type="secondary">{formatDate(attempt.created_at)}</Text></div>
                          );
                        })()}
                        <Paragraph>{attempt.approach}</Paragraph>
                        {attempt.observation && <Paragraph>观察：{attempt.observation}</Paragraph>}
                        {safeHref(attempt.evidence_uri) && <a href={safeHref(attempt.evidence_uri)} target="_blank" rel="noreferrer">{attempt.evidence_uri}</a>}
                      </div>
                    ))}
                    {item.evidence.map((evidence) => (
                      <div className="devkb-record" key={evidence.id}>
                        <div className="devkb-record-head">
                          <Tag color={evidence.result === 'passed' ? 'success' : evidence.result === 'failed' ? 'error' : 'warning'}>
                            {evidence.result === 'passed' ? '通过' : evidence.result === 'failed' ? '失败' : '未定'}
                          </Tag>
                          <Text strong>{evidence.title}</Text><Text type="secondary">{formatDate(evidence.created_at)}</Text>
                        </div>
                        {evidence.summary && <Paragraph>{evidence.summary}</Paragraph>}
                        {safeHref(evidence.location) && <a href={safeHref(evidence.location)} target="_blank" rel="noreferrer">{evidence.location}</a>}
                      </div>
                    ))}
                  </div>
                </section>

                <Divider />
                <section className="devkb-section">
                  <h4>四、沉淀与复用</h4>
                  <Form.Item name="prevention_rule" label="可复用防范规则 / 工程规范"><Input.TextArea rows={4} maxLength={8000} placeholder="下次遇到什么，必须怎么做或禁止怎么做" /></Form.Item>
                  <Form.Item name="prevention_check" label="执行检查点"><Input.TextArea rows={2} maxLength={4000} placeholder="评审、CI、验收清单中的可勾选检查项" /></Form.Item>
                  <Button icon={<LinkOutlined />} onClick={() => setRelationModal(true)}>关联官方开源、代码、插件或经验</Button>
                  <div style={{ marginTop: 12 }}>
                    {!item.relations.length && <Text type="secondary">尚未关联技术资产。</Text>}
                    {item.relations.map((relation) => (
                      <div className="devkb-record" key={relation.id}>
                        <div className="devkb-record-head">
                          <Tag color="blue">{RELATION_LABELS[relation.relation_type]?.text || relation.relation_type}</Tag>
                          <Text strong>{relation.title}</Text><Text type="secondary">{relation.target_type}</Text>
                        </div>
                        {safeHref(relation.url) ? <a href={safeHref(relation.url)} target="_blank" rel="noreferrer">{relation.url}</a> : relation.url && relation.url !== relation.metadata.path && <Text type="secondary">{relation.url}</Text>}
                        {!!relation.metadata.path && <Paragraph>代码位置：{String(relation.metadata.path)}{relation.metadata.lines ? `:${String(relation.metadata.lines)}` : ''}</Paragraph>}
                        {!!relation.metadata.branch_or_version && <Paragraph>固定版本：{String(relation.metadata.branch_or_version)}</Paragraph>}
                      </div>
                    ))}
                  </div>
                </section>
              </Form>
              <Divider />
              <section className="devkb-section">
                <h4>协作说明与审计轨迹</h4>
                <div className="devkb-comment">
                  <Input.TextArea value={comment} onChange={(event) => setComment(event.target.value)} rows={2} maxLength={8000} placeholder="记录补充说明、复测结果或交接信息" />
                  <Button type="primary" icon={<SendOutlined />} loading={commenting} disabled={!comment.trim()} onClick={() => void submitComment()}>发送</Button>
                </div>
                {item.comments.length > 0 && <div style={{ marginTop: 12 }}>
                  {item.comments.map((entry) => (
                    <div className="devkb-record" key={entry.id}>
                      <div className="devkb-record-head"><Text strong>{entry.created_by}</Text><Text type="secondary">{formatDate(entry.created_at)}</Text></div>
                      <Paragraph>{entry.content}</Paragraph>
                    </div>
                  ))}
                </div>}
                <ActivityList activities={item.activities} />
              </section>
            </div>
          </>
        ) : <Empty description="未找到经验项" />}
      </Drawer>

      <Modal
        title="修订已验证决策"
        open={!!decisionRevision}
        className="devkb-decision-revision-modal"
        onCancel={() => { setDecisionRevision(null); setDecisionNote(''); }}
        onOk={() => void submitDecisionRevision()}
        okText="确认修订"
        cancelText="取消"
        confirmLoading={saving}
      >
        <Alert type="warning" showIcon message="原决策已进入验证或复用阶段，修订原因将永久写入审计轨迹。" style={{ marginBottom: 10 }} />
        <Input.TextArea value={decisionNote} onChange={(event) => setDecisionNote(event.target.value)} rows={4} maxLength={2000} placeholder="说明新证据、影响范围与为什么必须修订" />
      </Modal>

      <AttemptModal
        open={attemptModal}
        onClose={() => setAttemptModal(false)}
        onSaved={async (body) => { if (!item) return; await devKnowledgeApi.addAttempt(item.id, body); setAttemptModal(false); await refresh(); }}
      />
      <EvidenceModal open={evidenceModal} onClose={() => setEvidenceModal(false)} onSaved={async (body) => {
        if (!item) return; await devKnowledgeApi.addEvidence(item.id, body); setEvidenceModal(false); await refresh();
      }} />
      {item && <RelationModal open={relationModal} projectId={item.project_id} currentItemId={item.id} onClose={() => setRelationModal(false)} onSaved={async (body) => {
        await devKnowledgeApi.addRelation(item.id, body); setRelationModal(false); await refresh();
      }} />}
    </>
  );
}

export default ItemDetailDrawer;
