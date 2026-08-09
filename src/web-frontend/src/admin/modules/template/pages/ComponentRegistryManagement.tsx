/**
 * 阶段 5-③：组件注册表管理
 * --------------------------------------------------------------------------
 * 对应方案《OK渲染引擎插件化与后台版本控制-可行性技术方案》§3.11 资产中心「组件」页签。
 *
 * 说明：
 *  后端 RegisteredComponent 为只读注册表（/api/v1/components 仅 GET），组件通过代码注册，
 *  不在后台增删。本页提供：
 *    1. 注册组件清单展示（按 category 过滤：layout/content/media/navigation/data）
 *    2. 标注组件类型、是否内置、是否激活
 *    3. 展示该组件「当前全局稳定引擎」参考（从 render_engines 解析，便于核对菜单装配子区绑定的引擎）
 *
 * 不在此页新增写接口（避免破坏后端模型契约，组件注册属开发期行为）。
 */
import React, { useState, useEffect, useCallback } from 'react';
import { Button, Space, Tag, Select } from 'antd';
import { message } from '@/shared/message';
import { ReloadOutlined, AppstoreOutlined } from '@ant-design/icons';
import { invalidateEngineCache } from '@/core/template/resolveViewer';

const API_BASE = '/api/v1';

async function apiFetch(url: string) {
  const res = await fetch(`${API_BASE}${url}`);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.json();
}

interface RegisteredComponentRecord {
  id: string;
  component_type: string;
  display_name: string;
  description?: string;
  icon?: string;
  category: string;
  is_builtin: boolean;
  is_active: boolean;
  created_at?: string;
}

interface EngineRef { engine_key: string; version: string; status: string; }
// 按 engine_kind 技术栈维度展示稳定引擎参考（与 seed 数据真实 engine_key 对应，避免硬编码 engine_key 维度）
interface StableEngineMap { [kind: string]: EngineRef | null; }
// 组件注册表关心的主要技术栈
const REF_KINDS = ['iframe', 'spark', 'threepipe', 'aholo', 'mkkellogg', 'playcanvas'];

const CATEGORIES = ['layout', 'content', 'media', 'navigation', 'data'];

export default function ComponentRegistryManagement() {
  const [loading, setLoading] = useState(false);
  const [comp, setComp] = useState<RegisteredComponentRecord[]>([]);
  const [stable, setStable] = useState<StableEngineMap>({});
  const [catFilter, setCatFilter] = useState<string | undefined>(undefined);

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
      // 每个 engine_kind 取 priority 最高的 stable 引擎（多版本时与 resolveViewer.pickStable 一致）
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
    message.success('已刷新组件绑定引擎参考');
  };

  const shown = catFilter ? comp.filter((c) => c.category === catFilter) : comp;

  const refText = REF_KINDS
    .filter((k) => stable[k])
    .map((k) => `${k}=${stable[k]!.engine_key}@${stable[k]!.version}`)
    .join('；') || '—';

  return (
    <div>
      <div style={{ marginBottom: 16, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <Select
          allowClear placeholder="按分类" style={{ width: 160 }}
          value={catFilter} onChange={setCatFilter}
          options={CATEGORIES.map((c) => ({ value: c, label: c }))}
        />
        <Button icon={<ReloadOutlined />} onClick={load} loading={loading}>刷新</Button>
        <Button icon={<AppstoreOutlined />} onClick={refreshEngine}>刷新绑定引擎</Button>
        <span style={{ marginLeft: 'auto', color: '#888', fontSize: 12 }}>
          当前稳定引擎参考：{refText}
        </span>
      </div>

      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
        <thead>
          <tr style={{ textAlign: 'left', background: '#fafafa' }}>
            <th style={th}>组件类型</th><th style={th}>显示名</th><th style={th}>分类</th>
            <th style={th}>说明</th><th style={th}>内置</th><th style={th}>激活</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((c) => (
            <tr key={c.id} style={{ borderBottom: '1px solid #f0f0f0' }}>
              <td style={td}><code>{c.component_type}</code></td>
              <td style={td}>{c.display_name}</td>
              <td style={td}><Tag color="geekblue">{c.category}</Tag></td>
              <td style={td}>{c.description || '—'}</td>
              <td style={td}>{c.is_builtin ? <Tag color="purple">内置</Tag> : <Tag>自定义</Tag>}</td>
              <td style={td}>{c.is_active ? <Tag color="green">激活</Tag> : <Tag>停用</Tag>}</td>
            </tr>
          ))}
          {shown.length === 0 && !loading && (
            <tr><td colSpan={6} style={{ ...td, textAlign: 'center', color: '#999' }}>暂无组件</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

const th: React.CSSProperties = { padding: '8px 12px', fontWeight: 600, borderBottom: '2px solid #e8e8e8' };
const td: React.CSSProperties = { padding: '8px 12px' };
