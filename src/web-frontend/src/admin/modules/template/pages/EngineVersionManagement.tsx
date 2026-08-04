/**
 * 阶段 5-①：渲染引擎版本管理
 * --------------------------------------------------------------------------
 * 对应方案《OK渲染引擎插件化与后台版本控制-可行性技术方案》§3.11 资产中心「引擎版本」页签。
 *
 * 能力：
 *  1. 列出所有引擎版本（按 engine_kind / status 过滤）
 *  2. 注册新引擎版本（POST /api/v1/render-engines）
 *  3. 状态机：beta → stable → disabled / archived（PUT /api/v1/render-engines/:id）
 *  4. 一键设「全局稳定版」：将某版本置为 stable 且 priority 最高（同类 kind 中最低）
 *  5. 一键回滚：将当前 stable 降级为 beta，仅记录，不删历史
 *  6. 下线版本（DELETE /api/v1/render-engines/:id）
 *  7. 每次写操作后 invalidateEngineCache()，使前端 resolveViewer 缓存立即失效（§3.8.2 验收点）
 *
 * 复用 NavMenuManagement 的 apiFetch（原生 fetch，避免 axios camelCase 转换打乱后端字段）。
 */
import React, { useState, useEffect, useCallback } from 'react';
import {
  Button, Space, Tag, Input, Select, InputNumber, message, Modal, Popconfirm, Tooltip,
} from 'antd';
import {
  PlusOutlined, ReloadOutlined, EditOutlined, DeleteOutlined,
  StarOutlined, RollbackOutlined, HistoryOutlined,
} from '@ant-design/icons';
import { invalidateEngineCache } from '@/core/template/resolveViewer';

const API_BASE = '/api/v1';

async function apiFetch(url: string, options: RequestInit = {}) {
  const fullUrl = `${API_BASE}${url}`;
  const res = await fetch(fullUrl, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  if (!res.ok) {
    let detail = res.statusText;
    try { detail = (await res.json()).detail || detail; } catch { /* ignore */ }
    throw new Error(`${res.status} ${detail}`);
  }
  return res.json();
}

interface RenderEngineRecord {
  id: string;
  engine_key: string;
  version: string;
  engine_kind: string;
  viewer_path: string;
  status: string;
  priority: number;
  gpu_tier?: string;
  max_file_size?: number;
  checksum?: string;
  created_at?: string;
}

const STATUS_COLOR: Record<string, string> = {
  stable: 'green',
  beta: 'blue',
  disabled: 'default',
  archived: 'red',
};

// ⚠ 关键：engine_key（引擎产品名，如 viewer26/unity）与 engine_kind（渲染技术栈，如 iframe/spark）
//    是两个不同维度，必须分开。engine_kind 的枚举必须与后端 VALID_ENGINE_KIND 完全一致，
//    否则 POST 会被后端 _check_kind 拒绝（422）。此前误将两者混用同一组 viewer26/... 值，已修正。
const ENGINE_KEYS = ['viewer26', 'viewer27', 'sog', 'splat', 'webgl', 'unity'];
// 与后端 app/api/v1/render_engines.py 的 VALID_ENGINE_KIND 保持一致（6 个技术栈）
const ENGINE_KINDS = ['iframe', 'spark', 'threepipe', 'aholo', 'mkkellogg', 'playcanvas'];
const VALID_STATUS = ['stable', 'beta', 'disabled', 'archived'];

export default function EngineVersionManagement() {
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<RenderEngineRecord[]>([]);
  const [kindFilter, setKindFilter] = useState<string | undefined>(undefined);
  const [statusFilter, setStatusFilter] = useState<string | undefined>(undefined);

  const [editOpen, setEditOpen] = useState(false);
  const [editing, setEditing] = useState<RenderEngineRecord | null>(null);
  const [form, setForm] = useState<Record<string, any>>({});

  // 阶段 6：配置快照 / 一键回滚
  const [snapOpen, setSnapOpen] = useState(false);
  const [snapshots, setSnapshots] = useState<any[]>([]);
  const [snapLoading, setSnapLoading] = useState(false);
  const [restoring, setRestoring] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (kindFilter) params.set('engine_kind', kindFilter);
      if (statusFilter) params.set('status', statusFilter);
      const json = await apiFetch(`/render-engines?${params.toString()}`);
      setData((json.data as RenderEngineRecord[]) || []);
    } catch (e: any) {
      message.error(`加载引擎版本失败：${e.message}`);
    } finally {
      setLoading(false);
    }
  }, [kindFilter, statusFilter]);

  useEffect(() => { load(); }, [load]);

  // 写操作后统一：刷新 + 失效缓存（满足 §3.8.2「后台操作立即全站生效」）
  const afterWrite = useCallback(async (okMsg: string) => {
    invalidateEngineCache();
    message.success(okMsg);
    await load();
  }, [load]);

  const openCreate = () => {
    setEditing(null);
    setForm({
      engine_key: 'viewer26', engine_kind: 'iframe', version: '', viewer_path: '/viewers/viewer26/index.html',
      status: 'beta', priority: 100, gpu_tier: 'high', max_file_size: 157286400,
    });
    setEditOpen(true);
  };

  const openEdit = (row: RenderEngineRecord) => {
    setEditing(row);
    setForm({
      engine_key: row.engine_key, version: row.version, engine_kind: row.engine_kind,
      viewer_path: row.viewer_path, status: row.status, priority: row.priority,
      gpu_tier: row.gpu_tier || 'high', max_file_size: row.max_file_size || 157286400,
    });
    setEditOpen(true);
  };

  const submitForm = async () => {
    if (!form.engine_key || !form.version || !form.viewer_path) {
      message.warning('engine_key / version / viewer_path 为必填');
      return;
    }
    try {
      if (editing) {
        await apiFetch(`/render-engines/${editing.id}`, {
          method: 'PUT', body: JSON.stringify({
            status: form.status, priority: Number(form.priority),
            viewer_path: form.viewer_path, gpu_tier: form.gpu_tier,
            max_file_size: Number(form.max_file_size),
          }),
        });
        await afterWrite('引擎版本已更新');
      } else {
        await apiFetch(`/render-engines`, {
          method: 'POST', body: JSON.stringify({
            engine_key: form.engine_key, version: form.version, engine_kind: form.engine_kind,
            viewer_path: form.viewer_path, status: form.status, priority: Number(form.priority),
            gpu_tier: form.gpu_tier, max_file_size: Number(form.max_file_size),
          }),
        });
        await afterWrite('引擎版本已注册');
      }
      setEditOpen(false);
    } catch (e: any) {
      message.error(`保存失败：${e.message}`);
    }
  };

  // 一键设稳定版：同类 kind 中置为 stable 且 priority 取最小（最高优先）
  const promoteStable = async (row: RenderEngineRecord) => {
    try {
      await apiFetch(`/render-engines/${row.id}`, {
        method: 'PUT', body: JSON.stringify({ status: 'stable', priority: 0 }),
      });
      await afterWrite(`「${row.engine_key}@${row.version}」已设为全局稳定版`);
    } catch (e: any) {
      message.error(`晋升失败：${e.message}`);
    }
  };

  // 一键回滚：当前 stable 降级为 beta（保留历史，不删）
  const rollback = async (row: RenderEngineRecord) => {
    try {
      await apiFetch(`/render-engines/${row.id}`, {
        method: 'PUT', body: JSON.stringify({ status: 'beta', priority: 100 }),
      });
      await afterWrite(`「${row.engine_key}@${row.version}」已回滚至 beta`);
    } catch (e: any) {
      message.error(`回滚失败：${e.message}`);
    }
  };

  const remove = async (row: RenderEngineRecord) => {
    try {
      await apiFetch(`/render-engines/${row.id}`, { method: 'DELETE' });
      await afterWrite(`「${row.engine_key}@${row.version}」已下线`);
    } catch (e: any) {
      message.error(`下线失败：${e.message}`);
    }
  };

  // 阶段 6：打开配置快照面板并加载列表
  const openSnapshots = async () => {
    setSnapOpen(true);
    setSnapLoading(true);
    try {
      const json = await apiFetch(`/render-snapshots`);
      setSnapshots((json.data as any[]) || []);
    } catch (e: any) {
      message.error(`加载快照失败：${e.message}`);
    } finally {
      setSnapLoading(false);
    }
  };

  // 阶段 6：一键回滚到指定快照（恢复 render_engines + render_strategy）
  const restoreSnapshot = async (id: string, createdAt: string) => {
    setRestoring(id);
    try {
      await apiFetch(`/render-snapshots/${id}/restore`, { method: 'POST' });
      invalidateEngineCache();
      message.success(`已回滚到快照 ${createdAt}`);
      setSnapOpen(false);
      await load();
    } catch (e: any) {
      message.error(`回滚失败：${e.message}`);
    } finally {
      setRestoring(null);
    }
  };

  const setField = (k: string, v: any) => setForm((f) => ({ ...f, [k]: v }));

  return (
    <div>
      <div style={{ marginBottom: 16, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <Select
          allowClear placeholder="按技术栈(engine_kind)" style={{ width: 180 }}
          value={kindFilter} onChange={setKindFilter}
          options={ENGINE_KINDS.map((k) => ({ value: k, label: k }))}
        />
        <Select
          allowClear placeholder="按状态" style={{ width: 140 }}
          value={statusFilter} onChange={setStatusFilter}
          options={VALID_STATUS.map((s) => ({ value: s, label: s }))}
        />
        <Button icon={<ReloadOutlined />} onClick={load} loading={loading}>刷新</Button>
        <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>注册引擎版本</Button>
        <Button icon={<HistoryOutlined />} onClick={openSnapshots}>配置快照 / 一键回滚</Button>
      </div>

      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
        <thead>
          <tr style={{ textAlign: 'left', background: '#fafafa' }}>
            <th style={th}>引擎Key</th><th style={th}>版本</th><th style={th}>类型</th>
            <th style={th}>viewer路径</th><th style={th}>状态</th><th style={th}>优先级</th>
            <th style={th}>操作</th>
          </tr>
        </thead>
        <tbody>
          {data.map((row) => (
            <tr key={row.id} style={{ borderBottom: '1px solid #f0f0f0' }}>
              <td style={td}>{row.engine_key}</td>
              <td style={td}>{row.version}</td>
              <td style={td}><Tag>{row.engine_kind}</Tag></td>
              <td style={td}><code style={{ fontSize: 12 }}>{row.viewer_path}</code></td>
              <td style={td}><Tag color={STATUS_COLOR[row.status] || 'default'}>{row.status}</Tag></td>
              <td style={td}>{row.priority}</td>
              <td style={td}>
                <Space size={4}>
                  <Tooltip title="设为全局稳定版"><Button size="small" icon={<StarOutlined />} onClick={() => promoteStable(row)} disabled={row.status === 'stable'} /></Tooltip>
                  <Tooltip title="回滚至 beta"><Button size="small" icon={<RollbackOutlined />} onClick={() => rollback(row)} disabled={row.status !== 'stable'} /></Tooltip>
                  <Button size="small" icon={<EditOutlined />} onClick={() => openEdit(row)} />
                  <Popconfirm title="确认下线该引擎版本？" onConfirm={() => remove(row)}>
                    <Button size="small" danger icon={<DeleteOutlined />} />
                  </Popconfirm>
                </Space>
              </td>
            </tr>
          ))}
          {data.length === 0 && !loading && (
            <tr><td colSpan={7} style={{ ...td, textAlign: 'center', color: '#999' }}>暂无引擎版本</td></tr>
          )}
        </tbody>
      </table>

      <Modal
        title={editing ? `编辑引擎版本 ${editing.engine_key}@${editing.version}` : '注册新引擎版本'}
        open={editOpen} onOk={submitForm} onCancel={() => setEditOpen(false)}
        okText="保存" cancelText="取消" destroyOnClose
      >
        <Space direction="vertical" style={{ width: '100%' }} size="middle">
          <div><label>引擎产品名(engine_key)</label><Input value={form.engine_key} disabled={!!editing} onChange={(e) => setField('engine_key', e.target.value)} placeholder="如 viewer27" /></div>
          <div><label>版本</label><Input value={form.version} disabled={!!editing} onChange={(e) => setField('version', e.target.value)} placeholder="如 1.0.0" /></div>
          <div><label>技术栈(engine_kind)</label>
            <Select style={{ width: '100%' }} value={form.engine_kind} disabled={!!editing}
              onChange={(v) => setField('engine_kind', v)} options={ENGINE_KINDS.map((k) => ({ value: k, label: k }))} />
          </div>
          <div><label>viewer路径</label><Input value={form.viewer_path} onChange={(e) => setField('viewer_path', e.target.value)} placeholder="/viewers/xxx/index.html" /></div>
          <div><label>状态</label>
            <Select style={{ width: '100%' }} value={form.status} onChange={(v) => setField('status', v)}
              options={VALID_STATUS.map((s) => ({ value: s, label: s }))} />
          </div>
          <div style={{ display: 'flex', gap: 16 }}>
            <div style={{ flex: 1 }}><label>优先级</label><InputNumber style={{ width: '100%' }} min={0} value={form.priority} onChange={(v) => setField('priority', v)} /></div>
            <div style={{ flex: 1 }}><label>GPU档位</label>
              <Select style={{ width: '100%' }} value={form.gpu_tier} onChange={(v) => setField('gpu_tier', v)}
                options={['high', 'mid', 'low'].map((t) => ({ value: t, label: t }))} />
            </div>
          </div>
        </Space>
      </Modal>

      <Modal
        title="配置快照 / 一键回滚"
        open={snapOpen} onCancel={() => setSnapOpen(false)}
        footer={null} width={680} destroyOnClose
      >
        <p style={{ color: '#888', marginTop: 0 }}>
          每次「注册 / 更新 / 下线引擎版本」或「创建策略」都会自动记录快照。
          选择一个历史快照即可将渲染配置（引擎版本 + 策略）整体回滚，官网刷新后立即生效。
        </p>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead>
            <tr style={{ textAlign: 'left', background: '#fafafa' }}>
              <th style={th}>快照时间</th><th style={th}>触发原因</th>
              <th style={th}>引擎/策略</th><th style={th}>操作</th>
            </tr>
          </thead>
          <tbody>
            {snapshots.map((s) => {
              const eng = (s.snapshot?.engines || []).length;
              const strat = (s.snapshot?.strategies || []).length;
              return (
                <tr key={s.id} style={{ borderBottom: '1px solid #f0f0f0' }}>
                  <td style={td}>{s.created_at ? new Date(s.created_at).toLocaleString() : '-'}</td>
                  <td style={td}>{s.reason || '-'}</td>
                  <td style={td}>{eng} 引擎 / {strat} 策略</td>
                  <td style={td}>
                    <Popconfirm
                      title="确认回滚到该快照？当前渲染配置将被覆盖。"
                      onConfirm={() => restoreSnapshot(s.id, s.created_at)}
                    >
                      <Button size="small" icon={<RollbackOutlined />} loading={restoring === s.id}>回滚</Button>
                    </Popconfirm>
                  </td>
                </tr>
              );
            })}
            {snapshots.length === 0 && !snapLoading && (
              <tr><td colSpan={4} style={{ ...td, textAlign: 'center', color: '#999' }}>暂无快照记录</td></tr>
            )}
          </tbody>
        </table>
        {snapLoading && <div style={{ textAlign: 'center', padding: 12, color: '#999' }}>加载中…</div>}
      </Modal>
    </div>
  );
}

const th: React.CSSProperties = { padding: '8px 12px', fontWeight: 600, borderBottom: '2px solid #e8e8e8' };
const td: React.CSSProperties = { padding: '8px 12px' };
