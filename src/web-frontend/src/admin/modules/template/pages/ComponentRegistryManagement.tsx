/**
 * 阶段 5-③：组件注册表管理
 * --------------------------------------------------------------------------
 * 对应方案《OK渲染引擎插件化与后台版本控制-可行性技术方案》§3.11 资产中心「组件」页签。
 *
 * 功能：
 *  1. 注册组件清单展示（按 category 过滤：layout/content/media/navigation/data）
 *  2. 展示组件类型、是否内置、是否激活
 *  3. 展示该组件「当前全局稳定引擎」参考
 *  4. 支持动态新增、编辑（非内置）、删除（非内置）、激活/停用开关
 *  5. 子列表展示组件使用位置，点击可快速跳转
 */
import { useState, useEffect, useCallback } from 'react';
import type { CSSProperties } from 'react';
import {
  Button, Tag, Select, Space, Switch, Modal, Form, Input, Popconfirm, Divider, Drawer, Checkbox,
} from 'antd';
import { message } from '@/shared/message';
import {
  ReloadOutlined, AppstoreOutlined, PlusOutlined, EditOutlined, DeleteOutlined, BugOutlined,
} from '@ant-design/icons';
import { invalidateEngineCache } from '@/core/template/resolveViewer';
import UnifiedTable from '@/admin/components/UnifiedTable';
import { axiosInstance } from '@/admin/core/providers';
import { tf } from '@/i18n/dict';

const API_BASE = '/api/v1';

async function apiFetch(url: string) {
  const res = await fetch(`${API_BASE}${url}`);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.json();
}

interface TechFileRef { path: string; role?: string }
interface TechPitfall { symptom: string; cause?: string; fix?: string; date?: string }
interface TechDoc {
  status?: string;
  tags?: string[];
  summary?: string;
  files?: TechFileRef[];
  points?: string[];
  ideas?: string[];
  pitfalls?: TechPitfall[];
  verify?: string[];
  upstream?: string;
  version_stamp?: string;
}

interface RegisteredComponentRecord {
  id: string;
  component_type: string;
  display_name: string;
  description?: string;
  icon?: string;
  category: string;
  prop_schema?: Record<string, unknown>;
  tech_doc?: TechDoc;
  is_builtin: boolean;
  is_active: boolean;
  created_at?: string;
}

interface EngineRef { engine_key: string; version: string; status: string; }
interface StableEngineMap { [kind: string]: EngineRef | null; }
const REF_KINDS = ['iframe', 'spark', 'threepipe', 'aholo', 'mkkellogg', 'playcanvas'];

const CATEGORIES = ['layout', 'content', 'media', 'navigation', 'data', 'debug', 'engine', 'pipeline', 'template'];

/** 技术档案 ↔ 表单文本（每行一条，降低录入成本；解析时忽略空行） */
function docToText(doc?: TechDoc) {
  return {
    status: doc?.status ?? '',
    tags: doc?.tags ?? [],
    summary: doc?.summary ?? '',
    files: (doc?.files ?? []).map((f) => (f.role ? `${f.path} | ${f.role}` : f.path)).join('\n'),
    points: (doc?.points ?? []).join('\n'),
    pitfalls: (doc?.pitfalls ?? [])
      .map((p) => [p.symptom, p.cause, p.fix, p.date].map((v) => v ?? '').join(' | '))
      .join('\n'),
    verify: (doc?.verify ?? []).join('\n'),
    upstream: doc?.upstream ?? '',
    version_stamp: doc?.version_stamp ?? '',
  };
}

function textToDoc(v: Record<string, unknown>): TechDoc {
  const lines = (s: unknown) => String(s ?? '').split('\n').map((x) => x.trim()).filter(Boolean);
  const splitPipe = (s: string) => s.split('|').map((x) => x.trim());
  return {
    status: String(v.status ?? '').trim(),
    tags: Array.isArray(v.tags) ? (v.tags as string[]) : [],
    summary: String(v.summary ?? '').trim(),
    files: lines(v.files).map((l) => {
      const [path, role] = splitPipe(l);
      return { path, role: role || undefined };
    }),
    points: lines(v.points),
    ideas: lines(v.ideas),
    pitfalls: lines(v.pitfalls).map((l) => {
      const [symptom, cause, fix, date] = splitPipe(l);
      return { symptom, cause: cause || undefined, fix: fix || undefined, date: date || undefined };
    }),
    verify: lines(v.verify),
    upstream: String(v.upstream ?? '').trim(),
    version_stamp: String(v.version_stamp ?? '').trim(),
  };
}

interface UsageEntry { label: string; route: string; scope?: string }

const USAGE_MAP: Record<string, UsageEntry[]> = {
  'hero-3d-carousel': [{ label: tf('官网首页 Hero 轮播'), route: '/admin/templates/official', scope: 'hero' }],
  'model-card-grid': [{ label: tf('官网 Gallery 画廊'), route: '/admin/templates/official', scope: 'gallery' }],
  'model-detail-view': [{ label: tf('模型详情页'), route: '/admin/models' }],
  'three-viewer': [{ label: tf('独立模型查看页'), route: '/admin/models' }],
  'image-block': [{ label: tf('官网内容页'), route: '/admin/templates' }],
  'text-block': [{ label: tf('官网内容页'), route: '/admin/templates' }],
  'workshop-3d': [{ label: tf('数字孪生 / 工业场景页'), route: '/admin/templates' }],
};

function getUsages(type: string): UsageEntry[] {
  return USAGE_MAP[type] || [];
}

export default function ComponentRegistryManagement() {
  const [loading, setLoading] = useState(false);
  const [comp, setComp] = useState<RegisteredComponentRecord[]>([]);
  const [stable, setStable] = useState<StableEngineMap>({});
  const [catFilter, setCatFilter] = useState<string | undefined>(undefined);
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const [onlyPitfall, setOnlyPitfall] = useState(false);
  const [pitfallOpen, setPitfallOpen] = useState(false);
  const [pitfallQ, setPitfallQ] = useState('');

  // 编辑 / 新增弹窗
  const [formVisible, setFormVisible] = useState(false);
  const [editingRecord, setEditingRecord] = useState<RegisteredComponentRecord | null>(null);
  const [form] = Form.useForm();
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [compJson, enginesJson] = await Promise.all([
        apiFetch('/components'),
        apiFetch('/render-engines?status=stable'),
      ]);
      const list = (compJson.data || compJson) as RegisteredComponentRecord[];
      setComp(list);
      const engines = ((enginesJson.data || []) as any[]).filter((e: any) => e.status === 'stable');
      const map: StableEngineMap = {};
      for (const kind of REF_KINDS) {
        const found = engines
          .filter((e) => e.engine_kind === kind)
          .sort((a: any, b: any) => (b.priority ?? 0) - (a.priority ?? 0))[0];
        map[kind] = found ? { engine_key: found.engine_key, version: found.version, status: found.status } : null;
      }
      setStable(map);
    } catch (e: any) {
      message.error(`加载失败：${e.message}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const refreshEngine = async () => {
    invalidateEngineCache();
    await load();
    message.success(tf('已刷新组件绑定引擎参考'));
  };

  const allTags = Array.from(new Set(comp.flatMap((c) => c.tech_doc?.tags ?? []))).sort();
  const shown = comp.filter((c) => {
    if (catFilter && c.category !== catFilter) return false;
    if (onlyPitfall && !(c.tech_doc?.pitfalls?.length)) return false;
    if (tagFilter.length) {
      const tags = c.tech_doc?.tags ?? [];
      if (!tagFilter.some((t) => tags.includes(t))) return false;
    }
    return true;
  });

  // 问题册：把所有组件的踩坑记录拉平成一条可检索的时间线（不必逐行展开）
  const pitfallRows = comp
    .flatMap((c) => (c.tech_doc?.pitfalls ?? []).map((p, i) => ({
      key: `${c.id}-${i}`,
      date: p.date || '',
      symptom: p.symptom,
      cause: p.cause || '',
      fix: p.fix || '',
      type: c.component_type,
      name: c.display_name,
      tags: c.tech_doc?.tags ?? [],
      files: (c.tech_doc?.files ?? []).map((f) => f.path).join(' '),
    })))
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const pitfallHit = pitfallQ.trim()
    ? pitfallRows.filter((r) => {
        const q = pitfallQ.trim().toLowerCase();
        return [r.symptom, r.cause, r.fix, r.type, r.name, r.files, r.tags.join(' ')]
          .join(' ').toLowerCase().includes(q);
      })
    : pitfallRows;

  const refText = REF_KINDS
    .filter((k) => stable[k])
    .map((k) => `${k}=${stable[k]!.engine_key}@${stable[k]!.version}`)
    .join('；') || '—';

  const handleToggleActive = async (record: RegisteredComponentRecord, checked: boolean) => {
    try {
      await axiosInstance.put(`/components/${record.id}`, { is_active: checked });
      message.success(`${record.display_name} 已${checked ? '激活' : '停用'}`);
      load();
    } catch (err: any) {
      message.error(err?.response?.data?.detail || '操作失败');
    }
  };

  const handleDelete = async (record: RegisteredComponentRecord) => {
    try {
      await axiosInstance.delete(`/components/${record.id}`);
      message.success(`${record.display_name} 已删除`);
      load();
    } catch (err: any) {
      message.error(err?.response?.data?.detail || '删除失败');
    }
  };

  const openCreate = () => {
    setEditingRecord(null);
    form.resetFields();
    form.setFieldsValue({ is_active: true, category: 'content' });
    setFormVisible(true);
  };

  const openEdit = (record: RegisteredComponentRecord) => {
    setEditingRecord(record);
    form.setFieldsValue({
      display_name: record.display_name,
      description: record.description,
      icon: record.icon,
      category: record.category,
      is_active: record.is_active,
      ...docToText(record.tech_doc),
    });
    setFormVisible(true);
  };

  const handleSubmit = async () => {
    const values = await form.validateFields();
    const tech_doc = textToDoc(values);
    setSubmitting(true);
    try {
      if (editingRecord) {
        // 内置组件后端只允许改 is_active + tech_doc（档案是记录，不是实现）
        const payload = editingRecord.is_builtin
          ? { is_active: values.is_active, tech_doc }
          : {
              display_name: values.display_name,
              description: values.description,
              icon: values.icon,
              category: values.category,
              is_active: values.is_active,
              tech_doc,
            };
        await axiosInstance.put(`/components/${editingRecord.id}`, payload);
        message.success(tf('组件信息已更新'));
      } else {
        await axiosInstance.post('/components', { ...values, tech_doc });
        message.success(tf('组件已创建'));
      }
      setFormVisible(false);
      load();
    } catch (err: any) {
      message.error(err?.response?.data?.detail || '保存失败');
    } finally {
      setSubmitting(false);
    }
  };

  const expandedRowRender = useCallback((record: RegisteredComponentRecord) => {
    const usages = getUsages(record.component_type);
    const doc = record.tech_doc || {};
    const hasDoc = Boolean(
      doc.summary || doc.files?.length || doc.points?.length
      || doc.pitfalls?.length || doc.verify?.length || doc.upstream,
    );
    const blockStyle: CSSProperties = { marginTop: 12 };
    const labelStyle: CSSProperties = { fontWeight: 600, fontSize: 13, marginBottom: 6 };
    return (
      <div style={{ margin: '8px 16px 16px' }}>
        <div style={{ fontWeight: 600, marginBottom: 8 }}>
          组件使用位置：{usages.length ? `${usages.length} 处` : '未登记'}
        </div>
        {usages.length === 0 ? (
          <div style={{ color: '#888', fontSize: 13 }}>
            未在已知页面中找到该组件的使用记录。如需使用，请在「模板 / 官网套件」中配置对应区块。
          </div>
        ) : (
          <Space size={8} wrap>
            {usages.map((u) => (
              <Tag key={u.route + u.label} color="blue">
                <Button
                  type="link"
                  size="small"
                  style={{ padding: 0, height: 'auto' }}
                  href={u.scope ? `${u.route}?scope=${u.scope}` : u.route}
                >
                  {u.label}
                </Button>
              </Tag>
            ))}
          </Space>
        )}

        <div
          style={{
            marginTop: 16, padding: '12px 14px', borderRadius: 8,
            background: '#fafafa', border: '1px solid #f0f0f0',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 600 }}>技术档案</span>
            {doc.status && (
              <Tag color={doc.status === '定稿' ? 'green' : doc.status === '待办' ? 'red' : 'orange'}>
                {doc.status}
              </Tag>
            )}
            {(doc.tags ?? []).map((t) => <Tag key={t} color="cyan">{t}</Tag>)}
            {doc.version_stamp && <Tag>{`版本戳 ${doc.version_stamp}`}</Tag>}
          </div>

          {!hasDoc ? (
            <div style={{ color: '#999', fontSize: 13, marginTop: 8 }}>
              未登记。点「编辑」补充：功能点、关键文件、实现要点、踩坑记录、验收命令、官方升级恢复步骤。
            </div>
          ) : (
            <>
              {doc.summary && (
                <div style={{ marginTop: 8, fontSize: 13, background: '#fffbe6', border: '1px solid #ffe58f', padding: '6px 10px', borderRadius: 6 }}>
                  {doc.summary}
                </div>
              )}

              {doc.files?.length ? (
                <div style={blockStyle}>
                  <div style={labelStyle}>关键文件</div>
                  <div style={{ fontSize: 13 }}>
                    {doc.files.map((f, i) => (
                      <div key={`${f.path}-${i}`} style={{ marginBottom: 4 }}>
                        <code style={{ color: '#1d39c4' }}>{f.path}</code>
                        {f.role && <span style={{ color: '#666' }}> — {f.role}</span>}
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              {doc.points?.length ? (
                <div style={blockStyle}>
                  <div style={labelStyle}>实现要点 / 不变量</div>
                  <ul style={{ margin: 0, paddingLeft: 20, fontSize: 13 }}>
                    {doc.points.map((p, i) => <li key={i} style={{ marginBottom: 2 }}>{p}</li>)}
                  </ul>
                </div>
              ) : null}

              {doc.ideas?.length ? (
                <div style={blockStyle}>
                  <div style={labelStyle}>优化候选（未实施，先记录后评估）</div>
                  <ul style={{ margin: 0, paddingLeft: 20, fontSize: 13, color: '#595959' }}>
                    {doc.ideas.map((p, i) => <li key={i} style={{ marginBottom: 2 }}>{p}</li>)}
                  </ul>
                </div>
              ) : null}

              {doc.pitfalls?.length ? (
                <div style={blockStyle}>
                  <div style={labelStyle}>踩坑记录（避免重复犯错）</div>
                  {doc.pitfalls.map((p, i) => (
                    <div key={i} style={{ background: '#fff', border: '1px solid #f0f0f0', borderRadius: 6, padding: '8px 10px', marginBottom: 8, fontSize: 13 }}>
                      <div style={{ color: '#cf1322', fontWeight: 600 }}>症状：{p.symptom}</div>
                      {p.cause && <div style={{ color: '#555', marginTop: 2 }}>根因：{p.cause}</div>}
                      {p.fix && <div style={{ color: '#237804', marginTop: 2 }}>修复：{p.fix}</div>}
                      {p.date && <div style={{ color: '#999', marginTop: 2 }}>日期：{p.date}</div>}
                    </div>
                  ))}
                </div>
              ) : null}

              {doc.verify?.length ? (
                <div style={blockStyle}>
                  <div style={labelStyle}>验收命令</div>
                  {doc.verify.map((v, i) => (
                    <pre key={i} style={{ margin: '0 0 4px', padding: '4px 8px', background: '#1f1f1f', color: '#d9d9d9', borderRadius: 4, fontSize: 12, overflowX: 'auto' }}>{v}</pre>
                  ))}
                </div>
              ) : null}

              {doc.upstream && (
                <div style={blockStyle}>
                  <div style={labelStyle}>官方升级后如何恢复</div>
                  <div style={{ fontSize: 13, color: '#434343' }}>{doc.upstream}</div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    );
  }, []);

  return (
    <div>
      <UnifiedTable<RegisteredComponentRecord>
        storageKey="admin_component_registry"
        loading={loading}
        rowKey="id"
        dataSource={shown}
        pagination={{ pageSize: 20, showSizeChanger: true }}
        scroll={{ x: 960 }}
        expandable={{
          expandedRowRender,
          rowExpandable: () => true,
        }}
        toolbar={(
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Select
              allowClear placeholder={tf('按分类')} style={{ width: 160 }}
              value={catFilter} onChange={setCatFilter}
              options={CATEGORIES.map((c) => ({ value: c, label: c }))}
            />
            <Select
              mode="multiple" allowClear placeholder={tf('按标签检索')}
              style={{ minWidth: 220, maxWidth: 380 }}
              value={tagFilter} onChange={setTagFilter}
              maxTagCount="responsive"
              options={allTags.map((t) => ({ value: t, label: t }))}
            />
            <Checkbox checked={onlyPitfall} onChange={(e) => setOnlyPitfall(e.target.checked)}>
              只看有踩坑记录
            </Checkbox>
            <span style={{ color: '#888', fontSize: 12 }}>
              当前稳定引擎参考：{refText}
            </span>
          </div>
        )}
        actions={(
          <Space size={8}>
            <Button icon={<ReloadOutlined />} onClick={load} loading={loading}>{tf('刷新')}</Button>
            <Button icon={<AppstoreOutlined />} onClick={refreshEngine}>{tf('刷新绑定引擎')}</Button>
            <Button icon={<BugOutlined />} onClick={() => setPitfallOpen(true)}>
              {tf('问题册')}（{pitfallRows.length}）
            </Button>
            <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>{tf('新增组件')}</Button>
          </Space>
        )}
        columns={[
          { key: 'component_type', title: tf('组件类型'), width: 180, render: (_, c) => <code>{c.component_type}</code> },
          { key: 'display_name', title: tf('显示名'), width: 160, dataIndex: 'display_name' },
          { key: 'category', title: tf('分类'), width: 110, render: (_, c) => <Tag color="geekblue">{c.category}</Tag> },
          {
            key: 'tags', title: tf('标签'), width: 220,
            render: (_, c) => {
              const tags = c.tech_doc?.tags ?? [];
              if (!tags.length) return <span style={{ color: '#bbb' }}>—</span>;
              return (
                <Space size={4} wrap>
                  {tags.slice(0, 3).map((t) => <Tag key={t} color="cyan">{t}</Tag>)}
                  {tags.length > 3 ? <Tag>+{tags.length - 3}</Tag> : null}
                </Space>
              );
            },
          },
          { key: 'description', title: tf('说明'), width: 220, render: (_, c) => c.description || '—' },
          {
            key: 'is_builtin', title: tf('内置'), width: 90,
            render: (_, c) => c.is_builtin ? <Tag color="purple">{tf('内置')}</Tag> : <Tag>{tf('自定义')}</Tag>,
          },
          {
            key: 'is_active', title: tf('激活'), width: 90, align: 'center' as const,
            render: (_, c) => (
              <Switch
                size="small"
                checked={c.is_active}
                onChange={(checked) => handleToggleActive(c, checked)}
              />
            ),
          },
          {
            key: 'actions', title: tf('操作'), width: 140, fixed: 'right' as const,
            render: (_, c) => (
              <Space size={4}>
                <Button type="link" size="small" icon={<EditOutlined />} onClick={() => openEdit(c)}>
                  编辑
                </Button>
                {!c.is_builtin && (
                  <Popconfirm
                    title={`删除组件 ${c.display_name}？`}
                    description={tf('删除后使用该组件的模板可能无法渲染，且不可恢复。')}
                    onConfirm={() => handleDelete(c)}
                  >
                    <Button type="link" size="small" danger icon={<DeleteOutlined />}>{tf('删除')}</Button>
                  </Popconfirm>
                )}
              </Space>
            ),
          },
        ]}
        emptyText="暂无组件"
      />

      <Modal
        title={editingRecord ? '编辑组件' : '新增组件'}
        open={formVisible}
        onOk={handleSubmit}
        onCancel={() => setFormVisible(false)}
        confirmLoading={submitting}
        okText="保存"
        width={760}
      >
        <Form form={form} layout="vertical" style={{ marginTop: 16 }}>
          {!editingRecord && (
            <Form.Item
              name="component_type"
              label={tf('组件类型')}
              rules={[{ required: true, message: tf('请输入组件类型') }, { pattern: /^[a-z0-9-]+$/, message: tf('仅允许小写字母、数字、连字符') }]}
              tooltip={tf('唯一标识，创建后不可修改，如 hero-3d-carousel')}
            >
              <Input placeholder={tf('如 hero-3d-carousel')} />
            </Form.Item>
          )}
          <Form.Item
            name="display_name"
            label={tf('显示名称')}
            rules={[{ required: true, message: tf('请输入显示名称') }]}
          >
            <Input placeholder={tf('如 Hero 3D 轮播')} />
          </Form.Item>
          <Form.Item name="category" label={tf('分类')} rules={[{ required: true }]}>
            <Select options={CATEGORIES.map((c) => ({ value: c, label: c }))} />
          </Form.Item>
          <Form.Item name="description" label={tf('说明')}>
            <Input.TextArea rows={3} placeholder={tf('组件用途说明')} />
          </Form.Item>
          <Form.Item name="icon" label={tf('图标')}>
            <Input placeholder={tf('如 🧊 或 emoji')} />
          </Form.Item>
          <Form.Item name="is_active" label={tf('激活状态')} valuePropName="checked">
            <Switch checkedChildren="激活" unCheckedChildren="停用" />
          </Form.Item>

          <Divider orientation="left" style={{ margin: '8px 0 12px' }}>
            技术档案（实现依据 / 踩坑 / 升级恢复）
          </Divider>
          <Form.Item name="status" label={tf('档案状态（定稿 / 实验 / 待办 / 废弃）')}>
            <Select
              allowClear
              options={['定稿', '实验', '待办', '废弃'].map((v) => ({ value: v, label: v }))}
            />
          </Form.Item>
          <Form.Item
            name="tags" label={tf('标签')}
            tooltip={tf('用于列表检索与归类，如 viewer26 / LOD / 海报')}
          >
            <Select
              mode="tags" allowClear tokenSeparators={[',', '，']}
              placeholder="viewer26, LOD, 海报"
              options={allTags.map((t) => ({ value: t, label: t }))}
            />
          </Form.Item>
          <Form.Item name="summary" label={tf('功能点一句话')}>
            <Input.TextArea rows={2} placeholder="撤海报那一刻画布必须已有可见像素……" />
          </Form.Item>
          <Form.Item name="files" label={tf('关键文件（每行：路径 | 作用）')}>
            <Input.TextArea rows={3} placeholder="backend/static/supersplat-viewer26/mods/m27-wb-octree-fx.js | 揭幕闸门" />
          </Form.Item>
          <Form.Item name="points" label={tf('实现要点 / 不变量（每行一条）')}>
            <Input.TextArea rows={3} />
          </Form.Item>
          <Form.Item name="ideas" label={tf('优化候选（每行一条，可标注【高/中/低/高成本】）')}>
            <Input.TextArea rows={3} placeholder="【高】灰基改为模型均色……" />
          </Form.Item>
          <Form.Item name="pitfalls" label={tf('踩坑记录（每行：症状 | 根因 | 修复 | 日期）')}>
            <Input.TextArea rows={4} placeholder="撤海报后全黑 8s | 粗层 1 瓦片即揭 | 收敛到像素闸门 | 2026-11-19" />
          </Form.Item>
          <Form.Item name="verify" label={tf('验收命令（每行一条）')}>
            <Input.TextArea rows={2} placeholder="node scripts/_probe-lod-poster-pick.mjs --match=文莱" />
          </Form.Item>
          <Form.Item name="upstream" label={tf('官方升级后如何恢复')}>
            <Input.TextArea rows={3} placeholder="官方基线 backend/static/supersplat-viewer/index.js；升级后核对……" />
          </Form.Item>
          <Form.Item name="version_stamp" label={tf('版本戳')}>
            <Input placeholder="index.html m27 ?_cb=20261119g + VIEWER_VERSION=20261119g" />
          </Form.Item>
        </Form>
      </Modal>

      <Drawer
        title={`${tf('问题册')} · ${pitfallRows.length} ${tf('条踩坑记录')}`}
        width={760}
        open={pitfallOpen}
        onClose={() => setPitfallOpen(false)}
      >
        <Input
          allowClear
          placeholder={tf('搜索：症状 / 根因 / 修复 / 文件路径 / 组件')}
          value={pitfallQ}
          onChange={(e) => setPitfallQ(e.target.value)}
          style={{ marginBottom: 12 }}
        />
        <div style={{ color: '#999', fontSize: 12, marginBottom: 12 }}>
          {tf('共')} {pitfallRows.length} {tf('条记录，匹配')} {pitfallHit.length} {tf('条。每条都带根因与修复方式，官方升级替换后先照这里对账。')}
        </div>
        {pitfallHit.length === 0 ? (
          <div style={{ color: '#999' }}>{tf('没有匹配的记录。')}</div>
        ) : pitfallHit.map((r) => (
          <div
            key={r.key}
            style={{
              border: '1px solid #f0f0f0', borderRadius: 8, padding: '10px 12px',
              marginBottom: 10, background: '#fff',
            }}
          >
            <div style={{ color: '#cf1322', fontWeight: 600, fontSize: 13 }}>{r.symptom}</div>
            {r.cause && <div style={{ fontSize: 13, color: '#555', marginTop: 4 }}><b>根因：</b>{r.cause}</div>}
            {r.fix && <div style={{ fontSize: 13, color: '#237804', marginTop: 4 }}><b>修复：</b>{r.fix}</div>}
            <div style={{ marginTop: 6, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <Tag color="geekblue">{r.name}</Tag>
              <code style={{ fontSize: 12, color: '#1d39c4' }}>{r.type}</code>
              {r.tags.slice(0, 3).map((t) => <Tag key={t} color="cyan">{t}</Tag>)}
              {r.date && <span style={{ color: '#999', fontSize: 12 }}>{r.date}</span>}
            </div>
          </div>
        ))}
      </Drawer>
    </div>
  );
}
