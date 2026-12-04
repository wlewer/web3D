import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  App as AntApp, Button, Card, Empty, Form, Input, Modal, Progress, Radio,
  Segmented, Select, Space, Table, Tag, Tooltip, Typography,
} from 'antd';
import type { TableProps } from 'antd';
import {
  AppstoreAddOutlined, BarsOutlined, ClusterOutlined, HistoryOutlined,
  LinkOutlined, ProjectOutlined, ReloadOutlined, SearchOutlined,
  TagsOutlined, TeamOutlined,
} from '@ant-design/icons';
import {
  DndContext, PointerSensor, useDraggable, useDroppable, useSensor, useSensors,
} from '@dnd-kit/core';
import type { DragEndEvent } from '@dnd-kit/core';
import { devKnowledgeApi } from './api';
import { ChangeGatePanel } from './ChangeGatePanel';
import { formatDate, KIND_LABELS, PRIORITY_LABELS, STAGES } from './constants';
import { ItemDetailDrawer } from './ItemDetailDrawer';
import { FeatureCatalogModal } from './FeatureClosure';
import { ModelHistoryPanel } from './ModelHistoryPanel';
import type { DevItem, FeatureSyncResult, Kind, Priority, Project, Stage, Tag as ProjectTag } from './types';

const { Text, Paragraph } = Typography;

function NewProjectIcon() {
  return (
    <svg data-devkb-icon="project" aria-hidden="true" focusable="false" width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="m3.5 7.5 6.5-3.5 6.5 3.5v7L10 18l-6.5-3.5z" />
      <path d="m3.5 7.5 6.5 3.5 6.5-3.5M10 11v7" />
      <path d="M18.5 15v6M15.5 18h6" />
    </svg>
  );
}

function NewTaskIcon() {
  return (
    <svg data-devkb-icon="task" aria-hidden="true" focusable="false" width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 3h9l4 4v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" />
      <path d="M14 3v5h5M7.5 11l1.5 1.5 2.5-3M7.5 16.5h4M18 16v6M15 19h6" />
    </svg>
  );
}

function ProjectFormModal({ open, onClose, onCreated }: {
  open: boolean; onClose: () => void; onCreated: (id: string) => void;
}) {
  const { message } = AntApp.useApp();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    let values;
    try { values = await form.validateFields(); } catch { return; }
    setSaving(true);
    try {
      const row = await devKnowledgeApi.createProject(values);
      message.success('闭环项目已创建');
      form.resetFields();
      onCreated(row.id);
    } catch (error) { message.error((error as Error).message); }
    finally { setSaving(false); }
  };
  return (
    <Modal title="新建闭环项目" open={open} onCancel={onClose} onOk={submit} confirmLoading={saving} okText="创建项目">
      <Form form={form} name="project" layout="vertical" preserve={false}>
        <Form.Item name="name" label="项目名称" rules={[{ required: true, min: 2, message: '请输入至少 2 个字的项目名称' }]}>
          <Input placeholder="例如：录制与生成高斯系列" maxLength={160} />
        </Form.Item>
        <Form.Item name="key" label="项目标识" extra="留空则自动生成；用于脚本导入和稳定关联">
          <Input placeholder="orbit-gaussian" maxLength={80} />
        </Form.Item>
        <Form.Item name="description" label="项目目标与边界">
          <Input.TextArea rows={4} placeholder="这个项目要解决什么，明确不做什么" maxLength={4000} />
        </Form.Item>
      </Form>
    </Modal>
  );
}

function TagFormModal({ projectId, open, onClose, onCreated }: {
  projectId: string; open: boolean; onClose: () => void; onCreated: () => void;
}) {
  const { message } = AntApp.useApp();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    let values;
    try { values = await form.validateFields(); } catch { return; }
    setSaving(true);
    try {
      await devKnowledgeApi.createTag(projectId, values);
      message.success('标签已添加');
      form.resetFields();
      onCreated();
    } catch (error) { message.error((error as Error).message); }
    finally { setSaving(false); }
  };
  return (
    <Modal title="添加项目标签" open={open} onCancel={onClose} onOk={submit} confirmLoading={saving} okText="添加标签">
      <Form form={form} name="tag" layout="vertical" preserve={false} initialValues={{ color: 'blue' }}>
        <Form.Item name="name" label="标签名称" rules={[{ required: true, message: '请输入标签名称' }]}>
          <Input placeholder="例如：4DGS / Spark / Windows 自动化" maxLength={60} />
        </Form.Item>
        <Form.Item name="color" label="标签颜色">
          <Select options={['blue', 'purple', 'cyan', 'green', 'gold', 'red', 'default'].map((value) => ({ value }))} />
        </Form.Item>
      </Form>
    </Modal>
  );
}

function ItemFormModal({ projectId, tags, open, onClose, onCreated }: {
  projectId: string; tags: ProjectTag[]; open: boolean; onClose: () => void; onCreated: (id: string) => void;
}) {
  const { message } = AntApp.useApp();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    let values;
    try { values = await form.validateFields(); } catch { return; }
    setSaving(true);
    try {
      const row = await devKnowledgeApi.createItem({ ...values, project_id: projectId });
      message.success(`已创建 ${row.public_id}`);
      form.resetFields();
      onCreated(row.id);
    } catch (error) { message.error((error as Error).message); }
    finally { setSaving(false); }
  };
  return (
    <Modal title="新建经验任务" open={open} onCancel={onClose} onOk={submit} confirmLoading={saving} okText="创建并打开" width={620}>
      <Form form={form} name="create_item" layout="vertical" preserve={false} initialValues={{ kind: 'postmortem', priority: 'P1', tag_ids: [] }}>
        <Form.Item id="create_item_title" name="title" label="标题" rules={[{ required: true, min: 2, message: '请输入至少 2 个字的标题' }]}>
          <Input placeholder="用一句可检索的话描述这次经验" maxLength={200} />
        </Form.Item>
        <Space size="middle" style={{ display: 'flex' }}>
          <Form.Item id="create_item_kind" name="kind" label="经验类型" rules={[{ required: true }]}>
            <Select style={{ width: 150 }} options={(Object.keys(KIND_LABELS) as Kind[]).map((value) => ({ value, label: KIND_LABELS[value].text }))} />
          </Form.Item>
          <Form.Item id="create_item_priority" name="priority" label="优先级" rules={[{ required: true }]}>
            <Select style={{ width: 100 }} options={(Object.keys(PRIORITY_LABELS) as Priority[]).map((value) => ({ value, label: PRIORITY_LABELS[value].text }))} />
          </Form.Item>
          <Form.Item id="create_item_owner" name="owner" label="负责人">
            <Input style={{ width: 150 }} placeholder="默认当前用户" maxLength={100} />
          </Form.Item>
        </Space>
        <Form.Item id="create_item_tag_ids" name="tag_ids" label="项目标签">
          <Select mode="multiple" placeholder="选择标签" options={tags.map((tag) => ({ value: tag.id, label: tag.name }))} />
        </Form.Item>
        <Form.Item id="create_item_context" name="context" label="背景与目标" rules={[{ required: true, message: '进入试错阶段前必须写清背景与目标' }]}>
          <Input.TextArea rows={3} placeholder="问题背景、目标和边界" maxLength={8000} />
        </Form.Item>
        <Form.Item id="create_item_acceptance_criteria" name="acceptance_criteria" label="验收口径" rules={[{ required: true, message: '必须明确怎样才算完成' }]}>
          <Input.TextArea rows={3} placeholder="可执行的验收条件，避免“感觉好了”" maxLength={8000} />
        </Form.Item>
      </Form>
    </Modal>
  );
}

function KanbanCard({ item, onOpen }: { item: DevItem; onOpen: (id: string) => void }) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({ id: item.id });
  const style: React.CSSProperties = {
    transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined,
    opacity: isDragging ? 0.45 : 1,
  };
  const kind = KIND_LABELS[item.kind];
  const priority = PRIORITY_LABELS[item.priority];
  return (
    <div
      ref={setNodeRef}
      style={style}
      {...listeners}
      {...attributes}
      className="devkb-card"
      onClick={() => onOpen(item.id)}
      role="button"
      tabIndex={0}
      onKeyDown={(event) => { if (event.key === 'Enter') onOpen(item.id); }}
    >
      <div className="devkb-card-top">
        <span className="devkb-id">{item.public_id}</span>
        <Tag color={kind.color} style={{ margin: 0 }}>{kind.text}</Tag>
        <Tag color={priority.color} style={{ margin: 0 }}>{priority.text}</Tag>
      </div>
      <div className="devkb-card-title">{item.title}</div>
      {item.summary && <Paragraph className="devkb-summary" ellipsis={{ rows: 2 }}>{item.summary}</Paragraph>}
      <div className="devkb-tags">
        {item.tags.slice(0, 3).map((tag) => <Tag key={tag.id} style={{ margin: 0 }}>{tag.name}</Tag>)}
      </div>
      <div className="devkb-progress-label">
        <span>证据完成度</span><b>{item.completion}%</b>
      </div>
      <Progress percent={item.completion} size="small" showInfo={false} strokeColor={item.completion === 100 ? '#2fa672' : '#4f7cff'} />
      <div className="devkb-card-footer">
        <span><TeamOutlined /> {item.owner || '未指派'}</span>
        <Space size={8}>
          <span><LinkOutlined /> {item.relations.length}</span>
          <span>{formatDate(item.due_date)}</span>
        </Space>
      </div>
    </div>
  );
}

function KanbanColumn({ stage, items, onOpen }: {
  stage: (typeof STAGES)[number]; items: DevItem[]; onOpen: (id: string) => void;
}) {
  const { isOver, setNodeRef } = useDroppable({ id: stage.id });
  return (
    <section
      ref={setNodeRef}
      className={`devkb-column ${isOver ? 'is-over' : ''}`}
      style={{ borderTopColor: stage.color }}
    >
      <header className="devkb-column-head">
        <div><span className="devkb-column-dot" style={{ background: stage.color }} /><b>{stage.name}</b><em>{items.length}</em></div>
        <span>{stage.hint}</span>
      </header>
      <div className="devkb-column-body">
        {items.map((item) => <KanbanCard key={item.id} item={item} onOpen={onOpen} />)}
        {!items.length && <div className="devkb-column-empty">拖拽卡片到这里</div>}
      </div>
    </section>
  );
}

export function DevKnowledgePage() {
  const { message, modal } = AntApp.useApp();
  const [searchParams, setSearchParams] = useSearchParams();
  const viewMode = searchParams.get('view') === 'gate' ? 'gate' : 'knowledge';
  const featureKey = searchParams.get('feature') || '';
  const requestedProjectId = searchParams.get('project') || '';
  const requestedItemId = searchParams.get('item') || '';
  const requestedModelUid = searchParams.get('model') || '';
  const [workspace, setWorkspace] = useState<'knowledge' | 'models'>(
    requestedModelUid || searchParams.get('models') === '1' ? 'models' : 'knowledge',
  );
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState('');
  const [tags, setTags] = useState<ProjectTag[]>([]);
  const [tagId, setTagId] = useState('all');
  const [items, setItems] = useState<DevItem[]>([]);
  const [query, setQuery] = useState('');
  const [onlyMine, setOnlyMine] = useState(false);
  const [view, setView] = useState<'board' | 'list'>('board');
  const [loading, setLoading] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [projectModal, setProjectModal] = useState(false);
  const [tagModal, setTagModal] = useState(false);
  const [itemModal, setItemModal] = useState(false);
  const [featureModal, setFeatureModal] = useState(false);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const loadProjects = useCallback(async () => {
    try {
      const data = await devKnowledgeApi.projects();
      const active = data.projects.filter((row) => row.status === 'active');
      setProjects(data.projects);
      setProjectId((current) => current || active[0]?.id || data.projects[0]?.id || '');
    } catch (error) { message.error((error as Error).message); }
  }, [message]);

  const loadData = useCallback(async () => {
    if (!projectId) { setItems([]); setTags([]); return; }
    setLoading(true);
    try {
      const [itemData, tagData] = await Promise.all([
        devKnowledgeApi.items({ project_id: projectId, feature_key: featureKey, tag_id: tagId === 'all' ? '' : tagId, q: query, only_mine: onlyMine }),
        devKnowledgeApi.tags(projectId),
      ]);
      setItems(itemData.items);
      setTags(tagData.tags);
    } catch (error) { message.error((error as Error).message); }
    finally { setLoading(false); }
  }, [projectId, featureKey, tagId, query, onlyMine, message]);

  useEffect(() => { if (viewMode === 'knowledge') void loadProjects(); }, [loadProjects, viewMode]);
  useEffect(() => { setSelectedId(requestedItemId); }, [requestedItemId]);
  useEffect(() => { if (requestedModelUid) setWorkspace('models'); }, [requestedModelUid]);
  useEffect(() => {
    if (viewMode === 'gate' || !requestedProjectId || featureKey || !projects.length) return;
    if (!projects.some((project) => project.id === requestedProjectId)) return;
    setProjectId(requestedProjectId);
    setTagId('all');
    setSelectedId('');
  }, [requestedProjectId, featureKey, projects, viewMode]);
  useEffect(() => {
    if (viewMode === 'gate') return;
    const timer = window.setTimeout(() => { void loadData(); }, query ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [loadData, query, viewMode]);
  useEffect(() => {
    if (viewMode === 'gate' || !featureKey || !projects.length) return;
    let active = true;
    void devKnowledgeApi.features().then((data) => {
      if (!active) return;
      const feature = data.features.find((row) => row.key === featureKey);
      if (feature?.project_id) { setProjectId(feature.project_id); setTagId('all'); }
      if (requestedItemId) setSelectedId(requestedItemId);
      else setFeatureModal(true);
    }).catch((error) => { if (active) message.error((error as Error).message); });
    return () => { active = false; };
  }, [featureKey, requestedItemId, projects, message]);

  const closeFeatureCatalog = () => {
    setFeatureModal(false);
    if (featureKey && !requestedItemId) setSearchParams({});
  };

  const switchView = (next: 'knowledge' | 'gate') => {
    const params = new URLSearchParams(searchParams);
    if (next === 'gate') {
      params.set('view', 'gate');
      params.delete('feature');
      params.delete('item');
    } else {
      params.delete('view');
      setWorkspace('knowledge');
    }
    setSearchParams(params);
  };

  const onFeaturesSynced = async (result: FeatureSyncResult) => {
    await loadProjects();
    const target = result.features.find((row) => row.key === featureKey) || result.features[0];
    if (featureKey && target?.project_id) {
      setProjectId(target.project_id);
      setTagId('all');
      if (target.item_id) {
        setSelectedId(target.item_id);
        setSearchParams({ feature: target.key, item: target.item_id });
      }
      setFeatureModal(false);
    }
  };

  const columns = useMemo(() => STAGES.map((stage) => ({
    ...stage,
    items: items.filter((item) => item.stage === stage.id),
  })), [items]);

  const onDragEnd = async (event: DragEndEvent) => {
    const itemId = String(event.active.id);
    const target = String(event.over?.id || '') as Stage;
    const item = items.find((row) => row.id === itemId);
    if (!item || item.stage === target || !STAGES.some((stage) => stage.id === target)) return;
    const move = async (note: string) => {
      try {
        await devKnowledgeApi.transition(itemId, { stage: target, note, expected_version: item.version });
        message.success(target === 'reuse' ? '闭环门禁通过，经验已沉淀' : '阶段已推进');
        await loadData();
      } catch (error) {
        message.error((error as Error).message);
        await loadData();
      }
    };
    if (STAGES.findIndex((stage) => stage.id === target) < STAGES.findIndex((stage) => stage.id === item.stage)) {
      let note = '';
      modal.confirm({
        title: `回退到「${STAGES.find((stage) => stage.id === target)?.name}」`,
        content: <Input.TextArea rows={3} placeholder="必须说明回退原因，保留审计记录" onChange={(event) => { note = event.target.value; }} />,
        okText: '确认回退', cancelText: '取消',
        onOk: async () => {
          if (!note.trim()) { message.warning('回退必须填写原因'); throw new Error('missing note'); }
          await move(note.trim());
        },
      });
      return;
    }
    await move('');
  };

  const tableColumns: TableProps<DevItem>['columns'] = [
    { title: '编号', dataIndex: 'public_id', width: 105, render: (value: string) => <Text type="secondary">{value}</Text> },
    { title: '经验任务', dataIndex: 'title', render: (_: unknown, row) => (
      <Space direction="vertical" size={2}>
        <Text strong>{row.title}</Text>
        <Space size={4}>{row.tags.map((tag) => <Tag key={tag.id} style={{ margin: 0 }}>{tag.name}</Tag>)}</Space>
      </Space>
    ) },
    { title: '类型', dataIndex: 'kind', width: 105, render: (value: Kind) => <Tag color={KIND_LABELS[value].color}>{KIND_LABELS[value].text}</Tag> },
    { title: '阶段', dataIndex: 'stage', width: 120, render: (value: Stage) => STAGES.find((stage) => stage.id === value)?.name },
    { title: '优先级', dataIndex: 'priority', width: 85, render: (value: Priority) => <Tag color={PRIORITY_LABELS[value].color}>{value}</Tag> },
    { title: '负责人', dataIndex: 'owner', width: 110 },
    { title: '证据完成度', dataIndex: 'completion', width: 150, render: (value: number) => <Progress percent={value} size="small" /> },
    { title: '关联', dataIndex: 'relations', width: 75, render: (value: unknown[]) => value.length },
    { title: '更新', dataIndex: 'updated_at', width: 120, render: (value: string) => formatDate(value) },
  ];

  if (viewMode === 'gate') {
    return (
      <div className="devkb-page">
        <style>{`
          .devkb-page{display:flex;flex-direction:column;gap:10px;min-width:0}
          .devkb-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 10px;background:#fff;border:1px solid #edf0f5;border-radius:10px}
          .devkb-search{width:260px}
          .devkb-empty{background:#fff;border:1px solid #edf0f5;border-radius:10px;padding:56px 20px}
          @media(max-width:1100px){.devkb-search{width:220px}}
        `}</style>
        <div className="devkb-toolbar">
          <Radio.Group value="gate" onChange={(event) => switchView(event.target.value as 'knowledge' | 'gate')}>
            <Radio.Button value="knowledge">经验闭环</Radio.Button>
            <Radio.Button value="gate">变更闸门</Radio.Button>
          </Radio.Group>
          <span style={{ flex: 1 }} />
          <Text type="secondary">本地文件为真源；后台只读投影，关闭/复核仍由 CLI 完成</Text>
        </div>
        <ChangeGatePanel />
      </div>
    );
  }

  return (
    <div className="devkb-page">
      <style>{`
        .devkb-page{display:flex;flex-direction:column;gap:10px;min-width:0}
        .devkb-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 10px;background:#fff;border:1px solid #edf0f5;border-radius:10px}
        .devkb-icon-btn.ant-btn{width:32px;padding:0}
        .devkb-view-toggle .ant-radio-button-wrapper{width:32px;padding:0;text-align:center}
        .devkb-search{width:260px}
        .devkb-board{display:grid;grid-template-columns:repeat(4,minmax(245px,1fr));gap:12px;align-items:start;overflow-x:auto;padding-bottom:8px}
        .devkb-column{min-height:480px;background:#eef1f6;border:1px solid #e5e9f0;border-top:3px solid;border-radius:9px;transition:background .15s}
        .devkb-column.is-over{background:#e6edff}
        .devkb-column-head{padding:9px 10px;border-bottom:1px solid #e0e5ed;background:#f8f9fc;border-radius:8px 8px 0 0}
        .devkb-column-head>div{display:flex;align-items:center;gap:7px}.devkb-column-head b{font-size:13px}.devkb-column-head em{font-style:normal;font-size:11px;color:#7b8495}.devkb-column-head>span{display:block;font-size:11px;color:#98a2b3;margin:4px 0 0 14px}
        .devkb-column-dot{width:7px;height:7px;border-radius:50%}.devkb-column-body{padding:9px;display:flex;flex-direction:column;gap:9px;min-height:420px}
        .devkb-card{background:#fff;border:1px solid #e4e8ef;border-radius:8px;padding:11px;cursor:grab;box-shadow:0 1px 2px rgba(16,24,40,.03)}
        .devkb-card:hover{border-color:#b9c8ee;box-shadow:0 4px 14px rgba(31,45,80,.08)}
        .devkb-card:active{cursor:grabbing}.devkb-card-top{display:flex;align-items:center;gap:5px}.devkb-id{font-size:11px;color:#8a94a6;margin-right:auto;font-family:monospace}
        .devkb-card-title{font-size:13.5px;font-weight:650;line-height:1.45;margin:9px 0 5px;color:#263248}.devkb-summary{font-size:12px!important;color:#7b8495!important;margin:0 0 8px!important;min-height:34px}
        .devkb-tags{display:flex;gap:4px;flex-wrap:wrap;margin-bottom:9px}.devkb-progress-label{display:flex;justify-content:space-between;font-size:11px;color:#8a94a6;margin-bottom:2px}.devkb-progress-label b{color:#4f5c73}
        .devkb-card-footer{display:flex;align-items:center;justify-content:space-between;gap:6px;border-top:1px solid #f0f2f6;padding-top:8px;margin-top:7px;color:#8a94a6;font-size:11px}.devkb-card-footer span{white-space:nowrap}
        .devkb-column-empty{border:1px dashed #cfd6e3;border-radius:7px;color:#98a2b3;text-align:center;padding:28px 8px;font-size:12px}
        .devkb-empty{background:#fff;border:1px solid #edf0f5;border-radius:10px;padding:56px 20px}
        .devkb-detail .ant-drawer-body{padding:0}.devkb-detail-head{padding:16px 20px;border-bottom:1px solid #edf0f5}.devkb-detail-title{font-size:18px;font-weight:700;margin:7px 0}.devkb-detail-meta{display:flex;gap:6px;align-items:center;flex-wrap:wrap}.devkb-detail-content{padding:16px 20px}.devkb-section{margin-bottom:20px}.devkb-section h4{margin:0 0 9px;font-size:13px}.devkb-section .ant-form-item{margin-bottom:12px}
        .devkb-record{border:1px solid #edf0f5;border-radius:8px;padding:11px 12px;margin-bottom:9px;background:#fff}.devkb-record-head{display:flex;align-items:center;gap:7px;margin-bottom:6px}.devkb-record p{margin:4px 0;color:#5c667a;font-size:12.5px;white-space:pre-wrap}.devkb-record a{word-break:break-all}
        .devkb-detail-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.devkb-comment{display:flex;gap:8px;margin-top:14px}.devkb-comment .ant-input-affix-wrapper{flex:1}
        @media(max-width:1100px){.devkb-search{width:220px}}
      `}</style>

      <div className="devkb-toolbar">
        <Segmented
          value={workspace}
          onChange={(value) => {
            if (value === 'gate') { switchView('gate'); return; }
            setWorkspace(value as 'knowledge' | 'models');
          }}
          options={[
            { value: 'knowledge', label: <span><ClusterOutlined /> 经验闭环</span> },
            { value: 'models', label: <span><HistoryOutlined /> 模型履历</span> },
            { value: 'gate', label: '变更闸门' },
          ]}
        />
        {workspace === 'knowledge' ? (
        <>
        <Select
          value={projectId || undefined}
          placeholder="选择项目"
          style={{ width: 210 }}
          onChange={(value) => { setProjectId(value); setTagId('all'); }}
          options={projects.map((project) => ({ value: project.id, label: project.name }))}
        />
        <Select value={tagId} style={{ width: 145 }} onChange={setTagId} options={[
          { value: 'all', label: '全部标签' }, ...tags.map((tag) => ({ value: tag.id, label: tag.name })),
        ]} />
        <Tooltip title="为当前项目添加标签"><Button icon={<TagsOutlined />} disabled={!projectId} onClick={() => setTagModal(true)}>添加标签</Button></Tooltip>
        <Input
          className="devkb-search"
          prefix={<SearchOutlined />}
          placeholder="搜索标题、根因、决策、规范"
          value={query}
          allowClear
          onChange={(event) => setQuery(event.target.value)}
        />
        <Radio.Group value={onlyMine} onChange={(event) => setOnlyMine(event.target.value)}>
          <Radio.Button value={false}>全部</Radio.Button>
          <Radio.Button value={true}>只看我负责</Radio.Button>
        </Radio.Group>
        <span style={{ flex: 1 }} />
        <Tooltip title="新建闭环项目">
          <Button className="devkb-icon-btn" aria-label="新建闭环项目" icon={<NewProjectIcon />} onClick={() => setProjectModal(true)} />
        </Tooltip>
        <Tooltip title="新建经验任务">
          <Button className="devkb-icon-btn" type="primary" aria-label="新建经验任务" icon={<NewTaskIcon />} disabled={!projectId} onClick={() => setItemModal(true)} />
        </Tooltip>
        <Tooltip title="功能闭环接入">
          <Button className="devkb-icon-btn" aria-label="功能闭环接入" icon={<ClusterOutlined />} onClick={() => setFeatureModal(true)} />
        </Tooltip>
        <Radio.Group className="devkb-view-toggle" value={view} onChange={(event) => setView(event.target.value)}>
          <Tooltip title="看板"><Radio.Button value="board" aria-label="看板"><AppstoreAddOutlined /></Radio.Button></Tooltip>
          <Tooltip title="列表"><Radio.Button value="list" aria-label="列表"><BarsOutlined /></Radio.Button></Tooltip>
        </Radio.Group>
        <Tooltip title="刷新">
          <Button className="devkb-icon-btn" aria-label="刷新" icon={<ReloadOutlined />} loading={loading} onClick={() => void loadData()} />
        </Tooltip>
        </>
        ) : (
          <span style={{ color: '#64748b', fontSize: 12 }}>
            按模型家族回溯参数、几何质量、缺陷、修正记录和下一轮突破方向
          </span>
        )}
      </div>

      {workspace === 'models' ? (
        <ModelHistoryPanel initialUid={requestedModelUid || undefined} />
      ) : !projects.length && !loading ? (
        <Card className="devkb-empty">
          <Empty description="还没有闭环项目" image={Empty.PRESENTED_IMAGE_SIMPLE}>
            <Button type="primary" icon={<ProjectOutlined />} onClick={() => setProjectModal(true)}>创建第一个项目</Button>
          </Empty>
        </Card>
      ) : view === 'board' ? (
        <DndContext sensors={sensors} onDragEnd={(event) => void onDragEnd(event)}>
          <div className="devkb-board">
            {columns.map((column) => <KanbanColumn key={column.id} stage={column} items={column.items} onOpen={setSelectedId} />)}
          </div>
        </DndContext>
      ) : (
        <Card size="small">
          <Table<DevItem>
            rowKey="id"
            loading={loading}
            columns={tableColumns}
            dataSource={items}
            pagination={{ pageSize: 20, showSizeChanger: true, pageSizeOptions: [20, 50, 100] }}
            scroll={{ x: 1100 }}
            onRow={(row) => ({ onClick: () => setSelectedId(row.id), style: { cursor: 'pointer' } })}
          />
        </Card>
      )}

      <ProjectFormModal open={projectModal} onClose={() => setProjectModal(false)} onCreated={(id) => {
        setProjectModal(false); void loadProjects().then(() => setProjectId(id));
      }} />
      <TagFormModal projectId={projectId} open={tagModal} onClose={() => setTagModal(false)} onCreated={() => {
        setTagModal(false); void loadData();
      }} />
      <ItemFormModal projectId={projectId} tags={tags} open={itemModal} onClose={() => setItemModal(false)} onCreated={(id) => {
        setItemModal(false); setSelectedId(id); void loadData();
      }} />
      <FeatureCatalogModal open={featureModal} initialFeatureKey={featureKey} onClose={closeFeatureCatalog} onSynced={(result) => void onFeaturesSynced(result)} />
      <ItemDetailDrawer
        itemId={selectedId}
        open={!!selectedId}
        onClose={() => {
          setSelectedId('');
          if (requestedItemId) setSearchParams({});
        }}
        onChanged={() => void loadData()}
        onDeleted={() => { setSelectedId(''); void loadData(); }}
      />
    </div>
  );
}

export default DevKnowledgePage;
