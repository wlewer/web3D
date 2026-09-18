/**
 * ScenePanelsPanel —— 右栏「数据面板」页签（2026-09-18）
 * ======================================================
 *
 * 职责：场景级 ScenePanel 的增删改 + 绑定配置（数据源 / 字段映射 / 刷新间隔）+ 试取验证。
 * 数据链（docs/03-技术文档/场景标注与数据内容融合技术方案-v1.0.md §5）：
 *   文档只存**绑定引用** → 发布快照透传 → 展厅按面板 id 走匿名白名单代理取活帧。
 *
 * 纪律：
 *  - 面板数上限 MAX_SCENE_PANELS=12（性能护栏，后端 build_panels 同值收敛）；
 *  - 编辑态允许「未绑定」草稿（datasourceId 为空），列表标注灰态；**发布派生会剔除**；
 *  - 「测试取数」走 /dashboard/frames（登录态），与匿名代理同一取数语义，
 *    未发布也能验证「数据源可用 + 字段路径正确」。
 *
 * @date 2026-09-18
 */
import { useEffect, useState } from 'react';
import { Button, Input, InputNumber, Popconfirm, Radio, Select, Tooltip, message } from 'antd';
import { ApiOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { useComposer } from '../store';
import {
  MAX_SCENE_PANELS,
  MIN_PANEL_REFRESH_MS,
  createPanelId,
  type ScenePanel,
} from '../types';
import { fetchDatasourceOptions, testPanelBinding, type DatasourceOption } from '../api';

/** 单个字段映射行（label → path → unit） */
interface FieldRow {
  label: string;
  path: string;
  unit?: string;
}

export function ScenePanelsPanel() {
  const { doc, commit } = useComposer();
  const panels = doc.panels ?? [];

  const [selId, setSelId] = useState<string | null>(panels[0]?.id ?? null);
  const [dss, setDss] = useState<DatasourceOption[]>([]);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  // 数据源下拉：挂载时拉一次（编辑态允许失败 → 下拉置空并提示）
  useEffect(() => {
    let alive = true;
    fetchDatasourceOptions()
      .then((rows) => alive && setDss(rows))
      .catch(() => alive && setDss([]));
    return () => {
      alive = false;
    };
  }, []);

  const sel = panels.find((p) => p.id === selId) ?? null;
  // 选中项自愈：被删/被清洗后回到第一项
  useEffect(() => {
    if (selId && !panels.some((p) => p.id === selId)) setSelId(panels[0]?.id ?? null);
  }, [selId, panels]);

  const patchPanel = (id: string, patch: Partial<ScenePanel>) => {
    commit((d) => ({
      ...d,
      panels: (d.panels ?? []).map((p) => (p.id === id ? { ...p, ...patch } : p)),
    }));
  };
  const patchBinding = (id: string, patch: Partial<ScenePanel['binding']>) => {
    commit((d) => ({
      ...d,
      panels: (d.panels ?? []).map((p) =>
        p.id === id ? { ...p, binding: { ...p.binding, ...patch } } : p,
      ),
    }));
  };
  const patchField = (id: string, idx: number, patch: Partial<FieldRow>) => {
    const panel = panels.find((p) => p.id === id);
    if (!panel) return;
    const fields = panel.binding.fields.map((f, i) =>
      i === idx ? { label: f.label, path: f.path, ...(patch.unit !== undefined ? { unit: patch.unit } : {}), ...patch } : f,
    );
    patchBinding(id, { fields });
  };

  const addPanel = () => {
    if (panels.length >= MAX_SCENE_PANELS) {
      message.warning(`最多 ${MAX_SCENE_PANELS} 个面板（性能护栏：面板越多帧率越低）`);
      return;
    }
    const id = createPanelId();
    const panel: ScenePanel = {
      id,
      title: `面板 ${panels.length + 1}`,
      instanceId: doc.instances[0]?.instanceId ?? null,
      anchor: [0, 1.2, 0],
      size: { w: 0.6, h: 0.4 },
      component: 'kpi',
      // 预填演示路径（fallback 演示帧同款），让作者「先看到效果再换真实数据源」
      binding: {
        datasourceId: dss[0]?.id ?? '',
        fields: [{ label: '数值', path: 'env.temperature', unit: '℃' }],
        refreshMs: 5000,
      },
    };
    commit((d) => ({ ...d, panels: [...(d.panels ?? []), panel] }));
    setSelId(id);
  };

  const removePanel = (id: string) => {
    commit((d) => ({ ...d, panels: (d.panels ?? []).filter((p) => p.id !== id) }));
    if (selId === id) setSelId(null);
  };

  const runTest = async () => {
    if (!sel) return;
    if (!sel.binding.datasourceId) {
      message.warning('先选择数据源再测试取数');
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      const r = await testPanelBinding(sel.binding.datasourceId, sel.binding.fields);
      if (r.error) {
        setTestResult({ ok: false, text: `取数失败：${r.error}（已回退演示数据）` });
      } else {
        const pairs = sel.binding.fields
          .map((f) => `${f.label}=${JSON.stringify(r.data?.[f.label] ?? null)}`)
          .join('，');
        setTestResult({
          ok: !r.fallback,
          text: r.fallback ? `演示数据：${pairs || '（未配置字段）'}` : `取数成功：${pairs || '（未配置字段）'}`,
        });
      }
    } catch (e) {
      setTestResult({ ok: false, text: `请求失败：${(e as Error)?.message || '网络异常'}` });
    } finally {
      setTesting(false);
    }
  };

  const dsName = (id: string) => dss.find((d) => d.id === id)?.name ?? null;

  return (
    <div className="sc-panel__section sc-cruise sc-panels">
      <div className="sc-cruise__sub">
        <span>数据面板（{panels.length}）</span>
        <Tooltip
          title={
            <>
              <b>是什么</b>：挂在 3D 空间里的活数据卡片（指标/趋势），观众在展厅里直接看到。
              <br />
              <b>数据从哪来</b>：后台「数据源管理」里配置好的 REST/WS 数据源；这里只选**绑定**，
              前台实时取数，发布快照不存数据（永不过期）。
              <br />
              <b>没接数据源</b>：前台显示演示数据角标 —— 先看版式效果再换真实数据源。
            </>
          }
        >
          <span className="sc-help">?</span>
        </Tooltip>
        <Button
          size="small"
          type="primary"
          ghost
          icon={<PlusOutlined />}
          onClick={addPanel}
          disabled={panels.length >= MAX_SCENE_PANELS}
        >
          新建面板
        </Button>
      </div>

      {panels.length === 0 ? (
        <p className="sc-hint">
          还没有数据面板：点「新建面板」，绑一个数据源，发布后展厅里就会出现随镜头转动的实时指标卡。
        </p>
      ) : (
        <div className="sc-cruise__list">
          {panels.map((p, i) => {
            const bound = !!p.binding.datasourceId;
            return (
              <div
                key={p.id}
                className={`sc-note-item${selId === p.id ? ' is-editing' : ''}`}
                onClick={() => setSelId(p.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => e.key === 'Enter' && setSelId(p.id)}
              >
                <div className="sc-note">
                  <span className="sc-note__idx">{String(i + 1).padStart(2, '0')}</span>
                  <Input
                    size="small"
                    variant="borderless"
                    className="sc-note__title-input"
                    value={p.title}
                    placeholder="面板名称"
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => patchPanel(p.id, { title: e.target.value })}
                  />
                  <div className="sc-note__ops" onClick={(e) => e.stopPropagation()}>
                    <Tooltip title={bound ? `数据源：${dsName(p.binding.datasourceId) ?? p.binding.datasourceId}` : '未绑定数据源（发布时会被剔除）'}>
                      <span className={`sc-panels__ds${bound ? '' : ' is-missing'}`}>
                        <ApiOutlined />
                      </span>
                    </Tooltip>
                    <Popconfirm title="删除该数据面板？" onConfirm={() => removePanel(p.id)} okText="删除" cancelText="取消">
                      <Button size="small" type="text" danger icon={<DeleteOutlined />} aria-label="删除" />
                    </Popconfirm>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {sel && (
        <div className="sc-panels__editor">
          <div className="sc-cruise__sub">面板设置</div>

          <div className="sc-cruise__row">
            <label className="sc-cruise__sw">挂载对象</label>
            <Select
              size="small"
              style={{ flex: 1, minWidth: 0 }}
              value={sel.instanceId ?? ''}
              onChange={(v) => patchPanel(sel.id, { instanceId: v || null })}
              options={[
                { value: '', label: '场景级（锚点即世界坐标）' },
                ...doc.instances.map((it, i) => ({
                  value: it.instanceId,
                  label: `${String(i + 1).padStart(2, '0')} ${it.alias || '未命名商品'}`,
                })),
              ]}
            />
          </div>

          <div className="sc-cruise__row">
            <label className="sc-cruise__sw">{sel.instanceId ? '局部偏移' : '世界坐标'}</label>
            {(['x', 'y', 'z'] as const).map((axis, i) => (
              <InputNumber
                key={axis}
                size="small"
                style={{ width: 70 }}
                step={0.1}
                value={sel.anchor[i]}
                addonBefore={axis.toUpperCase()}
                onChange={(v) => {
                  if (v === null) return;
                  const anchor = [...sel.anchor] as [number, number, number];
                  anchor[i] = v;
                  patchPanel(sel.id, { anchor });
                }}
              />
            ))}
          </div>

          <div className="sc-cruise__row">
            <label className="sc-cruise__sw">组件</label>
            <Radio.Group
              size="small"
              value={sel.component}
              onChange={(e) => patchPanel(sel.id, { component: e.target.value })}
              options={[
                { value: 'kpi', label: '指标卡' },
                { value: 'line', label: '迷你趋势' },
              ]}
              optionType="button"
            />
            <label className="sc-cruise__sw">宽×高(米)</label>
            <InputNumber
              size="small"
              style={{ width: 64 }}
              min={0.2}
              max={6}
              step={0.1}
              value={sel.size.w}
              onChange={(v) => v !== null && patchPanel(sel.id, { size: { ...sel.size, w: v } })}
            />
            <InputNumber
              size="small"
              style={{ width: 64 }}
              min={0.15}
              max={4}
              step={0.1}
              value={sel.size.h}
              onChange={(v) => v !== null && patchPanel(sel.id, { size: { ...sel.size, h: v } })}
            />
          </div>

          <div className="sc-cruise__sub">数据绑定</div>
          <div className="sc-cruise__row">
            <label className="sc-cruise__sw">数据源</label>
            <Select
              size="small"
              style={{ flex: 1, minWidth: 0 }}
              placeholder={dss.length === 0 ? '（尚无数据源：请到「数据源管理」新建）' : '选择数据源'}
              loading={false}
              value={sel.binding.datasourceId || undefined}
              onChange={(v) => patchBinding(sel.id, { datasourceId: String(v || '') })}
              options={dss.map((d) => ({
                value: d.id,
                label: `${d.name}（${d.type}${d.isActive ? '' : ' · 已停用'}）`,
                disabled: !d.isActive,
              }))}
            />
            <label className="sc-cruise__sw">刷新</label>
            <InputNumber
              size="small"
              style={{ width: 92 }}
              min={MIN_PANEL_REFRESH_MS}
              step={1000}
              addonAfter="ms"
              value={sel.binding.refreshMs}
              onChange={(v) => v !== null && patchBinding(sel.id, { refreshMs: Math.max(MIN_PANEL_REFRESH_MS, v) })}
            />
          </div>

          <div className="sc-panels__fields">
            {sel.binding.fields.map((f, i) => (
              <div className="sc-panels__field-row" key={`${f.label}-${i}`}>
                <Input
                  size="small"
                  style={{ width: 88 }}
                  value={f.label}
                  placeholder="显示名"
                  onChange={(e) => patchField(sel.id, i, { label: e.target.value })}
                />
                <Input
                  size="small"
                  style={{ flex: 1, minWidth: 0 }}
                  value={f.path}
                  placeholder="数据路径，如 env.temperature"
                  onChange={(e) => patchField(sel.id, i, { path: e.target.value })}
                />
                <Input
                  size="small"
                  style={{ width: 64 }}
                  value={f.unit}
                  placeholder="单位"
                  onChange={(e) => patchField(sel.id, i, { unit: e.target.value })}
                />
                <Button
                  size="small"
                  type="text"
                  danger
                  icon={<DeleteOutlined />}
                  disabled={sel.binding.fields.length <= 1}
                  onClick={() =>
                    patchBinding(sel.id, { fields: sel.binding.fields.filter((_, j) => j !== i) })
                  }
                  aria-label="删除字段"
                />
              </div>
            ))}
            <Button
              size="small"
              type="dashed"
              block
              icon={<PlusOutlined />}
              disabled={sel.binding.fields.length >= 4}
              onClick={() => patchBinding(sel.id, { fields: [...sel.binding.fields, { label: `指标${sel.binding.fields.length + 1}`, path: '' }] })}
            >
              加一个指标（首个为主指标）
            </Button>
          </div>

          <div className="sc-cruise__row">
            <Button size="small" icon={<ApiOutlined />} loading={testing} onClick={runTest} disabled={!sel.binding.datasourceId}>
              测试取数
            </Button>
            {testResult && (
              <span className={`sc-panels__test${testResult.ok ? '' : ' is-warn'}`} title={testResult.text}>
                {testResult.text}
              </span>
            )}
          </div>
          <p className="sc-hint">
            发布后展厅按此绑定实时取数；数据源停用/断网时自动回退演示数据（带角标），页面不会白屏。
          </p>
        </div>
      )}
    </div>
  );
}
