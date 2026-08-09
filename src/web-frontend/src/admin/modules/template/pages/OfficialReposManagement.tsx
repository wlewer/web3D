/**
 * OfficialReposManagement - PlayCanvas 官方开源套件同步清单（备份说明）
 *
 * 引擎中心「官方套件」页签：记录每个官方仓库的本地路径 / 实际版本 / commit / 同步日期 / 状态。
 * 数据源：GET/POST/PUT/DELETE /api/v1/official-repos（保持 snake_case，与 rendered 海报页一致）。
 *
 * 用于实验界面后续选用官方最新版时参考。
 */
import React, { useState, useEffect, useCallback } from 'react';
import { Button, Input, Select, Modal, Alert, Popconfirm, Space, Tag } from 'antd';
import { message } from '@/shared/message';
import { ReloadOutlined, PlusOutlined } from '@ant-design/icons';
// 与 EngineVersionManagement.tsx 同源的 apiFetch（原生 fetch 保持 snake_case）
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

const REPO_STATUS_COLOR: Record<string, string> = {
  synced: 'green',
  outdated: 'orange',
  untracked: 'default',
};

interface OfficialRepo {
  id: string;
  repo_key: string;
  display_name: string;
  upstream?: string;
  repo_type?: string;
  local_path?: string;
  version?: string;
  commit?: string;
  branch?: string;
  synced_at?: string;
  status?: string;
  note?: string;
  created_at?: string;
}

const th: React.CSSProperties = { padding: '8px 12px', fontWeight: 600, borderBottom: '2px solid #e8e8e8' };
const td: React.CSSProperties = { padding: '8px 12px' };

export default function OfficialReposManagement() {
  const [repos, setRepos] = useState<OfficialRepo[]>([]);
  const [loading, setLoading] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editing, setEditing] = useState<OfficialRepo | null>(null);
  const [form, setForm] = useState<Record<string, any>>({});

  const loadRepos = useCallback(async () => {
    setLoading(true);
    try {
      const json = await apiFetch('/official-repos');
      setRepos((json.data as OfficialRepo[]) || []);
    } catch (e: any) {
      message.error(`加载官方套件失败: ${e.message || e}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadRepos(); }, [loadRepos]);

  const setField = (k: string, v: any) => setForm((f) => ({ ...f, [k]: v }));

  const openCreate = () => {
    setEditing(null);
    setForm({
      repo_key: '', display_name: '', upstream: '', repo_type: 'toolkit', local_path: '',
      version: '', commit: '', status: 'synced', note: '',
    });
    setEditOpen(true);
  };
  const openEdit = (r: OfficialRepo) => {
    setEditing(r);
    setForm({ ...r });
    setEditOpen(true);
  };
  const submit = async () => {
    if (!form.repo_key || !form.display_name) {
      message.warning('repo_key 和 display_name 必填');
      return;
    }
    try {
      if (editing) {
        await apiFetch(`/official-repos/${editing.id}`, { method: 'PUT', body: JSON.stringify(form) });
        message.success('已更新');
      } else {
        await apiFetch('/official-repos', { method: 'POST', body: JSON.stringify(form) });
        message.success('已新增');
      }
      setEditOpen(false);
      loadRepos();
    } catch (e: any) {
      message.error(`保存失败: ${e.message || e}`);
    }
  };
  const removeRepo = async (r: OfficialRepo) => {
    try {
      await apiFetch(`/official-repos/${r.id}`, { method: 'DELETE' });
      message.success('已删除');
      loadRepos();
    } catch (e: any) {
      message.error(`删除失败: ${e.message || e}`);
    }
  };

  return (
    <div>
      <div style={{ marginBottom: 16, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <Alert
          type="info"
          showIcon
          style={{ flex: '1 1 100%' }}
          message="PlayCanvas 官方开源套件同步清单（备份说明）— 记录本地 vendors/ 与 src/ 中各官方仓库的实际同步版本，供后续实验界面选用官方最新版。"
        />
        <Button icon={<ReloadOutlined />} onClick={loadRepos} loading={loading}>刷新</Button>
        <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>新增官方套件</Button>
      </div>

      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
        <thead>
          <tr style={{ textAlign: 'left', background: '#fafafa' }}>
            <th style={th}>套件</th><th style={th}>repo_key</th><th style={th}>类型</th><th style={th}>本地路径</th>
            <th style={th}>版本</th><th style={th}>commit</th><th style={th}>同步日期</th><th style={th}>状态</th>
            <th style={th}>备注</th><th style={th}>操作</th>
          </tr>
        </thead>
        <tbody>
          {repos.map((r) => (
            <tr key={r.id} style={{ borderBottom: '1px solid #f0f0f0' }}>
              <td style={td}>
                <div style={{ fontWeight: 600 }}>{r.display_name}</div>
                {r.created_at && <div style={{ fontSize: 11, color: '#999' }}>创建: {r.created_at}</div>}
              </td>
              <td style={td}><Tag>{r.repo_key}</Tag></td>
              <td style={td}><Tag color="blue">{r.repo_type || '-'}</Tag></td>
              <td style={td}><code style={{ fontSize: 11 }}>{r.local_path || '-'}</code></td>
              <td style={td}><b>{r.version || '-'}</b></td>
              <td style={td}><code style={{ fontSize: 11 }}>{r.commit ? r.commit.slice(0, 8) : '-'}</code></td>
              <td style={td}>{r.synced_at ? r.synced_at.slice(0, 10) : '-'}</td>
              <td style={td}>
                <Tag color={REPO_STATUS_COLOR[r.status || ''] || 'default'}>{r.status || 'untracked'}</Tag>
              </td>
              <td style={td}>
                <div style={{ fontSize: 12, color: '#666', maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.note}>
                  {r.note || '-'}
                </div>
              </td>
              <td style={td}>
                <Space size={4}>
                  <Button size="small" onClick={() => openEdit(r)}>编辑</Button>
                  <Popconfirm title="确定删除该同步记录？" onConfirm={() => removeRepo(r)}>
                    <Button size="small" danger>删除</Button>
                  </Popconfirm>
                </Space>
              </td>
            </tr>
          ))}
          {repos.length === 0 && !loading && (
            <tr><td colSpan={10} style={{ ...td, textAlign: 'center', color: '#999' }}>暂无官方套件记录</td></tr>
          )}
        </tbody>
      </table>

      <Modal
        title={editing ? `编辑官方套件 ${editing.repo_key}` : '新增官方套件'}
        open={editOpen} onOk={submit} onCancel={() => setEditOpen(false)}
        okText="保存" cancelText="取消" destroyOnHidden width={560}
      >
        <Space direction="vertical" style={{ width: '100%' }} size="small">
          <div style={{ display: 'flex', gap: 12 }}>
            <div style={{ flex: 1 }}><label>repo_key（唯一）</label><Input value={form.repo_key} disabled={!!editing} onChange={(e) => setField('repo_key', e.target.value)} placeholder="supersplat" /></div>
            <div style={{ flex: 1 }}><label>展示名</label><Input value={form.display_name} onChange={(e) => setField('display_name', e.target.value)} placeholder="SuperSplat 编辑器" /></div>
          </div>
          <div><label>上游仓库</label><Input value={form.upstream} onChange={(e) => setField('upstream', e.target.value)} placeholder="https://github.com/playcanvas/..." /></div>
          <div style={{ display: 'flex', gap: 12 }}>
            <div style={{ flex: 1 }}><label>类型</label>
              <Select style={{ width: '100%' }} value={form.repo_type} onChange={(v) => setField('repo_type', v)}
                options={['editor', 'viewer', 'toolkit', 'engine'].map((t) => ({ value: t, label: t }))} />
            </div>
            <div style={{ flex: 1 }}><label>本地路径</label><Input value={form.local_path} onChange={(e) => setField('local_path', e.target.value)} placeholder="vendors/supersplat" /></div>
          </div>
          <div style={{ display: 'flex', gap: 12 }}>
            <div style={{ flex: 1 }}><label>版本</label><Input value={form.version} onChange={(e) => setField('version', e.target.value)} placeholder="v2.32.3" /></div>
            <div style={{ flex: 1 }}><label>commit</label><Input value={form.commit} onChange={(e) => setField('commit', e.target.value)} placeholder="b9e3cb6" /></div>
            <div style={{ flex: 1 }}><label>同步日期</label><Input value={form.synced_at} onChange={(e) => setField('synced_at', e.target.value)} placeholder="2026-08-05" /></div>
          </div>
          <div style={{ display: 'flex', gap: 12 }}>
            <div style={{ flex: 1 }}><label>状态</label>
              <Select style={{ width: '100%' }} value={form.status} onChange={(v) => setField('status', v)}
                options={['synced', 'outdated', 'untracked'].map((t) => ({ value: t, label: t }))} />
            </div>
            <div style={{ flex: 2 }}><label>备注</label><Input value={form.note} onChange={(e) => setField('note', e.target.value)} placeholder="备份说明" /></div>
          </div>
        </Space>
      </Modal>
    </div>
  );
}
