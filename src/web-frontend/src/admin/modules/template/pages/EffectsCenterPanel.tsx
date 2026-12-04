/**
 * EffectsCenterPanel —— L1-L4 视觉特效中心（/admin/templates → 视觉特效）
 *
 * 职责：档案库（版本/状态/校验和）+ 编辑（复用 EffectsProfileDrawer）+ 变更审计。
 * 绑定入口：引擎版本「属性」里选择默认档案；后续菜单/模型选择器接入同一档案 key。
 * 只读写声明式档案，不包含任何引擎渲染实现。
 */
import React from 'react';
import { App as AntApp, Button, Card, Empty, Input, InputNumber, Modal, Popconfirm, Select, Space, Switch, Table, Tag, Tooltip, Typography } from 'antd';
import { EditOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { EffectsProfileDrawer } from '../components/EffectsProfileDrawer';
import { tf } from '@/i18n/dict';

const API = '/api/v1';

async function jfetch(url: string, options: RequestInit = {}) {
  let token = '';
  try { token = localStorage.getItem('access_token') || ''; } catch { /* ignore */ }
  const res = await fetch(`${API}${url}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
  });
  if (!res.ok) {
    let detail = res.statusText;
    try { detail = (await res.json()).detail || detail; } catch { /* ignore */ }
    throw new Error(`${res.status} ${detail}`);
  }
  return res.json();
}

interface ProfileRow {
  key: string;
  name: string;
  version: number;
  schema: string;
  status: string;
  checksum?: string;
  updated_at?: string;
}
interface PatternRow {
  key: string;
  label: string;
  hint?: string;
  enabled: boolean;
  sort?: number | null;
  default_params?: Record<string, unknown>;
  knobs?: unknown[];
  base?: string | null;
  is_preset?: boolean;
  lod?: boolean | null;
}
interface AuditRow {
  id: number;
  username?: string;
  action: string;
  target_id?: string;
  status?: string;
  created_at?: string;
  detail?: string;
}

export const EffectsCenterPanel: React.FC = () => {
  const { message } = AntApp.useApp();
  const [items, setItems] = React.useState<ProfileRow[]>([]);
  const [audits, setAudits] = React.useState<AuditRow[]>([]);
  const [patterns, setPatterns] = React.useState<PatternRow[]>([]);
  const [patEdit, setPatEdit] = React.useState<PatternRow | null>(null);
  const [patJson, setPatJson] = React.useState('');
  const [patSaving, setPatSaving] = React.useState(false);
  const [preOpen, setPreOpen] = React.useState(false);
  const [preLabel, setPreLabel] = React.useState('');
  const [preKey, setPreKey] = React.useState('');
  const [preBase, setPreBase] = React.useState('');
  const [preJson, setPreJson] = React.useState('{}');
  const [preSort, setPreSort] = React.useState<number | null>(null);
  const [preSaving, setPreSaving] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [drawerKey, setDrawerKey] = React.useState<string | null>(null);
  const [newOpen, setNewOpen] = React.useState(false);
  const [newKey, setNewKey] = React.useState('');
  const [newName, setNewName] = React.useState('');
  const [creating, setCreating] = React.useState(false);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const d = await jfetch('/system/effects/profiles');
      setItems(d?.items || []);
      const pat = await jfetch('/system/effects/patterns').catch(() => ({ items: [] }));
      setPatterns(pat?.items || []);
      const [a1, a2] = await Promise.all([
        jfetch('/audit-logs/recent?target_type=effect_profile&limit=20').catch(() => []),
        jfetch('/audit-logs/recent?target_type=effect_pattern&limit=20').catch(() => []),
      ]);
      const arr = [...(Array.isArray(a1) ? a1 : (a1?.items || [])), ...(Array.isArray(a2) ? a2 : (a2?.items || []))];
      arr.sort((x: any, y: any) => String(y.created_at || '').localeCompare(String(x.created_at || '')));
      setAudits(arr.slice(0, 20));
    } catch (e: any) {
      message.error(String(e?.message || e));
    } finally { setLoading(false); }
  }, [message]);

  React.useEffect(() => { void load(); }, [load]);

  const createFromDefault = async () => {
    const key = newKey.trim();
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(key)) {
      message.warning(tf('key 只能包含字母/数字/_/-，且不超过 64 字符'));
      return;
    }
    setCreating(true);
    try {
      const base = await jfetch('/system/effects/profiles/default');
      const payload = { ...(base?.payload || {}), id: `${key}@1` };
      await jfetch(`/system/effects/profiles/${encodeURIComponent(key)}`, {
        method: 'PUT',
        body: JSON.stringify({ name: newName.trim() || key, payload }),
      });
      message.success(tf('已从内置默认克隆并发布'));
      setNewOpen(false); setNewKey(''); setNewName('');
      await load();
      setDrawerKey(key);
    } catch (e: any) {
      message.error(String(e?.message || e));
    } finally { setCreating(false); }
  };

  const savePattern = async (key: string, patch: Record<string, unknown>) => {
    try {
      await jfetch(`/system/effects/patterns/${encodeURIComponent(key)}`, {
        method: 'PUT', body: JSON.stringify(patch),
      });
      const pat = await jfetch('/system/effects/patterns').catch(() => ({ items: [] }));
      setPatterns(pat?.items || []);
      message.success(tf('图案覆盖已保存（下次打开模型生效）'));
    } catch (e: any) { message.error(String(e?.message || e)); }
  };
  const openPreset = () => {
    const base = patterns.find((x) => !x.base);
    setPreLabel('');
    setPreKey('preset:');
    setPreBase(base?.key || '');
    setPreSort(null);
    const dflt: Record<string, number> = {};
    ((base?.knobs || []) as any[]).forEach((k) => { if (k && k.k && typeof k.dflt === 'number') dflt[k.k] = k.dflt; });
    setPreJson(JSON.stringify(dflt, null, 2));
    setPreOpen(true);
  };
  const pickBase = (key: string) => {
    setPreBase(key);
    const b = patterns.find((x) => x.key === key);
    const dflt: Record<string, number> = {};
    ((b?.knobs || []) as any[]).forEach((k) => { if (k && k.k && typeof k.dflt === 'number') dflt[k.k] = k.dflt; });
    setPreJson(JSON.stringify(dflt, null, 2));
  };
  const createPreset = async () => {
    const key = preKey.trim();
    if (!/^[A-Za-z0-9_:-]{1,64}$/.test(key)) { message.warning(tf('key 只能包含字母/数字/_/-/:，且不超过 64 字符')); return; }
    if (!preBase) { message.warning(tf('请选择基准算法')); return; }
    let params: Record<string, unknown>;
    try { params = JSON.parse(preJson || '{}'); } catch { message.error(tf('JSON 格式不合法')); return; }
    setPreSaving(true);
    try {
      await jfetch('/system/effects/patterns/presets', {
        method: 'POST',
        body: JSON.stringify({ key, label: preLabel.trim() || key, base: preBase, default_params: params, enabled: true, sort: preSort }),
      });
      message.success(tf('预设已创建（打开模型即出现在图案面板）'));
      setPreOpen(false);
      await load();
    } catch (e: any) { message.error(String(e?.message || e)); } finally { setPreSaving(false); }
  };
  const deletePreset = async (key: string) => {
    try {
      await jfetch(`/system/effects/patterns/presets/${encodeURIComponent(key)}`, { method: 'DELETE' });
      message.success(tf('预设已删除'));
      await load();
    } catch (e: any) { message.error(String(e?.message || e)); }
  };
  const openPatParams = (r: PatternRow) => { setPatEdit(r); setPatJson(JSON.stringify(r.default_params || {}, null, 2)); };
  const savePatParams = async () => {
    let obj: Record<string, unknown>;
    try { obj = JSON.parse(patJson || '{}'); } catch { message.error(tf('JSON 格式不合法')); return; }
    if (!patEdit) return;
    setPatSaving(true);
    try { await savePattern(patEdit.key, { default_params: obj }); setPatEdit(null); } finally { setPatSaving(false); }
  };

  const patternCols = [
    { title: 'key', dataIndex: 'key', width: 170, render: (v: string) => <Typography.Text code>{v}</Typography.Text> },
    {
      title: tf('类型'), dataIndex: 'is_preset', width: 76,
      render: (v: boolean) => (v ? <Tag color="purple">{tf('预设')}</Tag> : <Tag>{tf('内置')}</Tag>),
    },
    { title: tf('基准'), dataIndex: 'base', width: 90, render: (v?: string | null) => (v ? <Typography.Text code>{v}</Typography.Text> : '—') },
    {
      title: 'LOD', dataIndex: 'lod', width: 70,
      render: (v?: boolean | null) => (v === true ? <Tag color="green">✓</Tag> : v === false ? <Tag>{tf('降级')}</Tag> : '—'),
    },
    { title: tf('名称'), dataIndex: 'label', ellipsis: true },
    {
      title: tf('启用'), dataIndex: 'enabled', width: 80,
      render: (v: boolean, r: PatternRow) => (
        <Switch size="small" checked={!!v} onChange={(nv) => void savePattern(r.key, { enabled: nv })} />
      ),
    },
    {
      title: tf('排序'), dataIndex: 'sort', width: 100,
      render: (v: number | null, r: PatternRow) => (
        <InputNumber size="small" style={{ width: 80 }} value={typeof v === 'number' ? v : undefined}
          placeholder="—" onChange={(nv) => void savePattern(r.key, { sort: nv })} />
      ),
    },
    {
      title: tf('默认参数'), width: 110,
      render: (_: unknown, r: PatternRow) => (
        <Button size="small" onClick={() => openPatParams(r)}>
          {Object.keys(r.default_params || {}).length ? `${Object.keys(r.default_params || {}).length} 项` : tf('编辑')}
        </Button>
      ),
    },
    { title: tf('旋钮'), width: 70, render: (_: unknown, r: PatternRow) => (r.knobs || []).length },
    {
      title: tf('操作'), width: 90,
      render: (_: unknown, r: PatternRow) => (r.base ? (
        <Popconfirm title={tf('删除该预设？')} onConfirm={() => void deletePreset(r.key)} okText={tf('删除')} cancelText={tf('取消')}>
          <Button size="small" danger>{tf('删除')}</Button>
        </Popconfirm>
      ) : '—'),
    },
  ];

  const profileCols = [
    { title: 'key', dataIndex: 'key', width: 140, render: (v: string) => <Typography.Text code>{v}</Typography.Text> },
    { title: tf('名称'), dataIndex: 'name', ellipsis: true },
    { title: tf('版本'), dataIndex: 'version', width: 70 },
    {
      title: tf('状态'), dataIndex: 'status', width: 90,
      render: (v: string) => <Tag color={v === 'published' ? 'green' : v === 'draft' ? 'blue' : 'default'}>{v}</Tag>,
    },
    {
      title: tf('更新时间'), dataIndex: 'updated_at', width: 150,
      render: (v?: string) => (v ? dayjs(v).format('MM-DD HH:mm') : '—'),
    },
    {
      title: tf('校验和'), dataIndex: 'checksum', width: 110,
      render: (v?: string) => v ? <Tooltip title={v}><Typography.Text type="secondary" style={{ fontSize: 11 }}>{v.slice(0, 8)}</Typography.Text></Tooltip> : '—',
    },
    {
      title: tf('操作'), width: 90,
      render: (_: unknown, r: ProfileRow) => (
        <Button size="small" icon={<EditOutlined />} onClick={() => setDrawerKey(r.key)}>{tf('编辑')}</Button>
      ),
    },
  ];

  const auditCols = [
    { title: tf('时间'), dataIndex: 'created_at', width: 150, render: (v?: string) => (v ? dayjs(v).format('MM-DD HH:mm:ss') : '—') },
    { title: tf('操作人'), dataIndex: 'username', width: 100, render: (v?: string) => v || '—' },
    { title: tf('动作'), dataIndex: 'action', width: 80 },
    { title: 'key', dataIndex: 'target_id', width: 130 },
    { title: tf('状态'), dataIndex: 'status', width: 90 },
    { title: tf('详情'), dataIndex: 'detail', ellipsis: true },
  ];

  return (
    <Space direction="vertical" style={{ width: '100%' }} size="middle">
      <Card
        size="small"
        title={tf('L1-L4 特效档案')}
        extra={(
          <Space>
            <Button size="small" icon={<ReloadOutlined />} onClick={() => void load()}>{tf('刷新')}</Button>
            <Button size="small" type="primary" icon={<PlusOutlined />} onClick={() => setNewOpen(true)}>{tf('新建（克隆默认）')}</Button>
          </Space>
        )}
      >
        <div style={{ fontSize: 12, color: '#888', marginBottom: 8 }}>
          {tf('绑定入口：引擎版本 → 属性 → L1-L4 视觉特效（该引擎默认档案）；菜单/模型选择器接入同一 key。解析顺序：模型 > 菜单 > 引擎 > 内置。')}
        </div>
        <Table
          size="small"
          rowKey="key"
          loading={loading}
          dataSource={items}
          columns={profileCols as any}
          pagination={false}
          locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无档案" /> }}
        />
      </Card>

      <Card
        size="small"
        title={tf('图案目录与覆盖（viewer 上报；后台启停/排序/默认参数/预设扩展）')}
        extra={(
          <Space>
            <Button size="small" icon={<ReloadOutlined />} onClick={() => void load()}>{tf('刷新')}</Button>
            <Button size="small" type="primary" icon={<PlusOutlined />} onClick={openPreset}>{tf('新建预设')}</Button>
          </Space>
        )}
      >
        <div style={{ fontSize: 12, color: '#888', marginBottom: 8 }}>
          {tf('目录由 viewer 自动上报（打开任意模型即同步）。后台可停用/排序/改默认参数；「新建预设」= 选基准算法 + 参数合成新卡片，不改引擎代码即可扩展。')}
        </div>
        <Table
          size="small"
          rowKey="key"
          dataSource={patterns}
          columns={patternCols as any}
          pagination={false}
          locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={tf('尚未上报：打开任意模型后自动出现')} /> }}
        />
      </Card>

      <Card size="small" title={tf('变更审计（最近 20 条）')}>
        <Table
          size="small"
          rowKey="id"
          dataSource={audits}
          columns={auditCols as any}
          pagination={false}
          locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无审计记录" /> }}
        />
      </Card>

      <Modal
        title={tf('新建特效档案（克隆内置默认）')}
        open={newOpen}
        onOk={createFromDefault}
        confirmLoading={creating}
        onCancel={() => setNewOpen(false)}
        okText={tf('创建并编辑')}
        cancelText={tf('取消')}
      >
        <Space direction="vertical" style={{ width: '100%' }}>
          <div>
            <div style={{ fontSize: 12, color: '#888', marginBottom: 4 }}>key（英文/数字/_/-）</div>
            <Input value={newKey} onChange={(e) => setNewKey(e.target.value)} placeholder="例如 gym-dark / night-v2" />
          </div>
          <div>
            <div style={{ fontSize: 12, color: '#888', marginBottom: 4 }}>{tf('名称')}</div>
            <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder={tf('例如 夜间展馆')} />
          </div>
        </Space>
      </Modal>

      <Modal
        title={tf('新建图案预设（基准算法 + 参数）')}
        open={preOpen}
        onOk={createPreset}
        confirmLoading={preSaving}
        onCancel={() => setPreOpen(false)}
        okText={tf('创建')}
        cancelText={tf('取消')}
        width={560}
      >
        <Space direction="vertical" style={{ width: '100%' }}>
          <div>
            <div style={{ fontSize: 12, color: '#888', marginBottom: 4 }}>{tf('名称（面板显示的卡片名）')}</div>
            <Input value={preLabel} onChange={(e) => setPreLabel(e.target.value)} placeholder="例如 Cherry ripple" />
          </div>
          <div>
            <div style={{ fontSize: 12, color: '#888', marginBottom: 4 }}>key（建议 preset:xxx）</div>
            <Input value={preKey} onChange={(e) => setPreKey(e.target.value)} placeholder="preset:cherry_ring" />
          </div>
          <div>
            <div style={{ fontSize: 12, color: '#888', marginBottom: 4 }}>{tf('基准算法（内置）')}</div>
            <Select
              style={{ width: '100%' }}
              value={preBase || undefined}
              onChange={(v) => pickBase(v)}
              options={patterns.filter((x) => !x.base).map((x) => ({ value: x.key, label: `${x.label || x.key}（${x.key}）` }))}
            />
          </div>
          <div>
            <div style={{ fontSize: 12, color: '#888', marginBottom: 4 }}>{tf('参数（JSON，键=旋钮名）')}</div>
            <Input.TextArea rows={6} value={preJson} onChange={(e) => setPreJson(e.target.value)} />
          </div>
          <div>
            <div style={{ fontSize: 12, color: '#888', marginBottom: 4 }}>{tf('排序（数字小的靠前，留空=末尾）')}</div>
            <InputNumber style={{ width: 140 }} value={preSort ?? undefined} onChange={(v) => setPreSort(typeof v === 'number' ? v : null)} />
          </div>
        </Space>
      </Modal>

      <Modal
        title={`${tf('图案默认参数')} · ${patEdit?.key || ''}`}
        open={!!patEdit}
        onOk={savePatParams}
        confirmLoading={patSaving}
        onCancel={() => setPatEdit(null)}
        okText={tf('保存')}
        cancelText={tf('取消')}
        width={560}
      >
        <div style={{ fontSize: 12, color: '#888', marginBottom: 6 }}>
          {tf('JSON：仅覆盖该图案旋钮的默认值（键名见“旋钮”提取规格）；保存后下次打开模型生效。')}
        </div>
        <Input.TextArea rows={8} value={patJson} onChange={(e) => setPatJson(e.target.value)} />
      </Modal>

      <EffectsProfileDrawer
        open={!!drawerKey}
        profileKey={drawerKey || 'default'}
        onClose={() => setDrawerKey(null)}
        onSaved={() => void load()}
      />
    </Space>
  );
};

export default EffectsCenterPanel;
